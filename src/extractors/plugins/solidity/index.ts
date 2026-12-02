import type { ClassInfo, FunctionInfo, ImportInfo, ParamInfo, PropertyInfo } from "../../../types/analysis.js";
import type { CallPattern, RegexLangSpec } from "../shared/regex-base.js";
import { extractClassesWithSpec } from "../shared/regex-base.js";
import { splitTopLevelCommas } from "../shared/text-scan.js";

/**
 * Solidity regex spec. `contract`, `abstract contract`, `library` and `interface` are the class concept (`is A, B`
 * their bases: the first that does not read as an interface is the superclass, the rest are implemented); `function`,
 * `constructor`, `receive` and `fallback` are its methods, a function outside any contract a free function.
 * A declaration ends at its `{` block or, in an interface or an abstract contract, at its `;` (`blockEnds`).
 * Comments are blanked before any reading (`solidityBlank`); strings stay, an import path is one. A storage variable
 * at a contract's own depth is a field, an `event` a name in `ClassInfo.events` (an `emit` is no call: an event is
 * not a function), a modifier a decorator of the function that applies it, and `view` / `pure` / `payable` too.
 */

const IDENT = String.raw`[A-Za-z_$][\w$]*`;

/** The text with `//` and block comments blanked (line breaks and columns kept); strings are copied as written. */
export function solidityBlank(text: string): string {
  let out = "";
  let kept = 0;
  let i = 0;
  const n = text.length;
  const wipe = (from: number, to: number) => {
    const wiped = text.slice(from, to);
    out += text.slice(kept, from) + wiped.replace(/[^\n\r]/g, " ");
    kept = to;
  };
  while (i < n) {
    const c = text[i]!;
    if (c === '"' || c === "'") {
      i++;
      while (i < n && text[i] !== c && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      let e = text.indexOf("\n", i);
      if (e < 0) e = n;
      wipe(i, e);
      i = e;
    } else if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      wipe(i, end);
      i = end;
    } else i++;
  }
  return out + text.slice(kept);
}

/** What the structure scan reads once per lines array: the text with strings blanked, and each `{`'s partner. */
interface Memo {
  starts: number[];
  code: string;
  partner: Map<number, number>;
  ends?: ReadonlyMap<number, number>;
}
const memos = new WeakMap<readonly string[], Memo>();
function memoOf(lines: readonly string[]): Memo {
  let memo = memos.get(lines);
  if (memo) return memo;
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) { starts.push(at); at += l.length + 1; }
  // Strings blanked: a `{` or `;` inside one closes nothing.
  const code = lines.join("\n").replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (s) => s[0] + " ".repeat(s.length - 2) + s[0]);
  const partner = new Map<number, number>();
  const stack: number[] = [];
  for (let k = 0; k < code.length; k++) {
    const c = code.charCodeAt(k);
    if (c === 123) stack.push(k);
    else if (c === 125 && stack.length > 0) partner.set(stack.pop()!, k);
  }
  memos.set(lines, (memo = { starts, code, partner }));
  return memo;
}

function lineOfOffset(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid; else hi = mid - 1;
  }
  return lo;
}

const FUNCTION = new RegExp(String.raw`^\s*function\s+(${IDENT})\s*\(`);
const SPECIAL = /^\s*(constructor|receive|fallback)\s*\(/;
const CONTRACT = new RegExp(String.raw`^\s*(?:abstract\s+)?contract\s+(${IDENT})\b`);
const LIBRARY = new RegExp(String.raw`^\s*library\s+(${IDENT})\b`);
const INTERFACE = new RegExp(String.raw`^\s*interface\s+(${IDENT})\b`);

/** The header of the declaration starting on line `i`: its text up to the `{` or `;` that ends it, and that character's offset. */
function headerOf(lines: readonly string[], i: number): { text: string; end: number; terminator: "{" | ";" | "" } {
  const { starts, code } = memoOf(lines);
  const from = starts[i] ?? 0;
  let depth = 0;
  const limit = Math.min(code.length, from + 4000);
  for (let k = from; k < limit; k++) {
    const c = code[k]!;
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth <= 0 && (c === "{" || c === ";")) return { text: code.slice(from, k), end: k, terminator: c };
  }
  return { text: code.slice(from, limit), end: limit, terminator: "" };
}

/** Where each declaration ends: 0-based start line → 1-based end line (its `}`, or the line of the `;` of a bodiless one). */
function blockEnds(lines: readonly string[]): ReadonlyMap<number, number> {
  const memo = memoOf(lines);
  if (memo.ends) return memo.ends;
  const ends = new Map<number, number>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (!/\b(?:function|constructor|receive|fallback|contract|library|interface)\b/.test(l)) continue;
    if (!FUNCTION.test(l) && !SPECIAL.test(l) && !CONTRACT.test(l) && !LIBRARY.test(l) && !INTERFACE.test(l)) continue;
    const h = headerOf(lines, i);
    if (h.terminator === ";") ends.set(i, lineOfOffset(memo.starts, h.end) + 1);
    else if (h.terminator === "{") {
      const close = memo.partner.get(h.end);
      ends.set(i, close === undefined ? lines.length : lineOfOffset(memo.starts, close) + 1);
    }
  }
  memo.ends = ends;
  return ends;
}

const DATA_LOCATION = new Set(["memory", "storage", "calldata", "indexed", "payable"]);

/** `string calldata name` → name `name`, type `string`; an unnamed `address` is a parameter named `_`. */
function parseParam(raw: string): ParamInfo | null {
  const tokens = raw.trim().replace(/\s+/g, " ").split(" ").filter(Boolean);
  if (tokens.length === 0) return null;
  const last = tokens[tokens.length - 1]!;
  if (tokens.length > 1 && !DATA_LOCATION.has(last)) return { name: last, type: tokens.slice(0, -1).filter((t) => !DATA_LOCATION.has(t)).join(" ") || null, defaultValue: null };
  return { name: "_", type: tokens.filter((t) => !DATA_LOCATION.has(t)).join(" ") || null, defaultValue: null };
}

/** Names that are no call: keywords, value types, casts and the globals. */
const NOT_CALL = new Set([
  "if", "for", "while", "do", "else", "return", "returns", "catch", "try", "unchecked", "require", "assert", "revert", "emit",
  "address", "payable", "bool", "string", "bytes", "uint", "int", "type", "mapping", "keccak256", "sha256", "ripemd160",
  "ecrecover", "addmod", "mulmod", "selfdestruct", "gasleft", "blockhash", "function", "modifier", "event", "error",
  "struct", "enum", "using", "import", "pragma", "delete", "assembly", "this", "super",
]);
const NOT_CALL_HEAD = new Set(["abi", "msg", "block", "tx", "type"]);

function isBuiltinName(name: string): boolean {
  const head = name.split(".")[0]!;
  if (name.includes(".")) return NOT_CALL_HEAD.has(head);
  return NOT_CALL.has(name) || /^(?:u?int\d*|bytes\d+)$/.test(name);
}

const CALL = new RegExp(String.raw`(?<![\w$.])(${IDENT}(?:\.${IDENT})*)\s*(?:\{[^{}]*\}\s*)?\(`);
/** `Type(x).method(` — a call on a cast: the contract's own method. */
const CAST_CALL = new RegExp(String.raw`(?<![\w$.])([A-Z][\w$]*)\s*\((?:[^()]|\([^()]*\))*\)\s*\.\s*(${IDENT})\s*(?:\{[^{}]*\}\s*)?\(`);

const CALLS: CallPattern[] = [
  {
    pattern: CAST_CALL,
    buildName: (m) => ({ name: `${m[1]}.${m[2]}`, leafName: m[2]!, receiverType: m[1]! }),
    replacesBaseline: true,
  },
  {
    pattern: CALL,
    buildName: (m) => {
      const name = m[1]!;
      const noName = { name: "", leafName: "" };
      if (isBuiltinName(name)) return noName;
      const before = m.input.slice(0, m.index);
      // A declaration's own name and an event or error raised (`emit Won(…)`, `revert NotOwner()`) call nothing.
      if (/\b(?:function|modifier|event|error|emit|revert|struct|enum|contract|library|interface)\s+$/.test(before)) return noName;
      // An undotted capitalized name is a cast (`IERC20(token)`) or a struct literal, never a call — but `new Club(…)` builds one.
      if (!name.includes(".") && /^[A-Z]/.test(name) && !/\bnew\s+$/.test(before)) return noName;
      // `Type(x).method(`: the cast reads as the receiver of the call the other pattern named.
      if (/^\s*\((?:[^()]|\([^()]*\))*\)\s*\./.test(m.input.slice(m.index + m[0].length - 1)) && /^[A-Z]/.test(name) && !name.includes(".")) return noName;
      return { name, leafName: name.slice(name.lastIndexOf(".") + 1) };
    },
    replacesBaseline: true,
  },
];

/** Imports: `import "./x.sol";`, `import "./x.sol" as X;`, `import {A, B as C} from "./x.sol";`, `import * as X from "./x.sol";`. */
export function solidityImports(lines: readonly string[]): ImportInfo[] {
  const text = lines.join("\n");
  const out: ImportInfo[] = [];
  if (!text.includes("import")) return out;
  const re = /(?:^|[;}\s])import\s+(?:([^;"']*?)\s+from\s+)?["']([^"'\n]+)["']\s*(?:as\s+([A-Za-z_$][\w$]*))?\s*;/g;
  const memo = memoOf(lines);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const source = m[2]!;
    const clause = m[1]?.trim() ?? "";
    const specifiers: string[] = [];
    const aliases: Record<string, string> = {};
    let isNamespace = false;
    if (clause.startsWith("{")) {
      for (const part of splitTopLevelCommas(clause.replace(/^\{|\}$/g, ""))) {
        const pm = /^\s*([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part);
        if (!pm) continue;
        const local = pm[2] ?? pm[1]!;
        specifiers.push(local);
        if (pm[2]) aliases[local] = pm[1]!;
      }
    } else if (clause.startsWith("*")) {
      const am = /as\s+([A-Za-z_$][\w$]*)/.exec(clause);
      if (am) { specifiers.push(am[1]!); isNamespace = true; }
    } else if (m[3]) {
      specifiers.push(m[3]);
      isNamespace = true;
    }
    const imp: ImportInfo = { source, specifiers, isDefault: false, isNamespace, isType: false, line: lineOfOffset(memo.starts, m.index + m[0].indexOf("import")) + 1 };
    if (Object.keys(aliases).length > 0) imp.aliases = aliases;
    out.push(imp);
  }
  return out;
}

/** The bases a header names: `contract A is B, C(1), D {` → `["B", "C", "D"]`. */
function basesOf(header: string): string[] {
  const m = /\bis\b([\s\S]*)$/.exec(header);
  if (!m) return [];
  return splitTopLevelCommas(m[1]!).map((s) => /^\s*([A-Za-z_$][\w$.]*)/.exec(s)?.[1]?.split(".").pop() ?? "").filter(Boolean);
}

const VISIBILITY = /\b(public|external|internal|private)\b/;
const MUTABILITY = /\b(view|pure|payable)\b/g;

/** What a function header says beyond its name and parameters: visibility, mutability, modifiers, the returned types. */
function refineFunction(lines: readonly string[], fn: FunctionInfo, owner: ClassInfo | null): void {
  const header = headerOf(lines, fn.line - 1).text;
  // After the parameter list: `external view virtual override onlyOwner nonReentrant returns (address x)`.
  let depth = 0;
  let close = -1;
  const open = header.indexOf("(");
  for (let k = open; k >= 0 && k < header.length; k++) {
    if (header[k] === "(") depth++;
    else if (header[k] === ")" && --depth === 0) { close = k; break; }
  }
  const tail = close >= 0 ? header.slice(close + 1) : "";
  const ret = /\breturns\s*\(([^)]*(?:\([^)]*\)[^)]*)*)\)/.exec(tail);
  const attrs = ret ? tail.slice(0, ret.index) : tail;
  const vis = VISIBILITY.exec(attrs)?.[1];
  fn.visibility = vis === "internal" ? "protected" : vis === "private" ? "private" : "public";
  fn.isExported = vis === undefined ? owner?.kind === "interface" || fn.name === "constructor" || fn.name === "receive" || fn.name === "fallback" : vis === "public" || vis === "external";
  if (ret) {
    const types = splitTopLevelCommas(ret[1]!).map((p) => parseParam(p)?.type).filter((t): t is string => !!t);
    fn.returnType = types.length === 1 ? types[0]! : types.length > 1 ? `(${types.join(", ")})` : null;
  }
  const decorators: string[] = [];
  const words = attrs.replace(VISIBILITY, " ");
  for (const w of words.matchAll(MUTABILITY)) decorators.push(w[1]!);
  // `virtual`, `override(A, B)` and each modifier invocation, arguments kept.
  for (const m of words.matchAll(new RegExp(String.raw`\b(${IDENT})\s*(\((?:[^()]|\([^()]*\))*\))?`, "g"))) {
    const word = m[1]!;
    if (/^(?:view|pure|payable)$/.test(word)) continue;
    decorators.push(m[2] ? `${word}${m[2]}` : word);
  }
  fn.decorators = [...new Set(decorators)];
}

const FIELD_TYPE = String.raw`(?:__MAP__|${IDENT}(?:\.${IDENT})*(?:\s*\[[^\]]*\])*(?:\s+payable)?)`;
const FIELD = new RegExp(
  String.raw`^\s*(${FIELD_TYPE})\s+((?:(?:public|private|internal|constant|immutable|transient|override(?:\s*\([^)]*\))?)\s+)*)(${IDENT})\s*(?:=[^;]*)?;`,
);
const NOT_A_TYPE = new Set(["return", "using", "emit", "revert", "import", "pragma", "delete", "event", "error", "struct", "enum", "function", "modifier", "type", "contract", "library", "interface", "constructor", "else", "if", "for", "while", "do"]);

/** A contract's own depth: storage variables and `event` names, never what a function body or a struct holds. */
function membersOf(lines: readonly string[], cls: ClassInfo): { properties: PropertyInfo[]; events: string[]; lines: number[] } {
  const properties: PropertyInfo[] = [];
  const declLines: number[] = [];
  const events: string[] = [];
  const { code, partner, starts } = memoOf(lines);
  const open = code.indexOf("{", starts[cls.line - 1] ?? 0);
  const close = open >= 0 ? partner.get(open) : undefined;
  if (open < 0 || close === undefined) return { properties, events, lines: declLines };
  // One walk over the body at depth 0: statements end at `;` or at a block's `}`.
  let depth = 0;
  let stmtStart = open + 1;
  for (let k = open + 1; k < close; k++) {
    const c = code[k]!;
    if (c === "{") {
      if (depth === 0) {
        // A function, struct or modifier header is not a field: its statement ends at the matching `}`.
        const end = partner.get(k);
        if (end === undefined) break;
        k = end;
        stmtStart = k + 1;
      }
    } else if (c === ";" && depth === 0) {
      const stmt = code.slice(stmtStart, k + 1);
      stmtStart = k + 1;
      const ev = /^\s*event\s+([A-Za-z_$][\w$]*)/.exec(stmt);
      if (ev) { events.push(ev[1]!); continue; }
      // A mapping's type nests to any depth: its balanced parentheses are set aside as one token, then restored.
      let mapType: string | null = null;
      let text = stmt;
      const mapAt = /^\s*mapping\s*\(/.exec(stmt);
      if (mapAt) {
        let d = 0;
        let e = mapAt[0].length - 1;
        for (; e < stmt.length; e++) {
          if (stmt[e] === "(") d++;
          else if (stmt[e] === ")" && --d === 0) break;
        }
        if (e < stmt.length) {
          mapType = stmt.slice(mapAt[0].indexOf("mapping"), e + 1);
          text = "__MAP__" + stmt.slice(e + 1);
        }
      }
      const fm = FIELD.exec(text);
      if (!fm || NOT_A_TYPE.has(fm[1]!.split(/[\s(]/)[0]!) || /^\s*function\b/.test(stmt)) continue;
      const mods = fm[2] ?? "";
      declLines.push(lineOfOffset(starts, stmtStart - stmt.length + (/^\s*/.exec(stmt)?.[0].length ?? 0)) + 1);
      properties.push({
        name: fm[3]!,
        type: (mapType ?? fm[1]!).replace(/\s+/g, " "),
        // No keyword means internal: only `public` makes the variable readable (and gives it a getter).
        visibility: /\bpublic\b/.test(mods) ? "public" : /\bprivate\b/.test(mods) ? "private" : "protected",
        isStatic: /\bconstant\b/.test(mods),
        isReadonly: /\b(?:constant|immutable)\b/.test(mods),
      });
    }
  }
  return { properties, events, lines: declLines };
}

/** The getter of a public storage variable: a mapping's keys are its parameters, the value its result. */
function getterOf(p: PropertyInfo, line: number): FunctionInfo {
  const params: ParamInfo[] = [];
  let type = p.type ?? "";
  for (let m = /^mapping\s*\(\s*([^=>]*?)\s*=>\s*([\s\S]*)\)$/.exec(type); m; m = /^mapping\s*\(\s*([^=>]*?)\s*=>\s*([\s\S]*)\)$/.exec(type)) {
    const key = /^\s*(\S+?)(?:\s+([A-Za-z_$][\w$]*))?\s*$/.exec(m[1]!);
    params.push({ name: key?.[2] ?? "_", type: key?.[1] ?? null, defaultValue: null });
    type = m[2]!.trim();
  }
  return {
    name: p.name,
    params,
    returnType: type.replace(/^(.*\S)\s+[A-Za-z_$][\w$]*$/, "$1").trim() || null,
    isAsync: false,
    isExported: true,
    decorators: ["view"],
    calls: [],
    line,
    endLine: line,
    visibility: "public",
    synthetic: true,
  };
}

function refineClasses(lines: readonly string[], classes: ClassInfo[]): ClassInfo[] {
  for (const cls of classes) {
    const header = headerOf(lines, cls.line - 1).text;
    const bases = basesOf(header);
    const firstIsInterface = bases.length > 0 && /^I[A-Z]/.test(bases[0]!);
    if (cls.kind === "interface") { cls.extends = null; cls.implements = bases; }
    else if (firstIsInterface) { cls.extends = null; cls.implements = bases; }
    else { cls.extends = bases[0] ?? null; cls.implements = bases.slice(1); }
    if (/^\s*abstract\b/.test(lines[cls.line - 1] ?? "")) cls.decorators = [...cls.decorators, "abstract"];
    if (LIBRARY.test(lines[cls.line - 1] ?? "")) cls.decorators = [...cls.decorators, "library"];
    for (const m of cls.methods) {
      if (m.name === "constructor") m.name = cls.name;
      refineFunction(lines, m, cls);
    }
    const members = membersOf(lines, cls);
    cls.properties = members.properties;
    if (members.events.length > 0) cls.events = members.events;
    // A public storage variable (and a constant) has a getter the compiler writes: a method callers reach by its name.
    members.properties.forEach((p, k) => {
      if (p.visibility !== "public" || cls.kind === "interface" || cls.methods.some((m) => m.name === p.name)) return;
      cls.methods.push(getterOf(p, members.lines[k] ?? cls.line));
    });
  }
  return classes;
}

export const soliditySpec: RegexLangSpec = {
  language: "solidity",
  extensions: [".sol"],
  lineCommentPrefixes: ["//"],
  blockEnds,
  functionPatterns: [{ pattern: FUNCTION }, { pattern: SPECIAL }],
  classPatterns: [
    { pattern: CONTRACT },
    { pattern: LIBRARY },
    { pattern: INTERFACE, kind: "interface" },
  ],
  importPatterns: [],
  extractImports: (lines) => solidityImports(lines),
  callPatterns: CALLS,
  parseParam,
  extractClasses: (lines) => refineClasses(lines, extractClassesWithSpec(lines, soliditySpec)),
  postProcessFunctions: (lines, fns) => {
    for (const fn of fns) refineFunction(lines, fn, null);
    return fns;
  },
};
