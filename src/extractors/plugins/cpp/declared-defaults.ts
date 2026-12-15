/**
 * Defaults an earlier declaration gives a definition's parameters: `Status Sign(Name n, int years = 3);` in a header (or a
 * prototype above the definition in its own file) and `Status Sign(Name n, int years) { … }` in the source file. The
 * definition's own text states no default, so the linker's arity check would read a one-argument call as unfit.
 *
 * The pass marks each such parameter `optional` in memory for the run (never in per-file JSON: the join depends on the
 * header's text, so a cached source file would go stale when only the header moves). A definition pairs with a declaration
 * of its name and the same parameter types, in its own file (above it) or in a header it includes; a method only with a
 * declaration inside the header's class of that name, a free function only with one outside every class.
 */

import { readTextFile } from "../../../core/read-text-file.js";
import { insideRoot } from "../../../core/inside-root.js";
import type { FileAnalysis, FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../../../types/language-plugin.js";
import { cppOverloadTypeKey, keyedParamType } from "./arg-kinds.js";
import { splitBracketedArgs } from "../shared/regex-base.js";
import { resolveImport } from "./header-pairs.js";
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

/** Whether the text after a parameter list ends a declaration (`;`, `= 0;`, `= default;`) and not a definition. */
function endsDeclaration(text: string, from: number): boolean {
  const stop = Math.min(text.length, from + MAX_TAIL);
  for (let i = from; i < stop; i++) {
    const c = text[i]!;
    if (c === ";") return true;
    if (c === "{" || c === "}" || c === ")" || c === ",") return false;
    if (c === ":") { if (text[i + 1] === ":") { i++; continue; } return false; }
    if (c === "=") return /^=\s*(?:0|default|delete)\b/.test(text.slice(i, i + 24));
    if (c === "(") { // `noexcept(true)`, an attribute: skip the balanced group
      let depth = 0;
      for (; i < stop; i++) { if (text[i] === "(") depth++; else if (text[i] === ")" && --depth === 0) break; }
    }
  }
  return false;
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

/**
 * Every bodyless declaration of `text` whose name and parameter text `wanted` accepts (one linear scan, as
 * `declarationsWithDefaults`). A statement calling a function (`play(n);` in a body) reads the same: a caller keeps only those
 * outside every function and class it knows of.
 */
export function bodylessDeclarations(text: string, wanted: (name: string, inner: string) => boolean): Array<DefaultedDeclaration & { inner: string }> {
  const out: Array<DefaultedDeclaration & { inner: string }> = [];
  const n = text.length;
  let line = 1;
  let name = "";
  let lineStart = true;
  for (let i = 0; i < n;) {
    const c = text[i]!;
    if (c === "\n") { line++; i++; lineStart = true; name = ""; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (c === "#" && lineStart) { // a directive, with its backslash continuations
      for (; i < n && text[i] !== "\n"; i++) if (text[i] === "\\" && text[i + 1] === "\n") { i++; line++; }
      continue;
    }
    lineStart = false;
    const lit = skipLiteral(text, i);
    if (lit !== i) { for (let k = i; k < lit; k++) if (text[k] === "\n") line++; i = lit; continue; }
    if (isIdStart(c)) {
      let e = i + 1;
      while (e < n && isIdPart(text[e]!)) e++;
      name = text.slice(i, e);
      i = e;
      continue;
    }
    if (c !== "(" || !name || NOT_A_NAME.has(name)) { name = ""; i++; continue; }
    // The balanced parameter list, read once.
    const open = i;
    const startLine = line;
    let depth = 0;
    let k = open;
    for (; k < n && k - open < MAX_PARAMS_TEXT; k++) {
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
    const inner = text.slice(open + 1, k);
    const declared = name;
    name = "";
    if (!wanted(declared, inner) || !endsDeclaration(text, i)) continue;
    const params = splitBracketedArgs(inner).map((p) => cppSpec.parseParam!(p)).filter((p): p is ParamInfo => !!p);
    out.push({ name: declared, line: startLine, params, inner });
  }
  return out;
}

const keyOf = (params: readonly ParamInfo[]): string => params.map((p) => cppOverloadTypeKey(keyedParamType(p)) || "_").join(",");

/** The line spans of the classes of `a` that declare methods (not out-of-line stubs), only those named `name` when given. */
const classSpans = (a: FileAnalysis, name?: string): Array<[number, number]> => a.classes.filter((c) => !c.extension && (name === undefined || c.name === name)).map((c) => [c.line, c.endLine]);

export const cppDeclaredDefaultsPass: ProjectPass = {
  label: "C++ declared defaults",
  async run(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<number> {
    const cpp = analyses.filter((a) => a.language === "cpp");
    if (cpp.length === 0) return 0;
    const byPath = new Map(cpp.map((a) => [a.filePath, a]));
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
      for (const fn of a.functions) if (fn.params.length > 0 && !fn.localTo) defs.push({ fn });
      for (const c of a.classes) if (c.extension) for (const m of c.methods) if (m.params.length > 0) defs.push({ fn: m, owner: c.name });
      const open = defs.filter(({ fn }) => fn.params.some((p) => p.defaultValue == null && !p.optional && !p.variadic));
      if (open.length === 0) continue;
      const sources = [a.filePath];
      for (const imp of a.imports ?? []) {
        const hit = resolveImport(imp.source, a.filePath, byPath);
        if (hit && !sources.includes(hit)) sources.push(hit);
      }
      for (const src of sources) {
        const ix = await indexOf(src);
        if (ix.size === 0) continue;
        const holder = byPath.get(src)!;
        for (const { fn, owner } of open) {
          const found = ix.get(fn.name);
          if (!found) continue;
          const key = keyOf(fn.params);
          const spans = classSpans(holder, owner);
          for (const d of found) {
            if (d.params.length !== fn.params.length || keyOf(d.params) !== key) continue;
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
