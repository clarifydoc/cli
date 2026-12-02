import { stemIndex, uniqueOther } from "../shared/stem-index.js";

/** The JCL files the plugin claims: jobs (`.jcl`) and procedure members (`.prc`). */
const JCL_FILE = /\.(?:jcl|prc)$/i;
const PROCEDURE_FILE = /\.prc$/i;

/** An import source as the reader writes it: `NAME`, or `LIB1,LIB2(NAME)` after a `JCLLIB ORDER=(LIB1,LIB2)`. */
const ORDERED_SOURCE = /^([^()]+)\(([^()]+)\)$/;

/**
 * How well a project directory stands for the library `lib` (`LEAGUE.PROD.PROCLIB`), upper-case as JCL names are: 2 when
 * its path, with `/` read as `.`, ends with the dataset name; 1 when only its last folder is the library's last
 * qualifier (a project that keeps `proclib/` under another tree); 0 otherwise.
 */
function libraryMatch(directory: string, lib: string): 0 | 1 | 2 {
  const path = directory.toUpperCase().replace(/\//g, ".");
  if (path === lib || path.endsWith(`.${lib}`)) return 2;
  return path.slice(path.lastIndexOf(".") + 1) === lib.slice(lib.lastIndexOf(".") + 1) ? 1 : 0;
}

/**
 * The member a step's `EXEC PROC=NAME` (or `INCLUDE MEMBER=NAME`) names: the one procedure file (`NAME.prc`) in any
 * case; where the project holds no `.prc` of the name, the one `.jcl` file of it (a library kept as `.jcl`). Two
 * candidates of a kind, or none, is no file — a procedure library of another environment is not guessed. The importing
 * file is never its own member.
 *
 * After a `JCLLIB ORDER=` the source carries the libraries (`LIB1,LIB2(NAME)`) and the member is searched in them in that
 * order: the first library with a folder of the project holds a candidate (the same kinds, `.prc` first) decides, and
 * two candidates in that library are none. When no library has one, the lookup is the plain one above.
 */
export function resolveProcedure(importingFile: string, source: string, files: ReadonlySet<string>): string | null {
  const ordered = ORDERED_SOURCE.exec(source);
  const member = (ordered ? ordered[2]! : source).toUpperCase();
  const hits = (stemIndex(files, JCL_FILE).get(member) ?? []).filter((f) => f !== importingFile);
  const pick = (candidates: readonly string[]): string | null => {
    const procedures = candidates.filter((f) => PROCEDURE_FILE.test(f));
    return uniqueOther(procedures.length > 0 ? procedures : candidates, importingFile);
  };
  if (ordered) {
    for (const lib of ordered[1]!.split(",")) {
      const rank = (f: string): number => libraryMatch(f.slice(0, Math.max(0, f.lastIndexOf("/"))), lib.trim().toUpperCase());
      const best = Math.max(0, ...hits.map(rank));
      // The whole dataset name wins over a last-qualifier match; both leave several candidates refused.
      if (best > 0) return pick(hits.filter((f) => rank(f) === best));
    }
  }
  return pick(hits);
}
