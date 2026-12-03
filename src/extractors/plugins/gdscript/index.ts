import type { ClassInfo, DataSourceInfo, FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";
import { extractClassesWithSpec, type CallPattern, type RegexLangSpec } from "../shared/regex-base.js";

/**
 * GDScript (Godot) regex spec. Indentation (tabs or spaces) delimits blocks. A script is a class: `class_name Club` names
 * it (its extent is the rest of the file) and `extends` gives its base — a script with no `class_name` keeps its
 * functions free, since the engine names it by its path. An inner `class Rookie extends Player:` is a class of its own.
 * `func kickoff(team: Team = null) -> void:` (also `static func`) is a function; `signal goal_scored(club)` is an event
 * the class declares (`ClassInfo.events`). `preload("res://…/club.gd")`, `load(…)` and `extends "res://…"` are imports of
 * a script (resolved from the folder of `project.godot`, see resolve.ts); a scene or resource path is none. A call is
 * `name(`, `a.b(`, `self.f(`, `super.f(`, never a keyword, a builtin function or a type constructor; `x.connect(…, "_on_y")`
 * and `x.connect(_on_y)` read the handler as a call `connect`ing function hands on (`CallInfo.passed`).
 * A literal-URL `HTTPRequest.request("https://…", headers, method)` is an api-call; any other request is left.
 */

/** Words that are never callees. */
const KEYWORDS = [
  "if", "elif", "else", "for", "while", "match", "return", "func", "class", "signal", "var", "const", "static",
  "and", "or", "not", "in", "is", "as", "await", "yield", "assert", "breakpoint", "pass", "extends", "enum", "preload", "load",
];
/** Global functions and constructors of the engine: calls into the engine, never into the project. */
const BUILTINS = [
  "print", "prints", "printt", "printerr", "printraw", "print_debug", "print_stack", "push_error", "push_warning", "str", "int", "float", "bool",
  "range", "len", "min", "max", "abs", "sign", "clamp", "lerp", "round", "floor", "ceil", "sqrt", "pow", "randi", "randf", "randomize",
  "rand_range", "randi_range", "randf_range", "seed", "typeof", "is_instance_valid", "to_json", "parse_json", "convert", "char", "ord",
  "Vector2", "Vector3", "Color", "Rect2", "Transform", "Transform2D", "Basis", "Quat", "Array", "Dictionary", "String", "NodePath",
  "RID", "Object", "Resource", "Callable", "Signal", "StringName", "PoolStringArray", "PoolByteArray", "PoolIntArray",
  "funcref", "inst2dict", "dict2inst", "weakref", "get_stack",
  "get_node", "get_node_or_null", "get_tree", "get_parent", "has_node", "add_child", "remove_child", "queue_free", "emit_signal", "call_deferred",
  "set_process", "set_physics_process", "get_viewport", "get_children",
];
const NOT_CALLED = `(?!(?:${[...KEYWORDS, ...BUILTINS].join("|")})\\b)`;

/**
 * A call: a name or dotted chain followed by `(`, not a declaration head (`func kickoff(`, `signal goal(`), not a member of
 * a value an earlier call or index produced (`get_node("X").start(`), not a `$Node` path.
 */
const PAREN_CALL: CallPattern = {
  pattern: new RegExp(String.raw`(?<![\w$@%])(?<!\b(?:func|signal|class|enum)[ \t]+)(?<![)\]]\.)` + NOT_CALLED + String.raw`([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)[ \t]*\(`),
  // `Club.new()` constructs the project class: `new` is noise elsewhere, a call here.
  buildName: (m) => ({ name: m[1]!, leafName: m[1]!.slice(m[1]!.lastIndexOf(".") + 1), keepNoise: true }),
  replacesBaseline: true,
};

/** `func name(`, `static func name(` — group 1 the name. */
const FUNC = /^[ \t]*(?:static[ \t]+)?func[ \t]+([A-Za-z_]\w*)[ \t]*\(/;
/** `class_name Club` and `class Rookie extends Player:` — group 1 the name. */
const FILE_CLASS = /^class_name[ \t]+([A-Za-z_]\w*)/;
const INNER_CLASS = /^[ \t]*class[ \t]+([A-Za-z_]\w*)[ \t]*(?:extends[ \t]+[^:]+)?:/;

/** The base a class declares: `extends Node`, `extends "res://x.gd"`, `class_name Club extends Node`. */
function extendsOf(line: string): string | null {
  const m = /\bextends[ \t]+("[^"]*"|[A-Za-z_][\w.]*)/.exec(line);
  return m ? m[1]!.replace(/^"|"$/g, "") : null;
}

/** `name: Type = default`, `name := value`, `name = value`, `name` → a parameter. */
function parseGdParam(text: string): ParamInfo | null {
  const m = /^\s*([A-Za-z_]\w*)\s*(?::\s*([^=]*?))?\s*(?::?=\s*(.+?))?\s*$/s.exec(text);
  if (!m) return null;
  return { name: m[1]!, type: m[2]?.trim().replace(/\s+/g, " ") || null, defaultValue: m[3]?.trim() ?? null };
}

/** The result type: `func f(x) -> Club:` → `Club`; the first `->` after the parameter list. */
function parseGdReturnType(line: string): string | null {
  const head = FUNC.exec(line);
  if (!head) return null;
  let depth = 0;
  for (let i = head[0].length - 1; i < line.length; i++) {
    const c = line[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0) {
      const ret = /^->\s*([^:]+?)\s*:/.exec(line.slice(i));
      if (ret) return ret[1]!;
      if (c === ":") return null;
    }
  }
  return null;
}

/** Column where a one-line body starts (`func f(): return 1`), or -1. */
function inlineBody(line: string, from: number): number {
  let depth = 0;
  for (let k = from; k < line.length; k++) {
    const c = line[k]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    else if (c === "#") return -1;
    else if (depth === 0 && c === ":" && line[k + 1] !== "=") return /\S/.test(line.slice(k + 1).replace(/#.*$/, "")) ? k + 1 : -1;
  }
  return -1;
}

const memos = new WeakMap<readonly string[], ReadonlyMap<number, number>>();
/** The one block `blockStyle: indent` would end too early: `class_name` runs to the end of the file. */
function blockEnds(lines: readonly string[]): ReadonlyMap<number, number> {
  let ends = memos.get(lines);
  if (!ends) {
    const m = new Map<number, number>();
    lines.forEach((l, i) => { if (FILE_CLASS.test(l)) m.set(i, lines.length); });
    memos.set(lines, (ends = m));
  }
  return ends;
}

/** The text of a line without its comment (a `#` outside a string). */
function code(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

/** `preload("res://x.gd")`, `load(…)`, `extends "res://x.gd"`, `const Club = preload(…)`: the scripts the file names. */
export function gdscriptImports(lines: readonly string[]): ImportInfo[] {
  const out: ImportInfo[] = [];
  lines.forEach((raw, i) => {
    const line = code(raw);
    const re = /(?<![\w.])(preload|load)[ \t]*\([ \t]*"([^"]+\.gd)"[ \t]*\)|^[ \t]*extends[ \t]+"([^"]+\.gd)"/g;
    for (const m of line.matchAll(re)) {
      const source = m[2] ?? m[3]!;
      const bound = m[1] ? /^[ \t]*(?:(?:static[ \t]+)?(?:const|var)|onready[ \t]+var)[ \t]+([A-Za-z_]\w*)\s*(?::[^=]*)?:?=\s*$/.exec(line.slice(0, m.index)) : null;
      out.push({ source, specifiers: bound ? [bound[1]!] : [], isDefault: false, isNamespace: !!bound, isType: false, line: i + 1 });
    }
  });
  return out;
}

const REQUEST = /\.request[ \t]*\(([^\n]*)/;
/** `request("https://host/api/clubs", headers, HTTPClient.METHOD_POST)`: a literal-URL request; a URL held in a variable is left. */
function gdscriptHttp(lines: readonly string[]): DataSourceInfo[] {
  const out: DataSourceInfo[] = [];
  lines.forEach((raw, i) => {
    const line = code(raw);
    const m = REQUEST.exec(line);
    if (!m) return;
    const url = /^[ \t]*"((?:https?:\/\/[^"/]*)?(\/[^"]*|(?<=https?:\/\/[^"/]*)))"/.exec(m[1]!);
    if (!url) return;
    const path = url[2] || "/";
    const method = /METHOD_(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\b/.exec(m[1]!)?.[1] ?? "GET";
    out.push({ kind: "api-call", name: `${method} ${path}`, httpMethod: method, target: path, calls: [], line: i + 1, column: line.indexOf(".request") + 1 });
  });
  return out;
}

/** `x.connect("sig", self, "_on_y")` (Godot 3) and `x.connect(_on_y)` / `sig.connect(obj._on_y)` (4): the handler. */
const CONNECT = /(?<![\w])connect[ \t]*\(\s*(?:"[^"]+"\s*,\s*[\w.]+\s*,\s*"(\w+)"|(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)[ \t]*[,)])/;

function handlerCalls(lines: readonly string[], fns: FunctionInfo[]): void {
  for (const fn of fns) {
    for (let l = fn.line; l <= Math.min(fn.endLine, lines.length); l++) {
      const text = code(lines[l - 1] ?? "");
      const m = CONNECT.exec(text);
      const handler = m?.[1] ?? m?.[2];
      if (!handler || fn.calls.some((c) => c.name === handler && c.line === l && c.passed === "argument")) continue;
      fn.calls.push({ name: handler, kind: "internal", target: null, line: l, column: text.indexOf(handler), passed: "argument" });
    }
    fn.calls.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  }
}

/** Extends of the file's script (`extends Node` on a line of its own, whichever side of `class_name`), and its signals. */
function fileFacts(lines: readonly string[], cls: ClassInfo): void {
  if (!cls.extends) {
    for (const l of lines) {
      if (/^class_name\b/.test(l) && extendsOf(l)) break;
      const m = /^extends[ \t]+("[^"]*"|[A-Za-z_][\w.]*)/.exec(l);
      if (m) { cls.extends = m[1]!.replace(/^"|"$/g, ""); break; }
    }
  }
}

function signalsOf(lines: readonly string[], cls: ClassInfo): string[] {
  const names: string[] = [];
  // The class's own signals sit at its body's indentation (the file class's at column 0), not in an inner class.
  let bodyIndent = 0;
  if (!FILE_CLASS.test(lines[cls.line - 1] ?? "")) {
    const first = lines.slice(cls.line, cls.endLine).find((l) => l.trim() !== "" && !l.trim().startsWith("#"));
    bodyIndent = first ? /^[ \t]*/.exec(first)![0].length : 0;
  }
  for (let i = cls.line; i < Math.min(cls.endLine, lines.length); i++) {
    const m = /^([ \t]*)signal[ \t]+([A-Za-z_]\w*)/.exec(lines[i]!);
    if (m && m[1]!.length === bodyIndent) names.push(m[2]!);
  }
  return names;
}

/** `var p = Player.new()`, `var p := Player.new(x)`, `var p: Player = …`: the class a local holds. */
function gdscriptLocalTypes(bodyLines: string[]): NonNullable<FunctionInfo["localTypes"]> {
  const out: NonNullable<FunctionInfo["localTypes"]> = [];
  const seen = new Set<string>();
  for (const raw of bodyLines) {
    const m = /^[ \t]*var[ \t]+([A-Za-z_]\w*)[ \t]*(?::[ \t]*([A-Z]\w*)[ \t]*)?(?::?=[ \t]*(?:([A-Z]\w*)\.new\())?/.exec(code(raw));
    const type = m?.[2] ?? m?.[3];
    if (m && type && !seen.has(m[1]!)) {
      seen.add(m[1]!);
      out.push({ name: m[1]!, type });
    }
  }
  return out;
}

export const gdscriptSpec: RegexLangSpec = {
  language: "gdscript",
  extensions: [".gd"],
  indentBased: true,
  lineCommentPrefixes: ["#"],
  // A script's own statements (`var x = make()`, `onready var`) run when the node loads.
  topLevelCalls: true,
  blockEnds,
  functionPatterns: [{ pattern: FUNC, isExported: (_line, name) => !name.startsWith("_") }],
  classPatterns: [
    { pattern: FILE_CLASS, getExtends: extendsOf },
    { pattern: INNER_CLASS, getExtends: extendsOf },
  ],
  importPatterns: [],
  extractImports: gdscriptImports,
  callPatterns: [PAREN_CALL],
  parseParam: parseGdParam,
  parseReturnType: parseGdReturnType,
  inlineBodyColumn: inlineBody,
  // Overriding class extraction also makes core drop a class's members from the top-level function list.
  extractClasses: (lines) => {
    const classes = extractClassesWithSpec(lines, gdscriptSpec);
    for (const cls of classes) {
      if (FILE_CLASS.test(lines[cls.line - 1] ?? "")) fileFacts(lines, cls);
      const signals = signalsOf(lines, cls);
      if (signals.length > 0) cls.events = signals;
    }
    return classes;
  },
  postProcessFunctions: (lines, fns) => {
    handlerCalls(lines, fns);
    return fns;
  },
  postProcessClasses: (lines, classes) => {
    for (const cls of classes) handlerCalls(lines, cls.methods);
    return classes;
  },
  extractLocalTypes: gdscriptLocalTypes,
  extractDataSources: (lines) => gdscriptHttp(lines),
};
