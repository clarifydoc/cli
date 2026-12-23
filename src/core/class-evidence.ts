import type { FileAnalysis, PackageBlock } from "../types/analysis.js";

/**
 * Where classes are looked up by namespace (`classNamesByEvidence`): the full, lower-cased name a class `written` in
 * `analysis` means — as written when it starts with the separator, else through the import that binds its first
 * segment, else the file's own namespace (the class around `line` where a file opens several).
 */
export function evidenceFullName(analysis: FileAnalysis, sep: string, written: string, line = 0): string {
  let full: string;
  if (written.startsWith(sep)) full = written.slice(sep.length);
  else {
    const segments = written.split(sep);
    const bound = analysis.imports.find((i) => i.isType && i.specifiers.includes(segments[0]!));
    // A file opening several namespaces records each class's own: the caller's is the class around the call.
    const around = analysis.classes.some((c) => c.namespace) ? analysis.classes.find((c) => c.line <= line && line <= c.endLine) : undefined;
    const ns = around ? around.namespace : analysis.declaredNamespace;
    full = bound ? [bound.source, ...segments.slice(1)].join(sep) : ns ? `${ns}${sep}${written}` : written;
  }
  return full.toLowerCase();
}

/** True when `other` declares a class named `simple` (lower-cased) whose namespace spells `full` (from `evidenceFullName`). */
export function declaresEvidenceName(other: FileAnalysis | undefined, sep: string, simple: string, full: string): boolean {
  // The class's own namespace where the file states one per class; else the file's.
  const named = other?.classes.some((c) => c.namespace) ? other.classes.filter((c) => c.name.toLowerCase() === simple) : [];
  const spaces = named.length > 0 ? named.map((c) => c.namespace) : [other?.declaredNamespace];
  return spaces.some((ns) => (ns ? `${ns}${sep}${simple}` : simple).toLowerCase() === full);
}

/**
 * The files among `files` declaring the class a stated namespace path names (`ParamInfo.typePath`: `\League\Cup\Fixture`,
 * `Cup\Fixture`), read against `analysis` as `evidenceFullName` reads a written name: a namesake of another namespace
 * is never in the answer, so an empty one says no project class bears that path. `line` says where it is written, for a
 * file that opens several namespaces.
 */
export function filesByTypePath(analysis: FileAnalysis, sep: string, typePath: string, files: readonly string[], analysisOf: (file: string) => FileAnalysis | undefined, line = 0): string[] {
  const simple = typePath.slice(typePath.lastIndexOf(sep) + 1).toLowerCase();
  const full = evidenceFullName(analysis, sep, typePath, line);
  return files.filter((f) => declaresEvidenceName(analysisOf(f), sep, simple, full));
}

/**
 * The package the declaration at `line` of `analysis` belongs to: the innermost of the file's `packageBlocks` holding
 * the line, else the file's `packageName` ("" for none).
 */
export function packageAt(analysis: FileAnalysis | undefined, line: number | undefined): string {
  if (!analysis) return "";
  let best: PackageBlock | undefined;
  if (line !== undefined) for (const b of analysis.packageBlocks ?? []) if (b.line <= line && line <= b.endLine && (!best || b.line >= best.line)) best = b;
  return best?.name ?? analysis.packageName ?? "";
}

/** The package or namespace a declaration of `analysis` belongs to ("" for none); `line`, where it stands, is asked only of a file with several. */
export function declaredPackageAt(analysis: FileAnalysis | undefined, line: () => number | undefined): string {
  return analysis?.packageBlocks ? packageAt(analysis, line()) : analysis?.packageName ?? analysis?.declaredNamespace ?? "";
}
