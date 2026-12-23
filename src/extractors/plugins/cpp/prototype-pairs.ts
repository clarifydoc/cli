/**
 * Pair each free function a file defines with its prototype in a header the file includes, where that header defines a
 * function of the same name and namespace too: `bool Store(Tag t, uint64_t v);` beside `inline bool Store(Tag t, int64_t v)
 * { return Store(t, static_cast<uint64_t>(v)); }` in the header, and `bool Store(Tag t, uint64_t v) { … }` in the source
 * file. Only there is the prototype an overload of a group the header's own calls choose from: the definition's
 * `FunctionInfo.pairedWith` names the prototype line, and core's overload pass takes the definition as the overload
 * declared there.
 *
 * Set in memory every run (any stale value cleared first), never written to per-file JSON: the join depends on the header's
 * text. No symbol links: a free function's declaration is no join a trace needs. A prototype pairs by name and parameter
 * types (`cppOverloadTypeKey` folded, a pointer kept), outside every function and class of the header (a call statement in
 * a body reads like a declaration), and only where exactly one prototype of the included headers fits. Namespaces: the
 * prototype sits in the definition's namespace (`namespacesByLine`; none in an anonymous one), and every body of the name
 * in the header does too: core's overload group is the header's name, whatever namespace a call is written in, so a
 * wrapper of another namespace would reach the definition through it.
 */

import { readTextFile } from "../../../core/read-text-file.js";
import { insideRoot } from "../../../core/inside-root.js";
import type { FileAnalysis, FunctionInfo } from "../../../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../../../types/language-plugin.js";
import { paramKey } from "./arg-kinds.js";
import { namespacesByLine } from "./classes.js";
import { bodylessDeclarations } from "./declared-defaults.js";
import { includeTargets, resolveInclude } from "./header-pairs.js";

/** The free functions of the file (no nested one, `localTo`; methods are not in `functions`) by name. */
function freeFunctionsByName(a: FileAnalysis): Map<string, FunctionInfo[]> {
  const out = new Map<string, FunctionInfo[]>();
  for (const fn of a.functions) if (!fn.localTo) (out.get(fn.name) ?? out.set(fn.name, []).get(fn.name)!).push(fn);
  return out;
}

export const cppPrototypePairsPass: ProjectPass = {
  label: "C++ prototype pairs",
  async run(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<number> {
    const cpp = analyses.filter((a) => a.language === "cpp" || a.language === "c");
    // What the header pairs found (a member read as a namespace's function) stays: that pass clears the stale ones of both.
    for (const a of cpp) for (const fn of a.functions) if (!fn.pairedWith?.member) delete fn.pairedWith;
    if (cpp.length === 0) return 0;
    const targets = includeTargets(cpp);
    const namesOf = new Map<FileAnalysis, Map<string, FunctionInfo[]>>();
    const named = (a: FileAnalysis): Map<string, FunctionInfo[]> => namesOf.get(a) ?? namesOf.set(a, freeFunctionsByName(a)).get(a)!;
    /** Per header: name → its prototypes (line, parameter key, namespace), outside every function and class of the header. */
    const prototypes = new Map<string, Map<string, Array<{ line: number; key: string; ns: string }>>>();
    const prototypesOf = async (header: FileAnalysis): Promise<Map<string, Array<{ line: number; key: string; ns: string }>>> => {
      let found = prototypes.get(header.filePath);
      if (found) return found;
      found = new Map();
      prototypes.set(header.filePath, found);
      const names = named(header);
      const abs = insideRoot(ctx.projectRoot, header.filePath);
      if (names.size === 0 || !abs) return found;
      let text: string;
      try { text = await readTextFile(abs); } catch { return found; }
      // The lines a function or class of the header covers (1-based).
      const lines = text.split("\n");
      const covered = new Uint8Array(lines.length + 2);
      for (const span of [...header.functions, ...header.classes]) covered.fill(1, span.line, Math.min(span.endLine ?? span.line, covered.length - 1) + 1);
      const anonymous: boolean[] = [];
      const nsAt = namespacesByLine(lines, anonymous);
      for (const d of bodylessDeclarations(text, (name) => names.has(name))) {
        if (covered[d.line] || anonymous[d.line - 1]) continue;
        (found.get(d.name) ?? found.set(d.name, []).get(d.name)!).push({ line: d.line, key: paramKey(d.params), ns: nsAt[d.line - 1] ?? "" });
      }
      return found;
    };
    let paired = 0;
    for (const a of cpp) {
      // A definition inside an anonymous namespace (`scopeNamespace`) is the file's own: no header declares it.
      const defs = a.functions.filter((fn) => !fn.localTo && !fn.scopeNamespace && !fn.pairedWith && fn.params.length > 0);
      if (defs.length === 0) continue;
      const headers: FileAnalysis[] = [];
      for (const imp of a.imports ?? []) {
        const hit = resolveInclude(imp.source, a.filePath, targets);
        if (hit && hit !== a.filePath && !headers.some((h) => h.filePath === hit)) headers.push(targets.byPath.get(hit)!);
      }
      if (headers.length === 0) continue;
      for (const fn of defs) {
        const key = paramKey(fn.params);
        const ns = fn.namespace ?? "";
        const hits: Array<{ file: string; line: number }> = [];
        for (const h of headers) {
          const own = named(h).get(fn.name);
          // The header defines the name in the definition's namespace alone, and no body of the same parameters.
          if (!own?.every((f) => (f.namespace ?? "") === ns) || own.some((f) => paramKey(f.params) === key)) continue;
          for (const p of (await prototypesOf(h)).get(fn.name) ?? []) if (p.key === key && p.ns === ns) hits.push({ file: h.filePath, line: p.line });
        }
        if (hits.length !== 1) continue;
        fn.pairedWith = hits[0]!;
        paired++;
      }
    }
    return paired;
  },
};
