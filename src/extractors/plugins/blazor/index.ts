/**
 * A layout renders the routed page where it writes `@Body` (manifest `routerOutlet: /@Body\b/`); core hangs the
 * routed page off that component as a `shell` node. `linksFromBase: true`: `<base href="/">` makes `href="cart"`
 * and `Nav.NavigateTo("user/orders")` app-root paths. A screen is the sum of what makes it up: components it
 * renders (by import, or by name — Blazor's namespace components — in its own sub-project or one it uses), its
 * code-behind class, `codeFiles` and the `viewModel` it binds.
 */
import type {
  CallInfo,
  ClassInfo,
  FunctionInfo,
  RouteInfo,
  RouteParamInfo,
  SubComponentInfo,
  InteractiveElementInfo,
} from "../../../types/analysis.js";
import { applyRouteMeta, splitList, type GuardAttr } from "../../shared/route-metadata.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { extractCallsFromBody } from "../shared/regex-base.js";
import { extractBlazorDataSources } from "./data-sources.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * Blazor `.razor` markup extraction (regex path).
 *
 * A `.razor` file is HTML-ish markup with Razor `@`-directives. Its C# logic
 * lives either in a `@code { }` block or — more commonly in component libraries
 * and desktop tools — in a sibling `Foo.razor.cs` code-behind partial class (already
 * parsed by the C# plugin). So this spec extracts the UI half only:
 *
 *  - `@page "/route"`               → frontend routes (and therefore routed screens),
 *    with `{id:int}` tokens as route params (typed by the constraint, else by a
 *    same-named `[Parameter]` property), `[SupplyParameterFromQuery]`
 *    properties as query params, and `@attribute [Authorize(…)]` /
 *    `[AllowAnonymous]` as the page's `auth` (same reading as the C# plugin's)
 *  - `@using X.Y`                   → imports (namespace dependencies + framework hints)
 *  - PascalCase tags (`<Button …>`) → sub-components (the component-composition graph)
 *  - `@onclick`/`@bind`/native      → interactive elements
 *
 * Components, methods, and `@code` C# are intentionally NOT extracted here — the
 * code-behind `.razor.cs` owns them, and re-declaring the partial class would
 * collide. The one exception is a component whose markup states its type
 * (`@inherits ClubPageBase`, `@implements IDisposable`): that is declared as a
 * class named after the file, so a handler the base class declares links. `@code` blocks and `@* … *@` comments are blanked before markup
 * scanning so C# generics (`Dictionary<String, …>`) inside them never read as
 * component tags.
 */

// ─── Markup isolation (blank out @code blocks + Razor comments) ─────────────

/**
 * Return a copy of `lines` with `@code`/`@functions` block bodies and
 * `@* … *@` comment spans replaced by blank lines, so component/element regexes
 * only ever see real markup. Line numbers are preserved (1:1 with the original).
 */
function markupOnly(lines: string[]): string[] {
  const out = lines.slice();
  let braceDepth = 0; // >0 while inside a @code/@functions body
  let inComment = false;
  for (let i = 0; i < out.length; i++) {
    let line = out[i] ?? "";

    // Multi-line Razor comment `@* … *@`.
    if (inComment) {
      const end = line.indexOf("*@");
      if (end < 0) {
        out[i] = "";
        continue;
      }
      line = line.slice(end + 2);
      inComment = false;
    }
    // Strip single-line and opening multi-line comments.
    line = line.replace(/@\*[\s\S]*?\*@/g, "");
    const open = line.indexOf("@*");
    if (open >= 0) {
      line = line.slice(0, open);
      inComment = true;
    }

    if (braceDepth > 0) {
      // Inside a code block: track braces, emit nothing.
      braceDepth += countChar(line, "{") - countChar(line, "}");
      if (braceDepth < 0) braceDepth = 0;
      out[i] = "";
      continue;
    }

    // Enter a code block on `@code {` / `@functions {`.
    const codeStart = line.match(/@(?:code|functions)\b/);
    if (codeStart) {
      const after = line.slice(codeStart.index! + codeStart[0].length);
      const opensHere = countChar(after, "{");
      out[i] = line.slice(0, codeStart.index!); // keep any markup before `@code`
      if (opensHere > 0) braceDepth = opensHere - countChar(after, "}");
      continue;
    }

    out[i] = line;
  }
  return out;
}

/** The 0-based line spans of the file's `@code`/`@functions` bodies (inclusive). */
function codeBlocks(lines: string[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").replace(/@\*[\s\S]*?\*@/g, "");
    if (depth > 0) {
      depth += countChar(line, "{") - countChar(line, "}");
      if (depth <= 0) {
        out.push([start, i]);
        depth = 0;
      }
      continue;
    }
    const m = line.match(/@(?:code|functions)\b/);
    if (!m) continue;
    const after = line.slice(m.index! + m[0].length);
    depth = countChar(after, "{") - countChar(after, "}");
    start = i;
    if (depth <= 0 && countChar(after, "{") > 0) out.push([i, i]);
  }
  return out;
}

// C# member declarations: modifiers, a return type, the name, the parameter list.
const CODE_METHOD_RE =
  /^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|sealed|new|partial|unsafe|extern)\s+)*(?!(?:if|for|foreach|while|switch|catch|using|lock|return|await|new|else|throw|var)\b)[A-Za-z_][\w<>,.?\[\]\s]*?\s+(?!(?:if|for|foreach|while|switch|catch|using|lock|nameof|typeof|return)\b)([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:\{|=>|$)/;
/** `@inject BasketState Basket` — a service the component's code calls as `Basket.x()`. */
const INJECT_RE = /^\s*@inject\s+([A-Za-z_][\w.<>,? ]*?)\s+([A-Za-z_]\w*)\s*$/;

/**
 * The methods of a component's own `@code` block, as functions of the `.razor`
 * file — `@onclick="SendMessageAsync"` names one of them, and before this the
 * file declared none, so no Blazor handler resolved (a real Blazor app: 0 of 13). Only
 * methods: a component with a `.razor.cs` code-behind keeps its class there,
 * and nothing here declares a second one. Each method knows the services the
 * component injects (`@inject BasketState Basket` → `Basket: BasketState`), the
 * receivers its calls go through.
 *
 * Components, methods and `@code` C# are NOT extracted here — the code-behind owns them and re-declaring the
 * partial class would collide. The one exception is a component whose markup states its type
 * (`@inherits ClubPageBase`, `@implements IDisposable`): it is declared as a class named after the file, so a
 * handler the base class declares links. `@code` blocks and `@* … *@` comments are blanked before the markup scan
 * so C# generics (`Dictionary<String, …>`) never read as component tags.
 */
export function extractCodeBlockFunctions(lines: string[], commentPrefixes: string[]): FunctionInfo[] {
  const blocks = codeBlocks(lines);
  if (blocks.length === 0) return [];
  const injected = lines.flatMap((l) => {
    const m = INJECT_RE.exec(l);
    return m ? [{ name: m[2]!, type: m[1]!.trim() }] : [];
  });
  const out: FunctionInfo[] = [];
  for (const [start, end] of blocks) {
    for (let i = start + 1; i <= end; i++) {
      const m = CODE_METHOD_RE.exec(lines[i] ?? "");
      if (!m) continue;
      // The body: to the matching brace, or the expression to its `;`.
      let depth = 0;
      let opened = false;
      // An expression body (`=> a ? b : c;`), its arrow on the signature's line or the next.
      let arrow = false;
      let j = i;
      for (; j <= end; j++) {
        const text = lines[j] ?? "";
        depth += countChar(text, "{") - countChar(text, "}");
        const at = text.indexOf("=>");
        if (!opened && at >= 0 && !text.slice(0, at).includes("{")) arrow = true;
        if (arrow) {
          if (depth <= 0 && /;\s*(?:\/\/.*)?$/.test(text)) break;
          continue;
        }
        if (countChar(text, "{") > 0) opened = true;
        if (opened && depth <= 0) break;
      }
      const params = m[2]!.split(",").map((p) => p.trim()).filter(Boolean).map((p) => {
        const parts = p.replace(/=.*$/, "").trim().split(/\s+/);
        const name = parts.pop()!;
        return { name, type: parts.join(" ") || null, defaultValue: null };
      });
      // The signature is no call: read the calls with it blanked.
      const body = lines.slice();
      body[i] = " ".repeat(m[0].length) + (lines[i] ?? "").slice(m[0].length);
      const calls = extractCallsFromBody(body, i, Math.min(j, end) + 1, commentPrefixes);
      out.push({
        name: m[1]!,
        params,
        returnType: null,
        isAsync: /\basync\b/.test(lines[i]!),
        isExported: false,
        decorators: [],
        calls,
        line: i + 1,
        endLine: Math.min(j, end) + 1,
        ...(injected.length > 0 ? { localTypes: injected.map((x) => ({ ...x })) } : {}),
      });
      i = Math.min(j, end);
    }
  }
  return out;
}

/**
 * The calls of the markup's inline handlers — `@onclick="() => Clubs.Load()"`, `OnSave="@(() => Svc.Save(club))"` —
 * as the file's `<setup>`, with the component's `@inject` types as its locals, so `Clubs.Load` is a call on a
 * `ClubService`. A handler that is a bare method name is the `@code` method itself and adds nothing here.
 */
export function extractMarkupSetup(lines: string[], commentPrefixes: string[]): FunctionInfo | null {
  const injected = lines.flatMap((l) => {
    const m = INJECT_RE.exec(l);
    return m ? [{ name: m[2]!, type: m[1]!.trim() }] : [];
  });
  const markup = withCodeBlockMarkup(lines, markupOnly(lines));
  const calls: CallInfo[] = [];
  for (let i = 0; i < markup.length; i++) {
    const line = markup[i] ?? "";
    if (!line.includes("@on") && !/\sOn[A-Z]\w*\s*=/.test(line)) continue;
    for (const re of [EVENT_RE, CALLBACK_RE]) {
      re.lastIndex = 0;
      for (const m of line.matchAll(re)) {
        const value = (re === EVENT_RE ? m[2] ?? m[3] : m[2]) ?? "";
        if (!value.includes("(")) continue;
        for (const c of extractCallsFromBody([value.replace(/^@/, "")], 0, 1, commentPrefixes)) calls.push({ ...c, line: i + 1 });
      }
    }
  }
  if (calls.length === 0) return null;
  return {
    name: "<setup>",
    params: [],
    returnType: null,
    isAsync: false,
    isExported: false,
    decorators: [],
    calls,
    line: 1,
    endLine: 1,
    ...(injected.length > 0 ? { localTypes: injected } : {}),
  };
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

// ─── Routes (`@page`) ───────────────────────────────────────────────────────

const PAGE_RE = /^\s*@page\s+"([^"]+)"/;
/** `@attribute [Authorize(Roles = "Admin")]` / `@attribute [AllowAnonymous]`. */
const PAGE_ATTRIBUTE_RE = /^\s*@attribute\s+\[\s*([A-Za-z_][\w.]*)(?:Attribute)?\s*(\((?:[^()"]|"[^"]*"|\([^)]*\))*\))?\s*\]/;
/** `{id:int}`, `{slug?}`, `{*rest}` in a page template. */
const ROUTE_TOKEN_RE = /\{\*{0,2}([A-Za-z_]\w*)\??(?::([A-Za-z]+)[^}]*)?\}/g;
/** Route-constraint names as a type text (`{id:int}` → `int`); unknown constraints leave the type null. */
const CONSTRAINT_TYPES = new Set(["int", "guid", "long", "bool", "datetime", "decimal", "double", "float"]);
/** `[SupplyParameterFromQuery(Name = "q")] public string? Q { get; set; }` — attribute and property, same or adjacent lines. */
const PROPERTY_RE = /^\s*(?:public|internal|protected|private)?\s*(?:static\s+)?([A-Za-z_][\w.<>,\[\]?]*)\s+([A-Za-z_]\w*)\s*\{/;
const ATTR_RE = /\[\s*([A-Za-z_]\w*)(?:Attribute)?\s*(\([^)]*\))?\s*\]/g;

/** `Authorize(Roles = "A, B", Policy = "P", AuthenticationSchemes = "S")` → guard. */
function guardOf(name: string, args: string | undefined): GuardAttr | null {
  const simple = name.split(".").pop()!;
  const text = simple + (args ? args.replace(/\s+/g, " ") : "");
  if (simple === "AllowAnonymous") return { text, anonymous: true };
  if (simple !== "Authorize") return null;
  const named = (key: string): string | null => {
    const m = args?.match(new RegExp(`\\b${key}\\s*=\\s*(?:"([^"]*)"|nameof\\(([^)]*)\\)|([A-Za-z_][\\w.]*))`));
    return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
  };
  // `[Authorize("PolicyName")]` — the positional argument is the policy.
  const positional = args?.match(/^\(\s*"([^"]*)"/)?.[1] ?? null;
  return {
    text,
    policies: splitList(named("Policy") ?? positional),
    roles: splitList(named("Roles")),
    schemes: splitList(named("AuthenticationSchemes")),
  };
}

function pageGuards(lines: string[]): GuardAttr[] {
  const out: GuardAttr[] = [];
  for (const line of lines) {
    const m = PAGE_ATTRIBUTE_RE.exec(line);
    if (!m) continue;
    const g = guardOf(m[1]!, m[2]);
    if (g) out.push(g);
  }
  return out;
}

interface CodeProperty {
  name: string;
  type: string;
  attrs: Array<{ name: string; args: string | undefined }>;
}

/** Attributed properties in the file's C# (`@code` blocks) — read from the raw lines, before blanking. */
function codeProperties(lines: string[]): CodeProperty[] {
  const out: CodeProperty[] = [];
  let pending: CodeProperty["attrs"] = [];
  for (const line of lines) {
    const attrs: CodeProperty["attrs"] = [];
    for (const a of line.matchAll(ATTR_RE)) attrs.push({ name: a[1]!, args: a[2] });
    const rest = line.replace(ATTR_RE, "");
    const pm = PROPERTY_RE.exec(rest);
    if (pm && /\bget\b|\bset\b|\binit\b/.test(rest)) {
      out.push({ name: pm[2]!, type: pm[1]!, attrs: [...pending, ...attrs] });
      pending = [];
    } else if (attrs.length > 0 && rest.trim() === "") {
      pending.push(...attrs); // attributes on their own line above the property
    } else if (rest.trim() !== "") {
      pending = [];
    }
  }
  return out;
}

function pageParams(path: string, props: CodeProperty[]): RouteParamInfo[] {
  const out: RouteParamInfo[] = [];
  const byName = new Map(props.map((p) => [p.name.toLowerCase(), p]));
  for (const m of path.matchAll(ROUTE_TOKEN_RE)) {
    const name = m[1]!;
    const constraint = m[2]?.toLowerCase();
    const bound = byName.get(name.toLowerCase());
    const boundType = bound?.attrs.some((a) => a.name === "Parameter") ? bound.type : null;
    out.push({ name, type: constraint && CONSTRAINT_TYPES.has(constraint) ? constraint : boundType, binding: "route" });
  }
  for (const p of props) {
    const q = p.attrs.find((a) => a.name === "SupplyParameterFromQuery");
    if (!q) continue;
    const named = q.args?.match(/\bName\s*=\s*"([^"]*)"/)?.[1];
    out.push({ name: named ?? p.name, type: p.type, binding: "query" });
  }
  return out;
}

/**
 * Markup extraction: `@page "/route"` is a frontend route (and so a routed screen); `{id:int}` tokens are route
 * params, typed by the constraint, else by a same-named `[Parameter]` property; `[SupplyParameterFromQuery]`
 * properties are query params; `@attribute [Authorize(…)]` / `[AllowAnonymous]` are the page's `auth` (read as the
 * C# plugin reads them).
 */
function extractBlazorRoutes(lines: string[]): RouteInfo[] {
  const routes: RouteInfo[] = [];
  let guards: GuardAttr[] | null = null;
  let props: CodeProperty[] | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = (lines[i] ?? "").match(PAGE_RE);
    if (!m) continue;
    guards ??= pageGuards(lines);
    props ??= codeProperties(lines);
    const route: RouteInfo = {
      path: m[1]!,
      httpMethod: null,
      kind: "frontend",
      handler: null,
      // The page IS the screen — no separate component file to resolve to, so
      // the screen builder treats this as an inline route on the .razor itself.
      componentPath: null,
      calls: [],
      middleware: [],
      line: i + 1,
    };
    applyRouteMeta(route, { guards, params: pageParams(route.path, props) });
    routes.push(route);
  }
  return routes;
}

// ─── Sub-components (PascalCase tags) ───────────────────────────────────────

/** `<Foo`, `<Foo>`, `<Foo/>`, `<Foo Bar="x">` — the char after the name must be
 *  whitespace, `/`, or `>` so partial words and closing `</Foo>` don't match. */
const COMPONENT_TAG_RE = /<([A-Z][A-Za-z0-9_]*)(?=[\s/>])/g;
/** Razor/control tags that aren't real components. */
const NON_COMPONENT_TAGS = new Set(["DOCTYPE"]);

/**
 * `@using X.Y` is an import (namespace dependency + framework hint: `Microsoft.AspNetCore.Components` → `blazor`).
 * PascalCase tags (`<Button …>`) are sub-components (the composition graph); `@onclick` / `@bind` / native events
 * are interactive elements.
 */
function extractBlazorSubComponents(lines: string[]): SubComponentInfo[] {
  const markup = markupOnly(lines);
  const byName = new Map<string, SubComponentInfo>();
  for (let i = 0; i < markup.length; i++) {
    const line = markup[i] ?? "";
    for (const m of line.matchAll(COMPONENT_TAG_RE)) {
      const name = m[1]!;
      if (NON_COMPONENT_TAGS.has(name)) continue;
      if (byName.has(name)) continue; // one entry per distinct component
      byName.set(name, {
        name,
        importSource: null, // Blazor resolves components by namespace, not file path
        props: attrNames(line.slice(m.index! + m[0].length)),
        line: i + 1,
      });
    }
  }
  return [...byName.values()];
}

/** Attribute names on the remainder of a tag's opening line (`Foo="x" @bind=…` → ["Foo"]). */
function attrNames(tagRest: string): string[] {
  const stop = tagRest.indexOf(">");
  const scope = stop >= 0 ? tagRest.slice(0, stop) : tagRest;
  const names: string[] = [];
  for (const m of scope.matchAll(/(?:^|\s)([A-Za-z][\w-]*)\s*=/g)) {
    const n = m[1]!;
    if (!names.includes(n)) names.push(n);
  }
  return names;
}

// ─── Interactive elements (`@onclick`, `@bind`, native tags) ────────────────

const NATIVE_INTERACTIVE: Record<string, InteractiveElementInfo["element"]> = {
  button: "button",
  input: "input",
  select: "select",
  textarea: "textarea",
  form: "form",
  a: "link",
};

/** `@onclick="Save"`, `@onclick="@(() => Save(car))"`, or unquoted `@onclick=Save`. */
const EVENT_RE = /@on([a-z]+)\s*=\s*(?:"([^"]*)"|(@?[A-Za-z_][\w.]*))/g;
/** A component's callback parameter: `<EditForm OnValidSubmit="@SaveAsync">`, `<FluentButton OnClick="Save">`. */
const CALLBACK_RE = /\s(On[A-Z]\w*)\s*=\s*"([^"]*)"/g;
const BIND_RE = /@bind(?:-[A-Za-z]+)?\s*=\s*"([^"]*)"/g;
const OPEN_TAG_RE = /<([A-Za-z][\w]*)\b/g;

function elementForTag(tag: string | null): InteractiveElementInfo["element"] {
  if (!tag) return "custom";
  if (tag === "EditForm") return "form";
  if (/^[A-Z]/.test(tag)) return "custom"; // a Blazor component
  return ownValue(NATIVE_INTERACTIVE, tag.toLowerCase()) ?? "custom";
}

/** Pull a clean handler name from a directive value: a method call wins, then a
 *  bare member path; lambdas/expressions fall back to null. */
/**
 * Handlers: `@onclick="Save"` names a method of the component class, a partial whose code sits in
 * `Garage.razor.cs` when the markup's own `@code` block does not declare it; the C# plugin's UI bridge joins it
 * (INFERRED, by class name).
 */
function cleanHandler(raw: string): string | null {
  const val = raw.trim().replace(/^@+/, "");
  // A call on a member (`Clubs.Load()`) keeps its receiver: it names the injected service the method is on.
  const call = val.match(/([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/);
  if (call) return call[1]!;
  const ident = val.match(/^([A-Za-z_][\w.]*)$/);
  if (ident) return ident[1]!;
  return null;
}

/**
 * The markup a `@code` block renders: a `RenderFragment` lambda's `<Button @onclick="Save">`
 * is markup inside C#. A line in a code block is kept when it opens or closes a tag, and the
 * lines after it while that tag is still open (quoted values blanked first, so `=>` in
 * `"@(() => Save())"` closes nothing).
 */
function withCodeBlockMarkup(lines: string[], markup: string[]): string[] {
  const out = markup.slice();
  for (const [start, end] of codeBlocks(lines)) {
    let open = false;
    for (let i = start + 1; i <= end; i++) {
      const raw = lines[i] ?? "";
      const tagLine = /^\s*<\/?[A-Za-z]/.test(raw);
      if (!tagLine && !open) continue;
      out[i] = raw;
      const bare = raw.replace(/"[^"]*"/g, '""');
      const lastOpen = bare.lastIndexOf("<");
      open = tagLine || open ? bare.indexOf(">", Math.max(lastOpen, 0)) < 0 : false;
    }
  }
  return out;
}

function extractBlazorInteractiveElements(lines: string[]): InteractiveElementInfo[] {
  const markup = withCodeBlockMarkup(lines, markupOnly(lines));
  const out: InteractiveElementInfo[] = [];
  let carriedTag: string | null = null; // last opened tag (carries across lines within a tag)
  for (let i = 0; i < markup.length; i++) {
    const line = markup[i] ?? "";
    const ln = i + 1;
    const tags = [...line.matchAll(OPEN_TAG_RE)];
    const tagAt = (idx: number): string | null => {
      let name = carriedTag;
      for (const t of tags) if (t.index! < idx) name = t[1]!;
      return name;
    };

    for (const ev of line.matchAll(EVENT_RE)) {
      out.push({
        element: elementForTag(tagAt(ev.index!)),
        event: "on" + ev[1]!,
        handler: cleanHandler((ev[2] ?? ev[3])!),
        line: ln,
      });
    }
    for (const cb of line.matchAll(CALLBACK_RE)) {
      // A callback is a component's parameter; on an HTML tag `OnClick` is no Blazor event.
      const tag = tagAt(cb.index!);
      if (!tag || !/^[A-Z]/.test(tag)) continue;
      out.push({
        element: elementForTag(tag),
        event: cb[1]!.toLowerCase(),
        handler: cleanHandler(cb[2]!),
        line: ln,
      });
    }
    for (const b of line.matchAll(BIND_RE)) {
      out.push({
        element: elementForTag(tagAt(b.index!)) === "custom" ? "input" : elementForTag(tagAt(b.index!)),
        event: "bind",
        handler: cleanHandler(b[1]!),
        line: ln,
      });
    }

    if (tags.length > 0) carriedTag = tags[tags.length - 1]![1]!;
  }
  return out;
}

// ─── The component's own type (`@inherits` / `@implements`) ─────────────────

const INHERITS_RE = /^\s*@inherits\s+([A-Za-z_][\w.]*(?:<[^>\n]*>)?)/;
const IMPLEMENTS_RE = /^\s*@implements\s+([A-Za-z_][\w.]*(?:<[^>\n]*>)?)/;

/**
 * The component class `Foo.razor` compiles to, when the markup states its base
 * (`@inherits ClubPageBase` — the `XBase : ComponentBase` code-behind pattern)
 * or an interface (`@implements IDisposable`, repeatable). Without either the
 * markup says nothing a `.razor.cs` partial does not, so no class is declared.
 */
export function extractBlazorComponentClass(lines: string[], filePath: string): ClassInfo | null {
  let base: string | null = null;
  const interfaces: string[] = [];
  let line = 0;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    const inh = INHERITS_RE.exec(text);
    if (inh) {
      base ??= inh[1]!.trim();
      line ||= i + 1;
      continue;
    }
    const imp = IMPLEMENTS_RE.exec(text);
    if (imp) {
      interfaces.push(imp[1]!.trim());
      line ||= i + 1;
    }
  }
  if (!base && interfaces.length === 0) return null;
  const name = filePath.split("/").pop()!.replace(/\.razor$/i, "");
  if (!/^[A-Za-z_]\w*$/.test(name)) return null;
  return {
    name,
    extends: base,
    implements: interfaces,
    decorators: [],
    methods: [],
    properties: [],
    isExported: true,
    line,
    endLine: lines.length,
  };
}

// ─── Imports (`@using`) ─────────────────────────────────────────────────────

export const blazorSpec: RegexLangSpec = {
  language: "blazor",
  extensions: [".razor"],
  blockStyle: "brace",
  lineCommentPrefixes: ["@*"],

  // The code-behind `.razor.cs` owns functions/classes; markup declares none.
  functionPatterns: [],
  classPatterns: [],

  importPatterns: [
    {
      // `@using Microsoft.AspNetCore.Components` / `@using static X.Y`
      pattern: /^\s*@using\s+(?:static\s+)?([A-Za-z_][\w.]*)/,
      getSource: (m) => m[1]!,
      getSpecifiers: () => [],
    },
  ],

  extractRoutes: (lines) => extractBlazorRoutes(lines),
  extractSubComponents: (lines) => extractBlazorSubComponents(lines),
  extractInteractiveElements: (lines) => extractBlazorInteractiveElements(lines),
  extractDataSources: extractBlazorDataSources,
  postProcessClasses: (lines, classes, filePath) => {
    const component = filePath ? extractBlazorComponentClass(lines, filePath) : null;
    return component ? [...classes, component] : classes;
  },
  // The component's own `@code` methods (see `extractCodeBlockFunctions`).
  postProcessFunctions: (lines, fns) => {
    const setup = extractMarkupSetup(lines, ["//"]);
    return [...(setup ? [setup] : []), ...fns, ...extractCodeBlockFunctions(lines, ["//"])];
  },
};
