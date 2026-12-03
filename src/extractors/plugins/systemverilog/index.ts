import type { CallInfo, ClassInfo, FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";
import type { CallPattern, RegexLangSpec } from "../shared/regex-base.js";
import { matchingBracket } from "../shared/text-scan.js";

/**
 * SystemVerilog regex spec. `module x #(…) (…);` … `endmodule`, `interface`, `program`, `package` and `class` are
 * classes (an interface has kind `interface`); a `function` / `task` is a function ending at `endfunction` / `endtask`
 * (a prototype — `extern`, `pure`, a DPI `import` — has no body and is none). A module instantiation
 * (`latch_cut #(.Depth(1)) i_cut (…);`, also an array of instances) is a call of the module's type, owned by a member
 * of the module named like it (its constructor), so the linker reaches the instantiated module's class; a call
 * `pkg::f(x)` is read `pkg.f` (the package's member). `` `include "x.svh" `` and `import pkg::*;` / `pkg::name` are
 * imports (resolve.ts). Comments and strings are blanked first (`codeLines`); `.v` is the V plugin's.
 */

const IDENT = "[A-Za-z_]\\w*";

/** Lines as code only: `//` and block comments and the contents of strings blanked, line breaks and columns kept. */
function blank(text: string): string {
  let out = "";
  let kept = 0;
  const wipe = (from: number, to: number) => {
    out += text.slice(kept, from) + text.slice(from, to).replace(/[^\n]/g, " ");
    kept = to;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "/" && text[i + 1] === "/") {
      let e = text.indexOf("\n", i);
      if (e < 0) e = text.length;
      wipe(i, e);
      i = e;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      const end = e < 0 ? text.length : e + 2;
      wipe(i, end);
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"' && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      wipe(i + 1, Math.min(j, text.length));
      i = j + 1;
    } else i++;
  }
  return out + text.slice(kept);
}

interface Memo {
  code: readonly string[];
  codeText: string;
  ends?: ReadonlyMap<number, number>;
}
const memos = new WeakMap<readonly string[], Memo>();
function memoOf(lines: readonly string[]): Memo {
  let m = memos.get(lines);
  if (!m) {
    const codeText = blank(lines.join("\n"));
    memos.set(lines, (m = { code: codeText.split("\n"), codeText }));
  }
  return m;
}
const codeLines = (lines: readonly string[]): readonly string[] => memoOf(lines).code;

/** `module x`, `interface x`, `package x`, `program x`, `class x` (a type's own declaration, never a prototype or `typedef`). */
const UNIT_HEAD = new RegExp(String.raw`^\s*(?:virtual\s+)?(module|macromodule|interface|package|program|class)\b(?:\s+(?:automatic|static))?\s+(${IDENT})`);
const UNIT_END = /^\s*(endmodule|endinterface|endpackage|endprogram|endclass)\b/;
const FUNC_HEAD = /^\s*(?:(?:static|virtual|local|protected)\s+)*(?:function|task)\b/;
const FUNC_NAME = new RegExp(String.raw`^\s*(?:(?:static|virtual|local|protected)\s+)*(?:function|task)\b(?:\s+(?:automatic|static))?(?:\s+[^(;]*?)?\s+(${IDENT})\s*(?=[(;])`);

/** Every unit's and function's extent: 0-based start line → 1-based end line, by one pass with a stack. */
function blockEnds(lines: readonly string[]): ReadonlyMap<number, number> {
  const memo = memoOf(lines);
  if (memo.ends) return memo.ends;
  const ends = new Map<number, number>();
  const stack: Array<{ kind: "unit" | "fn"; at: number }> = [];
  memo.code.forEach((line, i) => {
    if (UNIT_HEAD.test(line)) stack.push({ kind: "unit", at: i });
    else if (FUNC_HEAD.test(line) && FUNC_NAME.test(line)) stack.push({ kind: "fn", at: i });
    const unitEnd = UNIT_END.test(line);
    const fnEnds = (line.match(/\b(?:endfunction|endtask)\b/g) ?? []).length;
    for (let k = 0; k < fnEnds; k++) closeTop("fn", i);
    if (unitEnd) closeTop("unit", i);
  });
  function closeTop(kind: "unit" | "fn", line: number): void {
    for (let s = stack.length - 1; s >= 0; s--) {
      if (stack[s]!.kind !== kind) continue;
      ends.set(stack[s]!.at, line + 1);
      stack.length = s;
      return;
    }
  }
  memo.ends = ends;
  return ends;
}

const KEYWORDS = new Set([
  "if", "else", "for", "foreach", "while", "do", "repeat", "forever", "case", "casez", "casex", "begin", "end", "return", "assign", "always", "always_ff",
  "always_comb", "always_latch", "initial", "final", "generate", "endgenerate", "module", "function", "task", "class", "interface", "package", "program",
  "input", "output", "inout", "ref", "parameter", "localparam", "typedef", "import", "export", "assert", "assume", "cover", "property", "sequence",
  "covergroup", "wait", "fork", "join", "disable", "force", "release", "new", "super", "this", "automatic", "static", "const", "var", "genvar", "specify",
  "and", "or", "not", "nand", "nor", "xor", "xnor", "buf", "bufif0", "bufif1", "notif0", "notif1", "pullup", "pulldown", "defparam", "modport", "clocking",
  "unique", "unique0", "priority", "with", "inside", "dist", "union", "struct", "enum", "event", "rand", "randc", "constraint", "extern", "virtual",
]);

/** A name followed by `(`: not a keyword, not a system task (`$display`), not a method after `.` or a macro (`` `FF( ``). */
const CALL: CallPattern = {
  pattern: new RegExp(String.raw`(?<![\w$.\x60])(${IDENT}(?:::${IDENT})?(?:\.${IDENT})*)\s*\(`),
  buildName: (m) => {
    const name = m[1]!.replace(/::/g, ".");
    return { name, leafName: name.slice(name.lastIndexOf(".") + 1), keepNoise: true };
  },
  replacesBaseline: true,
};

function parseSvParam(text: string): ParamInfo | null {
  const m = /^\s*(?:(?:input|output|inout|ref|const|var)\s+)*(.*?)\s*\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)*(?:=\s*(.+))?$/s.exec(text);
  if (!m) return null;
  return { name: m[2]!, type: m[1]?.trim().replace(/\s+/g, " ") || null, defaultValue: m[3]?.trim() ?? null };
}

function parseSvReturnType(line: string): string | null {
  if (!/\bfunction\b/.test(line)) return null;
  const m = /\bfunction\b(?:\s+(?:automatic|static))?(?:\s+([^(;]*?))?\s+[A-Za-z_]\w*\s*[(;]/.exec(line);
  return m?.[1]?.trim().replace(/\s+/g, " ") || null;
}

/** The calls of a module's own text (outside its functions): instantiations of a module — type, optional `#(…)`, instance name, `(`. */
function instantiations(code: readonly string[], from: number, to: number, skip: ReadonlyArray<[number, number]>): CallInfo[] {
  const out: CallInfo[] = [];
  for (let i = from; i < to; i++) {
    if (skip.some(([a, b]) => i + 1 >= a && i + 1 <= b)) continue;
    const line = code[i]!;
    const head = new RegExp(String.raw`^(\s*)(${IDENT})\s*(#)?`).exec(line);
    if (!head || KEYWORDS.has(head[2]!)) continue;
    const type = head[2]!;
    let rest = `${line.slice(head[0].length)}\n${code[i + 1] ?? ""}`;
    if (head[3]) {
      // `#(` — the parameter list may span lines: read to its closing parenthesis.
      const text = code.slice(i, Math.min(code.length, to, i + 80)).join("\n");
      const open = text.indexOf("(", head[0].length - 1);
      const close = open < 0 ? -1 : matchingBracket(text, open, { pair: "()" });
      if (close < 0) continue;
      rest = text.slice(close + 1);
    }
    if (!new RegExp(String.raw`^\s*${IDENT}\s*(?:\[[^\]]*\]\s*)*\(`).test(rest)) continue;
    out.push({ name: type, kind: "internal", target: null, line: i + 1, column: head[1]!.length });
  }
  // A package function called from the module's own statements (`assign w = door_pkg::width(c);`).
  for (let i = from; i < to; i++) {
    if (skip.some(([a, b]) => i + 1 >= a && i + 1 <= b) || !code[i]!.includes("::")) continue;
    for (const m of code[i]!.matchAll(new RegExp(String.raw`(?<![\w.])(${IDENT})::(${IDENT})\s*\(`, "g"))) {
      out.push({ name: `${m[1]}.${m[2]}`, kind: "internal", target: null, line: i + 1, column: m.index });
    }
  }
  out.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  return out;
}

const IMPORT_HEAD = /^\s*import\s+/y;
const IMPORT_ITEM = /([A-Za-z_]\w*)::(\*|[A-Za-z_]\w*)/y;
const IMPORT_SEP = /\s*,?\s*/y;

/**
 * The `pkg::item` pairs of an `import a::*, b::c;` line, `null` when the line is not one: items are read one at a time
 * (no repeated group, so a long list never backtracks), each followed by an optional comma, the list ending in `;`.
 */
function importItems(line: string): RegExpExecArray[] | null {
  IMPORT_HEAD.lastIndex = 0;
  if (!IMPORT_HEAD.test(line)) return null;
  const items: RegExpExecArray[] = [];
  let pos = IMPORT_HEAD.lastIndex;
  for (;;) {
    IMPORT_ITEM.lastIndex = pos;
    const m = IMPORT_ITEM.exec(line);
    if (!m) break;
    items.push(m);
    IMPORT_SEP.lastIndex = IMPORT_ITEM.lastIndex;
    IMPORT_SEP.test(line);
    pos = IMPORT_SEP.lastIndex;
  }
  return items.length > 0 && line[pos] === ";" ? items : null;
}

export function systemverilogImports(lines: readonly string[]): ImportInfo[] {
  const out: ImportInfo[] = [];
  const raw = lines;
  codeLines(lines).forEach((line, i) => {
    const inc = /^\s*`include\b/.test(raw[i] ?? "") ? /`include\s+"([^"]+)"/.exec(raw[i]!) : null;
    if (inc) out.push({ source: inc[1]!, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: i + 1 });
    const items = importItems(line);
    if (!items) return;
    const byPackage = new Map<string, string[]>();
    for (const m of items) {
      const names = byPackage.get(m[1]!) ?? [];
      if (m[2] !== "*") names.push(m[2]!);
      byPackage.set(m[1]!, names);
    }
    for (const [pkg, names] of byPackage) out.push({ source: pkg, specifiers: names, isDefault: false, isNamespace: names.length === 0, isType: false, line: i + 1 });
  });
  return out;
}

export const systemverilogSpec: RegexLangSpec = {
  language: "systemverilog",
  extensions: [".sv", ".svh"],
  lineCommentPrefixes: ["//"],
  blockEnds,
  callSourceLines: codeLines,
  functionPatterns: [{
    pattern: FUNC_NAME,
    isExported: () => true,
    accept: (lines, i) => FUNC_HEAD.test(codeLines(lines)[i] ?? ""),
  }],
  classPatterns: [],
  importPatterns: [],
  extractImports: systemverilogImports,
  callPatterns: [CALL],
  parseParam: parseSvParam,
  parseReturnType: parseSvReturnType,
  inlineBodyColumn: () => -1,
  extractClasses: (lines, fns) => {
    const code = codeLines(lines);
    const ends = blockEnds(lines);
    const units: ClassInfo[] = [];
    code.forEach((line, i) => {
      const m = UNIT_HEAD.exec(line);
      const end = ends.get(i);
      if (!m || !end) return;
      const kind = m[1];
      const cls: ClassInfo = {
        name: m[2]!, extends: /\bextends\s+(\w+)/.exec(line)?.[1] ?? null, implements: [], decorators: [], methods: [], properties: [],
        isExported: true, line: i + 1, endLine: end,
      };
      if (kind === "interface") cls.kind = "interface";
      units.push(cls);
    });
    for (const cls of units) {
      const inner = units.filter((u) => u !== cls && u.line > cls.line && u.endLine <= cls.endLine);
      const own = fns.filter((f) => f.line > cls.line && f.endLine <= cls.endLine && !inner.some((u) => f.line > u.line && f.line <= u.endLine));
      cls.methods = own;
      const kind = UNIT_HEAD.exec(code[cls.line - 1]!)![1]!;
      if (kind === "module" || kind === "macromodule" || kind === "interface" || kind === "program") {
        const spans = own.map((f): [number, number] => [f.line, f.endLine]);
        const inside = inner.map((u): [number, number] => [u.line, u.endLine]);
        const calls = instantiations(code, cls.line, cls.endLine - 1, [...spans, ...inside]);
        {
          const ctor: FunctionInfo = { name: cls.name, params: [], returnType: null, isAsync: false, isExported: true, decorators: [], calls, line: cls.line, endLine: cls.endLine, isConstructor: true };
          cls.methods = [ctor, ...own];
        }
      }
    }
    return units;
  },
};
