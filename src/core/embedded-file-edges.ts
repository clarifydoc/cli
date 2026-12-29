import { posix } from "path";
import type { FileAnalysis } from "../types/analysis.js";
import { relativePath } from "./config-files.js";
import { ownValue } from "../extractors/shared/own-value.js";

/**
 * Edges from a file to the files it embeds at compile time (`FilePathRead.embedded`, stated by a plugin from
 * `include_str!("../data/banner.txt")` and its kin): the embedding file depends on the embedded one, so the data
 * file's blast radius names the code that carries it. The path is read beside the embedding file; one that leaves
 * the analysis, is absolute, a URL or holds a hole resolves nowhere (`relativePath`, shared with the config-file reads). A target counts when an analysis has it or `exists`
 * says it is on disk (`diskFileExists`, which refuses links, credentials and ignored files). The language is never
 * named here.
 */
export async function addEmbeddedFileEdges(
  componentGraph: Record<string, string[]>,
  analyses: readonly FileAnalysis[],
  exists: (file: string) => Promise<boolean>,
): Promise<void> {
  addFileEdges(componentGraph, await embeddedFiles(analyses, exists));
}

/** Each file with a file it embeds, as they are read. The disk is asked here and nowhere behind it. */
export async function embeddedFiles(analyses: readonly FileAnalysis[], exists: (file: string) => Promise<boolean>): Promise<Array<[file: string, embedded: string]>> {
  const pairs: Array<[string, string]> = [];
  const analyzed = new Set<string>();
  let any = false;
  for (const a of analyses) {
    analyzed.add(a.filePath);
    if (!any && a.filePathReads?.some((r) => r.embedded)) any = true;
  }
  if (!any) return pairs;
  for (const a of analyses) {
    for (const read of a.filePathReads ?? []) {
      if (!read.embedded) continue;
      const rel = relativePath(read.parts);
      if (!rel) continue;
      const dir = posix.dirname(a.filePath);
      const target = posix.normalize(dir === "." ? rel : `${dir}/${rel}`);
      if (target === ".." || target.startsWith("../") || target === a.filePath) continue;
      if (!analyzed.has(target) && !(await exists(target))) continue;
      pairs.push([a.filePath, target]);
    }
  }
  return pairs;
}

/** An edge for each pair that has none yet. */
export function addFileEdges(componentGraph: Record<string, string[]>, pairs: ReadonlyArray<readonly [file: string, target: string]>): void {
  for (const [file, target] of pairs) {
    const deps = ownValue(componentGraph, file) ?? (componentGraph[file] = []);
    if (!deps.includes(target)) deps.push(target);
  }
}
