import { posix } from "node:path";

/** Extensions a copybook may carry; the stem is what `COPY` names. */
const COPYBOOK_EXTENSION = /\.(?:cpy|cbl|cob|copy)$/i;

const stems = new WeakMap<ReadonlySet<string>, Map<string, string[]>>();

/** Every COBOL file of the run by its upper-cased stem, once per file set. */
function stemIndex(files: ReadonlySet<string>): Map<string, string[]> {
  let index = stems.get(files);
  if (!index) {
    index = new Map();
    for (const file of files) {
      if (!/\.(?:cpy|cbl|cob)$/i.test(file)) continue;
      const stem = posix.basename(file).replace(COPYBOOK_EXTENSION, "").toUpperCase();
      const list = index.get(stem);
      if (list) list.push(file);
      else index.set(stem, [file]);
    }
    stems.set(files, index);
  }
  return index;
}

/**
 * The file a `COPY` names: the one COBOL file whose stem is the name, in any case (`COPY KIT.` and `COPY 'KIT.CPY'.`
 * are `kit.cpy` and `KIT.CPY`). A name two files answer to, or none, is no file — the copybook of another
 * environment is not guessed. A path (`COPY 'copy/KIT.CPY'`) is read by its last segment.
 */
export function resolveCopybook(importingFile: string, source: string, files: ReadonlySet<string>): string | null {
  const name = source.replace(/\\/g, "/").split("/").pop()!.replace(COPYBOOK_EXTENSION, "").toUpperCase();
  if (!name) return null;
  const hits = (stemIndex(files).get(name) ?? []).filter((f) => f !== importingFile);
  return hits.length === 1 ? hits[0]! : null;
}
