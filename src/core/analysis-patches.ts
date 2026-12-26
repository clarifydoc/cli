import type { FileAnalysis } from "../types/analysis.js";

/**
 * A fact of a file's analysis that only the whole project tells, by the place of its record: the names an import really
 * binds, or the class an out-of-line part belongs to. The pass that finds it writes nothing: it works on `withPatches`,
 * and its caller puts the list into the analyses every later pass reads (`applyPatches`).
 */
export type AnalysisPatch =
  | { file: string; /** The place in `FileAnalysis.imports`. */ import: number; specifiers: string[] }
  | { file: string; /** The place in `FileAnalysis.classes`. */ class: number; name: string; namespace: string };

/** Writes the patches into the records themselves: closures made before still hold those. */
export function applyPatches(analyses: readonly FileAnalysis[], patches: readonly AnalysisPatch[]): void {
  if (patches.length === 0) return;
  const at = new Map(analyses.map((a) => [a.filePath, a]));
  for (const patch of patches) {
    const a = at.get(patch.file)!;
    if ("import" in patch) a.imports[patch.import]!.specifiers = [...patch.specifiers];
    else Object.assign(a.classes[patch.class]!, { name: patch.name, namespace: patch.namespace });
  }
}

/** The analyses with the patches in them: a new record for each patched one and what holds it, every other object as it is. */
export function withPatches(analyses: readonly FileAnalysis[], patches: readonly AnalysisPatch[]): FileAnalysis[] {
  const byFile = new Map<string, AnalysisPatch[]>();
  for (const patch of patches) (byFile.get(patch.file) ?? byFile.set(patch.file, []).get(patch.file)!).push(patch);
  return analyses.map((a) => {
    const own = byFile.get(a.filePath);
    if (!own) return a;
    const imports = [...a.imports];
    const classes = [...a.classes];
    for (const patch of own) {
      if ("import" in patch) imports[patch.import] = { ...imports[patch.import]!, specifiers: patch.specifiers };
      else classes[patch.class] = { ...classes[patch.class]!, name: patch.name, namespace: patch.namespace };
    }
    return { ...a, imports, classes };
  });
}
