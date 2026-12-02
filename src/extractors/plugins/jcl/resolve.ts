import { stemIndex, uniqueOther } from "../shared/stem-index.js";

/** The JCL files the plugin claims: jobs (`.jcl`) and procedure members (`.prc`). */
const JCL_FILE = /\.(?:jcl|prc)$/i;
const PROCEDURE_FILE = /\.prc$/i;

/** An import source as the reader writes it: `NAME`, or `LIB1,LIB2(NAME)` after a `JCLLIB ORDER=(LIB1,LIB2)`. */
const ORDERED_SOURCE = /^([^()]+)\(([^()]+)\)$/;

/**
 * How well a project directory stands for the library `lib` (`LEAGUE.PROD.PROCLIB`), upper-case as JCL names are: the
 * number of trailing folders that equal the trailing qualifiers (`league/prod/proclib` 3, `prod/proclib` 2, a bare
 * `proclib` 1, `league/test/proclib` 1). Longer suffixes outrank shorter ones.
 */
function libraryMatch(directory: string, lib: string): number {
  const folders = directory.toUpperCase().split("/").filter((f) => f !== "");
  const qualifiers = lib.split(".");
  let n = 0;
  while (n < folders.length && n < qualifiers.length && folders[folders.length - 1 - n] === qualifiers[qualifiers.length - 1 - n]) n++;
  return n;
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
    const libs = ordered[1]!.split(",").map((l) => l.trim().toUpperCase());
    const rank = (f: string, lib: string): number => libraryMatch(f.slice(0, Math.max(0, f.lastIndexOf("/"))), lib);
    // A library whose whole name is the end of a folder path holds the member, in the order written; only when none does,
    // the first library with a partial match (its last qualifiers) decides. Several candidates of the deciding rank are refused.
    for (const whole of [true, false]) {
      for (const lib of libs) {
        const need = whole ? lib.split(".").length : 1;
        const held = hits.map((f) => ({ f, r: rank(f, lib) })).filter(({ r }) => r >= need);
        if (held.length === 0) continue;
        const best = Math.max(...held.map(({ r }) => r));
        return pick(held.filter(({ r }) => r === best).map(({ f }) => f));
      }
    }
  }
  return pick(hits);
}
