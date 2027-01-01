import type { CallInfo, ClassInfo, FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";
import { lastNonBlank, splitTopLevelCommas } from "../shared/text-scan.js";
import { includeOf } from "./includes.js";
import { ServiceNumber } from "./interrupts.js";
import { holdsCall, macroCalls } from "./macros.js";
import { NAME, readSource, type AsmSource, type MacroText } from "./source.js";

/**
 * The assembler reader: procedures, what they call, the structures and what the file includes.
 *
 *  - A procedure is `X PROC … ENDP` (`PROC X` too), `cProc X,<…> … cEnd` (cmacros) or `BeginProc X … EndProc X` (VxD).
 *    One that states no end reaches to the next. A procedure stated once per conditional arm above one body is one.
 *  - A label is code any caller may enter, so it is a function only where something says it is one: it is `PUBLIC`, a
 *    `call` of the file names it, or, outside every procedure, `END`, an address (`offset X`, `dw X`) or a jump from a
 *    procedure does. A label inside a procedure runs to that procedure's end and holds the same calls from there on.
 *  - `call`, `cCall`, `invoke`, `VMMcall` and `VxDcall` of a name are calls. A register and a memory operand hold an
 *    address no text states: no call, but for a table of the file.
 *  - `call matchTable[bx]` of a table the file declares (`matchTable dw offset kickOff, offset halfTime`) may enter each
 *    procedure in it: a call of each, `INFERRED`. Without a register it is the first (`call wKickOff`).
 *  - `int 21h` with a number put in `ah` just before is a call of that system service (`interrupts.ts`).
 *  - A use of a macro calls what its body calls (`macros.ts`). Where the macro is defined is known only once every file is
 *    read, so `readMacroCalls` answers it for the project pass.
 *  - `jmp`, a conditional jump, `VMMjmp`, `VxDjmp` and `Control_Dispatch` to code outside the procedure hand over control
 *    (`CallInfo.jump`); a jump inside it is a loop or a branch.
 *  - `CLUB STRUC … CLUB ENDS` is a type with its fields; a structure or union nested in it adds its fields to it.
 *  - `offset X` of a procedure in a statement hands it on (`CallInfo.passed`), unless the same code calls it too.
 *  - The C compiler puts `_` before every C name. A public `_kickOff` is therefore listed as `kickOff`, the name C calls
 *    it by, and a call of `_kickOff` falls back to `kickOff`. A `BeginProc _X` keeps its name: a VxD service is called so.
 */

/** `FunctionInfo.markers`: a procedure only its own segment can call, and a service every VxD can (read by `linked-names.ts`). */
export const NEAR_MARKER = "near";
export const SERVICE_MARKER = "service";

export interface AsmRead {
  functions: FunctionInfo[];
  classes: ClassInfo[];
  imports: ImportInfo[];
}

/** A call a use of a macro makes, in the function `symbol`. `target`: the function of the file it names, else `call` names one of another. */
export interface MacroCall {
  symbol: string;
  macro: string;
  call: CallInfo;
  target: FunctionInfo | null;
}

/** A procedure or a function label while the file is read. */
interface Procedure {
  name: string;
  key: string;
  line: number;
  /** 0 until its end is found. */
  endLine: number;
  exported: boolean;
  form: "proc" | "cproc" | "vxd" | "label";
  /** It returns within its own segment, so no other program calls it. */
  near: boolean;
  /** A VxD service, which every VxD calls by name. */
  service: boolean;
  params: ParamInfo[];
}

/** A place that names code: `line` 1-based, `column` 0-based. */
interface Reference {
  name: string;
  key: string;
  line: number;
  column: number;
  how: "call" | "jump" | "address" | "service";
  /**
   * What the operand means where `key` is a table: `every` entry (`matchTable[bx]`), the one `held` first (`word ptr
   * [matchTable]`), or, for a plain name, the code of that name and only else the `first` entry (`call wKickOff`).
   */
  through?: "every" | "held" | "first";
  /** The macro whose body writes it. */
  macro?: string;
}

const REGISTERS: ReadonlySet<string> = new Set([
  "al", "ah", "bl", "bh", "cl", "ch", "dl", "dh", "ax", "bx", "cx", "dx", "si", "di", "bp", "sp", "cs", "ds", "es", "fs", "gs", "ss",
  "eax", "ebx", "ecx", "edx", "esi", "edi", "ebp", "esp", "rax", "rbx", "rcx", "rdx", "rsi", "rdi", "rbp", "rsp",
  "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15",
]);
/** `$` is the present address, `@F` and `@B` the next and the last `@@:` label. */
const NO_TARGET: ReadonlySet<string> = new Set(["$", "$$", "@f", "@b", "@@"]);

const CALLS: ReadonlySet<string> = new Set(["call", "ccall", "invoke", "vmmcall", "vxdcall"]);
const JUMPS: ReadonlySet<string> = new Set(["jmp", "vmmjmp", "vxdjmp"]);
/** The conditional jumps and counted loops; `jmp` is none. */
export const CONDITIONAL_JUMP = /\b(?:jn?(?:[abgl]e?|[ceopsz])|jp[eo]|je?cxz|loop(?:n?[ez])?)\b/i;
const CONDITIONAL_JUMP_OP = new RegExp(`^${CONDITIONAL_JUMP.source}$`, "i");
/** Words of a memory operand that name nothing in memory. */
const OPERAND_WORDS: ReadonlySet<string> = new Set(["ptr", "far", "near", "short", "byte", "word", "dword", "fword", "qword", "offset", "rel"]);
const RESERVES_ADDRESS: ReadonlySet<string> = new Set(["dw", "dd", "dq", "word", "dword", "qword"]);
/** Lines of prose: a second word that reads as a declaration is none. */
const PROSE: ReadonlySet<string> = new Set(["title", "subttl", "subtitle", "name", "page", "echo", "comment"]);

/** Statements that stand between the rows of a table without ending it: a repeated block of rows (`REPT 4`, `dw foul`, `ENDM`) and what emits nothing. */
const REPEATS = /^(?:rept|repeat|endm)$/;
const NO_BYTES = /^(?:errnz|errn\$|assume|even|align|public|extrn|extern|externdef)$/;
const NAMES_VALUE = /^[ \t]*(?:=|(?:equ|textequ|catstr)\b)/i;

const HEAD = new RegExp(`^[ \\t]*(${NAME})[ \\t]*(::?)?`);
const WORD = new RegExp(`^[ \\t]*(${NAME})`);
const WHOLE_NAME = new RegExp(`^${NAME}$`);
const DATA_WORD = /^(?:d[bwdfqt]|byte|sbyte|word|sword|dword|sdword|fword|qword|tbyte|real[48]|equ|textequ|catstr|group|res[bwdq])$/;
const SIZE_OF_OPERAND = /^[ \t]*(?:ptr\b|\[)/i;
const STRUCTURE = /^(?:struct?|union)$/;
const NEAR = /\bnear(?:16|32)?\b/i;
const SERVICE = /\b(?:async_)?service\b/i;
const CODE_DISTANCE = /^(?:near|far|proc)(?:16|32)?$/;
/** The operand of a call or a jump: a name, perhaps with its distance (`far ptr X`), and nothing after it but arguments. */
const TARGET = new RegExp(`^[ \\t]*<?[ \\t]*(?:(?:far|near|short)[ \\t]+(?:ptr[ \\t]+)?)?(${NAME})[ \\t]*(?=$|[,<>\\\\]|wrt\\b)`, "i");
const ADDRESS_OF = new RegExp(`\\b(?:code)?offset(?:32)?[ \\t]+(?:${NAME}:)?(${NAME})`, "gi");
const CMACRO_DATA = /^(?:extern|global|static|local|parm)(?:[bwdqtv]|[dw]p|cp)$/;
const PARAM_TYPES: ReadonlyMap<string, string> = new Map([["b", "byte"], ["w", "word"], ["d", "dword"], ["q", "qword"], ["t", "tbyte"]]);

const memo = new WeakMap<readonly string[], AsmRead>();

/** The read of `lines`, once per array. */
export function readAsm(lines: readonly string[]): AsmRead {
  let read = memo.get(lines);
  if (!read) memo.set(lines, (read = new Reader(readSource(lines)).read()));
  return read;
}

const isCallOp = (op: string): boolean => CALLS.has(op);

/** Whether a use of the macro makes a call. */
export const makesCall = (macro: MacroText): boolean => holdsCall(macro, isCallOp);

/** The calls the uses of `macros` (by lower-cased name, each with its definitions) make in the functions of `source`. */
export function readMacroCalls(source: AsmSource, macros: ReadonlyMap<string, readonly MacroText[]>): MacroCall[] {
  const reader = new Reader(source, macros);
  reader.read();
  return reader.macroCalls;
}

/** The name each entry of a data declaration holds the address of (`offset kickOff`, `3 dup (_TEXT:kickOff)`), null for one that is none. */
function addressRow(rest: string): Array<string | null> {
  return rest.split(",").map((entry) => {
    const words = entry.replace(/[()<>]/g, " ").trim().split(/[ \t]+/);
    const dup = words.findIndex((w) => /^dup$/i.test(w));
    const named = words.slice(dup + 1).filter((w) => !OPERAND_WORDS.has(w.toLowerCase()) && !/^\w*offset(?:16|32)?$/i.test(w));
    const name = named.length === 1 ? named[0]!.replace(/^[\w$@?]+:/, "") : "";
    return WHOLE_NAME.test(name) ? name : null;
  });
}

/** The names of a comma list, `<…>` around it or each allowed; a `:type` after a name is given with it. */
function nameList(text: string): Array<{ name: string; type: string }> {
  const out: Array<{ name: string; type: string }> = [];
  for (const part of text.replace(/[<>]/g, " ").split(",")) {
    const m = WORD.exec(part);
    if (!m) continue;
    const type = /^[ \t]*:[ \t]*(\w+)/.exec(part.slice(m[0].length));
    out.push({ name: m[1]!, type: type ? type[1]!.toLowerCase() : "" });
  }
  return out;
}

/** The operand is memory: what it holds is called, never the name itself. */
const throughOnly = (r: Reference): boolean => r.through === "every" || r.through === "held";

class Reader {
  private readonly procedures: Procedure[] = [];
  private readonly open: Procedure[] = [];
  private readonly labels: Procedure[] = [];
  private readonly references: Reference[] = [];
  private readonly imports: ImportInfo[] = [];
  /** Lower-cased names: stated public, declared as data, declared as external code, named by an address or by `END`. */
  private readonly publics = new Set<string>();
  private readonly data = new Set<string>();
  private readonly externals = new Set<string>();
  private readonly addressed = new Set<string>();
  /** Lines a segment ends on. */
  private readonly segmentEnds: number[] = [];
  /** The structure being declared: its fields are no data of the file. `nested`: the blocks open inside it. */
  private structure: { key: string; type: ClassInfo; fields: Set<string>; nested: number } | null = null;
  private readonly classes = new Map<string, ClassInfo>();
  /** The entries of every table of addresses by lower-cased name, one list per declaration (`IFDEF` arms declare it twice). */
  private readonly tables = new Map<string, Array<Array<string | null>>>();
  /** The table the next unnamed `dw` adds to. */
  private table: Array<string | null> | null = null;
  /** Names that stand for something else (`matchTable equ bx`). */
  private readonly equates = new Set<string>();
  /** The uses of macros read, each with the code it stands in. */
  private readonly uses = new Set<string>();
  /** What `tableEntries` answered. */
  private readonly entered = new Map<string, string[]>();
  private readonly service = new ServiceNumber();
  private readonly lines: readonly string[];
  readonly macroCalls: MacroCall[] = [];

  constructor(private readonly source: AsmSource, private readonly macros?: ReadonlyMap<string, readonly MacroText[]>) {
    this.lines = source.code;
  }

  read(): AsmRead {
    for (let i = 0; i < this.lines.length; i++) {
      if (this.lines[i] !== "") this.statement(this.lines[i]!, i + 1);
      else {
        const bound = this.source.arms.get(i);
        if (bound) this.service.arm(bound);
      }
    }
    this.closeOpen();
    return { functions: this.functions(), classes: [...this.classes.values()], imports: this.imports };
  }

  /** One line: its label, then the instruction, directive or declaration on it. */
  private statement(line: string, at: number): void {
    const included = includeOf(line);
    if (included !== null) {
      this.service.forget();
      this.imports.push({ source: included, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: at });
      return;
    }
    const head = HEAD.exec(line);
    if (!head) return this.service.forget();
    let from = 0;
    if (head[2]) {
      this.label(head[1]!, at, false);
      this.beginTable(head[1]!.toLowerCase());
      from = head[0].length;
    }
    const first = WORD.exec(line.slice(from));
    if (!first) return;
    const word = first[1]!;
    const op = word.toLowerCase();
    const restAt = from + first[0].length;
    const rest = line.slice(restAt);
    if (this.structure !== null) return this.field(word, op, rest, at);
    if (PROSE.has(op)) return;
    if (!head[2]) {
      const table = this.table;
      if (this.declaration(word, op, rest, at)) {
        // Only rows go on with a table, and what emits nothing (`cMoves equ ($-moves)/2`).
        if (this.table === table && !DATA_WORD.test(op) && !NO_BYTES.test(op) && !NAMES_VALUE.test(rest)) this.table = null;
        return;
      }
    } else if (DATA_WORD.test(op)) return this.addresses(op, rest);
    this.code(op, rest, restAt, at);
  }

  /** A line inside a structure: a field (`wGoals dw ?`, `home CLUB <>`), a nested block or the end. */
  private field(word: string, op: string, rest: string, line: number): void {
    const { key, type, fields, nested } = this.structure!;
    const what = WORD.exec(rest)?.[1];
    const closes = op === key && what?.toLowerCase() === "ends";
    if (closes || (op === "ends" && nested === 0)) {
      type.endLine = line;
      this.structure = null;
    } else if (op === "ends") this.structure!.nested--;
    else if (STRUCTURE.test(op)) this.structure!.nested++;
    else if (what && !DATA_WORD.test(op) && !fields.has(op)) {
      fields.add(op);
      type.properties.push({ name: word, type: what, visibility: "public", isStatic: false, isReadonly: false });
    }
  }

  private label(name: string, line: number, exported: boolean, near = false): void {
    this.service.forget();
    if (!NO_TARGET.has(name.toLowerCase())) this.labels.push({ name, key: name.toLowerCase(), line, endLine: 0, exported, form: "label", near, service: false, params: [] });
  }

  /** `attributes`: the words after the name (`NEAR PASCAL PUBLIC`, `<PUBLIC,FAR>`). */
  private begin(name: string, line: number, exported: boolean, form: Procedure["form"], attributes: string, params: ParamInfo[] = []): void {
    this.service.forget();
    const key = name.toLowerCase();
    const near = NEAR.test(attributes);
    const top = this.open[this.open.length - 1];
    // `IFDEF … X PROC NEAR ELSE X PROC FAR ENDIF`: one procedure, stated per arm.
    if (top?.key === key) {
      top.exported ||= exported;
      top.near &&= near;
      return;
    }
    const procedure: Procedure = { name, key, line, endLine: 0, exported, form, near, service: form === "vxd" && SERVICE.test(attributes), params };
    this.procedures.push(procedure);
    this.open.push(procedure);
  }

  /** Ends the innermost open procedure of `form` (of that name, when the end writes one). Those opened inside it state no end. */
  private end(form: Procedure["form"], name: string | undefined, line: number): void {
    const key = name?.toLowerCase();
    for (let i = this.open.length - 1; i >= 0; i--) {
      const p = this.open[i]!;
      if (p.form !== form || (key !== undefined && p.key !== key)) continue;
      p.endLine = line;
      this.open.splice(i, 1);
      return;
    }
  }

  /** `X PROC`, `X LABEL NEAR`, `X DW 0`, `X STRUC` and the directives that open with their own word. */
  private declaration(word: string, op: string, rest: string, line: number): boolean {
    const second = WORD.exec(rest);
    const what = second ? second[1]!.toLowerCase() : "";
    const after = second ? rest.slice(second[0].length) : "";
    switch (what) {
      case "proc":
        this.begin(word, line, /\b(?:public|export)\b/i.test(after), "proc", after, masmParams(after));
        return true;
      case "endp":
        this.end("proc", word, line);
        return true;
      case "label":
        if (CODE_DISTANCE.test(WORD.exec(after)?.[1]?.toLowerCase() ?? "")) this.label(word, line, false);
        else {
          this.data.add(op);
          this.beginTable(op);
        }
        return true;
      case "struc":
      case "struct":
      case "union":
        this.beginStructure(word, line);
        return true;
      case "ends":
        this.segmentEnds.push(line);
        return true;
      case "segment":
        return true;
    }
    // `call word ptr [bx]` states an operand's size, no data named `call`.
    if ((DATA_WORD.test(what) && !SIZE_OF_OPERAND.test(after)) || /^[ \t]*=/.test(rest)) {
      this.data.add(op);
      if (!DATA_WORD.test(what) || /^(?:equ|textequ|catstr)$/.test(what)) this.equates.add(op);
      else {
        this.beginTable(op);
        this.addresses(what, after);
      }
      return true;
    }
    return this.directive(op, rest, line);
  }

  private beginStructure(name: string, line: number): void {
    const key = name.toLowerCase();
    const type: ClassInfo = { name, extends: null, implements: [], decorators: [], methods: [], properties: [], isExported: true, line, endLine: line };
    // `IFDEF` arms may declare it twice: the first stands.
    if (!this.classes.has(key)) this.classes.set(key, type);
    this.structure = { key, type, fields: new Set(), nested: 0 };
  }

  private directive(op: string, rest: string, line: number): boolean {
    const name = WORD.exec(rest.replace(/^[ \t]*</, " "))?.[1];
    switch (op) {
      case "proc":
        if (name) this.begin(name, line, /\b(?:public|export)\b/i.test(rest), "proc", rest);
        return true;
      case "endp":
        this.end("proc", name, line);
        return true;
      case "cproc":
        if (name) this.begin(name, line, /\bpublic\b/i.test(rest), "cproc", rest);
        return true;
      case "cend":
        this.end("cproc", undefined, line);
        return true;
      case "beginproc":
        if (name) this.begin(name, line, /\bpublic\b/i.test(rest) || SERVICE.test(rest), "vxd", rest);
        return true;
      case "endproc":
        this.end("vxd", name, line);
        return true;
      case "labelfp":
      case "labelnp":
      case "labelp": {
        const names = nameList(rest);
        const exported = names[0]?.name.toLowerCase() === "public";
        const named = names[exported ? 1 : 0];
        if (named) this.label(named.name, line, exported, op === "labelnp");
        return true;
      }
      case "public":
      case "global":
        for (const n of nameList(rest)) this.publics.add(n.name.toLowerCase());
        return true;
      case "extrn":
      case "extern":
      case "externdef":
      case "proto":
        for (const n of nameList(rest)) (n.type === "" || CODE_DISTANCE.test(n.type) ? this.externals : this.data).add(n.name.toLowerCase());
        return true;
      case "externfp":
      case "externnp":
      case "externp":
        for (const n of nameList(rest)) this.externals.add(n.name.toLowerCase());
        return true;
      case "sbegin":
        return true;
      case "send":
        this.segmentEnds.push(line);
        return true;
      case "end":
        // The end of the source, which may name where the program starts.
        this.segmentEnds.push(line);
        if (name) this.addressed.add(name.toLowerCase());
        return true;
    }
    if (DATA_WORD.test(op)) {
      this.addresses(op, rest);
      return true;
    }
    if (CMACRO_DATA.test(op)) {
      this.cmacroData(op, rest);
      return true;
    }
    return false;
  }

  /** `externW club`, `localD lpKick`, `parmW <home,away>`: data, and a `parm` of the open `cProc` one of its parameters. */
  private cmacroData(op: string, rest: string): void {
    // `globalW club,0` lists a value after its one name; the others a list of names.
    const listed = nameList(rest);
    const names = /^(?:global|static)/.test(op) ? listed.slice(0, 1) : listed;
    for (const n of names) this.data.add(n.name.toLowerCase());
    const top = this.open[this.open.length - 1];
    if (top?.form !== "cproc" || !op.startsWith("parm")) return;
    for (const n of names) top.params.push({ name: n.name, type: PARAM_TYPES.get(op.slice(4)) ?? null, defaultValue: null });
  }

  private beginTable(key: string): void {
    this.table = [];
    const declared = this.tables.get(key);
    if (declared) declared.push(this.table);
    else this.tables.set(key, [this.table]);
  }

  /** A row of data. A table of addresses (`dw kickOff, passBall`) names code as `offset` does. */
  private addresses(op: string, rest: string): void {
    if (!RESERVES_ADDRESS.has(op)) {
      this.table?.push(null);
      return;
    }
    const row = addressRow(rest);
    for (const name of row) this.table?.push(name);
    for (const name of row) if (name) this.addressed.add(name.toLowerCase());
    if (op !== "dw" && op !== "dd") return;
    for (const n of nameList(rest.replace(/\b(?:code)?offset(?:32)?\b/gi, " "))) this.addressed.add(n.name.toLowerCase());
  }

  /** An instruction: the code its operand names. */
  private code(op: string, rest: string, restAt: number, line: number): void {
    if (!REPEATS.test(op) && !NO_BYTES.test(op)) this.table = null;
    if (op === "int") {
      const name = this.service.interrupt(rest);
      if (name) this.references.push({ name, key: name, line, column: restAt - op.length, how: "service" });
      return;
    }
    this.service.step(op, rest, CONDITIONAL_JUMP_OP.test(op));
    if (CALLS.has(op)) return this.target(rest, restAt, line, "call");
    if (JUMPS.has(op) || CONDITIONAL_JUMP_OP.test(op)) return this.target(rest, restAt, line, "jump");
    const used = this.macros?.get(op);
    if (used) {
      // The same use again in the same code says nothing new.
      const use = `${this.open[this.open.length - 1]?.line ?? 0} ${this.labels.length} ${op} ${rest}`;
      if (this.uses.has(use)) return;
      this.uses.add(use);
      for (const macro of used) for (const operand of macroCalls(macro, rest, isCallOp)) this.target(operand, restAt, line, "call", macro.name);
      return;
    }
    if (op === "control_dispatch") {
      // `Control_Dispatch KICK_OFF, OnKickOff` jumps to its second operand when the message is the first.
      const comma = rest.indexOf(",");
      if (comma >= 0) this.target(rest.slice(comma + 1), restAt + comma + 1, line, "jump");
      return;
    }
    if (!/offset/i.test(rest)) return;
    for (const m of rest.matchAll(ADDRESS_OF)) {
      const key = m[1]!.toLowerCase();
      this.addressed.add(key);
      this.references.push({ name: m[1]!, key, line, column: restAt + m.index + m[0].length - m[1]!.length, how: "address" });
    }
  }

  private target(operand: string, operandAt: number, line: number, how: "call" | "jump", macro?: string): void {
    const m = TARGET.exec(operand);
    if (!m) {
      if (macro === undefined) this.throughMemory(operand, operandAt, line, how);
      return;
    }
    const key = m[1]!.toLowerCase();
    if (REGISTERS.has(key) || NO_TARGET.has(key)) return;
    this.references.push({ name: m[1]!, key, line, column: operandAt + m[0].indexOf(m[1]!, m[0].trimEnd().length - m[1]!.length), how, ...(macro === undefined ? { through: "first" as const } : { macro }) });
  }

  /** `matchTable[bx]`, `cs:[bx].matchTable`, `dword ptr [matchTable+ebx*4]`: the one name in it is the table's. A second name may be a field, a number alone another entry. */
  private throughMemory(operand: string, operandAt: number, line: number, how: "call" | "jump"): void {
    let table: RegExpMatchArray | null = null;
    let register = false;
    let number = false;
    for (const word of operand.matchAll(/[\w$@?]+/g)) {
      const key = word[0].toLowerCase();
      if (/^\d/.test(key)) number = true;
      else if (REGISTERS.has(key)) register ||= !/^[c-gs]s$/.test(key);
      else if (OPERAND_WORDS.has(key)) continue;
      else if (table) return;
      else table = word;
    }
    if (!table || (number && !register)) return;
    this.references.push({ name: table[0], key: table[0].toLowerCase(), line, column: operandAt + table.index!, how, through: register ? "every" : "held" });
  }

  /** The names in the table `r` goes through, each once; none where it is no table of the file. */
  private tableEntries(r: Reference): string[] {
    if (!r.through || this.equates.has(r.key) || !this.tables.has(r.key)) return [];
    const asked = `${r.through === "every" ? 1 : 0}${r.key}`;
    const known = this.entered.get(asked);
    if (known) return known;
    const rows = (this.tables.get(r.key) ?? []).flatMap((table) => (r.through === "every" ? table : table.slice(0, 1)));
    const entries = [...new Map(rows.filter((name) => name !== null).map((name) => [name.toLowerCase(), name])).values()];
    this.entered.set(asked, entries);
    return entries;
  }

  /** A procedure that states no end reaches to the next one or to the end of its segment, else to the end of the text. */
  private closeOpen(): void {
    for (const p of this.open) {
      const stops = [this.procedures.find((q) => q.line > p.line)?.line, this.segmentEnds.find((end) => end > p.line)].filter((at) => at !== undefined);
      p.endLine = Math.max(p.line, stops.length > 0 ? Math.min(...stops) - 1 : lastNonBlank(this.lines));
    }
  }

  /** The innermost procedure of every line (index = line). */
  private owners(): Array<Procedure | undefined> {
    const owners: Array<Procedure | undefined> = new Array(this.lines.length + 1);
    // Procedures are in the order they open, so one inside another is written after it.
    for (const p of this.procedures) owners.fill(p, p.line, p.endLine + 1);
    return owners;
  }

  /** The labels that are functions, each with its end. `owners` gains the ones outside every procedure. */
  private entries(owners: Array<Procedure | undefined>): Procedure[] {
    const called = new Set<string>();
    const jumpedInto = new Set<string>();
    for (const r of this.references) {
      if (r.macro !== undefined) continue;
      if (r.how === "call") {
        if (!throughOnly(r)) called.add(r.key);
        for (const name of this.tableEntries(r)) called.add(name.toLowerCase());
      } else if (r.how === "jump" && owners[r.line]) jumpedInto.add(r.key);
    }
    const taken = new Set(this.procedures.map((p) => p.key));
    const inside: Procedure[] = [];
    const outside: Procedure[] = [];
    for (const l of this.labels) {
      if (taken.has(l.key)) continue;
      const owner = owners[l.line];
      const entered = l.exported || this.publics.has(l.key) || called.has(l.key);
      if (!entered && (owner || !(this.addressed.has(l.key) || jumpedInto.has(l.key)))) continue;
      taken.add(l.key);
      if (owner) l.endLine = owner.endLine;
      (owner ? inside : outside).push(l);
    }
    const last = lastNonBlank(this.lines);
    const stops = [...this.procedures.map((p) => p.line), ...outside.map((l) => l.line), ...this.segmentEnds].sort((a, b) => a - b);
    let at = 0;
    for (const l of outside) {
      while (at < stops.length && stops[at]! <= l.line) at++;
      l.endLine = Math.max(l.line, at < stops.length ? stops[at]! - 1 : last);
      owners.fill(l, l.line, l.endLine + 1);
    }
    return [...inside, ...outside];
  }

  private functions(): FunctionInfo[] {
    const owners = this.owners();
    const entries = this.entries(owners);
    const insideEntries = entries.filter((e) => owners[e.line] !== e);
    const declared = new Map<string, Procedure>();
    for (const p of [...this.procedures, ...entries]) if (!declared.has(p.key)) declared.set(p.key, p);
    const labels = new Set(this.labels.map((l) => l.key));

    const made = new Map<Procedure, FunctionInfo>();
    for (const p of [...this.procedures, ...entries]) {
      const exported = p.exported || this.publics.has(p.key);
      const cName = exported && p.form !== "vxd" && /^_[A-Za-z]/.test(p.name) && !declared.has(p.key.slice(1)) ? p.name.slice(1) : p.name;
      made.set(p, functionInfo(cName, p.line, Math.max(p.line, this.lastCode(p.line, p.endLine)), exported, p.params, p.service ? SERVICE_MARKER : p.near ? NEAR_MARKER : undefined));
    }
    const setup = functionInfo("<setup>", 1, 1, false, []);
    /** The function a name of the file means, else the name itself where another file may define it; null for data, or a branch inside `owner`. */
    const meant = (name: string, key: string, { how, macro }: Reference, owner: Procedure | undefined): { name: string; target: Procedure | undefined } | null => {
      const target = declared.get(key);
      // A label only a macro's call names is no function, and no other file's code either.
      if (!target && (this.data.has(key) || (macro !== undefined && labels.has(key)))) return null;
      if (how === "jump") {
        // A branch inside the procedure, or back to its own start.
        if (target ? target === owner || (owner && owners[target.line] === owner) : labels.has(key)) return null;
      } else if (how === "address" && !target && !this.externals.has(key)) return null;
      return { name: target ? made.get(target)!.name : name, target };
    };
    for (const r of this.references) {
      const owner = owners[r.line];
      const holders = [owner ? made.get(owner)! : setup, ...insideEntries.filter((e) => e.line <= r.line && r.line <= e.endLine && owners[e.line] === owner).map((e) => made.get(e)!)];
      const add = (call: CallInfo): void => holders.forEach((fn, i) => fn.calls.push(i === 0 ? call : { ...call }));
      const callOf = (name: string): CallInfo => ({ name, kind: "internal", target: null, line: r.line, column: r.column });
      if (r.how === "service") {
        add({ ...callOf(r.name), systemCall: true });
        continue;
      }
      const held = declared.has(r.key) && !throughOnly(r) ? [] : this.tableEntries(r);
      for (const entry of held) {
        const key = entry.toLowerCase();
        const found = meant(entry, key, r, owner);
        if (!found || (!found.target && !this.externals.has(key))) continue;
        add({ ...callOf(found.name), ...fallbackOf(found), ...(r.how === "jump" ? { jump: true as const } : {}), linkAs: { confidence: "INFERRED" } });
      }
      if (held.length > 0 || throughOnly(r)) continue;
      const found = meant(r.name, r.key, r, owner);
      if (!found) continue;
      const call: CallInfo = { ...callOf(found.name), ...fallbackOf(found) };
      if (r.macro !== undefined) {
        const target = found.target ? made.get(found.target)! : null;
        if (owner) for (const fn of holders) this.macroCalls.push({ symbol: fn.name, macro: r.macro, call, target });
        continue;
      }
      if (r.how === "jump") call.jump = true;
      if (r.how === "address") call.passed = "argument";
      add(call);
    }
    for (const fn of made.values()) {
      // One link stands for a pair of procedures: where one both calls the other and hands on its address, the call.
      if (!fn.calls.some((c) => c.passed)) continue;
      const called = new Set(fn.calls.filter((c) => !c.passed).map((c) => c.name));
      fn.calls = fn.calls.filter((c) => !c.passed || !called.has(c.name));
    }
    const functions = [...made.values()].sort((a, b) => a.line - b.line);
    return setup.calls.length > 0 ? [setup, ...functions] : functions;
  }

  /** The last line of `from`…`to` that holds code. */
  private lastCode(from: number, to: number): number {
    let line = Math.min(to, this.lines.length);
    while (line > from && this.lines[line - 1] === "") line--;
    return line;
  }
}

/** The name C gives a procedure of another file (`_kickOff` → `kickOff`). */
function fallbackOf(found: { name: string; target: unknown }): Pick<CallInfo, "fallbackName"> {
  return !found.target && /^_[A-Za-z]/.test(found.name) ? { fallbackName: found.name.slice(1) } : {};
}

/** `NEAR C USES si di, club:WORD, league:PTR BYTE`: the parameters after the attributes. */
function masmParams(text: string): ParamInfo[] {
  if (!text.includes(":")) return [];
  const out: ParamInfo[] = [];
  for (const part of splitTopLevelCommas(text)) {
    const colon = part.indexOf(":");
    const name = colon < 0 ? undefined : /([A-Za-z_$@?][A-Za-z0-9_$@?]*)[ \t]*$/.exec(part.slice(0, colon))?.[1];
    if (name) out.push({ name, type: part.slice(colon + 1).trim().toLowerCase() || null, defaultValue: null });
  }
  return out;
}

function functionInfo(name: string, line: number, endLine: number, isExported: boolean, params: ParamInfo[], marker?: string): FunctionInfo {
  return { name, params, returnType: null, isAsync: false, isExported, decorators: [], ...(marker ? { markers: [marker] } : {}), calls: [], line, endLine };
}
