import { stemIndex, uniqueOther } from "../shared/stem-index.js";

/** The JCL files the plugin claims: jobs (`.jcl`) and procedure members (`.prc`). */
const JCL_FILE = /\.(?:jcl|prc)$/i;
const PROCEDURE_FILE = /\.prc$/i;

/**
 * The member a step's `EXEC PROC=NAME` names: the one procedure file (`NAME.prc`) in any case; where the project holds
 * no `.prc` of the name, the one `.jcl` file of it (a library kept as `.jcl`). Two candidates of a kind, or none, is no
 * file — a procedure library of another environment is not guessed. The importing file is never its own member.
 */
export function resolveProcedure(importingFile: string, source: string, files: ReadonlySet<string>): string | null {
  const hits = (stemIndex(files, JCL_FILE).get(source.toUpperCase()) ?? []).filter((f) => f !== importingFile);
  const procedures = hits.filter((f) => PROCEDURE_FILE.test(f));
  return uniqueOther(procedures.length > 0 ? procedures : hits, importingFile);
}
