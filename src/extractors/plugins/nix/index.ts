import type { FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";
import type { CallPattern, RegexLangSpec } from "../shared/regex-base.js";
import { matchingBracket, splitTopLevelCommas } from "../shared/text-scan.js";

/**
 * Nix regex spec. A binding `name = { a, b }: body;` or `name = x: body;` is a function (a curried `a: b: …` has
 * every argument as a parameter); it ends at the `;` that closes the binding, counting brackets and `let … in`.
 * Application is juxtaposition (`mkImage { name = "x"; }`), so a call is read for every applied name and kept
 * only when the file knows it — a function it binds, an import's alias (`common.mkImage`) or an `inherit`-ed
 * name; builtins, `pkgs.*` and `lib.*` are therefore never calls. `import ./x.nix`, `callPackage ./x.nix {}`
 * and `inherit (import ./x.nix) a` are the imports; an extension-less path is the directory's `default.nix`.
 * Strings, comments and indented strings are blanked before any reading (`callSourceLines`).
 */

const IDENT = String.raw`[A-Za-z_][\w'-]*`;

/**
 * The text with comments (`#` and block), `"…"` and `''…''` strings blanked to spaces, columns and line breaks kept.
 * An interpolation `${…}` belongs to its string and is blanked with it.
 */
function blank(text: string): string {
  // Kept stretches are copied by `slice`; a wiped range becomes spaces, its line breaks kept.
  let out = "";
  let kept = 0;
  const wipe = (from: number, to: number) => {
    const end = Math.min(to, text.length);
    if (end <= from) return;
    const wiped = text.slice(from, end);
    out += text.slice(kept, from) + (wiped.includes("\n") ? wiped.replace(/[^\n]/g, " ") : " ".repeat(wiped.length));
    kept = end;
  };
  /** The index just after the `}` closing an interpolation whose `${` ends at `i`. */
  const skipInterpolation = (i: number): number => {
    let depth = 1;
    while (i < text.length && depth > 0) {
      const c = text[i]!;
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === '"') { i = skipQuoted(i + 1); continue; }
      else if (c === "'" && text[i + 1] === "'") { i = skipIndented(i + 2); continue; }
      i++;
    }
    return i;
  };
  const skipQuoted = (i: number): number => {
    while (i < text.length) {
      const c = text[i]!;
      if (c === "\\") i += 2;
      else if (c === "$" && text[i + 1] === "{") i = skipInterpolation(i + 2);
      else if (c === '"') return i + 1;
      else i++;
    }
    return i;
  };
  const skipIndented = (i: number): number => {
    while (i < text.length) {
      const c = text[i]!;
      if (c === "'" && text[i + 1] === "'") {
        // `'''` and `''$`, `''\x` are escapes; a bare `''` ends the string.
        if (text[i + 2] === "'" || text[i + 2] === "$" || text[i + 2] === "\\") { i += 3; continue; }
        return i + 2;
      }
      if (c === "$" && text[i + 1] === "{") i = skipInterpolation(i + 2);
      else i++;
    }
    return i;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "#" && (i === 0 || /[\s;{}()\[\],]/.test(text[i - 1]!))) {
      let e = text.indexOf("\n", i);
      if (e < 0) e = text.length;
      wipe(i, e);
      i = e;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      const end = e < 0 ? text.length : e + 2;
      wipe(i, end);
      i = end;
    } else if (c === '"') {
      const end = skipQuoted(i + 1);
      wipe(i + 1, end - 1);
      i = end;
    } else if (c === "'" && text[i + 1] === "'") {
      const end = skipIndented(i + 2);
      wipe(i + 2, end - 2);
      i = end;
    } else i++;
  }
  return out + text.slice(kept);
}

interface Head { params: ParamInfo[]; }

/** What is read once per lines array: the spec asks once per declaration, and `knownNames` twice per file. */
interface Memo {
  /** The lines as code only, and the same text joined (`codeText`) with the raw text (`rawText`, strings kept). */
  code: readonly string[];
  codeText: string;
  rawText: string;
  callLines?: readonly string[];
  ends?: ReadonlyMap<number, number>;
  /** `functionHead` per line. */
  heads: Map<number, Head | null>;
  names?: { roots: ReadonlySet<string>; bare: readonly string[] };
}
const memos = new WeakMap<readonly string[], Memo>();
function memoOf(lines: readonly string[]): Memo {
  let memo = memos.get(lines);
  if (!memo) {
    const rawText = lines.join("\n");
    const codeText = blank(rawText);
    memos.set(lines, (memo = { code: codeText.split("\n"), codeText, rawText, heads: new Map() }));
  }
  return memo;
}

/** The file's lines as code only. */
function codeLines(lines: readonly string[]): readonly string[] {
  return memoOf(lines).code;
}

/** The call scan's lines: code only, and an `inherit a b;` statement blanked (its names are bound, not applied). */
function callLines(lines: readonly string[]): readonly string[] {
  const memo = memoOf(lines);
  return (memo.callLines ??= memo.codeText.replace(/\binherit\b[^;]*;/g, (t) => t.replace(/[^\n]/g, " ")).split("\n"));
}

/** `name = `, `a.b.name = ` — group 1 the last name segment, group 2 the text after the `=`. */
const BINDING = new RegExp(String.raw`^\s*(?:${IDENT}\.)*(${IDENT})\s*=(?!=)(.*)$`);

/**
 * The function head after a binding's `=`: `{ a, b ? 1, ... }:`, `args@{ a }:`, `x:` or `x: y:`, read across
 * lines. Null when the value is not a function (`{ a = 1; }`, `lib.mkIf c x`, a URL `http://…`).
 */
function functionHead(raw: readonly string[], i: number): Head | null {
  const memo = memoOf(raw);
  if (memo.heads.has(i)) return memo.heads.get(i)!;
  const head = readHead(raw, memo.code, i);
  memo.heads.set(i, head);
  return head;
}

function readHead(raw: readonly string[], code: readonly string[], i: number): Head | null {
  const m = BINDING.exec(code[i] ?? "");
  if (!m) return null;
  // A head starts with `{` or a name: a value whose first character on the line is another is none, whatever follows.
  const first = /\S/.exec(m[2]!);
  if (first && !/[A-Za-z_{]/.test(first[0])) return null;
  const startCol = (code[i] ?? "").length - m[2]!.length;
  return headAt([(code[i] ?? "").slice(startCol), ...code.slice(i + 1, i + 80)].join("\n"), [(raw[i] ?? "").slice(startCol), ...raw.slice(i + 1, i + 80)].join("\n"));
}

// Sticky patterns: `lastIndex` is set before each use.
const HEAD_BRACE = new RegExp(String.raw`(?:(${IDENT})\s*@\s*)?\{`, "y");
const HEAD_BIND = new RegExp(String.raw`@\s*(${IDENT})`, "y");
const HEAD_PARAM = new RegExp(String.raw`^\s*(${IDENT})\s*(?:\?\s*([\s\S]*?))?\s*$`);
const HEAD_ARG = new RegExp(String.raw`(${IDENT})\s*:(?![:/])`, "y");
const HEAD_NEXT = new RegExp(String.raw`\s*(?:(?:${IDENT})\s*@\s*\{|\{[^{}]*\}\s*:|${IDENT}\s*:(?![:/]))`, "y");

/** The function head at the start of `codeText` (`rawText` has the same columns, strings kept for defaults). */
function headAt(codeText: string, rawText: string): Head | null {
  const params: ParamInfo[] = [];
  let p = 0;
  for (let arg = 0; arg < 8; arg++) {
    while (/\s/.test(codeText[p] ?? "")) p++;
    HEAD_BRACE.lastIndex = p;
    const brace = HEAD_BRACE.exec(codeText);
    if (brace) {
      const open = p + brace[0].length - 1;
      const q = matchingBracket(codeText, open, { pair: "{}" });
      if (q < 0) return null;
      let after = q + 1;
      while (/\s/.test(codeText[after] ?? "")) after++;
      HEAD_BIND.lastIndex = after;
      const bind = HEAD_BIND.exec(codeText);
      if (bind) { after += bind[0].length; while (/\s/.test(codeText[after] ?? "")) after++; }
      if (codeText[after] !== ":" || codeText[after + 1] === ":" || codeText[after + 1] === "/") return null;
      for (const part of splitTopLevelCommas(rawText.slice(open + 1, q))) {
        const pm = HEAD_PARAM.exec(part.replace(/#.*$/gm, ""));
        if (pm) params.push({ name: pm[1]!, type: null, defaultValue: pm[2]?.trim() || null });
      }
      p = after + 1;
    } else {
      HEAD_ARG.lastIndex = p;
      const im = HEAD_ARG.exec(codeText);
      if (!im) break;
      params.push({ name: im[1]!, type: null, defaultValue: null });
      p += im[0].length;
    }
    // A curried function continues with another head; stop at the first that is not one.
    HEAD_NEXT.lastIndex = p;
    if (!HEAD_NEXT.test(codeText)) break;
  }
  return params.length || /^\s*\{/.test(codeText) ? { params } : null;
}

/** Where a binding that starts at line `i` ends: the line of the `;` that closes it, counting brackets and `let … in`. */
function bindingEnd(code: readonly string[], i: number): number {
  const m = BINDING.exec(code[i] ?? "");
  let nest = 0;
  for (let l = i; l < code.length; l++) {
    const text = l === i ? (code[l] ?? "").slice((code[l] ?? "").length - m![2]!.length) : (code[l] ?? "");
    const re = /[{(\[]|[})\]]|;|(?<![\w'.-])(?:let|in)(?![\w'-])/g;
    let t: RegExpExecArray | null;
    while ((t = re.exec(text)) !== null) {
      const w = t[0];
      if (w === "{" || w === "(" || w === "[" || w === "let") nest++;
      else if (w === "}" || w === ")" || w === "]" || w === "in") { if (--nest < 0) return l + 1; }
      else if (nest === 0) return l + 1;
    }
  }
  return code.length;
}

/** Every function binding's block: 0-based start line → 1-based end line. */
function blockEnds(lines: readonly string[]): ReadonlyMap<number, number> {
  const memo = memoOf(lines);
  if (memo.ends) return memo.ends;
  const code = memo.code;
  const ends = new Map<number, number>();
  for (let i = 0; i < code.length; i++) {
    if (!BINDING.test(code[i]!)) continue;
    if (functionHead(lines, i)) ends.set(i, bindingEnd(code, i));
  }
  memo.ends = ends;
  return ends;
}

const FUNCTION = new RegExp(String.raw`^\s*(?:${IDENT}\.)*(${IDENT})\s*=(?!=)\s*(?=$|[{\w])`);

/** Names that are keywords, never callees. */
const KEYWORDS = new Set(["let", "in", "if", "then", "else", "with", "assert", "rec", "inherit", "or", "import", "builtins", "true", "false", "null"]);

const APPLIED = new RegExp(String.raw`(?<![\w'./~-])(${IDENT}(?:\.${IDENT})*)(?=[ \t]+(?:[{(\["./\w<-]|\$\{))`);

/** One call pattern: an applied name (`mkImage { … }`, `common.mkImage x`). The filter against what the file knows is `postProcess`. */
const APPLICATION: CallPattern = {
  pattern: APPLIED,
  buildName: (m) => ({ name: m[1]!, leafName: m[1]!.slice(m[1]!.lastIndexOf(".") + 1) }),
  replacesBaseline: true,
};

/** `x = import …` / `x = (import …`: the name the import is bound to, ending the text before it. */
const BOUND = new RegExp(String.raw`(?:^|[;\s{])(${IDENT})\s*=\s*\(?\s*$`);

function importOf(code: string, i: number, imports: ImportInfo[]): void {
  const re = /\b(import|callPackages?)\s+(\.{1,2}\/[\w./+-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    let source = m[2]!.replace(/\/\.$/, "/").replace(/(?<!\/)\/+$/, "");
    if (!/\.nix$/.test(source)) source += "/default.nix";
    const before = code.slice(0, m.index);
    const bound = m[1] === "import" ? BOUND.exec(before) : null;
    const inherited = m[1] === "import" && /\binherit\s*\(\s*$/.test(before) ? /^[^)]*\)\s*([^;]*);/.exec(code.slice(m.index + m[0].length)) : null;
    const specifiers = inherited ? inherited[1]!.trim().split(/\s+/).filter(Boolean) : bound ? [bound[1]!] : [];
    imports.push({ source, specifiers, isDefault: false, isNamespace: !inherited && specifiers.length > 0, isType: false, line: i + 1 });
  }
}

/** The imports the file declares, with the names they bind. */
function nixImports(lines: readonly string[]): ImportInfo[] {
  const out: ImportInfo[] = [];
  codeLines(lines).forEach((l, i) => importOf(l, i, out));
  return out;
}

/** File inputs that are the package set or the module system, not the importer's own functions. */
const NOT_PROJECT_INPUT = new Set(["pkgs", "lib", "stdenv", "config", "options", "inputs", "self", "super", "prev", "final", "nixpkgs", "system", "modulesPath", "builtins"]);

/** What the file's own text binds, read once per lines array: its inputs, and the names its imports and `inherit`s bind. */
function fileNames(lines: readonly string[]): { roots: ReadonlySet<string>; bare: readonly string[] } {
  const memo = memoOf(lines);
  if (memo.names) return memo.names;
  const roots = new Set<string>();
  const bare: string[] = [];
  // The file's own inputs (`{ common, packages }:`) are what its importer hands in: `common.mkImage` is a call of a project function.
  const head = headAt(memo.codeText, memo.rawText);
  for (const prm of head?.params ?? []) if (!NOT_PROJECT_INPUT.has(prm.name)) roots.add(prm.name);
  for (const imp of nixImports(lines)) for (const s of imp.specifiers) if (imp.isNamespace) roots.add(s); else bare.push(s);
  for (const m of memo.codeText.matchAll(/\binherit\s*\(\s*([\w'-]+)\s*\)\s*([^;]*);/g)) {
    if (roots.has(m[1]!)) for (const n of m[2]!.trim().split(/\s+/)) if (n) bare.push(n);
  }
  return (memo.names = { roots, bare });
}

/** Names the file binds from imports: `x = import ./x.nix`, `inherit (import ./x.nix) a b;`, `inherit (x) a b;`. */
function knownNames(lines: readonly string[], fns: readonly FunctionInfo[]): { bare: Set<string>; roots: ReadonlySet<string> } {
  const { roots, bare } = fileNames(lines);
  return { bare: new Set([...fns.map((f) => f.name), ...bare]), roots };
}

/** Drops the calls whose callee the file does not know: a builtin, `pkgs.*`, `lib.*`, a parameter, a list item. */
function keepKnownCalls(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  const { bare, roots } = knownNames(lines, fns.filter((f) => f.name !== "<setup>"));
  for (const f of fns) {
    f.calls = f.calls.filter((c) => {
      if (KEYWORDS.has(c.name)) return false;
      const dot = c.name.indexOf(".");
      if (dot < 0) return bare.has(c.name);
      // `p.pkgs.linkFarm`, `x.lib.mapAttrs`: a member of the package set, whoever hands the set in.
      return roots.has(c.name.slice(0, dot)) && !c.name.split(".").some((seg) => NOT_PROJECT_INPUT.has(seg));
    });
  }
}

export const nixSpec: RegexLangSpec = {
  language: "nix",
  extensions: [".nix"],
  lineCommentPrefixes: ["#"],
  topLevelCalls: true,
  blockEnds,
  callSourceLines: callLines,
  functionPatterns: [{ pattern: FUNCTION, accept: (lines, i) => functionHead(lines, i) !== null }],
  classPatterns: [],
  importPatterns: [],
  extractImports: nixImports,
  callPatterns: [APPLICATION],
  extractParams: (lines, i) => functionHead(lines, i)?.params,
  postProcessFunctions: (lines, fns) => {
    keepKnownCalls(lines, fns);
    return fns;
  },
  // Runs after the file's `<setup>` exists (postProcessFunctions runs before it): the same filter, for its calls.
  extractValueFlow: (lines, analysis) => keepKnownCalls(lines, analysis.functions),
};
