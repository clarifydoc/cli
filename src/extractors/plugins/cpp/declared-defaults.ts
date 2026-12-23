/**
 * Defaults an earlier declaration gives a definition's parameters: `Status Sign(Name n, int years = 3);` in a header (or a
 * prototype above the definition in its own file) and `Status Sign(Name n, int years) { … }` in the source file. The
 * definition's own text states no default, so the linker's arity check would read a one-argument call as unfit.
 *
 * The pass marks each such parameter `optional` in memory for the run (never in per-file JSON: the join depends on the
 * header's text, so a cached source file would go stale when only the header moves). A definition pairs with a declaration
 * of its name and the same parameter types, in its own file (above it) or in a header it includes; a method only with a
 * declaration inside the header's class of that name, a free function only with one outside every class. A member the header
 * pairs found among the free functions (`pairedWith.member`) is a method.
 */

import { readTextFile } from "../../../core/read-text-file.js";
import { insideRoot } from "../../../core/inside-root.js";
import type { FileAnalysis, FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../../../types/language-plugin.js";
import { paramKey } from "./arg-kinds.js";
import { splitBracketedArgs } from "../shared/regex-base.js";
import { includeTargets, resolveInclude } from "./header-pairs.js";
import { cppSpec } from "./index.js";

/** A bodyless declaration with at least one default value. */
interface DefaultedDeclaration { name: string; line: number; params: ParamInfo[] }

/** A parameter list longer than this is left unread (a macro or a stray parenthesis). */
const MAX_PARAMS_TEXT = 1500;
/** How far past the closing parenthesis the tail (`const noexcept;`, `-> T;`) is read to tell a declaration from a definition. */
const MAX_TAIL = 400;
const NOT_A_NAME = new Set(["if", "while", "for", "switch", "return", "sizeof", "alignof", "decltype", "catch", "operator", "noexcept", "static_assert", "requires", "defined"]);

const isIdStart = (c: string): boolean => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isIdPart = (c: string): boolean => isIdStart(c) || (c >= "0" && c <= "9");

/** The index past a comment, string or character literal opening at `at`, or `at` when none does. */
function skipLiteral(text: string, at: number): number {
  const c = text[at]!;
  if (c === "/" && text[at + 1] === "/") { const e = text.indexOf("\n", at); return e < 0 ? text.length : e; }
  if (c === "/" && text[at + 1] === "*") { const e = text.indexOf("*/", at + 2); return e < 0 ? text.length : e + 2; }
  if (c === '"' || c === "'") {
    let i = at + 1;
    while (i < text.length && text[i] !== c && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
    return Math.min(i + 1, text.length);
  }
  return at;
}

/**
 * The text after a parameter list up to where the declaration ends (`const`, `= 0`, `= default`, `= delete`, empty for a plain
 * `;`); null for a definition or anything else.
 */
function declarationTail(text: string, from: number): string | null {
  const next = /\S/.exec(text.slice(from, from + MAX_TAIL))?.[0];
  if (!next || !/[\w;=&[-]/.test(next)) return null;
  const stop = Math.min(text.length, from + MAX_TAIL);
  for (let i = from; i < stop; i++) {
    const c = text[i]!;
    if (c === ";") return text.slice(from, i).trim();
    if (c === "{" || c === "}" || c === ")" || c === ",") return null;
    if (c === ":") { if (text[i + 1] === ":") { i++; continue; } return null; }
    if (c === "=") {
      const value = /^=\s*(?:0|default|delete)\b/.exec(text.slice(i, i + 24));
      return value ? `${text.slice(from, i).trim()} ${value[0].replace(/\s+/g, " ")}`.trim() : null;
    }
    if (c === "(") { // `noexcept(true)`, an attribute: skip the balanced group
      let depth = 0;
      for (; i < stop; i++) { if (text[i] === "(") depth++; else if (text[i] === ")" && --depth === 0) break; }
    }
  }
  return null;
}

/**
 * Every bodyless declaration of `text` with a default value on some parameter: one linear scan (a parameter list is read once,
 * a comment, string or preprocessor line skipped). Lines are 1-based.
 */
export function declarationsWithDefaults(text: string): DefaultedDeclaration[] {
  return bodylessDeclarations(text, (_name, inner) => inner.includes("="))
    .filter((d) => d.params.some((p) => p.defaultValue != null && !p.defaultValue.startsWith("=")) && /(?<![=!<>])=(?!=)/.test(d.inner))
    .map(({ name, line, params }) => ({ name, line, params }));
}

/** What `bodylessDeclarations` reads of a declaration beside its name and parameters. */
export interface BodylessDeclaration extends DefaultedDeclaration {
  /** The parameter list as written. */
  inner: string;
  /** What follows the list: `const`, `= 0`, `= default`, `= delete`, … */
  tail: string;
  /** The innermost brace open around it, by its place in the `braces` the caller passed; -1 at file level. */
  block: number;
  /** Written after `friend`: no member of the class around it. */
  friend: boolean;
  /** Written after `static`: a member of the class itself, called on no object. */
  isStatic: boolean;
  /** Written after `explicit`: a constructor no conversion runs. `explicit(…)` and one a directive parts from its name say nothing. */
  isExplicit: boolean;
  /** Written under a template head of its own. */
  templated: boolean;
}

/**
 * Whether a name stands in an expression (`club.sign(`, `!sign(`, `return sign(`, `make<sign()>`), so it declares nothing:
 * `i` is the last character of the code in front of it, comments and directives left out (-1 for none).
 */
function inExpression(text: string, i: number): boolean {
  const c = text[i];
  if (c === undefined) return false;
  if (c === ">") return text[i - 1] === "-";
  if (isIdPart(c)) return /\b(?:return|throw|new|else|goto|case|co_return|co_yield|co_await)$/.test(text.slice(Math.max(0, i - 12), i + 1));
  return !/[;{}:&*)\]~/"]/.test(c);
}

/** The name an `operator` keyword at `from` (just past the word) opens (`operator+`, `operator()`, `operator bool`), and the index of its parameter list. */
function operatorName(text: string, from: number): { name: string; at: number } | null {
  let i = from;
  while (text[i] === " ") i++;
  if (text[i] === "(") {
    const close = /^\(\s*\)\s*/.exec(text.slice(i, i + 16));
    return close ? { name: "operator()", at: i + close[0].length } : null;
  }
  const head = text.slice(i, i + 80);
  const open = head.indexOf("(");
  const written = head.slice(0, open).trim();
  if (open < 0 || /[;{}\n]/.test(written)) return null;
  return { name: /^\W/.test(written) ? `operator${written.replace(/\s+/g, "")}` : `operator ${written.replace(/\s+/g, " ")}`, at: i + open };
}

/**
 * Every bodyless declaration of `text` whose name and parameter text `wanted` accepts (one linear scan, as
 * `declarationsWithDefaults`). A statement calling a function (`play(n);` in a body) reads the same: a caller keeps only those
 * outside every function and class it knows of, or those standing in a class's own block (`block`, with the lines of every
 * opening brace the scan met in `braces`). A destructor is `~Club`, an operator `operator+`.
 */
export function bodylessDeclarations(text: string, wanted: (name: string, inner: string) => boolean, braces: number[] = []): BodylessDeclaration[] {
  const out: BodylessDeclaration[] = [];
  const open: number[] = [];
  let friend = false;
  let templated = false;
  let isStatic = false;
  let isExplicit = false;
  const n = text.length;
  let line = 1;
  let name = "";
  /** The last character of code read, and of the code in front of `name`. */
  let last = -1;
  let before = -1;
  let lineStart = true;
  for (let i = 0; i < n;) {
    const c = text[i]!;
    if (c === "\n") { line++; i++; lineStart = true; name = ""; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (c === "#" && lineStart) { // a directive, with its backslash continuations
      for (; i < n && text[i] !== "\n"; i++) if (text[i] === "\\" && text[i + 1] === "\n") { i++; line++; }
      last = -1;
      isExplicit = false;
      continue;
    }
    lineStart = false;
    const lit = skipLiteral(text, i);
    if (lit !== i) { for (let k = i; k < lit; k++) if (text[k] === "\n") line++; if (c !== "/") last = lit - 1; i = lit; continue; }
    if (isIdStart(c)) {
      let e = i + 1;
      while (e < n && isIdPart(text[e]!)) e++;
      name = text.slice(i, e);
      before = last;
      if (name === "friend") friend = true;
      else if (name === "template") templated = true;
      else if (name === "static") isStatic = true;
      else if (name === "explicit") {
        let next = e;
        while (next < n && /\s/.test(text[next]!)) next++;
        isExplicit = text[next] !== "(";
      }
      else if (name === "operator") {
        const op = operatorName(text, e);
        if (op) { name = op.name; e = op.at; }
      } else if (text[i - 1] === "~") name = `~${name}`;
      i = e;
      last = e - 1;
      continue;
    }
    last = i;
    if (c === "{") { open.push(braces.length); braces.push(line); }
    else if (c === "}") open.pop();
    if (c === ";" || c === "{" || c === "}") friend = templated = isStatic = isExplicit = false;
    if (c !== "(" || !name || NOT_A_NAME.has(name)) { name = ""; i++; continue; }
    // The balanced parameter list, read once.
    const list = i;
    const startLine = line;
    let depth = 0;
    let k = list;
    for (; k < n && k - list < MAX_PARAMS_TEXT; k++) {
      const ch = text[k]!;
      if (ch === "\n") line++;
      else if (ch === "(") depth++;
      else if (ch === ")") { if (--depth === 0) break; }
      else {
        const after = skipLiteral(text, k);
        if (after !== k) { for (let q = k; q < after; q++) if (text[q] === "\n") line++; k = after - 1; }
      }
    }
    if (depth !== 0) { i = k; name = ""; continue; }
    i = k + 1;
    last = k;
    const inner = text.slice(list + 1, k);
    const declared = name;
    name = "";
    if (!wanted(declared, inner)) continue;
    const tail = declarationTail(text, i);
    if (tail === null || inExpression(text, before)) continue;
    const params = splitBracketedArgs(inner).map((p) => cppSpec.parseParam!(p)).filter((p): p is ParamInfo => !!p);
    out.push({ name: declared, line: startLine, params, inner, tail, block: open[open.length - 1] ?? -1, friend, templated, isStatic, isExplicit });
  }
  return out;
}

/** The line spans of the classes of `a` that declare methods (not out-of-line stubs), only those named `name` when given. */
const classSpans = (a: FileAnalysis, name?: string): Array<[number, number]> => a.classes.filter((c) => !c.extension && (name === undefined || c.name === name)).map((c) => [c.line, c.endLine]);

export const cppDeclaredDefaultsPass: ProjectPass = {
  label: "C++ declared defaults",
  async run(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<number> {
    const cpp = analyses.filter((a) => a.language === "cpp");
    if (cpp.length === 0) return 0;
    const targets = includeTargets(cpp);
    const indexed = new Map<string, Map<string, DefaultedDeclaration[]>>();
    const indexOf = async (rel: string): Promise<Map<string, DefaultedDeclaration[]>> => {
      let ix = indexed.get(rel);
      if (ix) return ix;
      ix = new Map();
      indexed.set(rel, ix);
      const abs = insideRoot(ctx.projectRoot, rel);
      if (!abs) return ix;
      let text: string;
      try { text = await readTextFile(abs); } catch { return ix; }
      if (!text.includes("=")) return ix;
      for (const d of declarationsWithDefaults(text)) (ix.get(d.name) ?? ix.set(d.name, []).get(d.name)!).push(d);
      return ix;
    };
    let changed = 0;
    for (const a of cpp) {
      // Definitions with a parameter no default covers: free functions and the methods of an out-of-line stub.
      const defs: Array<{ fn: FunctionInfo; owner?: string }> = [];
      for (const fn of a.functions) {
        const member = fn.pairedWith?.member;
        if (fn.params.length > 0 && !fn.localTo) defs.push(member ? { fn, owner: member.slice(0, member.lastIndexOf(".")) } : { fn });
      }
      for (const c of a.classes) if (c.extension) for (const m of c.methods) if (m.params.length > 0) defs.push({ fn: m, owner: c.name });
      const open = defs.filter(({ fn }) => fn.params.some((p) => p.defaultValue == null && !p.optional && !p.variadic));
      if (open.length === 0) continue;
      const sources = [a.filePath];
      for (const imp of a.imports ?? []) {
        const hit = resolveInclude(imp.source, a.filePath, targets);
        if (hit && !sources.includes(hit)) sources.push(hit);
      }
      for (const src of sources) {
        const ix = await indexOf(src);
        if (ix.size === 0) continue;
        const holder = targets.byPath.get(src)!;
        for (const { fn, owner } of open) {
          const found = ix.get(fn.name);
          if (!found) continue;
          const key = paramKey(fn.params);
          const spans = classSpans(holder, owner);
          for (const d of found) {
            if (d.params.length !== fn.params.length || paramKey(d.params) !== key) continue;
            if (src === a.filePath && d.line >= fn.line) continue;
            const inClass = spans.some(([s, e]) => d.line >= s && d.line <= e);
            if (owner === undefined ? inClass : !inClass) continue;
            let marked = false;
            d.params.forEach((p, j) => {
              const own = fn.params[j]!;
              if (p.defaultValue != null && own.defaultValue == null && !own.optional) { own.optional = true; marked = true; }
            });
            if (marked) changed++;
          }
        }
      }
    }
    return changed;
  },
};
