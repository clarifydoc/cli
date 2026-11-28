/**
 * Pair each out-of-line C++ method definition with the declaration in an included header
 * (`FunctionInfo.pairedWith`), by name + normalized parameter types + owning class path.
 * Ids stay `file::symbol`; this is the join. Header prototypes are not ClassInfo methods
 * (they would steal links from the .cpp definition), so the pass re-reads the header text
 * for the prototype line. Refuse `..` / absolute includes when resolving import paths.
 */

import { posix } from "node:path";
import { readTextFile } from "../../../core/read-text-file.js";
import { insideRoot } from "../../../core/inside-root.js";
import type { FileAnalysis, FunctionInfo } from "../../../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../../../types/language-plugin.js";
import { cppOverloadTypeKey } from "./arg-kinds.js";
import { extractParamsFromDeclaration } from "../shared/regex-base.js";
import { escapeRegex } from "../shared/path-utils.js";
import { cppSpec } from "./index.js";

/** Parameter list folded the same way for a header declaration and a `.cpp` definition. */
function paramKey(fn: FunctionInfo): string {
  return (fn.params ?? []).map((p) => cppOverloadTypeKey(p.type ?? "") || "_").join(",");
}

function paramKeyFromTypes(types: readonly (string | null | undefined)[]): string {
  return types.map((t) => cppOverloadTypeKey(t ?? "") || "_").join(",");
}

/** Resolve an import source to an analysis file path among `byPath`, unique-or-nothing. */
function resolveImport(source: string, fromFile: string, byPath: Map<string, FileAnalysis>): string | undefined {
  const cleaned = source.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || cleaned.includes("\0") || /^[\\/]/.test(cleaned) || /^[A-Za-z]:/.test(cleaned)) return undefined;
  if (cleaned.split("/").some((s) => s === "..")) return undefined;
  const dir = posix.dirname(fromFile);
  const beside = posix.normalize(posix.join(dir, cleaned));
  if (byPath.has(beside)) return beside;
  if (byPath.has(cleaned)) return cleaned;
  const ends = [...byPath.keys()].filter((f) => f === cleaned || f.endsWith("/" + cleaned));
  return ends.length === 1 ? ends[0] : undefined;
}

/** Prototype lines inside a class body: name, line, param key. */
function prototypesInClass(lines: readonly string[], clsLine: number, clsEnd: number, method: string): Array<{ line: number; key: string }> {
  const out: Array<{ line: number; key: string }> = [];
  let depth = 0;
  let opened = false;
  const nameRe = new RegExp(String.raw`(?:^|[\s*&~>])${escapeRegex(method)}\s*\(`);
  for (let i = clsLine - 1; i < Math.min(clsEnd, lines.length); i++) {
    const line = lines[i]!;
    for (const ch of line) {
      if (ch === "{") { depth++; opened = true; }
      else if (ch === "}") depth--;
    }
    if (!opened || depth !== 1) continue;
    if (!nameRe.test(line) || !/;\s*(?:\/\/.*)?$/.test(line) || /\bvirtual\b.*=\s*0\s*;/.test(line)) continue;
    if (/\b(?:if|for|while|switch|return)\b/.test(line)) continue;
    const params = extractParamsFromDeclaration(lines as string[], i, method, cppSpec.parseParam);
    out.push({ line: i + 1, key: paramKeyFromTypes(params.map((p) => p.type)) });
  }
  return out;
}

/**
 * For each out-of-line definition (a method of an `extension` stub), pair it with the unique
 * prototype of the same name and parameter key in a header the definition's file includes.
 */
export const cppHeaderPairsPass: ProjectPass = {
  label: "C++ header pairs",
  async run(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<number> {
    const cpp = analyses.filter((a) => a.language === "cpp" || a.language === "c");
    if (cpp.length === 0) return 0;
    const byPath = new Map(cpp.map((a) => [a.filePath, a]));
    const textOf = new Map<string, string[]>();
    const readLines = async (rel: string): Promise<string[] | undefined> => {
      if (textOf.has(rel)) return textOf.get(rel);
      const abs = insideRoot(ctx.projectRoot, rel);
      if (!abs) return undefined;
      try {
        const text = await readTextFile(abs);
        const lines = text.split(/\r?\n/);
        textOf.set(rel, lines);
        return lines;
      } catch {
        return undefined;
      }
    };
    let paired = 0;
    for (const a of cpp) {
      const included = new Set<string>();
      for (const imp of a.imports ?? []) {
        const hit = resolveImport(imp.source, a.filePath, byPath);
        if (hit) included.add(hit);
      }
      if (included.size === 0) continue;
      for (const stub of a.classes.filter((c) => c.extension)) {
        for (const def of stub.methods) {
          if (def.pairedWith) continue;
          const key = paramKey(def);
          const hits: Array<{ file: string; line: number }> = [];
          for (const header of included) {
            const h = byPath.get(header);
            if (!h) continue;
            const cls = h.classes.find((c) => c.name === stub.name && !c.extension);
            if (!cls) continue;
            const lines = await readLines(header);
            if (!lines) continue;
            for (const proto of prototypesInClass(lines, cls.line, cls.endLine, def.name)) {
              if (proto.key === key) hits.push({ file: header, line: proto.line });
            }
          }
          if (hits.length !== 1) continue;
          const hit = hits[0]!;
          def.pairedWith = { file: hit.file, line: hit.line };
          paired++;
        }
      }
    }
    return paired;
  },
};

/** Exported for tests: the parameter key a pair must share. */
export function cppPairParamKey(fn: FunctionInfo): string {
  return paramKey(fn);
}
