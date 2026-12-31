import { addRustElementTypes, type RustTypeEnv } from "./element-types.js";
import { addWrappedStates, usedPaths } from "./state-wrappers.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { stripAngleGroups } from "../shared/path-utils.js";
import { blankStringAwareComments } from "../shared/text-scan.js";
import { itemsInMacros, restrictedScope } from "./module-privacy.js";
import { RUST_CODE, rustBodyLines, splitRustList } from "./lexicon.js";
import { rustMemberEffects, rustStaticMuts } from "./member-effects.js";
import { PARAM_LINES } from "./params.js";
import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import { classHolders } from "../../../core/class-nesting.js";
import { blockEndLine, extractClassesWithSpec, headerLineMethods, type RegexLangSpec } from "../shared/regex-base.js";

/**
 * Rust types as the linker needs them. Methods live in `impl` blocks apart
 * from the struct, so the generic class pass saw structs without methods and
 * every method as a free function (`run`, `load` — colliding across types).
 * Here:
 *
 * - each method of `impl X { … }` / `impl Trait for X { … }` belongs to `X`:
 *   the struct's (or enum's) own ClassInfo when this file declares it, else a
 *   stub ClassInfo carrying this file's methods; `impl Trait for X` adds
 *   `Trait` to X's `implements`. A blanket impl (`impl<T: Bound> Trait for T`)
 *   names no type and attaches nothing.
 * - traits are interfaces (nominal: implemented by `impl Trait for X` only),
 *   their signatures and default methods are their methods.
 * - a generic parameter bounded by ONE trait (`struct Svc<R: UserRepo>`,
 *   `where R: UserRepo`, `fn h<R: UserRepo>(r: &R)`, `impl<R: UserRepo>`)
 *   stands for that trait in field, parameter and local types — a call on it
 *   can only reach the trait's methods. `Self` in a method stands for the
 *   impl's type.
 * - a one-line struct body (`struct S { repo: PgRepo }`) has its fields read.
 * - a stub is an `extension` of the type declared elsewhere, and a derived trait (`#[derive(Serialize, TypedPath)]`)
 *   is implemented: the derive writes the `impl`.
 */
export function extractRustClasses(lines: string[], fns: FunctionInfo[], spec: RegexLangSpec): ClassInfo[] {
  const classes = extractClassesWithSpec(lines, spec);
  const inMacro = itemsInMacros(lines, (at) => blockEndLine(lines, at, spec));
  const scopeOf: ScopeOf = (line, name, item) => (inMacro(line - 1) ? undefined : restrictedScope(lines, line - 1, name, item));
  for (const cls of classes) {
    const scope = scopeOf(cls.line, cls.name, "type");
    if (scope) cls.restrictedTo = scope;
    if (cls.kind === "interface") {
      // A trait has no fields: what looks like one is a parameter of a method that is written over lines.
      cls.properties = [];
      continue;
    }
    for (const trait of derivedTraits(cls.decorators)) if (!cls.implements.includes(trait)) cls.implements.push(trait);
    if (cls.line === cls.endLine && cls.properties.length === 0) readInlineFields(lines[cls.line - 1] ?? "", cls, spec);
    const head = declarationHead(lines, cls.line - 1);
    if (builtByLiteralAlone(lines, cls.line - 1)) cls.callBuilds = false;
    const bounds = genericBounds(head);
    if (bounds.size > 0) for (const p of cls.properties) if (p.type) p.type = substitute(p.type, bounds);
    const names = genericNames(head);
    if (names.length > 0) cls.typeParameterNames = names;
  }

  const owners = declarationsByName(classes, fns);
  // What this file states about fields and free functions' results, for the types a body does not declare.
  const typeEnv: RustTypeEnv = {
    fields: new Map(classes.flatMap((c) => c.properties.filter((p) => p.type).map((p) => [`${c.name}.${p.name}`, p.type!] as const))),
    returns: new Map(fns.filter((f) => f.returnType && /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\b/.test(lines[f.line - 1] ?? "")).map((f) => [f.name, f.returnType!] as const)),
    code: RUST_CODE.codeLines(lines),
    body: rustBodyLines(lines),
    used: usedPaths(lines),
  };
  const stubs = new Map<string, ClassInfo>();
  const attached = new Set<FunctionInfo>();
  const sorted = [...fns].sort((a, b) => a.line - b.line);

  for (let i = 0; i < lines.length; i++) {
    if (!IMPL_RE.test(lines[i]!)) continue;
    const head = declarationHead(lines, i);
    const impl = parseImplHead(head);
    const endLine = blockEndLine(lines, i, spec);
    const attrs = implAttributes(lines, i);
    const bindingAttrs = attrs.filter((a) => BINDING_ATTRIBUTE.test(a));
    // `pub impl`, `#[ext] impl`: a macro writes a trait of the methods, open to every file that imports it.
    const extension = /^\s*pub\b/.test(lines[i]!) || attrs.some((a) => EXTENSION_ATTRIBUTE.test(a));
    if (impl) {
      const owner = declarationSeen(owners.get(impl.type), i + 1, endLine) ?? stubs.get(impl.type) ?? newStub(impl.type, i + 1, endLine, stubs);
      if (impl.trait && !owner.implements.includes(impl.trait)) owner.implements.push(impl.trait);
      if (stubs.get(impl.type) === owner) owner.endLine = Math.max(owner.endLine, endLine);
      // Direct members only: a fn nested in a method body stays where it is.
      // A one-line impl (`impl Club { pub fn new() … pub fn save(&self) … }`)
      // declares its methods on its own line, one after another.
      let coveredTo = 0;
      let lastLine = 0;
      // The line patterns read one function per line: there, the methods of a one-line impl are
      // split at each declaration (the parser's front end already gives each its own span).
      if (endLine === i + 1) {
        const onLine = sorted.filter((f) => f.line === i + 1);
        const split = headerLineMethods(lines[i]!, i, spec);
        if (split.length > onLine.length) {
          for (const f of onLine) attached.add(f);
          for (const fn of split) {
            stateOrigin(fn, impl.trait, extension, scopeOf);
            owner.methods.push(fn);
            resolveGenerics(fn, lines, impl.bounds, impl.type, typeEnv, impl.names);
            inheritBindingAttributes(fn, bindingAttrs);
          }
          continue;
        }
      }
      for (let k = firstAfter(sorted, i); k < sorted.length && sorted[k]!.line <= endLine; k++) {
        const fn = sorted[k]!;
        if ((fn.line < coveredTo || (fn.line === coveredTo && fn.line !== lastLine)) || attached.has(fn)) continue;
        coveredTo = fn.endLine;
        lastLine = fn.line;
        attached.add(fn);
        stateOrigin(fn, impl.trait, extension, scopeOf);
        owner.methods.push(fn);
        resolveGenerics(fn, lines, impl.bounds, impl.type, typeEnv, impl.names);
        inheritBindingAttributes(fn, bindingAttrs);
      }
    }
  }
  const traits = classes.filter((c) => c.kind === "interface");
  for (const fn of fns) {
    if (attached.has(fn)) continue;
    resolveGenerics(fn, lines, new Map(), null, typeEnv, []);
    // A free function without a `pub` is its module's; a trait's method is as open as the trait, an exported symbol
    // (`#[no_mangle]`) is every linker's.
    if (traits.some((t) => t.line <= fn.line && fn.line <= t.endLine) || fn.decorators?.some((d) => EXPORTED_SYMBOL.test(d))) continue;
    const scope = scopeOf(fn.line, fn.name);
    if (scope) fn.restrictedTo = scope;
  }
  const statics = new Set(rustStaticMuts(lines).map((v) => v.name));
  const allFns = new Set([...fns, ...[...classes, ...stubs.values()].flatMap((c) => (c.kind === "interface" ? [] : c.methods))]);
  for (const fn of allFns) {
    applyEffects(fn, rustMemberEffects(lines, typeEnv.body, fn, statics));
    // `#[cfg(unix)]` / `#[cfg(feature = "x")]` → `FunctionInfo.cfg` (predicate as written, whitespace collapsed).
    if (!fn.cfg) {
      const cfg = fn.decorators?.find((d) => /^cfg\b/.test(d));
      if (cfg) {
        const pred = /^cfg\s*\((.*)\)\s*$/s.exec(cfg)?.[1]?.replace(/\s+/g, " ").trim() ?? cfg.replace(/^cfg\s*/, "").replace(/\s+/g, " ").trim();
        if (pred) fn.cfg = pred;
      }
    }
  }
  for (const cls of classes) {
    if (cls.kind !== "interface") continue;
    const head = declarationHead(lines, cls.line - 1);
    const bounds = genericBounds(head);
    for (const m of cls.methods) {
      resolveGenerics(m, lines, bounds, null, typeEnv, genericNames(head));
      if (declaresBody(lines, m.line - 1)) m.defaultBody = true;
    }
  }
  const given = namesGivenToItemMacros(lines, sorted);
  for (const cls of [...classes, ...stubs.values()]) {
    cls.methods.sort((a, b) => a.line - b.line);
    if (cls.kind !== "interface" && (forwardsMembers(cls) || given.has(cls.name))) cls.openMembers = true;
  }
  return [...classes, ...stubs.values()].sort((a, b) => a.line - b.line);
}

/** Attributes on an `impl` that export every public method to another language (`#[wasm_bindgen] impl`, `#[uniffi::export] impl`). */
const BINDING_ATTRIBUTE = /^(?:wasm_bindgen|uniffi::export)(?:\s*\(.*\))?$/s;

/** Attributes giving a function a symbol other code links to by name, whatever its `pub` says. */
const EXPORTED_SYMBOL = /^(?:unsafe\s*\(\s*)?(?:no_mangle|export_name)\b/;

/** Attribute macros that make a trait of an inherent `impl`'s methods (`#[ext(CarExt)]`, `#[extension(pub trait CarExt)]`). */
const EXTENSION_ATTRIBUTE = /^(?:\w+::)*(?:ext|extension)(?:\s*\(.*\))?$/s;

/** The attributes written on the lines above the `impl` at line index `i`, as decorators read them (no `#[…]`). */
function implAttributes(lines: string[], i: number): string[] {
  const out: string[] = [];
  for (let j = i - 1; j >= 0 && j >= i - 12; j--) {
    let attr = /^\s*#\[(.*)\]\s*$/.exec(lines[j]!)?.[1]?.trim();
    if (attr === undefined && /\)\]\s*$/.test(lines[j]!)) {
      // the closing `)]` of an attribute spread over lines: walk up to its `#[`, through argument lines only
      let k = j;
      while (k > 0 && k > j - 8 && !/^\s*#\[/.test(lines[k]!) && !/[;{}]/.test(lines[k]!)) k--;
      if (/^\s*#\[\w[\w:]*\s*\(/.test(lines[k]!)) {
        const joined = lines.slice(k, j + 1).join(" ").replace(/\s+/g, " ").replace(/,\s*\)\]/, ")]");
        const opens = (joined.match(/\(/g) ?? []).length;
        const closes = (joined.match(/\)/g) ?? []).length;
        if (opens === closes) attr = /^\s*#\[(.*)\]\s*$/.exec(joined)?.[1]?.trim();
        if (attr !== undefined) j = k;
      }
    }
    if (attr !== undefined) {
      out.push(attr);
    } else if (lines[j]!.trim() !== "" && !/^\s*\/\//.test(lines[j]!)) break;
  }
  return out;
}

/**
 * A method of a binding-attributed `impl` is exported by it: it carries the impl's attribute unless it names its own
 * (`#[wasm_bindgen(constructor)]`), so the generator's rule sees it as bound.
 */
function inheritBindingAttributes(fn: FunctionInfo, attrs: readonly string[]): void {
  for (const attr of attrs) {
    const name = attr.replace(/\s*\(.*$/s, "");
    if (!(fn.decorators ?? []).some((d) => d.replace(/\s*\(.*$/s, "") === name)) fn.decorators = [...(fn.decorators ?? []), name];
  }
}

const IMPL_RE = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?impl\b/;

/**
 * Whose method it is: the trait's of an `impl Trait for X`, or the type's own with the module its `pub` keeps it to.
 * An extension `impl` states neither: its methods are as open as the trait a macro writes of them.
 */
function stateOrigin(fn: FunctionInfo, trait: string | null, extension: boolean, scopeOf: ScopeOf): void {
  if (trait) {
    fn.traitImpl = trait;
    return;
  }
  if (extension) return;
  const scope = scopeOf(fn.line, fn.name);
  if (scope) fn.restrictedTo = scope;
}

/** `restrictedScope` of the item a (1-based) line declares; undefined for one a macro is given (`itemsInMacros`). */
type ScopeOf = (line: number, name: string, item?: "type") => string | undefined;

/** A file's declarations of one type name: the first one, the first no function holds, and those a function's own body declares. */
interface Declarations {
  first: ClassInfo;
  open?: ClassInfo;
  held: Array<{ cls: ClassInfo; holder: FunctionInfo }>;
}

function declarationsByName(classes: readonly ClassInfo[], fns: FunctionInfo[]): Map<string, Declarations> {
  const byName = new Map<string, ClassInfo[]>();
  for (const cls of classes) (byName.get(cls.name) ?? byName.set(cls.name, []).get(cls.name)!).push(cls);
  // Only a name declared twice needs the function around each.
  const holders = classHolders({ classes: [...byName.values()].filter((decls) => decls.length > 1).flat(), functions: fns });
  return new Map([...byName].map(([name, decls]) => {
    const held = decls.flatMap((cls) => (holders.has(cls) ? [{ cls, holder: holders.get(cls)! }] : []));
    return [name, { first: decls[0]!, open: decls.find((cls) => !holders.has(cls)), held }];
  }));
}

/**
 * The declaration an `impl` at `line`…`endLine` sees: the one of the narrowest function around both the declaration and the
 * block (`fn setup() { struct Club; impl Club { … } }` beside another `Club`), then the first no function holds; the first of
 * the file where none is seen.
 */
function declarationSeen(decls: Declarations | undefined, line: number, endLine: number): ClassInfo | undefined {
  let best = decls?.open ?? decls?.first;
  let bestSpan = Infinity;
  for (const { cls, holder } of decls?.held ?? []) {
    const span = holder.endLine - holder.line;
    if (line < holder.line || endLine > holder.endLine || span >= bestSpan) continue;
    best = cls;
    bestSpan = span;
  }
  return best;
}

/** Index of the first function (sorted by line) declared after `line`. */
function firstAfter(sorted: FunctionInfo[], line: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]!.line <= line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function newStub(name: string, line: number, endLine: number, stubs: Map<string, ClassInfo>): ClassInfo {
  const stub: ClassInfo = {
    name,
    extends: null,
    implements: [],
    decorators: [],
    methods: [],
    properties: [],
    isExported: true,
    line,
    endLine,
    extension: true,
  };
  stubs.set(name, stub);
  return stub;
}

/**
 * A declaration's head — from line `i` up to the `{` that opens its body (or
 * a `;`), joined across lines, so a wrapped `where` clause is included.
 */
function declarationHead(lines: string[], i: number): string {
  return readHead(lines, i).text;
}

/** `declarationHead`, and the character that ended it: `{`, `;`, or "" where neither was found. A bracket in a comment or a string ends nothing. */
function readHead(lines: string[], i: number): { text: string; end: string } {
  let text = "";
  for (let j = i; j < Math.min(lines.length, i + PARAM_LINES); j++) {
    const line = blankStringAwareComments(lines[j]!, { quotes: '"', strings: "blank", stringsEndAtLine: true });
    let angle = 0;
    for (let k = 0; k < line.length; k++) {
      const c = line[k]!;
      if (c === "<") angle++;
      else if (c === ">" && line[k - 1] !== "-" && line[k - 1] !== "=") angle = Math.max(0, angle - 1);
      else if ((c === "{" || c === ";") && angle === 0) return { text: text + line.slice(0, k), end: c };
    }
    text += line + " ";
  }
  return { text, end: "" };
}

/**
 * Whether the declaration at line index `i` is an enum, or a struct with named fields (`struct Club { … }`), which only a
 * literal builds. A tuple struct writes its parentheses before any `where`, a unit struct ends in `;`.
 */
function builtByLiteralAlone(lines: string[], i: number): boolean {
  const { text, end } = readHead(lines, i);
  if (end !== "{") return false;
  return /\benum\s+\w/.test(text) || (/\b(?:struct|union)\s+\w/.test(text) && !stripAngleGroups(text.replace(/->/g, "").split(/\bwhere\b/)[0]!).replace(/\bpub\s*\([^)]*\)/g, "").includes("("));
}

/**
 * Whether the `fn` declared from line index `i` has a body: its first `{` outside brackets comes before a `;` (a trait's
 * provided method), against a bodyless signature (`fn label(&self) -> String;`). A `;` inside `[u8; 4]` ends nothing.
 */
function declaresBody(lines: string[], i: number): boolean {
  const code = RUST_CODE.codeLines(lines);
  let depth = 0;
  for (let j = i; j < Math.min(lines.length, i + PARAM_LINES); j++) {
    const line = code[j]!;
    for (let k = 0; k < line.length; k++) {
      const c = line[k]!;
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0 && c === "{") return true;
      else if (depth === 0 && c === ";") return false;
    }
  }
  return false;
}

interface ImplHead { type: string; trait: string | null; bounds: Map<string, string>; names: string[] }

/** `impl<R: Repo> Trait<X> for Svc<R> where R: Send` → type `Svc`, trait `Trait<X>`, bounds. */
function parseImplHead(head: string): ImplHead | null {
  let rest = head.replace(IMPL_RE, "").trim();
  let generics = "";
  if (rest.startsWith("<")) {
    const close = closeAngle(rest, 0);
    if (close < 0) return null;
    generics = rest.slice(1, close);
    rest = rest.slice(close + 1).trim();
  }
  const whereAt = topLevelWord(rest, "where");
  const where = whereAt >= 0 ? rest.slice(whereAt + 5) : "";
  if (whereAt >= 0) rest = rest.slice(0, whereAt).trim();
  const forAt = topLevelWord(rest, "for");
  let trait: string | null = null;
  let self = rest;
  if (forAt >= 0) {
    trait = rest.slice(0, forAt).trim();
    self = rest.slice(forAt + 3).trim();
    if (trait.startsWith("!")) trait = null; // negative impl: implements nothing
  }
  const params = new Set(splitRustList(generics).map((g) => g.trim().split(/[\s:=]/)[0]!).filter(Boolean));
  const name = selfTypeName(self);
  if (!name || params.has(name)) return null; // blanket impl over a type parameter
  return { type: name, trait: trait || null, bounds: genericBounds(`<${generics}> where ${where}`), names: listNames(generics) };
}

/** `&'a mut crate::svc::Svc<R>` / `dyn Trait` → `Svc` / `Trait`; null for tuples, slices, fn types. */
function selfTypeName(text: string): string | null {
  const t = text.replace(/^&\s*(?:'\w+\s+)?(?:mut\s+)?/, "").replace(/^dyn\s+/, "").trim();
  const path = /^((?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)/.exec(t);
  if (!path || path[1]!.length === 0) return null;
  return path[1]!.split("::").pop()!;
}

function closeAngle(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "<") depth++;
    else if (text[i] === ">" && text[i - 1] !== "-" && --depth === 0) return i;
  }
  return -1;
}

/** Index of `word` as a whole word outside `<…>`/`(…)`, or -1. */
function topLevelWord(text: string, word: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "<" || c === "(" || c === "[") depth++;
    else if ((c === ">" && text[i - 1] !== "-") || c === ")" || c === "]") depth--;
    else if (depth === 0 && text.startsWith(word, i) && !/\w/.test(text[i - 1] ?? "") && !/\w/.test(text[i + word.length] ?? "")) return i;
  }
  return -1;
}

/** The type and const parameters a `<…>` list binds, as the head of a declaration writes it (lifetimes are no types). */
function genericNames(head: string): string[] {
  // The list sits right after the declared name (a `<` in a tuple struct's field types is no list), or opens a
  // function's head (`fnHead`).
  const named = /\b(?:struct|enum|trait|union|type)\s+[A-Za-z_]\w*\s*</.exec(head);
  const open = head.trimStart().startsWith("<") ? head.indexOf("<") : named ? named.index + named[0].length - 1 : -1;
  if (open < 0) return [];
  const close = closeAngle(head, open);
  return close > open ? listNames(head.slice(open + 1, close)) : [];
}

function listNames(list: string): string[] {
  const out: string[] = [];
  for (const g of splitRustList(list)) {
    const name = /^\s*(?:const\s+)?([A-Za-z_]\w*)/.exec(g)?.[1];
    if (name) out.push(name);
  }
  return out;
}

/** Bounds every generic in a `<…>` list or `where` clause carries in `head`. */
function genericBounds(head: string): Map<string, string> {
  const raw = new Map<string, string[]>();
  const add = (param: string, bound: string) => {
    if (!/^[A-Z]\w*$/.test(param)) return;
    let list = raw.get(param);
    if (!list) raw.set(param, (list = []));
    list.push(...splitBounds(bound));
  };
  const open = head.indexOf("<");
  const whereAt = topLevelWord(head, "where");
  if (open >= 0 && (whereAt < 0 || open < whereAt)) {
    const close = closeAngle(head, open);
    if (close > open) {
      for (const g of splitRustList(head.slice(open + 1, close))) {
        const m = /^\s*([A-Za-z_]\w*)\s*:(?!:)\s*(.+)$/s.exec(g);
        if (m && !/^\s*const\b/.test(g)) add(m[1]!, m[2]!);
        else if (/^\s*[A-Z]\w*\s*$/.test(g)) add(g.trim(), "");
      }
    }
  }
  if (whereAt >= 0) {
    for (const clause of splitRustList(head.slice(whereAt + 5))) {
      const m = /^\s*([A-Za-z_]\w*)\s*:(?!:)\s*(.+)$/s.exec(clause);
      if (m) add(m[1]!, m[2]!);
    }
  }
  const out = new Map<string, string>();
  for (const [param, bounds] of raw) {
    const traits = [...new Set(bounds)].filter((b) => !MARKER_BOUNDS.has(b.replace(/<.*$/s, "").split("::").pop()!));
    if (traits.length === 1) out.set(param, traits[0]!);
  }
  return out;
}

function splitBounds(bound: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= bound.length; i++) {
    const c = bound[i];
    if (c === "<" || c === "(") depth++;
    else if ((c === ">" && bound[i - 1] !== "-") || c === ")") depth--;
    else if ((c === "+" && depth === 0) || i === bound.length) {
      const b = bound.slice(start, i).trim().replace(/^\?/, "");
      if (b && !b.startsWith("'")) out.push(b);
      start = i + 1;
    }
  }
  return out;
}

/** Bounds that say what a type IS able to do in general, never which methods a call reaches. */
const MARKER_BOUNDS: ReadonlySet<string> = new Set([
  "Send", "Sync", "Sized", "Unpin", "Copy", "Clone", "Debug", "Display", "Default",
  "PartialEq", "Eq", "PartialOrd", "Ord", "Hash", "Serialize", "Deserialize",
]);

/** `type` with every bounded generic parameter replaced by its bound, and `Self` by the impl type. */
function substitute(type: string, bounds: ReadonlyMap<string, string>, selfType: string | null = null): string {
  return type.replace(/(?<![\w:.])([A-Z]\w*)(?![\w:])/g, (m, name: string) => {
    if (name === "Self") return selfType ?? m;
    return bounds.get(name) ?? m;
  });
}

/** Resolve generic parameters and `Self` in a function's parameter and local types. */
function resolveGenerics(fn: FunctionInfo, lines: string[], outer: ReadonlyMap<string, string>, selfType: string | null, typeEnv: RustTypeEnv, outerNames: readonly string[]): void {
  const head = fnHead(lines, fn);
  // `fn pick<Player>`, `impl<Car> Squad<Car>`: a name the signature binds is a placeholder, no project type.
  const names = [...outerNames, ...genericNames(head)];
  if (names.length > 0) fn.typeParameterNames = names;
  const own = genericBounds(head);
  const bounds = own.size > 0 ? new Map([...outer, ...own]) : outer;
  if (bounds.size > 0 || selfType) {
    for (const p of fn.params) if (p.type) p.type = substitute(p.type, bounds, selfType);
    for (const l of fn.localTypes ?? []) l.type = substitute(l.type, bounds, selfType);
  }
  // The loop variables, closure parameters, patterns and std chains the body types by what it declares.
  addRustElementTypes(fn, typeEnv, selfType);
  if (typeEnv.used) addWrappedStates(fn, typeEnv.used);
}

/**
 * The part of a function's head that declares generics: the `<…>` list right
 * after its name and its `where` clause (a `<` inside the parameter list or
 * the return type is not a generic list).
 */
function fnHead(lines: string[], fn: FunctionInfo): string {
  const head = declarationHead(lines, fn.line - 1);
  const at = head.search(new RegExp(`\\bfn\\s+${fn.name}\\b`));
  if (at < 0) return "";
  const after = head.slice(at).replace(/^fn\s+\w+\s*/, "");
  if (after.startsWith("<")) return after;
  const whereAt = topLevelWord(after, "where");
  return whereAt >= 0 ? after.slice(whereAt) : "";
}

/** Fields of a struct whose body is on its declaration line: `struct S { repo: PgRepo, n: u8 }`. */
function readInlineFields(line: string, cls: ClassInfo, spec: RegexLangSpec): void {
  const open = line.indexOf("{");
  const close = line.lastIndexOf("}");
  if (open < 0 || close <= open) return;
  for (const part of splitRustList(line.slice(open + 1, close))) {
    for (const pp of spec.propertyPatterns ?? []) {
      const text = ` ${part.trim()}`;
      const m = text.match(pp.pattern);
      const prop = m ? pp.build(m, text) : null;
      if (prop) { cls.properties.push(prop); break; }
    }
  }
}

/** Whether a value answers the methods of the type it dereferences to: a written `impl Deref`, or an attribute writing one (`#[derive(Deref)]`, also in a `cfg_attr`). */
function forwardsMembers(cls: ClassInfo): boolean {
  return cls.implements.some((t) => /(?:^|::)Deref(?:Mut)?$/.test(t.trim())) || cls.decorators.some((d) => /\b(?:Deref|Shrinkwrap)/.test(d));
}

/**
 * The types an item macro (one called outside any function) is given, by name (`forward_to!(Van, Engine);`) or as the
 * declaration it wraps (`wrap! { pub struct Taxi(Engine); }`): what such a macro implements for them no source line says. A
 * macro that declares values or functions (`lazy_static!`) names the types it declares, not those it only uses.
 */
function namesGivenToItemMacros(lines: readonly string[], fns: readonly FunctionInfo[]): Set<string> {
  const out = new Set<string>();
  let next = 0;
  let bodyEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    for (; next < fns.length && fns[next]!.line <= i + 1; next++) bodyEnd = Math.max(bodyEnd, fns[next]!.endLine);
    const open = i + 1 > bodyEnd ? /^\s*(?:::)?[a-z_][\w:]*!\s*([({[].*)$/.exec(lines[i]!)?.[1] : undefined;
    if (!open) continue;
    let args = "";
    let depth = 0;
    for (let text: string | undefined = open; text !== undefined; text = lines[++i]) {
      args += `${text}\n`;
      for (const c of text.match(/[()[\]{}]/g) ?? []) depth += "([{".includes(c) ? 1 : -1;
      if (depth <= 0) break;
    }
    const names = /\b(?:static|const|fn)\b/.test(args) ? [...args.matchAll(/\b(?:struct|enum|union)\s+([A-Z]\w*)/g)].map((m) => m[1]!) : args.match(/\b[A-Z]\w*/g) ?? [];
    for (const name of names) out.add(name);
  }
  return out;
}

/** The traits `#[derive(…)]` attributes implement, by their last path segment (`serde::Serialize` → `Serialize`). */
function derivedTraits(decorators: readonly string[]): string[] {
  const out: string[] = [];
  for (const d of decorators) {
    const m = /^derive\s*\(([\s\S]*)\)\s*$/.exec(d.trim());
    if (!m) continue;
    for (const part of splitRustList(m[1]!)) {
      const name = part.trim().split("::").pop()?.trim();
      if (name && /^[A-Za-z_]\w*$/.test(name)) out.push(name);
    }
  }
  return out;
}
