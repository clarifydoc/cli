import type { ClassInfo, FunctionInfo, ImportInfo, ParamInfo, PropertyInfo, RouteInfo } from "../../../types/analysis.js";
import type { CallPattern, RegexLangSpec } from "../shared/regex-base.js";
import { extractCallsFromBody, extractClassesWithSpec, extractImportsWithSpec, splitBracketedArgs } from "../shared/regex-base.js";
import { closeOf, window } from "../shared/code-lines.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { escapeRegex } from "../shared/path-utils.js";
import { boundedType, dropLetterBounds } from "../shared/type-parameter-bounds.js";
import { scalaDeclaredMembers, stateScalaAssignedMembers, scalaMemberEffects } from "./member-effects.js";
import { extractPlayRoutes, isPlayRoutesFile } from "./routes.js";
import { JAXRS_SCALA_GATE_RE, extractScalaJaxrsRoutes } from "./jaxrs.js";
import { extractHttp4sRoutes } from "./http4s.js";
import { extractScalaRequestAccess } from "./request-schema.js";
import { SCALA_CODE } from "./blocks.js";
import { addScalaGetterReads } from "./getter-reads.js";
import { dropLibraryLocals } from "./library-locals.js";
import {
  codeOf,
  constructorParamLists,
  continuedBelow,
  extractScalaDiBindings,
  extractScalaLocalTypes,
  namedQualifier,
  scalaDiCallPatterns,
  scalaInitializerType,
  scalaAppliedType,
  scalaFactoryType,
} from "./di.js";
import { GENERATOR_HEAD } from "./value-chains.js";

/**
 * Whether the statement that starts on line `i` goes on past what its first line shows: a chain or operator on the next
 * code line, or, where a call opened on the line wraps its arguments over more, whatever follows its closing bracket.
 */
function statementContinues(lines: readonly string[], i: number): boolean {
  const first = codeOf(lines[i]!);
  const opens: number[] = [];
  for (let c = 0; c < first.length; c++) {
    if (first[c] === "(" || first[c] === "[") opens.push(c);
    else if (first[c] === ")" || first[c] === "]") opens.pop();
  }
  if (opens.length === 0) return continuedBelow(lines, i);
  const { code } = window(lines as string[], i, 40);
  const end = closeOf(code, opens[0]!);
  return end < 0 || continuesPastClose(lines, i, code, end);
}

/** Whether a statement goes on past the bracket closing at `end` of `code` (the window of `lines` from line `from`): code after it on its line, or a continuation below. */
function continuesPastClose(lines: readonly string[], from: number, code: string, end: number): boolean {
  const closedOn = from + (code.slice(0, end).match(/\n/g)?.length ?? 0);
  return code.slice(end).split("\n")[0]!.trim() !== "" || continuedBelow(lines, closedOn);
}

/** Words after which a name followed by `{` or `:` is a declaration or a type, not a call. */
/** A renaming import selector's arrow: `Club => Team`, Scala 3's `Club as Team`. */
const SCALA_RENAME = /\s*=>\s*|\s+as\s+/;
/** `league.model.Club as Team` (Scala 3, no braces) → `Club`, `Team`. */
const SCALA_RENAMED_IMPORT = /(?:^|\.)(\w+)\s+as\s+(\w+)\s*$/;

/** What an import line spells, without a comment behind it. */
const importPath = (text: string): string => text.replace(/\/\/.*$/, "").trim();

/** The most lines one import's braces are read over. */
const IMPORT_LINES = 200;

/** A line of code without its comments and the backticks around a name (`com.example.`type`.Club`). */
const plainPath = (line: string): string => line.replace(/\/\*.*?\*\/|\/\/.*$/g, "").replace(/`/g, "");

/** An import's text split at the commas outside its braces: `a.Mechanic, a.{Club, Match}` is two imports. */
function importClauses(text: string): string[] {
  const out = [""];
  let depth = 0;
  for (const ch of text) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (ch === "," && depth === 0) out.push("");
    else out[out.length - 1] += ch;
  }
  return out.map((c) => c.trim()).filter(Boolean);
}

/** The file's imports: braces open at a line's end are read to where they close, and each clause of a line is an import. */
function extractScalaImports(lines: readonly string[]): ImportInfo[] {
  const imports: ImportInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*import\s/.test(lines[i]!)) continue;
    let text = plainPath(lines[i]!);
    if (text.includes("{") && !text.includes("}")) {
      const parts = [text];
      let at = i + 1;
      while (at < Math.min(lines.length, i + IMPORT_LINES) && !lines[at]!.includes("}")) parts.push(plainPath(lines[at++]!));
      // Braces that never close say nothing past their first line.
      if (lines[at]?.includes("}")) text = [...parts, plainPath(lines[at]!)].map((p) => p.trim()).join(" ");
    }
    for (const clause of importClauses(text.replace(/^\s*import\s+/, "").replace(/,\s*\}/, "}"))) {
      for (const imp of extractImportsWithSpec([`import ${clause}`], scalaSpec)) imports.push({ ...imp, line: i + 1 });
    }
  }
  return imports;
}

/**
 * What an import puts in bare scope (`ImportInfo.inScope`): `import util.Fmt._` every member of `util.Fmt`, `import util.Fmt.{format, map => mapped}`
 * and `import util.Fmt.format` the lowercase names they list (an uppercase one is a type, no function or value; a selector renamed to `_`
 * is hidden, a `_` among the selectors brings every member in). Core finds out whether the module is a type the project declares.
 */
function scalaImportScope(text: string): ImportInfo["inScope"] | undefined {
  const t = importPath(text);
  const braces = /^(.+?)\.\{(.*)\}$/.exec(t);
  if (braces) {
    const selectors = braces[2]!.split(",").map((s) => s.trim().split(SCALA_RENAME).map((p) => p.trim()));
    if (selectors.some(([from]) => from === "_" || from === "*" || from === "given")) return { module: braces[1]! };
    const names = selectors.filter(([from, to]) => to !== "_" && /^[a-z]\w*$/.test(from ?? "")).map(([from]) => from!);
    return names.length > 0 ? { module: braces[1]!, names } : undefined;
  }
  const wildcard = /^(.+)\.(?:_|\*)$/.exec(t);
  if (wildcard) return { module: wildcard[1]! };
  const single = /^(.+)\.([a-z]\w*)(?:\s+as\s+\w+)?$/.exec(t.replace(/\s*=>\s*\w+$/, ""));
  return single ? { module: single[1]!, names: [single[2]!] } : undefined;
}

const NOT_CALLED_AFTER = String.raw`(?<!\b(?:extends|with|new|class|object|trait|enum|case|def|val|var|given|type|derives|import|package|if|then|else|while|do|yield|match|try|catch|finally|for|return|throw|extension|using|implicit|lazy|override|private|protected|final|sealed|abstract)\s+)`;
/** Keywords that read like a call taking a block or an indented argument. */
const BLOCK_KEYWORDS = /^(?:if|then|else|while|do|yield|match|try|catch|finally|for|new|case|given|extension|end|return|throw|object|class|trait|enum|def|val|var|type)$/;

/**
 * A call whose argument is a block or an indented body rather than a
 * parenthesized list: `Auth { ctx => … }`, `def show = Open:` with the body
 * below, `Ok.page:`, `xs.foreach: x =>`. The baseline sees no `(` there.
 * Read only where an expression starts (after `=`, `(`, `,` or as a
 * statement), never on a declaration or a type.
 */
const BLOCK_ARGUMENT_CALL: CallPattern = {
  pattern: new RegExp(
    String.raw`(?:^\s*|[=(,]\s*)` +
      NOT_CALLED_AFTER +
      String.raw`((?:[A-Za-z_]\w*\.)?[A-Za-z_]\w*)\s*(?:\{|:\s*(?:(?:\([\w\s,:]*\)|\w+)\s*\??=>\s*)?$)`,
    "g",
  ),
  buildName: (m) => {
    const leafName = m[1]!.split(".").pop()!;
    return BLOCK_KEYWORDS.test(leafName) ? { name: "", leafName: "" } : { name: m[1]!, leafName };
  },
};

/**
 * Everything a declaration can inherit from: `extends A with B with C`.
 * Scala composes far more through `with` than through `extends`, so a spec
 * that reads only the `extends` token sees a fraction of the type graph. A type written through its package keeps it
 * (`com.example.league.Club`), without the `_root_` that starts an absolute path.
 */
function parseHeritage(line: string): { base: string | null; mixins: string[] } {
  const ext = line.match(/\bextends\s+(?:_root_\.)?((?:[a-z]\w*\.)*[A-Z]\w*(?:\.[A-Z]\w*)*)/);
  const mixins: string[] = [];
  for (const m of line.matchAll(/\bwith\s+(?:_root_\.)?((?:[a-z]\w*\.)*[A-Z]\w*(?:\.[A-Z]\w*)*)/g)) mixins.push(m[1]!);
  return { base: ext?.[1] ?? null, mixins };
}

/**
 * The full text of a declaration header: its first line plus any continuation
 * lines up to the `{` that opens the body (past the closing bracket of a parameter list of any length),
 * bounded so a bodyless declaration cannot run away.
 */
function declarationHeader(lines: string[], startIdx: number): string {
  const code = SCALA_CODE.codeLines(lines);
  const parts: string[] = [];
  let depth = 0;
  for (let i = startIdx; i < Math.min(startIdx + HEADER_LINES, lines.length); i++) {
    const line = lines[i] ?? "";
    parts.push(line);
    // A parameter list over several lines runs to its closing bracket, whatever its length.
    for (const ch of code[i] ?? "") depth += ch === "(" || ch === "[" ? 1 : ch === ")" || ch === "]" ? -1 : 0;
    if (depth > 0) continue;
    if (line.includes("{")) break;
    const next = (lines[i + 1] ?? "").trim();
    if (!/^(?:extends|with)\b/.test(next)) break;
  }
  return parts.join(" ");
}

/** How many lines a declaration header may span (a constructor's parameters, one per line, then `extends`). */
const HEADER_LINES = 60;

/** `id: Long`, `repo: OrderRepo = default` — Scala's `name: Type` parameter form. */
/**
 * `FunctionInfo.typeParameterNames` of a `def name[A <: Command, B](…)`: the names its type-parameter list declares (a
 * variance mark, a lower or context bound dropped); a parameter typed by a bounded one takes its upper bound
 * (`command: A` is a `Command`), so it is no class named `A`.
 */
function markScalaTypeParameters(lines: readonly string[], fn: FunctionInfo): void {
  const bounds = typeParameterBounds(lines[fn.line - 1] ?? "", new RegExp(String.raw`\bdef\s+${escapeRegex(fn.name)}\s*\[`));
  if (!bounds) return;
  fn.typeParameterNames = [...bounds.keys()];
  for (const p of fn.params) {
    const bound = boundedType(p.type, bounds);
    if (bound && bound !== p.type) p.type = bound;
  }
}

/** `ClassInfo.typeParameterNames` of a `class Table[A](…)` / `trait Store[A, B]`: what its members write as `A` is a placeholder, no project class. */
function markScalaClassTypeParameters(lines: readonly string[], cls: ClassInfo): void {
  const bounds = typeParameterBounds(lines[cls.line - 1] ?? "", new RegExp(String.raw`\b(?:class|trait)\s+${escapeRegex(cls.name)}\s*\[`));
  if (bounds) cls.typeParameterNames = [...bounds.keys()];
}

/** The type parameters a header's `[…]` list (opened where `opener` matches) declares, each with its upper bound; null when none. */
function typeParameterBounds(header: string, opener: RegExp): Map<string, string | null> | null {
  const at = header.search(opener);
  if (at < 0) return null;
  const open = header.indexOf("[", at);
  const entries: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < header.length; i++) {
    const ch = header[i];
    if (ch === "[" || ch === "(") depth++;
    else if ((ch === "]" || ch === ")") && --depth === 0) {
      entries.push(header.slice(start, i));
      break;
    } else if (ch === "," && depth === 1) {
      entries.push(header.slice(start, i));
      start = i + 1;
    }
  }
  const bounds = new Map<string, string | null>();
  for (const entry of entries) {
    const m = /^\s*[+-]?([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*(?:>:\s*[^<:]+?\s*)?(?:<:\s*([^:]+?))?\s*(?::.*)?$/.exec(entry);
    if (m) bounds.set(m[1]!, m[2]?.trim() || null);
  }
  if (bounds.size === 0) return null;
  dropLetterBounds(bounds);
  return bounds;
}

function parseScalaParam(paramText: string): ParamInfo | null {
  const text = paramText.trim().replace(/^(?:implicit|using|given)\s+/, "").replace(/^(?:val|var)\s+/, "");
  if (!text) return null;
  const head = text.match(/^([a-zA-Z_]\w*)\s*:\s*(.+)$/s);
  if (!head) return /^[a-zA-Z_]\w*$/.test(text) ? { name: text, type: null, defaultValue: null } : null;
  // The default starts at the first `=` outside brackets that is no part of `=>` (`f: Int => Int`, `g: => Int`).
  const rest = head[2]!;
  let at = -1;
  for (let i = 0, depth = 0; i < rest.length && at < 0; i++) {
    const ch = rest[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === "=" && depth === 0 && rest[i + 1] !== ">" && rest[i - 1] !== "<" && rest[i - 1] !== ">" && rest[i - 1] !== "!") at = i;
  }
  const type = (at < 0 ? rest : rest.slice(0, at)).trim();
  const defaultValue = at < 0 ? null : rest.slice(at + 1).trim() || null;
  if (!type) return null;
  // `xs: Int*` takes any number of arguments.
  return { name: head[1]!, type, defaultValue, ...(type.endsWith("*") ? { variadic: true } : {}) };
}

/**
 * A `def` with no parameter list (`def tempDir = Ctx.tempDir(base)`) has no parameters: the default reading would take
 * the first parenthesis of the line, the call its body makes, for its list. Undefined (the default reading) where a list
 * follows the name and its type parameters, or the declaration goes on below.
 */
function extractScalaParams(lines: string[], i: number, name: string): ParamInfo[] | undefined {
  const line = lines[i] ?? "";
  const head = `def ${name}`;
  let at = line.indexOf(head);
  while (at >= 0 && /\w/.test(line[at + head.length] ?? "")) at = line.indexOf(head, at + 1);
  if (at < 0) return undefined;
  let rest = line.slice(at + head.length).trimStart();
  if (rest.startsWith("[")) {
    const end = closeOf(rest, 0);
    if (end < 0) return undefined;
    rest = rest.slice(end).trimStart();
  }
  return rest === "" || rest.startsWith("(") ? undefined : [];
}

/**
 * The declared result type of a `def`: everything between the `)` (or the
 * name, for a parameterless def) and the `=` that opens the body. Feeds
 * `typeReferences`, which is how a Scala service reaches its model types. A
 * function type is read whole (`Match => Unit`, never the `Match` it takes).
 */
function parseScalaReturnType(line: string): string | null {
  const m = line.match(/\)\s*:\s*((?:[^={]|=>)+?)\s*(?:=(?!>)|\{|$)/) ?? line.match(/\bdef\s+\w+\s*:\s*((?:[^={]|=>)+?)\s*(?:=(?!>)|\{|$)/);
  const type = m?.[1]?.trim();
  return type && type !== "" ? type : null;
}

/** How many lines a `def`'s wrapped parameter lists are read over. */
const WRAPPED_SIGNATURE_LINES = 30;

/**
 * The declared result of a `def` whose parameter lists wrap over lines (`def update(⏎  id: Ident⏎): ConnectionIO[Int] =`):
 * read past the last list's `)`, which the declaration line alone does not reach. Only where that line opens a list it
 * does not close; null where no result is written, or where a block comment sits in the lists or the result (its
 * brackets and words are no code, and the window blanks only strings and line comments).
 */
function wrappedScalaReturnType(lines: string[], fn: FunctionInfo): string | null {
  const first = codeOf(lines[fn.line - 1] ?? "");
  if ((first.match(/\(/g)?.length ?? 0) <= (first.match(/\)/g)?.length ?? 0)) return null;
  const { code } = window(lines, fn.line - 1, WRAPPED_SIGNATURE_LINES);
  const head = new RegExp(String.raw`\bdef\s+${escapeRegex(fn.name)}\b`).exec(code);
  if (!head) return null;
  let at = head.index + head[0].length;
  for (;;) {
    const open = at + (/^\s*/.exec(code.slice(at, at + 200))?.[0].length ?? 0);
    if (code[open] !== "(" && code[open] !== "[") break;
    const end = closeOf(code, open);
    if (end < 0) return null;
    at = end;
  }
  if (code.slice(head.index, at).includes("/*")) return null;
  const colon = /^[ \t]*:/.exec(code.slice(at, at + 200));
  const type = colon ? resultTypeFrom(code, at + colon[0].length) : null;
  return type && !type.includes("/*") && !type.includes("*/") ? type : null;
}

/** The longest result type read (characters). */
const MAX_RESULT_TYPE = 400;

/**
 * The type written from `start` to the `=` or `{` that opens the body, or the line's end, outside brackets: a function
 * type's `=>` and a type wrapped inside its brackets (`Resource[⏎  F,⏎  Club⏎]`) are part of it. Whitespace runs read
 * as one space.
 */
function resultTypeFrom(code: string, start: number): string | null {
  let depth = 0;
  let i = start;
  const end = Math.min(code.length, start + MAX_RESULT_TYPE);
  for (; i < end; i++) {
    const ch = code[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") {
      if (depth === 0) return null;
      depth--;
    } else if (depth === 0 && (ch === "{" || ch === "\n" || (ch === "=" && code[i + 1] !== ">"))) break;
  }
  if (depth > 0 || (i === end && end < code.length)) return null;
  const type = code.slice(start, i).replace(/\s+/g, " ").replace(/([[(]) /g, "$1").replace(/ ([\])])/g, "$1").trim();
  return type || null;
}

/** `wrappedScalaReturnType` onto each function the declaration line left without a result. */
function readWrappedReturnTypes(lines: string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    if (fn.returnType) continue;
    const type = wrappedScalaReturnType(lines, fn);
    if (type) fn.returnType = type;
  }
}

/** The index past the blanks and block comments at `at`. */
function pastBlanks(code: string, at: number): number {
  for (;;) {
    while (/\s/.test(code[at] ?? "")) at++;
    if (!code.startsWith("/*", at)) return at;
    const end = code.indexOf("*/", at + 2);
    if (end < 0) return code.length;
    at = end + 2;
  }
}

/**
 * `FunctionInfo.paramLists` of each `def` among `fns` whose name another one shares: the lists it declares, when it
 * declares several. An `implicit` / `using` list is none: a call leaves it to the compiler, or writes it out
 * (`FunctionInfo.contextList`). Read as far as `WRAPPED_SIGNATURE_LINES` go.
 */
function countParameterLists(lines: string[], fns: readonly FunctionInfo[]): void {
  const named = new Map<string, number>();
  for (const fn of fns) named.set(fn.name, (named.get(fn.name) ?? 0) + 1);
  /** `${line}:${name}` → the `def`s of the name read on that line so far: two overloads may share one. */
  const read = new Map<string, number>();
  for (const fn of fns) {
    if (named.get(fn.name)! < 2 || !(lines[fn.line - 1] ?? "").includes("(")) continue;
    const { code } = window(lines, fn.line - 1, WRAPPED_SIGNATURE_LINES);
    const nth = read.get(`${fn.line}:${fn.name}`) ?? 0;
    read.set(`${fn.line}:${fn.name}`, nth + 1);
    const heads = new RegExp(String.raw`\bdef\s+${escapeRegex(fn.name)}\b`, "g");
    let head = heads.exec(code);
    for (let n = 0; head && n < nth; n++) head = heads.exec(code);
    if (!head) continue;
    let count = 0;
    let context = false;
    for (let at = head.index + head[0].length; ; ) {
      at = pastBlanks(code, at);
      if (code[at] !== "(" && code[at] !== "[") break;
      if (code[at] === "(") {
        const first = pastBlanks(code, at + 1);
        if (/^(?:implicit|using)\b/.test(code.slice(first, first + 9))) context = true;
        else count++;
      }
      at = closeOf(code, at);
      if (at < 0) break;
    }
    if (count > 1) fn.paramLists = count;
    if (context && count > 0) fn.contextList = true;
  }
}

/**
 * The primary constructor's parameter lists (every one but an `implicit` /
 * `using` list, which carries context). For a `case class` the parameters
 * ARE the field list, and the shape Play JSON / circe serialize; a plain
 * class's parameters are members only when marked `val`/`var`. `Option[T]`
 * and a default value both make a field optional; anything else must be
 * supplied.
 *
 * A plain class's other parameters are still what a method body reads —
 * `class OrderService @Inject()(repo: OrderRepo)` is how a Scala dependency
 * is injected — so when there are any, the primary constructor itself is
 * returned too, as a method named after the class carrying every parameter
 * (keyed by its `@Named`). The field list, and the request schemas built from
 * it, stay as the language defines them.
 */
function primaryConstructor(
  lines: string[],
  startIdx: number,
  name: string,
  isCase: boolean,
): { properties: PropertyInfo[]; ctor: FunctionInfo | null } {
  const properties: PropertyInfo[] = [];
  const params: ParamInfo[] = [];
  let hidden = false;
  for (const list of constructorParamLists(lines, startIdx, name)) {
    for (const piece of splitBracketedArgs(list)) {
      let param = piece.trim();
      if (!param) continue;
      const decorators: string[] = [];
      let ann: RegExpMatchArray | null;
      while ((ann = param.match(/^@([\w.]+(?:\([^)]*\))?)\s*/))) {
        decorators.push(ann[1]!.replace(/\s+/g, " "));
        param = param.slice(ann[0].length);
      }
      const mods = param.match(/^((?:(?:private|protected)(?:\s*\[[^\]]*\])?\s+|(?:override|implicit|final|lazy)\s+)*)(?:(val|var)\s+)?/);
      const modifiers = mods?.[1] ?? "";
      const binding = mods?.[2];
      param = param.slice(mods?.[0].length ?? 0);
      const m = param.match(/^([a-zA-Z_]\w*)\s*:\s*([^=]+?)\s*(?:=\s*(.+))?$/);
      if (!m) continue;
      const type = m[2]!.trim();
      const qualifier = namedQualifier(decorators);
      const p: ParamInfo = { name: m[1]!, type, defaultValue: m[3]?.trim() ?? null };
      if (qualifier) p.qualifier = qualifier;
      params.push(p);
      if (!isCase && !binding) {
        hidden = true;
        continue;
      }
      const prop: PropertyInfo = {
        name: m[1]!,
        type,
        visibility: /\bprivate\b/.test(modifiers) ? "private" : /\bprotected\b/.test(modifiers) ? "protected" : "public",
        isStatic: false,
        isReadonly: binding !== "var",
      };
      if (decorators.length > 0) prop.decorators = decorators;
      if (qualifier) prop.qualifier = qualifier;
      if (m[3] === undefined && !/^Option\[/.test(type)) prop.isRequired = true;
      properties.push(prop);
    }
  }
  const ctor: FunctionInfo | null = hidden
    ? { name, params, returnType: null, isAsync: false, isExported: true, decorators: [], calls: [], line: startIdx + 1, endLine: startIdx + 1 }
    : null;
  return { properties, ctor };
}

/**
 * Does the declaration at `startIdx` open a `{` body? Read past wrapped
 * parameter lists and heritage clauses; a header ending in `:` (Scala 3) or
 * on a line nothing continues has no braces.
 */
function opensBrace(lines: string[], startIdx: number): boolean {
  let depth = 0;
  for (let i = startIdx; i < Math.min(lines.length, startIdx + 15); i++) {
    const code = codeOf(lines[i]!);
    for (const c of code) {
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth--;
      else if (c === "{" && depth === 0) return true;
    }
    if (depth > 0) continue;
    const trimmed = code.trim();
    if (trimmed.endsWith(":")) return false;
    const next = (lines[i + 1] ?? "").trim();
    if (!/^(?:extends|with|\(|\{|derives)\b|^[({]/.test(next)) return false;
  }
  return false;
}

/**
 * The locals one route case binds (`RouteInfo.localTypes`): those the body's reading types, and a row with no type for every
 * other name it binds with `<-`, `val`, `var` or as a lambda parameter, so a name the case binds but nothing reads is no name of the handler's flat list.
 */
function routeLocals(body: string[]): NonNullable<RouteInfo["localTypes"]> {
  const typed = extractScalaLocalTypes(body, { name: "route" });
  const named = new Set(typed.map((l) => l.name));
  const out = [...typed];
  const shadow = (name: string | undefined): void => {
    if (name && /^[a-z]\w*$/.test(name) && !named.has(name)) {
      named.add(name);
      out.push({ name, type: "" });
    }
  };
  for (const line of body) {
    const m = GENERATOR_HEAD.exec(line) ?? /\b(?:val|var)\s+([a-z]\w*)\b/.exec(line);
    shadow(m?.[1]);
    // A lambda's parameters (`res => …`, `(a, b) => …`) and a pattern's binding (`case res =>`) are the case's names too.
    for (const l of line.matchAll(/(?<![\w.])([a-z]\w*)\s*=>|\(([^()]*)\)\s*=>/g)) {
      if (l[1]) shadow(l[1]);
      else for (const part of l[2]!.split(",")) shadow(/^\s*([a-z]\w*)\s*(?::|$)/.exec(part)?.[1]);
    }
  }
  return out;
}

/** Marks each `object` written beside a class, trait or enum of its name under the same owner (`ClassInfo.companionObject`). */
function markCompanionObjects(lines: readonly string[], classes: readonly ClassInfo[]): void {
  const isObject = (cls: ClassInfo): boolean => /(?:^|\s)object\s/.test((lines[cls.line - 1] ?? "").split(cls.name, 1)[0]!);
  // The innermost type around a declaration, by its line; 0 at the top level.
  const ownerLine = (cls: ClassInfo): number =>
    classes.reduce((at, c) => (c !== cls && c.line < cls.line && c.endLine >= cls.endLine && c.line > at ? c.line : at), 0);
  const beside = (cls: ClassInfo): boolean => classes.some((c) => c !== cls && c.name === cls.name && !isObject(c) && ownerLine(c) === ownerLine(cls));
  for (const cls of classes) if (isObject(cls) && beside(cls)) cls.companionObject = true;
}

/** A local value under a capitalised name, which hides a class of that name (`val Match = List(1, 2)`; in a pattern such a name binds nothing). */
const CAPITAL_LOCAL = /^\s*(?:(?:implicit|lazy|final)\s+)*va[lr]\s+([A-Z]\w*)\s*[:=]/;

/** States each function's capitalised locals (`FunctionInfo.untypedLocals`). */
function stateCapitalLocals(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  const at = lines.flatMap((line, i) => { const m = CAPITAL_LOCAL.exec(line); return m ? [{ line: i + 1, name: m[1]! }] : []; });
  if (at.length === 0) return;
  for (const fn of fns) {
    const names = new Set(at.filter((l) => l.line > fn.line && l.line <= fn.endLine).map((l) => l.name));
    if (names.size > 0) fn.untypedLocals = [...new Set([...(fn.untypedLocals ?? []), ...names])];
  }
}

/** Where a line of code declares the type `name` (its keyword's column), or -1. */
function declarationAt(code: string, name: string): number {
  return code.search(new RegExp(String.raw`(?<![\w$])(?:class|trait|object)\s+${escapeRegex(name)}(?!\w)`));
}

/**
 * The owner of each class whose own line opens it (`object HomeTable { case class Entry(…) }`): `ClassInfo.owner` where the file
 * declares the name twice, else only the path a type names it by (`nestedPath`). One class is read per line, so no line range
 * shows it. Every other owner is one core reads from the lines.
 */
function stateHeaderLineOwners(code: readonly string[], classes: readonly ClassInfo[]): void {
  const count = new Map<string, number>();
  for (const cls of classes) count.set(cls.name, (count.get(cls.name) ?? 0) + 1);
  for (const cls of classes) {
    const line = code[cls.line - 1]!;
    const before = line.slice(0, declarationAt(line, cls.name));
    const open: (string | null)[] = [];
    let from = 0;
    for (let i = 0; i < before.length; i++) {
      if (before[i] === "}") open.pop();
      else if (before[i] === "{") {
        const head = before.slice(from, i);
        // The block of a `def f = {` or a `case x => {` is no type's.
        open.push(/=>?\s*$/.test(head) ? null : /(?<![\w$])(?:class|trait|object)\s+(\w+)[^;]*$/.exec(head)?.[1] ?? null);
      } else continue;
      from = i + 1;
    }
    const owners = open.filter((name) => name !== null);
    if (owners.length === 0) continue;
    if (count.get(cls.name)! > 1) cls.owner = owners.join(".");
    else cls.nestedPath = [...owners, cls.name].join(".");
  }
}

/** A type member that stands for one named type (`type Player = league.Player`, `type Clubs = Repo[Club]`), alone on its line. */
const TYPE_MEMBER = /^\s*(?:(?:override|final|private|protected)(?:\[\w+\])?\s+)*type\s+([A-Z]\w*)\s*=\s*([A-Za-z_][\w.]*(?:\[.*\])?)\s*$/;

/** States the types each object, trait or class names for others (`ClassInfo.typeMembers`); one a function's body declares is the function's. */
function stateTypeMembers(code: readonly string[], classes: readonly ClassInfo[], fns: readonly FunctionInfo[]): void {
  for (let i = 0; i < code.length; i++) {
    const m = code[i]!.includes("type") ? TYPE_MEMBER.exec(code[i]!) : null;
    if (!m) continue;
    const line = i + 1;
    const holds = (b: { line: number; endLine: number }): boolean => b.line < line && line <= b.endLine;
    const owner = classes.filter(holds).reduce<ClassInfo | undefined>((near, c) => (!near || c.line > near.line ? c : near), undefined);
    if (!owner || fns.some((f) => f.line > owner.line && holds(f)) || owner.methods.some((f) => f.line > owner.line && holds(f))) continue;
    (owner.typeMembers ??= {})[m[1]!] = m[2]!;
  }
}

/** Inline annotations and member modifiers before `val` / `var`. */
const MEMBER_PREFIX = String.raw`^\s*((?:@[\w.]+(?:\([^)]*\))?\s+)*)((?:(?:private|protected)(?:\s*\[[^\]]*\])?\s+|(?:override|final|lazy|implicit)\s+)*)`;
/** An unannotated `val` / `var` with an initializer: `private val repo = new PgRepo(db)`. */
const INITIALIZED_MEMBER = new RegExp(MEMBER_PREFIX + String.raw`(val|var)\s+([a-zA-Z_]\w*)\s*=\s*(.+)$`);

/** Members typed by their initializer rather than an annotation (see the second property pattern). */
const INFERRED_MEMBERS = new WeakSet<PropertyInfo>();

function memberOf(m: RegExpMatchArray, type: string | null): PropertyInfo {
  const mods = m[2]!;
  const decorators = [...m[1]!.matchAll(/@([\w.]+(?:\([^)]*\))?)/g)].map((d) => d[1]!.replace(/\s+/g, " "));
  const prop: PropertyInfo = {
    name: m[4]!,
    type,
    visibility: /\bprivate\b/.test(mods) ? "private" : /\bprotected\b/.test(mods) ? "protected" : "public",
    isStatic: false,
    isReadonly: m[3] === "val",
  };
  if (decorators.length > 0) prop.decorators = decorators;
  return prop;
}

/** A member built by a library factory (`NonEmptyList.of[…](…)`), typed as the factory's type. */
function factoryMemberOf(m: RegExpMatchArray, type: string): PropertyInfo {
  const prop = memberOf(m, type);
  prop.markers = ["factory"];
  return prop;
}

/** A `val name =` whose initializer starts below, its head perhaps alone on the line (`val all = NonEmptyList⏎    .of[Column[_]](…)`). */
const WRAPPED_INITIALIZER = new RegExp(MEMBER_PREFIX + String.raw`(val|var)\s+([a-zA-Z_]\w*)\s*=\s*([A-Z]\w*)?\s*$`);

/**
 * The fields of `cls` whose library-factory initializer starts below the `val name =` line (the line patterns read only
 * a head on the line itself): typed as `scalaFactoryType` reads the joined lines, when the call closes and nothing
 * follows it. `wrapped` holds the file's `WRAPPED_INITIALIZER` matches by line, in line order.
 */
function wrappedFactoryProperties(lines: readonly string[], cls: ClassInfo, wrapped: ReadonlyArray<readonly [number, RegExpExecArray]>, nested: readonly ClassInfo[]): void {
  const stop = Math.min(cls.endLine, lines.length);
  for (const [i, m] of wrapped) {
    if (i < cls.line || i >= stop || cls.properties.some((p) => p.name === m[4])) continue;
    // A field of a class nested in this one (`object Club { case class Sheet(…) { val all = NonEmptyList⏎ .of(…) } }`) is that class's.
    if (nested.some((c) => c.line <= i && i < c.endLine)) continue;
    const { raw, code } = window(lines as string[], i + 1, 40);
    const type = scalaFactoryType(`${m[5] ?? ""} ${raw}`.replace(/\s+/g, " ").trim());
    const open = type ? code.indexOf("(", code.search(/\bof\b/)) : -1;
    const end = open < 0 ? -1 : closeOf(code, open);
    if (!type || end < 0 || continuesPastClose(lines, i + 1, code, end)) continue;
    cls.properties.push(factoryMemberOf(m, type));
  }
}

/** The 0-based index of a declaration header's last line: past its parameter lists to the line that opens the body (`{`) or nothing continues. */
function headerLastLine(lines: readonly string[], startIdx: number): number {
  const code = SCALA_CODE.codeLines(lines as string[]);
  let depth = 0;
  const last = Math.min(startIdx + HEADER_LINES, lines.length) - 1;
  for (let i = startIdx; i <= last; i++) {
    for (const ch of code[i] ?? "") {
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (ch === "{" && depth <= 0) return i;
    }
    if (depth > 0) continue;
    if (!/^(?:extends|with|derives|\(|\{)/.test((lines[i + 1] ?? "").trim())) return i;
  }
  return last;
}

/**
 * Drops from `outer` the members the generic reading took off the header of a class nested in it: the lines of
 * `class Bay(⏎ val engine: Engine,⏎ val slot: Int⏎ ) {` sit at the outer body's top level, so `engine` and `slot`
 * were read as fields of the outer class (typed `Engine,`), which declares neither. One member is dropped per member
 * such a line reads, by name and type, so a namesake the outer class declares itself stays.
 */
function dropNestedHeaderMembers(lines: string[], outer: ClassInfo, nested: readonly ClassInfo[]): void {
  if (nested.length === 0 || outer.properties.length === 0) return;
  const header = new Set<number>();
  for (const c of nested) for (let i = c.line - 1, end = headerLastLine(lines, c.line - 1); i <= end; i++) header.add(i);
  // The outer body as the generic reading walks it: from the line opening its `{`, members read at brace depth 0
  // (braces counted on the code, a `"{"` in a string or comment opens nothing).
  const code = SCALA_CODE.codeLines(lines);
  let open = outer.line - 1;
  while (open < outer.endLine - 1 && !(code[open] ?? "").includes("{")) open++;
  if (!(code[open] ?? "").includes("{")) open = outer.line - 1;
  let depth = 0;
  for (let i = open + 1; i < Math.min(outer.endLine, lines.length); i++) {
    const line = lines[i]!;
    if (depth === 0 && header.has(i)) {
      for (const pp of scalaSpec.propertyPatterns ?? []) {
        const m = line.match(pp.pattern);
        const read = m ? pp.build(m, line) : null;
        if (!read) continue;
        const at = outer.properties.findIndex((p) => p.name === read.name && p.type === read.type);
        if (at >= 0) outer.properties.splice(at, 1);
      }
    }
    for (const ch of code[i] ?? "") {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
  }
}

export const scalaSpec: RegexLangSpec = {
  language: "scala",
  keywordsCaseSensitive: true,
  bareCallsAreSelf: true,
  extensions: [".scala", ".sc"],
  indentBased: false,
  lineCommentPrefixes: ["//"],

  functionPatterns: [
    {
      pattern: /\bdef\s+([a-zA-Z_]\w*)\s*[\[(:=]/,
      isExported: (line) => !line.trimStart().startsWith("private"),
      // `private def` (also `override private def`, `private[this]`): reachable from its own class and companion only; `private[pkg]` is visible to the package.
      visibility: (line) => /\bprivate(?!\s*\[(?!this\b))/.test(line.slice(0, line.search(/\bdef\b/) >>> 0)) ? "private" : undefined,
      // Not one in a comment or a `"""` template.
      accept: SCALA_CODE.startsInCode,
    },
  ],
  blockEnds: SCALA_CODE.blockEnds,
  callSourceLines: SCALA_CODE.callSourceLines,

  classSourceLines: (lines) => SCALA_CODE.codeLines(lines as string[]),
  classPatterns: [
    {
      pattern: /(?:^|\s)(?:case\s+)?class\s+([A-Z]\w*)/,
      getExtends: (line) => parseHeritage(line).base,
    },
    {
      // A trait is what a dependency is declared as and a class mixes in —
      // the linker's interface (nominal: a class names it to implement it).
      pattern: /(?:^|\s)(?:sealed\s+)?trait\s+([A-Z]\w*)/,
      getExtends: (line) => parseHeritage(line).base,
      kind: "interface",
    },
    {
      pattern: /(?:^|\s)(?:case\s+)?object\s+([A-Z]\w*)/,
      getExtends: (line) => parseHeritage(line).base,
    },
  ],

  /**
   * `val`/`var` members. The type annotation is REQUIRED: the class-body slice
   * also contains every method body, and a local `val x = compute()` is
   * indistinguishable from a field by shape alone. Annotated bindings are
   * overwhelmingly fields, so demanding one trades a few untyped fields for
   * not reporting locals as class state.
   */
  propertyPatterns: [
    {
      // Inline annotations stay with the member: `@Inject var repo: Repo = _`,
      // `@Inject @Named("x") var gw: PayGw = _`.
      pattern: new RegExp(MEMBER_PREFIX + String.raw`(val|var)\s+([a-zA-Z_]\w*)\s*:\s*([^=]+?)\s*(?:=|$)`),
      build: (m) => memberOf(m, m[5]!.trim()),
    },
    {
      // Unannotated, but typed by what the initializer constructs or looks up:
      // `private val repo = new PgRepo(db)`, `lazy val repo = wire[PgRepo]`,
      // `val repo = injector.instanceOf[Repo]`.
      pattern: INITIALIZED_MEMBER,
      build: (m) => {
        const init = scalaInitializerType(m[5]!.trim());
        if (!init) return null;
        const prop = memberOf(m, init.type);
        if (init.qualifier) prop.qualifier = init.qualifier;
        INFERRED_MEMBERS.add(prop);
        return prop;
      },
    },
    {
      // Unannotated, built by a companion's `apply` (`val id = Stat[String]("id")`): the field is a `Stat`. Read only
      // where the initializer is that one call, and kept by core as a type of the project's own or not at all.
      pattern: INITIALIZED_MEMBER,
      build: (m) => {
        const type = scalaAppliedType(m[5]!.trim());
        if (!type) return null;
        const prop = memberOf(m, type);
        INFERRED_MEMBERS.add(prop);
        return prop;
      },
    },
    {
      // Unannotated, built by a library factory (`val all = NonEmptyList.of[Column[_]](a, b)`): the field is the factory's
      // type. The call may wrap over lines; one with a chain below is dropped with the other inferred members.
      pattern: INITIALIZED_MEMBER,
      build: (m) => {
        const type = scalaFactoryType(m[5]!.trim());
        if (!type) return null;
        const prop = factoryMemberOf(m, type);
        INFERRED_MEMBERS.add(prop);
        return prop;
      },
    },
  ],

  parseParam: parseScalaParam,
  extractParams: extractScalaParams,
  parseReturnType: parseScalaReturnType,

  /** `@JsonProperty("x")` / `@Singleton` on the line above a declaration. */
  attributeLine: { pattern: /^\s*@([\w.]+(?:\([^)]*\))?)\s*$/ },

  extractRequestAccess: extractScalaRequestAccess,

  /** A parameterless `def` is read like a field: mark it, and record the reads that may run one. */
  extractValueFlow: (lines, analysis) => addScalaGetterReads(lines, analysis),

  /**
   * Play's `conf/routes` declares a controller's routes (its methods carry no annotation); a
   * JAX-RS resource declares its own with `@Path` / `@GET`; http4s writes them as `case GET -> Root / "x"` (http4s.ts). Any other file yields nothing.
   */
  extractRoutes: (lines, _classes, filePath, _fns, facts) => {
    if (filePath && isPlayRoutesFile(filePath)) return extractPlayRoutes(lines);
    const jaxrs = JAXRS_SCALA_GATE_RE.test(lines.join("\n")) ? extractScalaJaxrsRoutes(lines) : [];
    const callLines = SCALA_CODE.callSourceLines(lines) as string[];
    const http4s = extractHttp4sRoutes(lines, facts, (start, end, inline) =>
      extractCallsFromBody(callLines, start, end, scalaSpec.lineCommentPrefixes, scalaSpec.callPatterns, inline, scalaSpec.bareCallsAreSelf, scalaSpec.keywordsCaseSensitive),
      routeLocals,
    );
    return [...jaxrs, ...http4s];
  },

  /**
   * Wrap the generic extractor to read heritage from the whole declaration
   * header rather than its first line, and to attach `with` mixins as
   * `implements`. A long parameter list routinely pushes `extends … with …`
   * onto the next line, where the per-line `getExtends` cannot see it; a Scala
   * trait is closer to an interface than to a base class, so the mixin list
   * maps onto the same field Ruby's `include` uses.
   */
  extractClasses: (lines: string[], fns: FunctionInfo[]): ClassInfo[] => {
    const code = SCALA_CODE.codeLines(lines);
    const classes = extractClassesWithSpec(lines, scalaSpec);
    stateHeaderLineOwners(code, classes);
    stateTypeMembers(code, classes, fns);
    const wrapped = lines.flatMap((line, i) => {
      const m = WRAPPED_INITIALIZER.exec(line);
      return m ? [[i, m] as const] : [];
    });
    for (const cls of classes) {
      const header = lines[cls.line - 1] ?? "";
      const nested = classes.filter((c) => c !== cls && c.line > cls.line && c.endLine <= cls.endLine);
      dropNestedHeaderMembers(lines, cls, nested);
      const { base, mixins } = parseHeritage(declarationHeader(lines, cls.line - 1));
      if (base) cls.extends = base;
      for (const mixin of mixins) {
        if (!cls.implements.includes(mixin)) cls.implements.push(mixin);
      }
      // Without braces (Scala 3 indentation syntax) the body slice cannot
      // tell a method's `val x = new Foo` from a field's: only annotated
      // members are kept there, as before.
      if (!opensBrace(lines, cls.line - 1)) cls.properties = cls.properties.filter((p) => !INFERRED_MEMBERS.has(p));
      // …and one whose initializer wraps onto a chain below states no type.
      cls.properties = cls.properties.filter((p) => {
        if (!INFERRED_MEMBERS.has(p)) return true;
        const re = new RegExp(String.raw`\b(?:val|var)\s+${p.name}\s*=`);
        for (let i = cls.line; i < Math.min(cls.endLine, lines.length); i++) {
          if (re.test(lines[i]!)) return !statementContinues(lines, i);
        }
        return true;
      });
      wrappedFactoryProperties(lines, cls, wrapped, nested);
      for (const p of cls.properties) {
        const q = p.qualifier ?? namedQualifier(p.decorators);
        if (q) p.qualifier = q;
      }
      if (/\bclass\b/.test(header)) {
        const primary = primaryConstructor(lines, cls.line - 1, cls.name, /\bcase\s+class\b/.test(header));
        if (primary.properties.length > 0) cls.properties = [...primary.properties, ...cls.properties];
        if (primary.ctor) cls.methods.unshift(primary.ctor);
      }
    }
    return classes;
  },

  // Writes and throws: a method's with the members its type declares, a free function's without.
  postProcessClasses: (lines, classes) => {
    const methods = classes.flatMap((c) => c.methods);
    dropLibraryLocals(lines, methods);
    countParameterLists(lines, methods);
    markCompanionObjects(lines, classes);
    stateScalaAssignedMembers(lines, classes);
    stateCapitalLocals(lines, classes.flatMap((c) => c.methods));
    for (const cls of classes) {
      readWrappedReturnTypes(lines, cls.methods);
      markScalaClassTypeParameters(lines, cls);
      const members = scalaDeclaredMembers(lines, cls, classes);
      for (const m of cls.methods) {
        applyEffects(m, scalaMemberEffects(lines, m, members, cls.name));
        markScalaTypeParameters(lines, m);
      }
    }
    return classes;
  },
  postProcessFunctions: (lines, fns) => {
    dropLibraryLocals(lines, fns);
    readWrappedReturnTypes(lines, fns);
    countParameterLists(lines, fns);
    stateCapitalLocals(lines, fns);
    for (const fn of fns) {
      applyEffects(fn, scalaMemberEffects(lines, fn, null, null));
      markScalaTypeParameters(lines, fn);
    }
    return fns;
  },

  callPatterns: [...scalaDiCallPatterns, BLOCK_ARGUMENT_CALL],
  extractLocalTypes: extractScalaLocalTypes,
  extractDiBindings: (lines) => extractScalaDiBindings(lines),

  // `package league` then `package clubs` is `league.clubs`; a `package object` is a declaration.
  extractPackageName: (lines) => {
    const parts: string[] = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*")) continue;
      const m = plainPath(t).match(/^package\s+(?!object\b)([\w.]+)\s*[:{;]?\s*$/);
      if (!m) break;
      parts.push(m[1]!);
    }
    return parts.length > 0 ? parts.join(".") : null;
  },
  extractImports: extractScalaImports,
  importPatterns: [
    {
      pattern: /^\s*import\s+(.+)/,
      // A wildcard (`._`, Scala 3's `.*`) is no part of the path.
      getSource: (m) => importPath(m[1]).replace(/\.\{.*/, "").replace(/\.[_*]$/, "").replace(/\s+as\s+\w+\s*$/, ""),
      getSpecifiers: (m) => {
        const braces = m[1].match(/\{([^}]+)\}/);
        // A `_`, `*` or `given` among the selectors is no name: `isGlob` states it.
        if (braces) return braces[1].split(",").map((s) => s.trim()).filter((s) => !/^(?:_|\*|given)$/.test(s)).map((s) => s.split(SCALA_RENAME).pop()!.trim());
        const renamed = SCALA_RENAMED_IMPORT.exec(m[1]);
        if (renamed) return [renamed[2]!];
        const parts = importPath(m[1]).replace(/[_*]$/, "").split(".");
        return [parts[parts.length - 1]].filter((s) => s && s !== "_");
      },
      getInScope: (m) => scalaImportScope(m[1]),
      isGlob: (m) => {
        const scope = scalaImportScope(m[1]);
        return !!scope && !scope.names;
      },
      // `import league.model.{Club => Team}` (Scala 3: `{Club as Team}`, `import league.model.Club as Team`):
      // the file calls the module's `Club` `Team`. A rename to `_` hides the name.
      getAliases: (m) => {
        const aliases: Record<string, string> = {};
        const braces = m[1].match(/\{([^}]+)\}/);
        const renames = braces
          ? braces[1].split(",").map((s) => s.trim().split(SCALA_RENAME).map((p) => p.trim()))
          : [SCALA_RENAMED_IMPORT.exec(m[1])?.slice(1, 3) ?? []];
        for (const [from, to] of renames) if (from && to && to !== "_" && to !== from) aliases[to] = from;
        return aliases;
      },
    },
  ],
};
