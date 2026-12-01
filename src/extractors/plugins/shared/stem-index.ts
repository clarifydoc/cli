import { posix } from "node:path";

const indexes = new WeakMap<ReadonlySet<string>, Map<RegExp, Map<string, string[]>>>();

/**
 * Every file of the run that `claim` matches, by its upper-cased stem (the base name without the matched extension),
 * built once per file set and claim. A language whose members are named by stem (a COBOL copybook, a JCL procedure)
 * looks a name up here.
 */
export function stemIndex(files: ReadonlySet<string>, claim: RegExp): Map<string, string[]> {
  let byClaim = indexes.get(files);
  if (!byClaim) indexes.set(files, (byClaim = new Map()));
  let index = byClaim.get(claim);
  if (!index) {
    index = new Map();
    for (const file of files) {
      if (!claim.test(file)) continue;
      const stem = posix.basename(file).replace(claim, "").toUpperCase();
      const list = index.get(stem);
      if (list) list.push(file);
      else index.set(stem, [file]);
    }
    byClaim.set(claim, index);
  }
  return index;
}

/** The one candidate that is not `self`, or null when there are none or several (a name is never guessed). */
export function uniqueOther(candidates: readonly string[] | undefined, self: string): string | null {
  const hits = (candidates ?? []).filter((f) => f !== self);
  return hits.length === 1 ? hits[0]! : null;
}
