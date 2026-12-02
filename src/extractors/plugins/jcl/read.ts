import type { CallInfo, FunctionInfo, ImportInfo } from "../../../types/analysis.js";
import { lastNonBlank } from "../shared/text-scan.js";
import { normalizeJcl, parseStatement } from "./source.js";

/**
 * The JCL reader: steps, the programs they start and the procedures they use, from the normalized text (`source.ts`,
 * one statement per line).
 *
 *  - `//NAME EXEC …` is a step: an unexported function of the file, named by its step name (`<step N>` when unnamed),
 *    spanning to the line before the next step, `JOB`, `PROC` or `PEND`. A step is never a program: only a COBOL
 *    program can be the target of a start by name.
 *  - `EXEC PGM=NAME` is an `entry` call to that program. The IBM utilities (sort, copy, IDCAMS, the linker, the
 *    compiler, the TSO and DB2 utilities) are no project program, so no call is stated for them; a symbolic name
 *    (`PGM=&PROG`) or a referback (`PGM=*.STEP.DD`) names nothing the file states, and gets none either.
 *  - `EXEC PROC=NAME` and `EXEC NAME` (the implicit form) import the procedure member; a procedure written in the
 *    same file (`//NAME PROC` … `PEND`) is no import.
 *  - `//  INCLUDE MEMBER=NAME` imports the member like `PROC=`. `//  JCLLIB ORDER=(LIB1,LIB2)` orders where a member is
 *    looked up: after it, an import's source is written `LIB1,LIB2(NAME)` (`resolve.ts` reads it), before it plainly
 *    `NAME`.
 *  - `//  SET SYM=value` gives `&SYM` (also `&SYM.`) its value for the `PGM=` of the steps below it, the last one set
 *    before the step winning; `PGM=&SYM` with no `SET` before it names nothing.
 *  - A TSO step (`PGM=IKJEFT01`, `IKJEFT1A`, `IKJEFT1B`) whose `SYSTSIN` data holds `RUN PROGRAM(NAME)` starts that
 *    program under DB2: an `entry` call of the step too, unless the program is a DB2 utility.
 *
 * Every name is upper-cased: JCL is case-insensitive.
 */

/** IBM utilities and system programs a step may name: never a project program. */
const UTILITIES: ReadonlySet<string> = new Set([
  "SORT", "ICEMAN", "ICETOOL", "SYNCSORT", "DFSORT", "IDCAMS", "IEFBR14", "IEBGENER", "IEBCOPY", "IEBCOMPR", "IEBDG", "IEBEDIT",
  "IEBIMAGE", "IEBPTPCH", "IEBUPDTE", "IEHLIST", "IEHMOVE", "IEHPROGM", "IEWL", "IEWBLINK", "HEWL", "HEWLH096", "HEWLKED",
  "IGYCRCTL", "IGYWCL", "ASMA90", "ASMAHL", "IEV90", "IKJEFT01", "IKJEFT1A", "IKJEFT1B", "IRXJCL", "IRXEXEC", "BPXBATCH",
  "ADRDSSU", "AMBLIST", "ICKDSF", "IFASMFDP", "ISRSUPC", "SDSF", "FTP", "DFSRRC00", "DSNUTILB", "DSNTIAUL", "DSNTIAD",
  "DSNTEP2", "DSNTEP4", "DSNHPC", "DSNHPC1", "DFHCSDUP", "DFHECP1$", "DFHEAP1$", "DFHEBTAL", "DFHMAPS", "DFHMAPT", "IBMZPLI",
  "IEFIIC", "IEFBR15", "EDCCB", "CCNDRVR", "CEEPIPI",
]);
const TSO_DRIVERS: ReadonlySet<string> = new Set(["IKJEFT01", "IKJEFT1A", "IKJEFT1B"]);

/** A program or procedure name as a step writes it: 1–8 characters of the name set, no symbol (`&`) and no qualifier. */
const MEMBER_NAME = /^[A-Za-z0-9$#@]{1,8}$/;

export interface JclRead {
  functions: FunctionInfo[];
  imports: ImportInfo[];
}

const memo = new WeakMap<readonly string[], JclRead>();

/** The read of `lines` (raw or already normalized: normalizing is idempotent), once per array. */
export function readJcl(lines: readonly string[]): JclRead {
  const known = memo.get(lines);
  if (known) return known;
  const read = readNormalized(normalizeJcl(lines));
  memo.set(lines, read);
  return read;
}

/** The operands of a field, split at the commas outside quotes and parentheses. */
function operandList(field: string): Array<{ text: string; at: number }> {
  const out: Array<{ text: string; at: number }> = [];
  let depth = 0;
  let quote = false;
  let from = 0;
  for (let i = 0; i <= field.length; i++) {
    const c = field[i];
    if (c === "'") quote = !quote;
    else if (!quote && c === "(") depth++;
    else if (!quote && c === ")") depth = Math.max(0, depth - 1);
    if (i === field.length || (!quote && depth === 0 && c === ",")) {
      out.push({ text: field.slice(from, i), at: from });
      from = i + 1;
    }
  }
  return out;
}

function readNormalized(lines: readonly string[]): JclRead {
  const functions: FunctionInfo[] = [];
  const imports: ImportInfo[] = [];
  const inStream = new Set<string>();
  const starts: number[] = [];
  /** The TSO driver step the `@RUN` lines below it belong to. */
  let tso: FunctionInfo | undefined;
  let stepNo = 0;
  const pendingImports: Array<{ source: string; line: number; libraries: readonly string[] }> = [];
  /** `SET` symbols so far, and the libraries a `JCLLIB` names. */
  const symbols = new Map<string, string>();
  let libraries: string[] = [];

  for (let ln = 0; ln < lines.length; ln++) {
    const text = lines[ln]!;
    if (text === "") continue;
    const st = parseStatement(text);
    if (!st) continue;
    const line = ln + 1;
    if (st.op === "PROC" && st.name !== "") { inStream.add(st.name); starts.push(line); tso = undefined; continue; }
    if (st.op === "PEND" || st.op === "JOB") { starts.push(line); tso = undefined; continue; }
    if (st.op === "SET") {
      for (const op of operandList(st.operands)) {
        const eq = op.text.indexOf("=");
        if (eq > 0) symbols.set(op.text.slice(0, eq).toUpperCase(), substitute(unquote(op.text.slice(eq + 1)), symbols));
      }
      continue;
    }
    if (st.op === "JCLLIB") {
      const order = /^ORDER=\(?([^()]*)\)?$/i.exec(st.operands);
      if (order) {
        libraries = order[1]!.split(",")
          .map((l) => substitute(unquote(l.trim()), symbols).toUpperCase())
          .filter((l) => /^[A-Z0-9$#@]+(?:\.[A-Z0-9$#@]+)*$/.test(l));
      }
      continue;
    }
    if (st.op === "INCLUDE") {
      const member = /^MEMBER=([A-Za-z0-9$#@]{1,8})$/i.exec(st.operands);
      if (member) pendingImports.push({ source: member[1]!.toUpperCase(), line, libraries });
      continue;
    }
    if (st.op === "@RUN") {
      const name = st.operands.toUpperCase();
      if (tso && !UTILITIES.has(name)) tso.calls.push(entryCall(name, line, undefined));
      continue;
    }
    if (st.op !== "EXEC") continue;
    stepNo++;
    starts.push(line);
    const fn: FunctionInfo = {
      name: st.name === "" ? `<step ${stepNo}>` : st.name,
      params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: [], line, endLine: line,
    };
    functions.push(fn);
    tso = undefined;
    const operands = operandList(st.operands);
    let pgm: { name: string; at: number } | undefined;
    let proc: string | undefined;
    operands.forEach((op, k) => {
      const eq = op.text.indexOf("=");
      if (eq < 0) {
        // The first positional operand is the procedure's name (`EXEC MATCHPRC,MEM=X`).
        if (k === 0 && MEMBER_NAME.test(op.text)) proc = op.text.toUpperCase();
        return;
      }
      const key = op.text.slice(0, eq).toUpperCase();
      const value = op.text.slice(eq + 1);
      if (key === "PGM" && pgm === undefined) {
        // `&SYM` / `&SYM.` stand for the value a `SET` above gave; the column is kept only for a name written as is.
        const written = value.includes("&") ? substitute(value, symbols) : value;
        pgm = { name: written, at: written === value ? st.start + op.at + eq + 1 : -1 };
      }
      else if (key === "PROC" && proc === undefined && MEMBER_NAME.test(value)) proc = value.toUpperCase();
    });
    if (pgm && MEMBER_NAME.test(pgm.name)) {
      const name = pgm.name.toUpperCase();
      if (TSO_DRIVERS.has(name)) tso = fn;
      // A column is known where the operand sits on the statement's first line (a continued one was joined on).
      if (!UTILITIES.has(name)) fn.calls.push(entryCall(name, line, pgm.at < 0 ? undefined : pgm.at));
    } else if (!pgm && proc) {
      pendingImports.push({ source: proc, line, libraries });
    }
  }

  // A procedure written in this file is no member to look up.
  for (const p of pendingImports) {
    if (inStream.has(p.source)) continue;
    const source = p.libraries.length > 0 ? `${p.libraries.join(",")}(${p.source})` : p.source;
    imports.push({ source, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: p.line });
  }

  const lastText = lastNonBlank(lines);
  let at = 0;
  for (const fn of functions) {
    while (at < starts.length && starts[at]! <= fn.line) at++;
    fn.endLine = Math.max(fn.line, at >= starts.length ? lastText : starts[at]! - 1);
  }
  return { functions, imports };
}

function entryCall(name: string, line: number, column: number | undefined): CallInfo {
  const call: CallInfo = { name, kind: "internal", target: null, line, entry: "literal" };
  if (column !== undefined) call.column = column;
  return call;
}

/** A value with its surrounding quotes removed (`'KICKOFF'`). */
function unquote(value: string): string {
  return value.length >= 2 && value.startsWith("'") && value.endsWith("'") ? value.slice(1, -1).replace(/''/g, "'") : value;
}

/** `value` with each `&SYM` (and `&SYM.`) a `SET` gave replaced; a symbol nothing set stays, and then is no member name. */
function substitute(value: string, symbols: ReadonlyMap<string, string>): string {
  return value.replace(/&([A-Za-z$#@][A-Za-z0-9$#@]{0,7})\.?/g, (whole, sym: string) => symbols.get(sym.toUpperCase()) ?? whole);
}
