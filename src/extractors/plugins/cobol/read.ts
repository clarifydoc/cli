import type { CallInfo, EntryPart, FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";

/**
 * The COBOL reader: functions, calls, imports and `VALUE` strings of one normalized file (`source.ts`).
 *
 * COBOL has no braces, and a statement spans lines, so the file is read as TOKENS — words, quoted literals,
 * punctuation, and the sentence-ending period — and the statements are found in them. What it states:
 *
 *  - `PROGRAM-ID. NAME.` is the exported program function; a paragraph (`NAME.` opening a sentence of the procedure
 *    division) and a section (`NAME SECTION.`) are unexported functions. Every unit's span ends where the next
 *    header begins, so no span nests in another; a section calls its paragraphs, as running it does.
 *  - `PERFORM` is a call (`THRU` a range: see `rangeOf`), `GO TO` a jump, `CALL "X"` / `CALL ITEM` and
 *    `EXEC CICS LINK|XCTL PROGRAM(…)` entry calls (`CallInfo.entry`), `COPY` an import. Nothing inside `EXEC … END-EXEC`
 *    is a PERFORM or a CALL.
 *  - A paragraph exists only in procedure code: after `PROCEDURE DIVISION`, or in a file with no division header
 *    that holds a statement (a procedure copybook). A data copybook has none.
 *
 * Every name is upper-cased: COBOL does not tell `perform-a` from `PERFORM-A`.
 */

interface Tok {
  /** Upper-cased word, the literal's text, or the punctuation character. */
  t: string;
  kind: "word" | "lit" | "punct" | "pseudo";
  line: number;
  col: number;
}

const WORD_CHAR = /[A-Za-z0-9_$#@-]/;

function tokenize(lines: readonly string[]): Tok[] {
  const toks: Tok[] = [];
  for (let ln = 0; ln < lines.length; ln++) {
    const text = lines[ln]!;
    const n = text.length;
    let i = 0;
    while (i < n) {
      const ch = text[i]!;
      if (ch === " " || ch === "\t") { i++; continue; }
      if (ch === "'" || ch === '"') {
        i = readLiteral(text, i, ln, toks);
        continue;
      }
      if (ch === "=" && text[i + 1] === "=") {
        const close = text.indexOf("==", i + 2);
        const end = close < 0 ? n : close + 2;
        toks.push({ t: text.slice(i, end), kind: "pseudo", line: ln + 1, col: i });
        i = end;
        continue;
      }
      if (WORD_CHAR.test(ch)) {
        let j = i + 1;
        for (;;) {
          while (j < n && WORD_CHAR.test(text[j]!)) j++;
          // `1.5`, `A.B`: a period between word characters is part of the word, the sentence's period is not.
          if (text[j] === "." && j + 1 < n && WORD_CHAR.test(text[j + 1]!)) { j++; continue; }
          break;
        }
        const word = text.slice(i, j);
        // `X"FF"`, `N'text'`, `Z"…"`: a one- or two-letter prefix glued to a literal.
        if (j < n && (text[j] === "'" || text[j] === '"') && /^[XxNnZzBbGgHh]{1,2}$/.test(word)) {
          i = readLiteral(text, j, ln, toks, i);
          continue;
        }
        toks.push({ t: word.toUpperCase(), kind: "word", line: ln + 1, col: i });
        i = j;
        continue;
      }
      toks.push({ t: ch, kind: "punct", line: ln + 1, col: i });
      i++;
    }
  }
  return toks;
}

/** A quoted literal from `from` (its opening quote; a doubled quote is an escaped one); returns the index after it. */
function readLiteral(text: string, from: number, ln: number, toks: Tok[], startCol = from): number {
  const quote = text[from]!;
  let j = from + 1;
  let value = "";
  while (j < text.length) {
    if (text[j] === quote) {
      if (text[j + 1] === quote) { value += quote; j += 2; continue; }
      j++;
      break;
    }
    value += text[j];
    j++;
  }
  toks.push({ t: value, kind: "lit", line: ln + 1, col: startCol });
  return j;
}

/** A '.' that ends a sentence: the tokenizer emits a period only when whitespace or the line's end follows it. */
const isPeriod = (t: Tok | undefined): boolean => !!t && t.kind === "punct" && t.t === ".";
const isWord = (t: Tok | undefined, w?: string): boolean => !!t && t.kind === "word" && (w === undefined || t.t === w);

/** Words that open a statement: a sentence starting with one holds code. */
const VERBS = new Set([
  "ACCEPT", "ADD", "ALLOCATE", "ALTER", "CALL", "CANCEL", "CLOSE", "COMPUTE", "CONTINUE", "DELETE", "DISPLAY", "DIVIDE",
  "ENTRY", "EVALUATE", "EXIT", "FREE", "GENERATE", "GO", "GOBACK", "IF", "INITIALIZE", "INITIATE", "INSPECT", "INVOKE", "JSON",
  "MERGE", "MOVE", "MULTIPLY", "NEXT", "OPEN", "PERFORM", "RAISE", "READ", "RELEASE", "RESUME", "RETURN", "REWRITE", "SEARCH",
  "SET", "SORT", "START", "STOP", "STRING", "SUBTRACT", "SUPPRESS", "TERMINATE", "UNLOCK", "UNSTRING", "USE", "VALIDATE",
  "WRITE", "XML",
]);

/** Words a paragraph cannot be named: statement words, scope terminators and the figurative constants. */
const NOT_A_PARAGRAPH = new Set([
  ...VERBS, "ELSE", "WHEN", "OTHER", "THEN", "SPACE", "SPACES", "ZERO", "ZEROS", "ZEROES", "HIGH-VALUE", "HIGH-VALUES", "LOW-VALUE",
  "LOW-VALUES", "QUOTE", "QUOTES", "ALL", "TRUE", "FALSE", "DECLARATIVES", "EXEC", "COPY", "REPLACE", "NOT", "AT", "ON",
  "INVALID", "SIZE", "ERROR", "OVERFLOW", "EXCEPTION", "END", "AND", "OR", "TO", "FROM", "BY", "USING", "GIVING", "INTO",
]);
const notParagraph = (word: string): boolean => NOT_A_PARAGRAPH.has(word) || word.startsWith("END-");

/** Words that end an operand list: the next statement or a scope terminator. */
const endsOperands = (word: string): boolean => VERBS.has(word) || word.startsWith("END-") || word === "ELSE" || word === "WHEN" || word === "EXEC";

const DIVISIONS = new Set(["IDENTIFICATION", "ID", "ENVIRONMENT", "DATA", "PROCEDURE"]);
const DATA_SECTIONS = new Set(["WORKING-STORAGE", "LINKAGE", "FILE", "LOCAL-STORAGE", "CONFIGURATION", "INPUT-OUTPUT", "SCREEN", "REPORT", "COMMUNICATION"]);

interface Unit {
  fn: FunctionInfo;
  kind: "program" | "entry" | "section" | "paragraph";
}

interface PendingRange {
  from: FunctionInfo;
  first: string;
  last: string;
  line: number;
  column: number;
  lastLine: number;
  lastColumn: number;
}

export interface CobolRead {
  functions: FunctionInfo[];
  imports: ImportInfo[];
  /** Data items whose `VALUE` is a quoted identifier and that no `MOVE`/`SET` of the file assigns: name → value. */
  values: Record<string, string>;
  /** Names the file cannot give one value: two different `VALUE`s, or an item it assigns and starts a program by. Sorted. */
  ambiguous: string[];
}

const memo = new WeakMap<readonly string[], CobolRead>();

/** The read of `lines`, the NORMALIZED text (`source.ts`: the preprocess has run), once per array. */
export function readCobol(lines: readonly string[]): CobolRead {
  const known = memo.get(lines);
  if (known) return known;
  const read = readNormalized(lines);
  memo.set(lines, read);
  return read;
}

function newFunction(name: string, line: number, exported: boolean): FunctionInfo {
  return { name, params: [], returnType: null, isAsync: false, isExported: exported, decorators: [], calls: [], line, endLine: line };
}

function readNormalized(lines: readonly string[]): CobolRead {
  const toks = tokenize(lines);
  const imports: ImportInfo[] = [];
  const units: Unit[] = [];
  const unitByName = new Map<string, number>();
  const ranges: PendingRange[] = [];
  /** Lines that end one unit's span without starting another: `END PROGRAM`, a new `IDENTIFICATION DIVISION`. */
  const boundaries: number[] = [];
  let setup: FunctionInfo | undefined;

  const hasDivision = toks.some((t, i) => isWord(t) && (DIVISIONS.has(t.t) && isWord(toks[i + 1], "DIVISION") || t.t === "PROGRAM-ID"));
  // A file with no division header is a copybook: procedure code when any sentence of it opens with a statement.
  let mode = !hasDivision && holdsStatement(toks);
  let current: FunctionInfo | undefined;
  let atStart = true;
  /** The last statement read ends the unit's flow (`GOBACK`, `STOP RUN`, `EXIT PROGRAM`, `GO TO` without `DEPENDING`): nothing falls through. */
  let ended = false;

  const addUnit = (fn: FunctionInfo, kind: Unit["kind"]): void => {
    // A `PERFORM a THRU z` range runs paragraphs and sections: a program or entry of that name is not an end of it.
    if ((kind === "paragraph" || kind === "section") && !unitByName.has(fn.name)) unitByName.set(fn.name, units.length);
    units.push({ fn, kind });
  };
  const hold = (): FunctionInfo => current ?? (setup ??= newFunction("<setup>", 1, false));

  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]!;
    if (isPeriod(tok)) { atStart = true; continue; }
    const startsSentence = atStart;
    atStart = false;
    if (tok.kind !== "word") continue;
    const u = tok.t;

    if (u === "PROGRAM-ID" && isPeriod(toks[i + 1])) {
      const name = toks[i + 2];
      if (name && (name.kind === "word" || name.kind === "lit")) {
        const program = newFunction(name.t.toUpperCase(), tok.line, true);
        addUnit(program, "program");
        current = program;
        mode = false;
      }
      i = skipSentence(toks, i + 2);
      atStart = true;
      continue;
    }
    if (DIVISIONS.has(u) && isWord(toks[i + 1], "DIVISION")) {
      if (u === "PROCEDURE") {
        mode = true;
        // `PROCEDURE DIVISION USING a b.`: the header's operands are the program's parameters.
        const end = skipSentence(toks, i);
        if (current && units.some((x) => x.fn === current && x.kind === "program")) current.params = usingParams(toks, i + 2, end);
        i = end;
        atStart = true;
      } else {
        mode = false;
        if (u === "IDENTIFICATION" || u === "ID") boundaries.push(tok.line);
      }
      continue;
    }
    if (u === "END" && isWord(toks[i + 1], "PROGRAM")) {
      boundaries.push(tok.line);
      mode = false;
      i = skipSentence(toks, i);
      atStart = true;
      continue;
    }
    if (u === "EXEC" || u === "EXECUTE") {
      const end = execEnd(toks, i);
      if (mode && isWord(toks[i + 1], "CICS")) {
        cicsLink(toks, i + 2, end, hold());
        cicsMap(toks, i + 2, end, hold());
      }
      // `EXEC SQL INCLUDE member END-EXEC`: the precompiler's textual include, an import like `COPY`. A member no
      // project book answers to (`SQLCA`) resolves to nothing, as `COPY DFHAID` does.
      const member = toks[i + 3];
      if (isWord(toks[i + 1], "SQL") && isWord(toks[i + 2], "INCLUDE") && member && i + 3 < end && (member.kind === "word" || member.kind === "lit") && member.t !== "") {
        imports.push({ source: member.t, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: tok.line });
      }
      i = end;
      // A block with no `END-EXEC` ends at the sentence's period, which also opens the next sentence.
      if (isPeriod(toks[i])) atStart = true;
      continue;
    }
    if (u === "COPY") {
      const name = toks[i + 1];
      if (name && (name.kind === "word" || name.kind === "lit") && name.t !== "") {
        imports.push({ source: name.t, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: tok.line });
      }
      // `REPLACING ==a== BY ==b==` and the library clause run to the sentence's period.
      i = skipSentence(toks, i);
      atStart = true;
      continue;
    }
    if (!mode) continue;
    if (u !== "ENTRY" && (VERBS.has(u) || u.startsWith("END-") || u === "ELSE" || u === "WHEN")) {
      ended = u === "GOBACK" || (u === "STOP" && isWord(toks[i + 1], "RUN")) || (u === "EXIT" && isWord(toks[i + 1], "PROGRAM"));
    }

    // A paragraph or section header opens a sentence of the procedure division.
    if (startsSentence && !notParagraph(u)) {
      if (isPeriod(toks[i + 1])) {
        const fn = newFunction(u, tok.line, false);
        addUnit(fn, "paragraph");
        current = fn;
        ended = false;
        i++;
        atStart = true;
        continue;
      }
      if (isWord(toks[i + 1], "SECTION") && !DATA_SECTIONS.has(u)) {
        const fn = newFunction(u, tok.line, false);
        addUnit(fn, "section");
        current = fn;
        ended = false;
        i = skipSentence(toks, i);
        atStart = true;
        continue;
      }
    }

    // `ENTRY 'NAME' [USING a b].`: a second way into the program, exported like the program itself. The statements after
    // it belong to it until the next header, as a paragraph's do; the unit before it falls through into it, so it calls it.
    if (u === "ENTRY" && toks[i + 1]?.kind === "lit" && /^[A-Za-z0-9$#@_-]+ *$/.test(toks[i + 1]!.t)) {
      const end = skipSentence(toks, i);
      const entry = newFunction(toks[i + 1]!.t.trim().toUpperCase(), tok.line, true);
      entry.params = usingParams(toks, i + 2, end);
      if (current && !ended && current.name !== entry.name) current.calls.push({ name: entry.name, kind: "internal", target: null, line: tok.line, column: tok.col });
      addUnit(entry, "entry");
      current = entry;
      ended = false;
      i = end;
      atStart = true;
      continue;
    }

    if (u === "PERFORM") {
      i = readPerform(toks, i, hold(), ranges);
    } else if (u === "GO") {
      // A `GO TO` with no `DEPENDING ON` always leaves; inside an `IF` it may not, so only a bare one in its own sentence counts.
      let k = i + 1;
      while (k < toks.length && !isPeriod(toks[k]) && !isWord(toks[k], "DEPENDING") && !endsOperands(toks[k]!.t)) k++;
      ended = startsSentence && !isWord(toks[k], "DEPENDING") && (k >= toks.length || isPeriod(toks[k]));
      i = readGoTo(toks, i, hold());
    } else if (u === "CALL") {
      i = readCall(toks, i, hold());
    }
  }

  // Spans: a unit ends where the next header (or boundary) begins; the last one at the file's last line of text.
  let lastText = lines.length;
  while (lastText > 1 && lines[lastText - 1]!.trim() === "") lastText--;
  const starts = [...units.map((x) => x.fn.line), ...boundaries].sort((a, b) => a - b);
  let at = 0;
  for (const x of [...units].sort((a, b) => a.fn.line - b.fn.line)) {
    while (at < starts.length && starts[at]! <= x.fn.line) at++;
    x.fn.endLine = Math.max(x.fn.line, at >= starts.length ? lastText : starts[at]! - 1);
  }
  // A section runs its paragraphs: it calls each one.
  units.forEach((x, k) => {
    if (x.kind !== "section") return;
    for (let m = k + 1; m < units.length && units[m]!.kind === "paragraph"; m++) {
      x.fn.calls.push({ name: units[m]!.fn.name, kind: "internal", target: null, line: units[m]!.fn.line });
    }
  });
  for (const range of ranges) addRange(range, units, unitByName);
  // A program or entry named like a paragraph or section of the file: a `PERFORM` of the name is the paragraph, a `CALL` the
  // program. The linker keeps the LAST same-named function of a file for a bare name and reads the exported ones for an
  // entry call, so the paragraph is listed after the program.
  const procedural = new Set(units.filter((x) => x.kind === "paragraph" || x.kind === "section").map((x) => x.fn.name));
  const functions = [
    ...units.filter((x) => (x.kind === "program" || x.kind === "entry") && procedural.has(x.fn.name)),
    ...units.filter((x) => !((x.kind === "program" || x.kind === "entry") && procedural.has(x.fn.name))),
  ].map((x) => x.fn);
  if (setup) {
    setup.endLine = lastText;
    functions.unshift(setup);
  }
  for (const fn of functions) fn.calls.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  // An item some statement assigns is no constant. For the names this file starts a program by (the only ones that
  // can matter) it states the name as ambiguous, so another file's `VALUE` of it does not link (core takes a data
  // name's value only where the include closure holds exactly one and no file calls it ambiguous).
  const { values, assigned, ambiguous } = valueStrings(toks);
  const entryNames = new Set<string>();
  for (const fn of functions) {
    for (const c of fn.calls) {
      if (c.entry === "data-name") entryNames.add(c.name);
      for (const q of c.entryQualifiers ?? []) if (q.entry === "data-name") entryNames.add(q.name);
    }
  }
  for (const name of assigned) {
    delete values[name];
    if (entryNames.has(name)) ambiguous.add(name);
    else ambiguous.delete(name);
  }
  return { functions, imports, values, ambiguous: [...ambiguous].sort() };
}

/** A call of `name` written at `tok`. */
function call(name: string, tok: Tok, extra: Partial<CallInfo> = {}): CallInfo {
  return { name, kind: "internal", target: null, line: tok.line, column: tok.col, ...extra };
}

/** What an operand of `CALL` / `PROGRAM(…)` names: a program-name literal, or a data item holding the name. */
function entryTarget(operand: Tok, dataNames: boolean): EntryPart | null {
  if (operand.kind === "lit") return /^[A-Za-z0-9$#@_-]+ *$/.test(operand.t) ? { name: operand.t.trim().toUpperCase(), entry: "literal" } : null;
  return dataNames && operand.kind === "word" ? { name: operand.t, entry: "data-name" } : null;
}

/** The entry call an operand of `CALL` / `PROGRAM(…)` makes. */
function entryCall(operand: Tok, dataNames: boolean): CallInfo | null {
  const target = entryTarget(operand, dataNames);
  return target && call(target.name, operand, { entry: target.entry });
}

/** Whether some sentence of the file opens with a statement verb (`EXEC SQL INCLUDE` and `DECLARE` are no statements). */
function holdsStatement(toks: readonly Tok[]): boolean {
  let start = true;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]!;
    if (isPeriod(tok)) { start = true; continue; }
    const first = start;
    start = false;
    if (!first || tok.kind !== "word") continue;
    if (tok.t === "EXEC") {
      const kind = toks[i + 1];
      const verb = toks[i + 2];
      const declares = isWord(verb) && /^(?:INCLUDE|DECLARE|BEGIN|END|WHENEVER)$/.test(verb.t);
      if (!(isWord(kind, "SQL") && declares)) return true;
      i = execEnd(toks, i);
      continue;
    }
    if (VERBS.has(tok.t)) return true;
  }
  return false;
}

/** The index of the sentence's period at or after `from` (the last token when there is none). */
function skipSentence(toks: readonly Tok[], from: number): number {
  let i = from;
  while (i < toks.length && !isPeriod(toks[i])) i++;
  return Math.min(i, toks.length - 1);
}

/** The index of `END-EXEC` closing the block opened at `from`, or of the sentence's period when it has none. */
function execEnd(toks: readonly Tok[], from: number): number {
  let i = from + 1;
  while (i < toks.length && !isWord(toks[i], "END-EXEC") && !isPeriod(toks[i])) i++;
  return Math.min(i, toks.length - 1);
}

/** `PROCEDURE DIVISION USING BY REFERENCE a b RETURNING r.`: the operands of `USING`. */
function usingParams(toks: readonly Tok[], from: number, end: number): ParamInfo[] {
  const params: ParamInfo[] = [];
  let using = false;
  for (let i = from; i < end; i++) {
    const tok = toks[i]!;
    if (!isWord(tok)) continue;
    if (tok.t === "USING") { using = true; continue; }
    if (tok.t === "RETURNING") break;
    if (using && !/^(?:BY|REFERENCE|VALUE|CONTENT)$/.test(tok.t)) params.push({ name: tok.t, type: null, defaultValue: null });
  }
  return params;
}

/** `EXEC CICS LINK|XCTL PROGRAM(name)`: an entry call, by the literal or by the data item that holds the name. */
function cicsLink(toks: readonly Tok[], from: number, end: number, fn: FunctionInfo): void {
  const verb = toks[from];
  if (!verb || !(isWord(verb, "LINK") || isWord(verb, "XCTL"))) return;
  for (let i = from + 1; i < end; i++) {
    if (!isWord(toks[i], "PROGRAM") || toks[i + 1]?.t !== "(") continue;
    const operand = toks[i + 2];
    if (!operand || toks[i + 3]?.t !== ")") return;
    const entry = entryCall(operand, true);
    if (entry) fn.calls.push(isWord(verb, "XCTL") ? { ...entry, jump: true } : entry);
    return;
  }
}

/** The operand of a `NAME(operand)` option at `at` (the name's token): its token, when it is one literal or data name closed by `)`. */
function optionOperand(toks: readonly Tok[], at: number): Tok | null {
  const operand = toks[at + 2];
  return toks[at + 1]?.t === "(" && operand && (operand.kind === "lit" || operand.kind === "word") && toks[at + 3]?.t === ")" ? operand : null;
}

/** Second words of `EXEC CICS SEND …` that send no map. */
const SEND_WITHOUT_MAP = new Set(["TEXT", "CONTROL", "PAGE", "PARTNSET"]);

/**
 * `EXEC CICS SEND|RECEIVE MAP(m) [MAPSET(s)]`: an entry call to map `m` qualified by mapset `s` (`CallInfo.entryQualifiers`;
 * the BMS plugin exports each map as `SET/MAP`). The mapset defaults to the map's own name when the statement omits it,
 * as CICS does. A mapset or map written as anything but a literal or a data name states no call. `SEND TEXT`/`CONTROL`/
 * `PAGE` and a `RECEIVE` with no `MAP` send or read no map.
 */
function cicsMap(toks: readonly Tok[], from: number, end: number, fn: FunctionInfo): void {
  const verb = toks[from];
  const send = isWord(verb, "SEND");
  if (!verb || !(send || isWord(verb, "RECEIVE"))) return;
  if (send && toks[from + 1] && SEND_WITHOUT_MAP.has(toks[from + 1]!.t)) return;
  let map: Tok | null = null;
  let mapset: Tok | null = null;
  /** The last `MAPSET(…)` written as something other than a literal or a data name. */
  let badMapset = false;
  for (let i = from + 1; i < end; i++) {
    // A word is an option only when `(` follows; its operand is skipped, so `FROM(MAPSET)` names no option.
    if (!isWord(toks[i]) || toks[i + 1]?.t !== "(") continue;
    if (isWord(toks[i], "MAP") && map === null) map = optionOperand(toks, i);
    else if (isWord(toks[i], "MAPSET")) {
      mapset = optionOperand(toks, i);
      badMapset = mapset === null;
    }
    for (let depth = 0, j = i + 1; j < end; j++) {
      if (toks[j]!.kind === "punct") depth += toks[j]!.t === "(" ? 1 : toks[j]!.t === ")" ? -1 : 0;
      if (depth === 0) { i = j; break; }
    }
  }
  if (!map || badMapset) return;
  const entry = entryCall(map, true);
  const scope = entryTarget(mapset ?? map, true);
  if (entry && scope) fn.calls.push({ ...entry, entryQualifiers: [scope] });
}

/** `CALL "X" USING …` / `CALL ITEM USING …`: an entry call. Returns the index to go on from. */
function readCall(toks: readonly Tok[], at: number, fn: FunctionInfo): number {
  const operand = toks[at + 1];
  if (!operand) return at;
  const entry = entryCall(operand, !/^(?:FUNCTION|ADDRESS|PROCEDURE-POINTER|NESTED|OMITTED)$/.test(operand.t) && !endsOperands(operand.t));
  if (entry) fn.calls.push(entry);
  return at + 1;
}

/** An `OF`/`IN` qualifier names the section a paragraph is in: it is skipped, the paragraph is the target. */
function skipQualifier(toks: readonly Tok[], i: number): number {
  return (isWord(toks[i + 1], "OF") || isWord(toks[i + 1], "IN")) && isWord(toks[i + 2]) ? i + 2 : i;
}

/** `GO TO a, b c DEPENDING ON item`: a jump to each of a, b and c; without `DEPENDING` only the first name is one. */
function readGoTo(toks: readonly Tok[], at: number, fn: FunctionInfo): number {
  let i = at + 1;
  if (isWord(toks[i], "TO")) i++;
  const names: Tok[] = [];
  let depending = false;
  let j = i;
  while (j < toks.length) {
    const tok = toks[j]!;
    if (isPeriod(tok)) break;
    if (tok.kind === "punct" && (tok.t === "," || tok.t === ";")) { j++; continue; }
    if (tok.kind !== "word") break;
    if (tok.t === "DEPENDING") { depending = true; break; }
    if (endsOperands(tok.t)) break;
    names.push(tok);
    // `A OF SEC`: A.
    j = skipQualifier(toks, j) + 1;
  }
  const targets = depending ? names : names.slice(0, 1);
  for (const t of targets) fn.calls.push(call(t.t, t, { jump: true }));
  return depending ? j : Math.max(at, i);
}

/** Words after `PERFORM` that start an inline loop or its options, never a paragraph name. */
const PERFORM_OPTIONS = new Set(["UNTIL", "VARYING", "WITH", "TEST", "FOREVER"]);

/**
 * `PERFORM a [THRU z] [n TIMES | UNTIL … | VARYING …]`: a call of `a`, and a pending range for `THRU`. An inline
 * `PERFORM UNTIL`, `PERFORM 3 TIMES`, `PERFORM n TIMES` and a `PERFORM` with its statements below name no paragraph.
 */
function readPerform(
  toks: readonly Tok[],
  at: number,
  fn: FunctionInfo,
  ranges: PendingRange[],
): number {
  const first = toks[at + 1];
  if (!first || first.kind !== "word") return at;
  if (PERFORM_OPTIONS.has(first.t) || endsOperands(first.t) || isWord(toks[at + 2], "TIMES")) return at;
  const nameEnd = skipQualifier(toks, at + 1);
  let next = nameEnd + 1;
  if ((isWord(toks[next], "THRU") || isWord(toks[next], "THROUGH")) && toks[next + 1]?.kind === "word") {
    const last = toks[next + 1]!;
    ranges.push({ from: fn, first: first.t, last: last.t, line: first.line, column: first.col, lastLine: last.line, lastColumn: last.col });
    next = skipQualifier(toks, next + 1);
    return next;
  }
  fn.calls.push(call(first.t, first));
  return nameEnd;
}

/**
 * `PERFORM a THRU z`: a call per unit written from `a` through `z` in the file (through a section `z`'s paragraphs).
 * A reversed range (`z` written before `a`) or a name the file does not declare gives the two ends only: the
 * range's own order is the file's, and an end in a copybook is a plain call.
 */
function addRange(range: PendingRange, units: readonly Unit[], byName: ReadonlyMap<string, number>): void {
  const a = byName.get(range.first);
  const z = byName.get(range.last);
  const names: Array<{ name: string; line: number; column?: number }> = [{ name: range.first, line: range.line, column: range.column }];
  if (a !== undefined && z !== undefined && z >= a) {
    let end = z;
    if (units[z]!.kind === "section") while (end + 1 < units.length && units[end + 1]!.kind === "paragraph") end++;
    for (let k = a + 1; k <= end; k++) {
      const name = units[k]!.fn.name;
      if (name !== range.last || k !== z) names.push({ name, line: range.line });
    }
  }
  if (range.last !== range.first) {
    const written = names.find((n) => n.name === range.last);
    if (written) written.column = range.lastColumn;
    else names.push({ name: range.last, line: range.lastLine, column: range.lastColumn });
  }
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n.name)) continue;
    seen.add(n.name);
    range.from.calls.push({ name: n.name, kind: "internal", target: null, line: n.line, ...(n.column !== undefined ? { column: n.column } : {}) });
  }
}

/**
 * Data items whose `VALUE` is a quoted identifier (`05 PGM-NAME PIC X(8) VALUE 'KICKOFF'.`): what an `entry` call by a
 * data name reads. An item some `MOVE … TO` / `SET … TO` / `INTO` / `ACCEPT` of the file assigns is no constant,
 * and an `88` condition name is no item.
 */
function valueStrings(toks: readonly Tok[]): { values: Record<string, string>; assigned: Set<string>; ambiguous: Set<string> } {
  const out: Record<string, string> = Object.create(null);
  const assigned = new Set<string>();
  const ambiguous = new Set<string>();
  let start = true;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]!;
    if (isPeriod(tok)) { start = true; continue; }
    const first = start;
    start = false;
    if (tok.kind !== "word") continue;
    if (tok.t === "EXEC") {
      const end = execEnd(toks, i);
      assignedInExec(toks, i, end, assigned);
      i = end;
      continue;
    }
    if (tok.t === "TO" || tok.t === "INTO") {
      // `MOVE x TO a b(1) c`: every receiver, subscripts and reference modifications left out.
      let depth = 0;
      for (let j = i + 1; j < toks.length; j++) {
        const t = toks[j]!;
        if (isPeriod(t) || (t.kind === "word" && endsOperands(t.t))) break;
        if (t.kind === "punct" && t.t === "(") depth++;
        else if (t.kind === "punct" && t.t === ")") depth--;
        else if (depth === 0 && t.kind === "word" && t.t !== "OF" && t.t !== "IN") assigned.add(t.t);
      }
      continue;
    }
    if (tok.t === "SET") {
      for (let j = i + 1; j < toks.length && !isPeriod(toks[j]) && !isWord(toks[j], "TO") && !isWord(toks[j], "UP") && !isWord(toks[j], "DOWN"); j++) {
        if (isWord(toks[j]) && toks[j]!.t !== "ADDRESS" && toks[j]!.t !== "OF") assigned.add(toks[j]!.t);
      }
      continue;
    }
    if (tok.t === "USING") {
      for (let j = i + 1; j < toks.length && !isPeriod(toks[j]) && !(isWord(toks[j]) && endsOperands(toks[j]!.t)); j++) {
        if (isWord(toks[j]) && !/^(?:BY|REFERENCE|VALUE|CONTENT|OMITTED)$/.test(toks[j]!.t)) assigned.add(toks[j]!.t);
      }
      continue;
    }
    if (tok.t === "ACCEPT" || tok.t === "INITIALIZE" || tok.t === "INSPECT") {
      const operand = toks[i + 1];
      if (isWord(operand)) assigned.add(operand.t);
      continue;
    }
    if (!first || !/^(?:0?[1-9]|[1-4][0-9]|77)$/.test(tok.t)) continue;
    const name = toks[i + 1];
    if (!isWord(name) || name.t === "FILLER") continue;
    for (let j = i + 2; j < toks.length && !isPeriod(toks[j]); j++) {
      if (!isWord(toks[j], "VALUE")) continue;
      let k = j + 1;
      if (isWord(toks[k], "IS") || isWord(toks[k], "ARE")) k++;
      const lit = toks[k];
      // `VALUE 'SQUAD   '` in a `PIC X(8)` is the name padded with blanks.
      if (lit?.kind === "lit" && /^[A-Za-z0-9][A-Za-z0-9_-]* *$/.test(lit.t)) {
        const value = lit.t.trimEnd().toUpperCase();
        if (out[name.t] !== undefined && out[name.t] !== value) ambiguous.add(name.t);
        else out[name.t] = value;
      }
      break;
    }
  }
  for (const name of ambiguous) delete out[name];
  return { values: out, assigned, ambiguous };
}

/** The receivers inside an EXEC block: `INTO :a, :b` of SQL, and `INTO(x)` / `SET(x)` / `RETURNING(x)` of CICS. */
function assignedInExec(toks: readonly Tok[], from: number, end: number, assigned: Set<string>): void {
  let into = false;
  for (let k = from + 1; k <= end; k++) {
    const t = toks[k]!;
    if (t.kind !== "word") {
      if (into && t.t === ":" && isWord(toks[k + 1])) assigned.add(toks[k + 1]!.t);
      continue;
    }
    if (/^(?:FROM|WHERE|VALUES|END-EXEC)$/.test(t.t)) { into = false; continue; }
    if (t.t === "INTO") into = true;
    if (/^(?:INTO|SET|RETURNING)$/.test(t.t) && toks[k + 1]?.t === "(" && isWord(toks[k + 2])) assigned.add(toks[k + 2]!.t);
  }
}
