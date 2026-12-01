import { posix } from "node:path";

/** The JCL files the plugin claims: jobs (`.jcl`) and procedure members (`.prc`). */
const JCL_FILE = /\.(?:jcl|prc)$/i;
const PROCEDURE_FILE = /\.prc$/i;

const stems = new WeakMap<ReadonlySet<string>, Map<string, string[]>>();

/** Every JCL file of the run by its upper-cased stem, once per file set. */
function stemIndex(files: ReadonlySet<string>): Map<string, string[]> {
  let index = stems.get(files);
  if (!index) {
    index = new Map();
    for (const file of files) {
      if (!JCL_FILE.test(file)) continue;
      const stem = posix.basename(file).replace(JCL_FILE, "").toUpperCase();
      const list = index.get(stem);
      if (list) list.push(file);
      else index.set(stem, [file]);
    }
    stems.set(files, index);
  }
  return index;
}

/**
 * The member a step's `EXEC PROC=NAME` names: the one procedure file (`NAME.prc`) in any case; where the project holds
 * no `.prc` of the name, the one `.jcl` file of it (a library kept as `.jcl`). Two candidates of a kind, or none, is no
 * file — a procedure library of another environment is not guessed. The importing file is never its own member.
 */
export function resolveProcedure(importingFile: string, source: string, files: ReadonlySet<string>): string | null {
  const hits = (stemIndex(files).get(source.toUpperCase()) ?? []).filter((f) => f !== importingFile);
  const procedures = hits.filter((f) => PROCEDURE_FILE.test(f));
  const pool = procedures.length > 0 ? procedures : hits;
  return pool.length === 1 ? pool[0]! : null;
}
