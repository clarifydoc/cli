import type { ClassInfo, FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";
import type { CallPattern, RegexLangSpec } from "../shared/regex-base.js";
import { escapeRegex } from "../shared/path-utils.js";
import { matchingBracket } from "../shared/text-scan.js";
import { extractElmHttpCalls } from "./http.js";

/**
 * Elm regex spec. A declaration starts at column 0: `name args =` is a function (its `name : Type` signature above it
 * gives the parameter and return types), `type alias X =` and `type X = A | B` are the classes. A declaration ends
 * where the next column-0 line begins. Application is juxtaposition (`Api.getClubs flags receive`), so a call is read
 * for every applied name and kept only when the file knows it: a qualified name whose module the file imports (and no
 * package of the compiler's own), or a bare name the file declares or an import's `exposing` list binds. `Http`
 * request records are read by `http.ts`.
 */

/** The text with `--` and (nested) `{- -}` comments blanked to spaces, columns and line breaks kept; strings are kept. */
export function blank(text: string): string {
  let out = "";
  let kept = 0;
  const wipe = (from: number, to: number) => {
    const end = Math.min(to, text.length);
    if (end <= from) return;
    out += text.slice(kept, from) + text.slice(from, end).replace(/[^\n]/g, " ");
    kept = end;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      if (text.startsWith('"""', i)) {
        const e = text.indexOf('"""', i + 3);
        i = e < 0 ? text.length : e + 3;
        continue;
      }
      for (i++; i < text.length && text[i] !== '"' && text[i] !== "\n"; i++) if (text[i] === "\\") i++;
      i++;
    } else if (c === "'" && !/[\w']/.test(text[i - 1] ?? "")) {
      // A character literal (`'"'`, `'\n'`); an apostrophe after a name (`model'`) is part of it.
      if (text[i + 1] === "\\") {
        const e = text.indexOf("'", i + 3);
        i = e < 0 ? i + 1 : e + 1;
      } else i += text[i + 2] === "'" ? 3 : 1;
    } else if (c === "{" && text[i + 1] === "-") {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === "{" && text[j + 1] === "-") { depth++; j += 2; }
        else if (text[j] === "-" && text[j + 1] === "}") { depth--; j += 2; }
        else j++;
      }
      wipe(i, j);
      i = j;
    } else if (c === "-" && text[i + 1] === "-") {
      let e = text.indexOf("\n", i);
      if (e < 0) e = text.length;
      wipe(i, e);
      i = e;
    } else i++;
  }
  return out + text.slice(kept);
}

/** What is read once per lines array: the spec asks once per declaration. */
interface Memo {
  /** The lines as code only. */
  code: readonly string[];
  ends?: ReadonlyMap<number, number>;
  exposed?: { all: boolean; names: ReadonlySet<string> };
  names?: { bare: ReadonlySet<string>; modules: ReadonlySet<string>; open: boolean };
}
const memos = new WeakMap<readonly string[], Memo>();
function memoOf(lines: readonly string[]): Memo {
  let memo = memos.get(lines);
  if (!memo) memos.set(lines, (memo = { code: blank(lines.join("\n")).split("\n") }));
  return memo;
}

/** The file's lines as code only (comments blanked). */
export function codeLines(lines: readonly string[]): readonly string[] {
  return memoOf(lines).code;
}

const COLUMN_ZERO = /^\S/;

/** Declarations end where the next column-0 line starts (a blank or comment line, being blanked, never does). */
function blockEnds(lines: readonly string[]): ReadonlyMap<number, number> {
  const memo = memoOf(lines);
  if (memo.ends) return memo.ends;
  const code = memo.code;
  const ends = new Map<number, number>();
  let start = -1;
  let last = -1;
  const close = () => { if (start >= 0) ends.set(start, last + 1); };
  for (let i = 0; i < code.length; i++) {
    const line = code[i]!;
    if (line.trim() === "") continue;
    if (COLUMN_ZERO.test(line)) {
      close();
      start = i;
    }
    last = i;
  }
  close();
  return (memo.ends = ends);
}

/** Words that open a column-0 line without declaring a function. */
const NOT_A_FUNCTION = new Set(["type", "module", "import", "port", "effect", "infix", "exposing", "let", "in", "if", "then", "else", "case", "of", "where"]);

/** `name args =`: column 0, a lower-case name, arguments with no `=` or `:` in them (a pattern holds neither). */
const FUNCTION = /^([a-z][\w']*)(?=[\s=])[^=:\n]*=(?![=>])/;

/** The text of the arguments after the name on a declaration line. */
function argumentText(line: string, name: string): string {
  const eq = line.indexOf("=", name.length);
  return line.slice(name.length, eq < 0 ? line.length : eq);
}

/** Splits at depth-0 whitespace (`a (Just b) { c, d } _` → four tokens). */
function splitArguments(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = -1;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? " ";
    if (/\s/.test(c) && depth === 0) {
      if (from >= 0) out.push(text.slice(from, i));
      from = -1;
      continue;
    }
    if (from < 0) from = i;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
  }
  return out;
}

/** The types of the `name : A -> B -> C` signature above the declaration at line `i`, split at depth-0 arrows. */
function signatureTypes(code: readonly string[], i: number, name: string): string[] | null {
  let k = i - 1;
  while (k >= 0 && !COLUMN_ZERO.test(code[k]!)) k--;
  const head = k >= 0 ? new RegExp(String.raw`^${escapeRegex(name)}\s*:(?!:)`).exec(code[k]!) : null;
  if (!head) return null;
  const text = [code[k]!.slice(head[0].length), ...code.slice(k + 1, i)].join(" ");
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let p = 0; p < text.length; p++) {
    const c = text[p]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "-" && text[p + 1] === ">" && depth === 0) {
      out.push(text.slice(from, p).trim().replace(/\s+/g, " "));
      from = p + 2;
    }
  }
  out.push(text.slice(from).trim().replace(/\s+/g, " "));
  return out;
}

function paramsOf(lines: readonly string[], i: number, name: string): ParamInfo[] {
  const code = codeLines(lines);
  const args = splitArguments(argumentText(code[i] ?? "", name));
  const types = signatureTypes(code, i, name);
  return args.map((a, n) => ({ name: a, type: types && types.length === args.length + 1 ? types[n] ?? null : null, defaultValue: null }));
}

/** The module header's `exposing` list: every name (`..`), or the listed ones (`Msg(..)` exposes `Msg`). */
function exposedOf(lines: readonly string[]): { all: boolean; names: ReadonlySet<string> } {
  const memo = memoOf(lines);
  if (memo.exposed) return memo.exposed;
  const text = memo.code.join("\n");
  const head = /^(?:(?:port|effect)[ \t]+)?module[ \t]+[A-Z][\w.]*[ \t\n]+(?:where[ \t\n]*\{[^}]*\}[ \t\n]*)?exposing[ \t\n]*\(/m.exec(text);
  if (!head) return (memo.exposed = { all: true, names: new Set() });
  const open = head.index + head[0].length - 1;
  const close = matchingBracket(text, open, { pair: "()" });
  const inner = close < 0 ? ".." : text.slice(open + 1, close);
  if (/^\s*\.\.\s*$/.test(inner)) return (memo.exposed = { all: true, names: new Set() });
  return (memo.exposed = { all: false, names: new Set(inner.replace(/\([^)]*\)/g, "").split(",").map((s) => s.trim()).filter(Boolean)) });
}

const IMPORT = /^import[ \t]+([A-Z][\w.]*)(?:[ \t\n]+as[ \t]+([A-Z]\w*))?(?:[ \t\n]+exposing[ \t\n]*\()?/gm;

/** The imports of the file: one row binding the module under the name it is written by, one for the names it `exposing`. */
export function elmImports(lines: readonly string[]): ImportInfo[] {
  const text = codeLines(lines).join("\n");
  const out: ImportInfo[] = [];
  const lineOf = lineStartsOf(text);
  for (const m of text.matchAll(IMPORT)) {
    const line = lineOf(m.index!);
    out.push({ source: m[1]!, specifiers: [m[2] ?? m[1]!], isDefault: false, isNamespace: true, isType: false, line });
    if (!m[0].endsWith("(")) continue;
    const open = m.index! + m[0].length - 1;
    const close = matchingBracket(text, open, { pair: "()" });
    if (close < 0) continue;
    const inner = text.slice(open + 1, close);
    // `exposing (..)`: every name of the module is bare here, the import model's `inScope` without `names` (a compiler package binds none of the project's).
    if (/^\s*\.\.\s*$/.test(inner)) {
      if (!PACKAGE_MODULES.has(m[1]!)) out.push({ source: m[1]!, specifiers: [], isDefault: false, isNamespace: false, isType: false, line, inScope: { module: m[1]! } });
      continue;
    }
    const names = inner.replace(/\([^)]*\)/g, "").split(",").map((s) => s.trim()).filter(Boolean);
    if (names.length) out.push({ source: m[1]!, specifiers: names, isDefault: false, isNamespace: false, isType: false, line });
  }
  return out;
}

/** The 1-based line of an offset, from the offsets of the line starts (binary search). */
function lineStartsOf(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** The modules the compiler's own packages (core, http, json, url, browser, html, svg, time, file, bytes, parser, random, regex) ship: a call into one is no call of the project's. */
const PACKAGE_MODULES: ReadonlySet<string> = new Set([
  "Basics", "List", "Maybe", "Result", "String", "Char", "Tuple", "Dict", "Set", "Array", "Bitwise", "Debug", "Platform", "Platform.Cmd",
  "Platform.Sub", "Process", "Task", "Cmd", "Sub", "Time", "Random", "Http", "Json.Decode", "Json.Encode", "Html", "Html.Attributes",
  "Html.Events", "Html.Keyed", "Html.Lazy", "Svg", "Svg.Attributes", "Svg.Events", "Svg.Keyed", "Svg.Lazy", "Url", "Url.Builder",
  "Url.Parser", "Url.Parser.Query", "Browser", "Browser.Navigation", "Browser.Events", "Browser.Dom", "Bytes", "Bytes.Encode",
  "Bytes.Decode", "File", "File.Select", "File.Download", "Regex", "Parser", "Parser.Advanced",
]);

/** The names the file's own text binds: its imports' modules and aliases, `exposing` names, and whether a project module is opened whole. */
function fileNames(lines: readonly string[]): { bare: ReadonlySet<string>; modules: ReadonlySet<string>; open: boolean } {
  const memo = memoOf(lines);
  if (memo.names) return memo.names;
  const bare = new Set<string>();
  const modules = new Set<string>();
  for (const imp of elmImports(lines)) {
    if (PACKAGE_MODULES.has(imp.source)) continue;
    if (imp.isNamespace) { modules.add(imp.source); for (const s of imp.specifiers) modules.add(s); }
    else for (const s of imp.specifiers) bare.add(s);
  }
  // `import Page.Data exposing (..)`: every name of a project module is bare in this file.
  const text = memo.code.join("\n");
  let open = false;
  for (const m of text.matchAll(/^import[ \t]+([A-Z][\w.]*)(?:[ \t\n]+as[ \t]+[A-Z]\w*)?[ \t\n]+exposing[ \t\n]*\([ \t\n]*\.\.[ \t\n]*\)/gm)) if (!PACKAGE_MODULES.has(m[1]!)) open = true;
  return (memo.names = { bare, modules, open });
}

/**
 * What `import Html exposing (..)`, `Html.Attributes` and `Html.Events` bind: with a project module opened whole beside
 * them, these names are the packages', never candidates for the project module's functions.
 */
const HTML_EXPOSED: ReadonlySet<string> = new Set(["a", "abbr", "accept", "acceptCharset", "accesskey", "action", "address", "align", "alt", "article", "aside", "attribute", "audio", "autocomplete", "autofocus", "autoplay", "b", "blockquote", "boolProperty", "br", "button", "canvas", "caption", "checked", "cite", "class", "classList", "code", "col", "colgroup", "cols", "colspan", "contenteditable", "contextmenu", "controls", "coords", "custom", "datalist", "datetime", "dd", "default", "defaultValue", "del", "details", "dfn", "disabled", "div", "dl", "download", "draggable", "dropzone", "dt", "em", "embed", "enctype", "fieldset", "figcaption", "figure", "footer", "for", "form", "fromUnstyled", "h1", "h2", "h3", "h4", "h5", "h6", "header", "headers", "height", "hidden", "hr", "href", "hreflang", "i", "id", "iframe", "img", "input", "ins", "ismap", "itemprop", "kbd", "keyCode", "kind", "label", "lang", "legend", "li", "list", "loop", "main_", "manifest", "map", "mark", "max", "maxlength", "media", "menu", "menuitem", "meter", "method", "min", "minlength", "multiple", "name", "nav", "node", "novalidate", "object", "ol", "on", "onBlur", "onCheck", "onClick", "onDoubleClick", "onFocus", "onInput", "onMouseDown", "onMouseEnter", "onMouseLeave", "onMouseOut", "onMouseOver", "onMouseUp", "onSubmit", "optgroup", "option", "output", "p", "pattern", "ping", "placeholder", "poster", "pre", "preload", "preventDefaultOn", "progress", "property", "pubdate", "q", "readonly", "rel", "required", "reversed", "rows", "rowspan", "s", "samp", "sandbox", "scope", "section", "select", "selected", "shape", "size", "small", "source", "span", "span_", "spellcheck", "src", "srcdoc", "srclang", "start", "step", "stopPropagationOn", "stringProperty", "strong", "style", "sub", "summary", "sup", "tabindex", "table", "target", "targetChecked", "targetValue", "tbody", "td", "text", "textarea", "tfoot", "th", "thead", "time", "title", "tr", "track", "type_", "u", "ul", "usemap", "value", "var", "video", "wbr", "width", "wrap"]);

/** Names no call is: the language's keywords, and what the prelude's bare functions are. */
const KEYWORDS = new Set([
  "if", "then", "else", "case", "of", "let", "in", "type", "alias", "module", "import", "exposing", "as", "port", "where",
  "not", "identity", "always", "toString", "min", "max", "abs", "negate", "round", "floor", "ceiling", "truncate", "fst", "snd",
  "modBy", "remainderBy", "sqrt", "clamp", "compare", "xor", "isNaN", "isInfinite", "toFloat", "never", "append", "composeL", "composeR",
]);

/**
 * Whether the name at the call's position heads an application: an argument follows it, and what precedes it is a
 * delimiter, an operator or `then`/`else`/`in`/`of` (a name after another name is that one's argument).
 */
function appliedAt(line: string, call: { name: string; column?: number }): boolean {
  const at = call.column ?? line.indexOf(call.name);
  if (at < 0) return false;
  const before = line.slice(0, at).replace(/\s+$/, "");
  const head = before === "" || /[=(,>|\[{]$/.test(before) || /(?:^|\W)(?:then|else|in|of)$/.test(before);
  return head && /^[ \t]+[\w("\[{'_]/.test(line.slice(at + call.name.length));
}

/** Drops the calls the file does not know: a parameter, a local, a record field, a package's function. */
function keepKnownCalls(lines: readonly string[], fns: FunctionInfo[]): void {
  const { bare, modules, open } = fileNames(lines);
  const own = new Set(fns.map((f) => f.name));
  const code = codeLines(lines);
  for (const f of fns) {
    // With a project module opened whole, a bare name may be one of its functions: only the function's own
    // parameters and `let` bindings are known not to be.
    let locals: Set<string> | null = null;
    if (open) {
      locals = new Set(f.params.flatMap((p) => p.name.match(/[a-z][\w']*/g) ?? []));
      for (let i = f.line; i < Math.min(f.endLine, code.length); i++) {
        const m = /^[ \t]+([a-z][\w']*)\b[^=\n]*=(?![=>])/.exec(code[i]!);
        if (m) locals.add(m[1]!);
      }
    }
    f.calls = f.calls.filter((c) => {
      const dot = c.name.lastIndexOf(".");
      if (dot < 0) return !KEYWORDS.has(c.name) && (own.has(c.name) || bare.has(c.name) || (locals !== null && !locals.has(c.name) && !HTML_EXPOSED.has(c.name) && appliedAt(code[c.line - 1] ?? "", c)));
      return modules.has(c.name.slice(0, dot));
    });
  }
}

const APPLIED: CallPattern = {
  // `Api.Model.Club.decoder` (a qualified name ending in a lower-case function) or a bare lower-case name.
  pattern: /(?<![\w.'])((?:[A-Z][\w']*\.)*[a-z][\w']*)(?![\w'])/g,
  buildName: (m) => ({ name: m[1]!, leafName: m[1]!.slice(m[1]!.lastIndexOf(".") + 1) }),
  replacesBaseline: true,
};

export const elmSpec: RegexLangSpec = {
  language: "elm",
  extensions: [".elm"],
  lineCommentPrefixes: ["--"],
  blockEnds,
  callSourceLines: codeLines,
  functionPatterns: [{
    pattern: FUNCTION,
    // Only column-0 code: a line inside a `{- -}` comment is blanked, so it never matches.
    accept: (lines, i) => COLUMN_ZERO.test(codeLines(lines)[i] ?? "") && !NOT_A_FUNCTION.has(/^[a-z]\w*/.exec(lines[i]!)?.[0] ?? ""),
  }],
  classPatterns: [
    { pattern: /^type\s+alias\s+([A-Z]\w*)/ },
    { pattern: /^type\s+(?!alias\b)([A-Z]\w*)/, kind: "enum" },
  ],
  importPatterns: [],
  extractImports: elmImports,
  callPatterns: [APPLIED],
  extractParams: paramsOf,
  extractDataSources: (lines) => extractElmHttpCalls(codeLines(lines)),
  postProcessFunctions: (lines, fns) => {
    keepKnownCalls(lines, fns);
    const exposed = exposedOf(lines);
    const code = codeLines(lines);
    for (const f of fns) {
      if (!exposed.all) f.isExported = exposed.names.has(f.name);
      const types = signatureTypes(code, f.line - 1, f.name);
      if (types && types.length === f.params.length + 1) f.returnType = types[types.length - 1] ?? null;
    }
    return fns;
  },
  postProcessClasses: (lines, classes: ClassInfo[]) => {
    const exposed = exposedOf(lines);
    if (!exposed.all) for (const c of classes) c.isExported = exposed.names.has(c.name);
    return classes;
  },
};
