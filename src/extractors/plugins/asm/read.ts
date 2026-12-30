import type { CallInfo, FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";
import { lastNonBlank, splitTopLevelCommas } from "../shared/text-scan.js";
import { includeOf } from "./includes.js";
import { NAME, codeLines } from "./source.js";

/**
 * The assembler reader: procedures, what they call and what the file includes.
 *
 *  - A procedure is `X PROC … ENDP` (`PROC X` too), `cProc X,<…> … cEnd` (cmacros) or `BeginProc X … EndProc X` (VxD).
 *    One that states no end reaches to the next. A procedure stated once per conditional arm above one body is one.
 *  - A label is code any caller may enter, so it is a function only where something says it is one: it is `PUBLIC`, a
 *    `call` of the file names it, or, outside every procedure, `END`, an address (`offset X`, `dw X`) or a jump from a
 *    procedure does. A label inside a procedure runs to that procedure's end and holds the same calls from there on.
 *  - `call`, `cCall`, `invoke`, `VMMcall` and `VxDcall` of a name are calls. A register, a memory operand and a name the
 *    file declares as data hold an address no text states: no call.
 *  - `jmp`, a conditional jump, `VMMjmp`, `VxDjmp` and `Control_Dispatch` to code outside the procedure hand over control
 *    (`CallInfo.jump`); a jump inside it is a loop or a branch.
 *  - `offset X` of a procedure in a statement hands it on (`CallInfo.passed`).
 *  - The C compiler puts `_` before every C name. A public `_kickOff` is therefore listed as `kickOff`, the name C calls
 *    it by, and a call of `_kickOff` falls back to `kickOff`. A `BeginProc _X` keeps its name: a VxD service is called so.
 */

/** `FunctionInfo.markers`: a procedure only its own segment can call, and a service every VxD can (read by `linked-names.ts`). */
export const NEAR_MARKER = "near";
export const SERVICE_MARKER = "service";

export interface AsmRead {
  functions: FunctionInfo[];
  imports: ImportInfo[];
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
  how: "call" | "jump" | "address";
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
/** Lines of prose: a second word that reads as a declaration is none. */
const PROSE: ReadonlySet<string> = new Set(["title", "subttl", "subtitle", "name", "page", "echo", "comment"]);

const HEAD = new RegExp(`^[ \\t]*(${NAME})[ \\t]*(::?)?`);
const WORD = new RegExp(`^[ \\t]*(${NAME})`);
const DATA_WORD = /^(?:d[bwdfqt]|byte|sbyte|word|sword|dword|sdword|fword|qword|tbyte|real[48]|equ|textequ|catstr|group|res[bwdq])$/;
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
  if (!read) memo.set(lines, (read = new Reader(codeLines(lines)).read()));
  return read;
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
  /** The structure being declared: its fields are no data of the file. */
  private structure: string | null = null;

  constructor(private readonly lines: readonly string[]) {}

  read(): AsmRead {
    for (let i = 0; i < this.lines.length; i++) if (this.lines[i] !== "") this.statement(this.lines[i]!, i + 1);
    this.closeOpen();
    return { functions: this.functions(), imports: this.imports };
  }

  /** One line: its label, then the instruction, directive or declaration on it. */
  private statement(line: string, at: number): void {
    const included = includeOf(line);
    if (included !== null) {
      this.imports.push({ source: included, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: at });
      return;
    }
    const head = HEAD.exec(line);
    if (!head) return;
    let from = 0;
    if (head[2]) {
      this.label(head[1]!, at, false);
      from = head[0].length;
    }
    const first = WORD.exec(line.slice(from));
    if (!first) return;
    const word = first[1]!;
    const op = word.toLowerCase();
    const restAt = from + first[0].length;
    const rest = line.slice(restAt);
    if (PROSE.has(op)) return;
    if (this.structure !== null) {
      if ((op === this.structure && /^[ \t]+ends\b/i.test(rest)) || op === "ends") this.structure = null;
      return;
    }
    if (!head[2] && this.declaration(word, op, rest, at)) return;
    this.code(op, rest, restAt, at);
  }

  private label(name: string, line: number, exported: boolean, near = false): void {
    if (!NO_TARGET.has(name.toLowerCase())) this.labels.push({ name, key: name.toLowerCase(), line, endLine: 0, exported, form: "label", near, service: false, params: [] });
  }

  /** `attributes`: the words after the name (`NEAR PASCAL PUBLIC`, `<PUBLIC,FAR>`). */
  private begin(name: string, line: number, exported: boolean, form: Procedure["form"], attributes: string, params: ParamInfo[] = []): void {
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
        else this.data.add(op);
        return true;
      case "struc":
      case "struct":
      case "union":
        this.structure = op;
        return true;
      case "ends":
        this.segmentEnds.push(line);
        return true;
      case "segment":
        return true;
    }
    if (DATA_WORD.test(what) || /^[ \t]*=/.test(rest)) {
      this.data.add(op);
      // A table of addresses (`dw kickOff, passBall`) names code as `offset` does.
      if (what === "dw" || what === "dd") this.table(after);
      return true;
    }
    return this.directive(op, rest, line);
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
      case "dw":
      case "dd":
        this.table(rest);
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

  private table(rest: string): void {
    for (const n of nameList(rest.replace(/\b(?:code)?offset(?:32)?\b/gi, " "))) this.addressed.add(n.name.toLowerCase());
  }

  /** An instruction: the code its operand names. */
  private code(op: string, rest: string, restAt: number, line: number): void {
    if (CALLS.has(op)) return this.target(rest, restAt, line, "call");
    if (JUMPS.has(op) || CONDITIONAL_JUMP_OP.test(op)) return this.target(rest, restAt, line, "jump");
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

  private target(operand: string, operandAt: number, line: number, how: "call" | "jump"): void {
    const m = TARGET.exec(operand);
    if (!m) return;
    const key = m[1]!.toLowerCase();
    if (REGISTERS.has(key) || NO_TARGET.has(key)) return;
    this.references.push({ name: m[1]!, key, line, column: operandAt + m[0].indexOf(m[1]!, m[0].trimEnd().length - m[1]!.length), how });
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
      if (r.how === "call") called.add(r.key);
      else if (r.how === "jump" && owners[r.line]) jumpedInto.add(r.key);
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
    for (const r of this.references) {
      const owner = owners[r.line];
      const target = declared.get(r.key);
      if (!target && this.data.has(r.key)) continue;
      if (r.how === "jump") {
        // A branch inside the procedure, or back to its own start.
        if (target ? target === owner || (owner && owners[target.line] === owner) : labels.has(r.key)) continue;
      } else if (r.how === "address" && !target && !this.externals.has(r.key)) continue;
      const call: CallInfo = { name: target ? made.get(target)!.name : r.name, kind: "internal", target: null, line: r.line, column: r.column };
      if (!target && /^_[A-Za-z]/.test(r.name)) call.fallbackName = r.name.slice(1);
      if (r.how === "jump") call.jump = true;
      if (r.how === "address") call.passed = "argument";
      (owner ? made.get(owner)! : setup).calls.push(call);
      for (const e of insideEntries) if (e.line <= r.line && r.line <= e.endLine && owners[e.line] === owner) made.get(e)!.calls.push({ ...call });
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
