import { applySwiftTypeParameters } from "./type-parameters.js";
import { markSwiftTests } from "./test-cases.js";
import { isSwiftExtension, swiftDeclaredMembers, swiftMemberEffects } from "./member-effects.js";
import { swiftFunctionType } from "./arg-kinds.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { statePathIds } from "../shared/path-utils.js";
import { extractUIKitNavigation } from "./uikit-navigation.js";
import { extractSwiftUINavigation } from "./swiftui-navigation.js";
import type { ClassInfo, FunctionInfo, ParamInfo, PropertyInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { swiftHandedOnTypes, swiftImports } from "./imports.js";
import { swiftDeclaredModules, swiftTestTargets } from "./test-targets.js";
import { extractClassesWithSpec, extractParamsFromDeclaration } from "../shared/regex-base.js";
import { matchingBracket, matchingParen } from "../shared/text-scan.js";
import { extractVaporRoutes } from "./routes.js";
import { addMemberFlowLocals, parseSwiftReturnType } from "./local-flow.js";
import { CONSTRUCTION_CHAIN_CALL, PROPERTY_BODY, SELF_MEMBER_CALL, SWIFT_CODE, swiftPropertyBody, TRAILING_CLOSURE_CALL, UNNAMED_RECEIVER_CALL, writtenInCode } from "./code.js";
import { extractSwiftDataSources } from "./data-sources.js";
import { extractSwiftRequestAccess } from "./request-schema.js";
import {
  continuedBelow,
  applyInjectionKeys,
  extractSwiftDiBindings,
  extractSwiftLocalTypes,
  initializerQualifier,
  initializerType,
  swiftDiCallPatterns,
} from "./di.js";

/**
 * The conformance list of a declaration: `class Foo: Bar, Codable, Sendable`.
 * Swift gives a superclass and a protocol the same syntax, so only position
 * distinguishes them — and only for a `class`, where a superclass must come
 * first. Everything else conforms to protocols only.
 */
function parseConformance(header: string): string[] {
  // Stop at the generic `where` clause and at the body, so constraints and
  // statements can't be read as conformances.
  const decl = header.split(/\bwhere\b|\{/)[0] ?? "";
  const colon = decl.indexOf(":");
  if (colon === -1) return [];
  return decl
    .slice(colon + 1)
    .split(",")
    .map((t) => { const lt = t.indexOf("<"); return (lt < 0 ? t : t.slice(0, lt)).trim(); })
    .filter((t) => /^[A-Z]\w*$/.test(t));
}

/** Inline property wrappers / attributes: `@Injected(\.repo) `, `@Published `. */
const WRAPPERS = String.raw`((?:@\w+(?:\([^)]*\))?\s+)*)`;

/** Member modifiers in any order: access (with `(set)`), `static`, `lazy`, `weak`, … */
const MODIFIERS = String.raw`((?:(?:private|public|internal|fileprivate|open|package)(?:\(set\))?\s+|(?:static|class|lazy|weak|unowned(?:\((?:safe|unsafe)\))?|final|override|nonisolated|dynamic)\s+)*)`;

/** Members typed by their initializer (see the second property pattern). */
const INFERRED_MEMBERS = new WeakSet<PropertyInfo>();

/**
 * Drop an initializer-typed member whose initializer wraps onto a chain
 * below (`let client = Builder()` / `.build()`): its first line does not
 * state the value's type.
 */
function dropWrappedInitializers(lines: string[], cls: ClassInfo): void {
  cls.properties = cls.properties.filter((p) => {
    if (!INFERRED_MEMBERS.has(p)) return true;
    const re = new RegExp(String.raw`\b(?:let|var)\s+${p.name}\s*=`);
    for (let i = cls.line; i < Math.min(cls.endLine, lines.length); i++) {
      if (re.test(lines[i]!)) return !continuedBelow(lines, i);
    }
    return true;
  });
}

/** Standard-library and Foundation value types — never a dependency, often a `Codable` field. */
const SWIFT_VALUE_TYPES: ReadonlySet<string> = new Set([
  "String", "Character", "Substring", "Int", "Int8", "Int16", "Int32", "Int64", "UInt", "UInt8", "UInt16", "UInt32",
  "UInt64", "Double", "Float", "Decimal", "Bool", "Date", "UUID", "URL", "Data", "Array", "Set", "Dictionary",
]);

/** The common part of a member match: name, wrappers, modifiers (`m[1]`, `m[2]`, `m[3]`, `m[4]`). */
function memberOf(m: RegExpMatchArray): PropertyInfo {
  const mods = m[2]!;
  const access = mods.match(/\b(private|public|internal|fileprivate|open|package)\b/)?.[1];
  const decorators = [...m[1]!.matchAll(/@(\w+(?:\([^)]*\))?)/g)].map((d) => d[1]!.replace(/\s+/g, " "));
  const prop: PropertyInfo = {
    name: m[4]!,
    type: null,
    visibility: access === "private" || access === "fileprivate" ? "private" : access === "internal" ? "protected" : "public",
    isStatic: /\b(?:static|class)\b/.test(mods),
    isReadonly: m[3] === "let",
  };
  if (decorators.length > 0) prop.decorators = decorators;
  return prop;
}

/** Whether the modifiers before a declaration's `func`, `init` or `subscript` say `private` or `fileprivate`. */
function privateDeclaration(line: string): boolean {
  const at = line.search(/\b(?:func|init|subscript)\b/);
  return at > 0 && /\b(?:private|fileprivate)\b(?!\s*\()/.test(line.slice(0, at));
}

/** Whether `line` declares `name` with `override`, which replaces a member its superclass declares; several on one line each have their own. */
function overridingDeclaration(line: string, name: string): boolean {
  if (!line.includes("override")) return false;
  let overriding = false;
  for (const m of line.matchAll(/\boverride\b|\b(?:func|var)\s+`?([^\s(<:`]+)|\b(init|subscript)\b/g)) {
    const declared = m[1] ?? m[2];
    if (declared === undefined) overriding = true;
    else if (declared === name) return overriding;
    else overriding = false;
  }
  return false;
}

/** Attributes and modifiers alone on a line, those of the declaration below it. */
const MODIFIERS_ONLY = /^\s*(?:(?:@\w+(?:\([^()]*\))?|override|final|open|public|package|internal|fileprivate|private|class|static|nonisolated|dynamic)(?:\s+|$))+$/;

/** Whether the member `m` is declared with `override`, on its own line or among the modifiers written on lines above it. */
function overriding(lines: readonly string[], m: FunctionInfo): boolean {
  if (overridingDeclaration(lines[m.line - 1] ?? "", m.name)) return true;
  for (let i = m.line - 2; i >= 0 && MODIFIERS_ONLY.test(lines[i]!); i--) if (/\boverride\b/.test(lines[i]!)) return true;
  return false;
}

/** The words before a type's or an extension's keyword, where they keep it to its file: `private final class`, `fileprivate struct`. */
const PRIVATE_TYPE_RE = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:final|indirect|nonisolated|distributed)\s+)*(?:private|fileprivate)\s+(?:(?:final|indirect|nonisolated|distributed)\s+)*(class|struct|enum|actor|protocol|extension)\b/;

/**
 * A `private` or `fileprivate` type is nameable in its own file only, and so is a type inside one or inside a
 * `private extension`: marked `private`, with the parts this file adds to it (`extension Row { … }`).
 */
function markPrivateTypes(lines: readonly string[], classes: readonly ClassInfo[]): void {
  const kept = classes.map((c) => PRIVATE_TYPE_RE.exec(lines[c.line - 1] ?? "")?.[1]);
  if (!kept.some(Boolean)) return;
  const holders = classes.filter((_, i) => kept[i]);
  const names = new Set<string>();
  const open = new Set<string>();
  classes.forEach((c, i) => {
    if (isSwiftExtension(lines, c)) return;
    const own = kept[i] || holders.some((h) => h !== c && h.line < c.line && c.endLine <= h.endLine);
    (own ? names : open).add(c.name);
  });
  for (const c of classes) if (names.has(c.name) && !open.has(c.name)) c.markers = [...(c.markers ?? []), "private"];
}

/** Where `line` declares `name` (its first declaration when none is of the name), with which keyword, and the keywords of all its declarations of the name (`var crest: Crest { … }; func crest(for: Int) {}`). */
function declarationOf(line: string, name: string): { at: number; end: number; keyword: string; own: string[] } | null {
  const all = [...line.matchAll(/\b(func|var|let)\s+`?([^\s(<:`]+)/g)];
  const named = all.filter((d) => d[2] === name);
  const one = named[0] ?? all[0];
  return one ? { at: one.index, end: one.index + one[0].length, keyword: one[1]!, own: named.map((d) => d[1]!) } : null;
}

/** Whether `line` declares the member `name` with `static` or `class` among its modifiers (`class Club { func train() {} }` does not). */
function declaredOnType(line: string, name: string): boolean {
  const declared = declarationOf(line, name);
  return !!declared && /\b(?:static|class)\s+(?:[\w()]+\s+)*$/.test(line.slice(0, declared.at));
}

/** Whether `line` declares `name` as a property, not as a function. */
function declaresProperty(line: string, name: string): boolean {
  return /^(?:var|let)$/.test(declarationOf(line, name)?.keyword ?? "");
}

/** The most lines a parameter list may span. */
const PARAM_LINES = 200;

/** What follows a closure's parameter list, which an expression in parentheses (`{ (home ?? away).show() }`) has not. */
const AFTER_CLOSURE_LIST = /\s*(?:->|(?:in|async|throws|rethrows)\b)/y;

/**
 * The parameters a closure writes in parentheses, its `{` standing just before `column` of `lines[i]`: past its
 * attributes and its capture list (`{ @MainActor [weak self] (club: Club, done: () -> Void) in`), on the lines below too.
 * Null for a closure that writes none so.
 */
function closureParams(lines: readonly string[], i: number, column: number): ParamInfo[] | null {
  const code = SWIFT_CODE.codeLines(lines);
  const end = Math.min(code.length, i + PARAM_LINES);
  let row = i;
  let from = column;
  while (row < end && !code[row]!.slice(from).trim()) {
    row++;
    from = 0;
  }
  if (row >= end || !/^\s*[[(@]/.test(code[row]!.slice(from))) return null;
  const text = [code[row]!.slice(from), ...code.slice(row + 1, end)].join("\n");
  let open = /^\s*(?:@\w+(?:\([^()]*\))?\s*)*/.exec(text)![0].length;
  if (text[open] === "[") {
    const captured = matchingBracket(text, open);
    if (captured < 0) return null;
    open = captured + 1;
    while (/\s/.test(text[open] ?? "")) open++;
  }
  const close = text[open] === "(" ? matchingParen(text, open) : -1;
  if (close < 0) return null;
  AFTER_CLOSURE_LIST.lastIndex = close + 1;
  if (!AFTER_CLOSURE_LIST.test(text)) return null;
  return extractParamsFromDeclaration(text.slice(open, close + 1).split("\n"), 0, null, parseSwiftParam, false, false, PARAM_LINES);
}

/**
 * The parameters of a property's node: those of the closure it holds, else of the function type written on it, and none
 * for any other property, whose line may hold a `(` in its type or its value (`let kit: Kit = { return kit(for: 3) }()`).
 * Undefined, for the shared reading, for a function type's list, an initializer, and where `lines[i]` declares a function
 * of the name too.
 */
function propertyParams(lines: readonly string[], i: number, name: string): ParamInfo[] | undefined {
  const line = lines[i] ?? "";
  const declared = declarationOf(line, name);
  if (name === "init" || !declared?.own.length || declared.own.includes("func")) return undefined;
  const [head, type, held] = /^`?\s*(?::\s*([^={]+))?(=\s*\{)?/.exec(line.slice(declared.end))!;
  const own = held ? closureParams(lines, i, declared.end + head.length) : null;
  // A closure is called without labels.
  return own?.map((p) => ({ ...p, argumentLabel: "_" })) ?? (type && swiftFunctionType(type) ? undefined : []);
}

/** What stands between a property's name and the closure it is given: `= {`, `: Handler = {`. */
const CLOSURE_VALUE_RE = /^`?\s*(?::[^={]*)?=\s*\{/;

/** The closure a property is given past `column` of its line: the column behind its `{`, and whether it runs there (`= { … }()`). */
function closureValue(lines: readonly string[], fn: FunctionInfo, column: number): { body: number; runs: boolean } | null {
  const start = CLOSURE_VALUE_RE.exec((lines[fn.line - 1] ?? "").slice(column));
  if (!start) return null;
  const body = column + start[0].length;
  const code = SWIFT_CODE.codeLines(lines).slice(fn.line - 1, fn.endLine).join("\n");
  const close = matchingBracket(code, body - 1);
  return { body, runs: close >= 0 && /^\s*\(/.test(code.slice(close + 1)) };
}

/**
 * Marks the bodies a `var` runs on access and the closure a stored `var` or `let` runs or holds (`FunctionInfo.property`), at
 * the top of the file, in a type or in a function; `heldClosure` where a call of the name runs the closure: it is not run
 * where it is written, or what it gives takes parameters (`let onGoal: (Player) -> Void = { … }()`).
 */
function markProperties(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    const line = lines[fn.line - 1] ?? "";
    if (fn.name === "init" || !declaresProperty(line, fn.name)) continue;
    const declared = declarationOf(line, fn.name)!;
    const closure = declared.own.length === 1 ? closureValue(lines, fn, declared.end) : null;
    const holdsFunction = closure?.runs ? fn.params.length > 0 && swiftFunctionType(fn.returnType ?? "") : !!closure || fn.params.length > 0;
    // The parameters of a closure run where it is written are its body's alone.
    if (fn.params.length === 0 || !holdsFunction) fn.property = true;
    if (holdsFunction) fn.heldClosure = true;
  }
}

/**
 * Marks `static func`, `class func` and `static var x: T { … }` as members of the type itself (`FunctionInfo.classLevel`),
 * and a function declared inside one, whose `self` is the type too.
 */
function markTypeMembers(lines: readonly string[], methods: readonly FunctionInfo[]): void {
  let until = 0;
  for (const m of [...methods].sort((a, b) => a.line - b.line || b.endLine - a.endLine)) {
    if (m.endLine > until && !declaredOnType(lines[m.line - 1] ?? "", m.name)) continue;
    m.classLevel = true;
    until = Math.max(until, m.endLine);
  }
}

/** Declarations whose conformance list can only be protocols, never a base class. */
const PROTOCOL_ONLY_RE = /\b(?:struct|enum|protocol|extension)\b/;

/** One attribute written before a parameter (`@ViewBuilder `, `@Wrapped(3) `). */
const PARAM_ATTRIBUTE_RE = /^@[A-Za-z_][\w.]*(?:\([^()]*\))?\s*/;

/**
 * `req: Request`, `_ id: UUID`, `for name: String = "x"`, `inout buf: [UInt8]`, `_ scores: Int...` (variadic), `` `for` p: P ``,
 * `@ViewBuilder content: () -> V` — the parameter's internal name and its type. Without this the default
 * parser drops the type, and a handler's `Request` cannot be told from a
 * value the route binds.
 */
function parseSwiftParam(paramText: string): ParamInfo | null {
  // A keyword written as a name or label (`` `for` plugin: Plugin ``) is that name: the backticks are no part of it.
  let text = paramText.trim().replace(/`(\w+)`/g, "$1");
  // An attribute before the label (`@ViewBuilder content:`, `@Sendable callback:`) is no part of it.
  for (let attr = PARAM_ATTRIBUTE_RE.exec(text); attr; attr = PARAM_ATTRIBUTE_RE.exec(text)) text = text.slice(attr[0].length);
  if (!text) return null;
  const m = text.match(/^(?:([a-zA-Z_]\w*)\s+)?([a-zA-Z_]\w*)\s*:\s*(?:(?:inout|borrowing|consuming)\s+)?([^=]+?)\s*(?:=\s*(.+))?$/);
  if (!m) return /^[a-zA-Z_]\w*$/.test(text) ? { name: text, type: null, defaultValue: null } : null;
  // `callback handler: …` is called as `callback:` and read as `handler`; `_ id` takes no label at all.
  // A modifier written before the name (`inout buf: T`, `isolated actor: A`) is no label: the parameter is called by its name.
  const label = m[1] && !/^(?:inout|borrowing|consuming|isolated|sending|__owned|__shared)$/.test(m[1]) ? m[1] : undefined;
  const type = m[3]!.trim();
  // `_ scores: Int...` takes any number of arguments, none included; so does a parameter pack (`repeat each T`).
  return { name: m[2]!, type, defaultValue: m[4]?.trim() ?? null, ...(label && label !== m[2] ? { argumentLabel: label } : {}), ...(/^repeat\s|\.\.\.$/.test(type) ? { variadic: true } : {}) };
}

/**
 * A type declared inside another is named by its path, `League::Table` (the separator the linker joins with
 * whichever the source writes): a bare `Table` would be every other type's `Table` too. The path comes from the
 * declaration's own head (`extension League.Table`) or from the innermost type whose body holds it — an
 * extension's body included (`extension League { struct Round {} }`).
 */
function nestedTypeNames(lines: readonly string[], classes: ClassInfo[]): void {
  const byLine = [...classes].sort((a, b) => a.line - b.line || b.endLine - a.endLine);
  // `extension Foundation.Date` names the module the type comes from: the head's first segment is an imported module.
  const modules = new Set(swiftImports(lines).map((i) => i.source));
  for (const cls of byLine) {
    const head = /^\s*(?:(?:public|package|internal|private|fileprivate)\s+)?extension\s+((?:[A-Z]\w*\s*\.\s*)+[A-Z]\w*)/.exec(lines[cls.line - 1] ?? "");
    if (head) {
      const path = head[1]!.replace(/\s+/g, "").split(".");
      if (path.length > 1 && modules.has(path[0]!)) path.shift();
      cls.name = path.join("::");
      continue;
    }
    let holder: ClassInfo | null = null;
    for (const o of byLine) {
      if (o === cls || o.line >= cls.line || o.endLine < cls.endLine) continue;
      if (!holder || o.line > holder.line) holder = o;
    }
    if (holder) cls.name = `${holder.name}::${cls.name}`;
  }
}

/** The properties of a class written on one line (`class A { var car: Car = Car(); func f() {} }`), one statement per `;`. */
function oneLineProperties(line: string): PropertyInfo[] {
  const open = line.indexOf("{");
  const close = line.lastIndexOf("}");
  if (open < 0 || close <= open) return [];
  const pieces: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let k = open + 1; k < close; k++) {
    const ch = line[k]!;
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") depth--;
    else if (ch === ";" && depth === 0) {
      pieces.push(line.slice(start, k));
      start = k + 1;
    }
  }
  pieces.push(line.slice(start, close));
  const out: PropertyInfo[] = [];
  for (const piece of pieces) {
    for (const pp of swiftSpec.propertyPatterns ?? []) {
      const m = piece.match(pp.pattern);
      const prop = m ? pp.build(m, piece) : null;
      if (prop) out.push(prop);
    }
  }
  return out;
}

export const swiftSpec: RegexLangSpec = {
  language: "swift",
  keywordsCaseSensitive: true,
  bareCallsAreSelf: true,
  extensions: [".swift"],
  indentBased: false,
  lineCommentPrefixes: ["//"],
  parseParam: parseSwiftParam,
  extractParams: propertyParams,
  // A wrapped parameter list may hold a `//` comment line between two parameters.
  paramComments: true,
  paramLines: PARAM_LINES,
  extractTestTargets: swiftTestTargets,
  extractDeclaredModules: swiftDeclaredModules,
  parseReturnType: parseSwiftReturnType,
  // `main.swift` is the one file whose top-level statements run (the
  // program's entry, as a script's are).
  topLevelCalls: /(?:^|\/)main\.swift$/,

  functionPatterns: [
    {
      pattern: /(?:public|private|internal|fileprivate|open)?(?:(?<!\s)\s+)?(?:static\s+)?(?:class\s+)?func\s+([a-zA-Z_]\w*)\s*[<(]/,
      isExported: (line) => !line.trimStart().startsWith("private") && !line.trimStart().startsWith("fileprivate"),
      isAsync: (line) => line.includes("async "),
      // Not one in a comment or a string template.
      accept: SWIFT_CODE.startsInCode,
    },
    {
      // Initialisers. `init` is the member every caller of a type reaches
      // first, so leaving it out hides the type's own construction from the
      // call graph.
      pattern: /^\s*(?:(?:public|private|internal|fileprivate|open|required|convenience)\s+)*(init)\s*[?!]?\s*\(/,
      isExported: (line) => !line.trimStart().startsWith("private") && !line.trimStart().startsWith("fileprivate"),
      isAsync: (line) => line.includes("async "),
      // Not one in a comment or a string template.
      accept: SWIFT_CODE.startsInCode,
    },
    {
      // A computed or observed property runs code on access: one function named for the property, as the
      // tree-sitter reader makes it (`var ready: Bool { … }`, `var mode: Int { get { … } set { … } }`,
      // `var level = 0 { didSet { … } }`). A protocol requirement (`{ get set }`) has no body, and a binding whose value
      // meets a brace (`guard let a = b, var c = Club(a) else {`, `var ids = clubs.map {`) is no property.
      pattern: PROPERTY_BODY,
      isExported: (line) => !/^\s*(?:private|fileprivate)\b/.test(line),
      isAsync: () => false,
      accept: swiftPropertyBody,
    },
  ],

  classPatterns: [
    {
      pattern: /(?:^|\s)(?:public\s+)?(?:final\s+)?class\s+([A-Z]\w*)/,
      getExtends: (line) => parseConformance(line)[0] ?? null,
    },
    // An actor is a reference type like a class; the schema has no separate
    // kind for it, and treating it as one keeps it in the class graph.
    { pattern: /(?:^|\s)(?:public\s+)?actor\s+([A-Z]\w*)/, getExtends: () => null },
    // A protocol is what a dependency is declared as and an implementation
    // conforms to — the linker's interface.
    { pattern: /(?:^|\s)protocol\s+([A-Z]\w*)/, getExtends: () => null, kind: "interface" },
    { pattern: /(?:^|\s)struct\s+([A-Z]\w*)/, getExtends: () => null },
    { pattern: /(?:^|\s)enum\s+([A-Z]\w*)/, getExtends: () => null },
    // `extension Foo: Codable` adds members and conformances to a type
    // declared elsewhere — in Swift that is where much of a type's behaviour
    // lives, so the members belong on the graph.
    { pattern: /^\s*(?:(?:public|package|internal|private|fileprivate)\s+)?extension\s+(?:[A-Z]\w*\.)*([A-Z]\w*)/, getExtends: () => null },
  ],

  /**
   * Stored and computed properties. A type annotation is required for the same
   * reason as in Scala: the class-body slice includes method bodies, where an
   * unannotated `let x = f()` is a local, not a field.
   *
   * Property wrappers may sit inline (`@Field(key: "title") var title: String`)
   * or on their own line above (see `attributeLine`); both become decorators
   * with the leading `@` dropped. A non-optional type with no default value is
   * one every initialiser — and every decoded request — must supply.
   */
  propertyPatterns: [
    {
      pattern: new RegExp(String.raw`^\s*${WRAPPERS}${MODIFIERS}(let|var)\s+([a-zA-Z_]\w*)\s*:\s*([^={]+?)\s*(=|\{|$)`),
      build: (m, line) => {
        // `let gate: Int  // the gate's own`: the `=` or `{` the pattern stopped at may stand in the comment too.
        const written = m[5]!.replace(/\/\*.*?\*\//g, " ");
        const comment = written.search(/\/[/*]/);
        const type = (comment < 0 ? written : written.slice(0, comment)).trim();
        const initialized = comment < 0 && m[6] === "=";
        const prop = memberOf(m);
        prop.type = type || null;
        const optional = type.endsWith("?") || type.endsWith("!") || /^Optional</.test(type);
        if (!initialized && !optional && !prop.isStatic) prop.isRequired = true;
        if (initialized) {
          const q = initializerQualifier(line.slice(m[0].length));
          if (q) prop.qualifier = q;
        }
        return prop;
      },
    },
    {
      // Unannotated members whose type the source still states: a
      // construction or container lookup (`private let repo = PgRepo()`,
      // `lazy var repo = container.resolve(UserRepo.self)!`), or a bare
      // `@Injected(\.userRepo) var repo` whose wrapper names the key. Only
      // declarations at the body's own depth are read, so a method local
      // never becomes a field; value types (`let id = UUID()`) are left out
      // so a `Codable` body's shape is unchanged.
      pattern: new RegExp(String.raw`^\s*${WRAPPERS}${MODIFIERS}(let|var)\s+([a-zA-Z_]\w*)\s*(?:=\s*(.+?))?\s*$`),
      build: (m) => {
        const prop = memberOf(m);
        if (m[5] === undefined) return prop; // wrapper-typed; kept only when it names a key
        const init = initializerType(m[5]);
        if (!init || SWIFT_VALUE_TYPES.has(init.type.replace(/<.*$/, ""))) return null;
        prop.type = init.type || null;
        if (init.qualifier) prop.qualifier = init.qualifier;
        INFERRED_MEMBERS.add(prop);
        return prop;
      },
    },
  ],

  /** `@Field(key: "title")` / `@ID(key: .id)` / `@main` on the line above a declaration. */
  attributeLine: { pattern: /^\s*@(\w+(?:\([^)]*\))?)\s*$/ },

  /**
   * Wrap the generic extractor to record the whole conformance list. Only a
   * class can name a superclass, and only in first position; for every other
   * declaration each entry is a protocol, which maps onto `implements`. (A
   * class's first entry may be a protocol too — the linker treats `extends`
   * as a possible interface.)
   *
   * A protocol's requirements have no body: `func save(_ u: User) throws` ends
   * on its own line. The generic end-of-block scan reads a trailing `throws`
   * or `?` as a continuation and would hand each requirement the following
   * ones as calls.
   */
  extractClasses: (lines: string[], _fns: FunctionInfo[]): ClassInfo[] => {
    // Not a type in a documentation block or a string template, whose lines carry no marker of their own.
    const classes = extractClassesWithSpec(lines, swiftSpec).filter((c) => writtenInCode(lines, c));
    for (const cls of classes) {
      const header = lines[cls.line - 1] ?? "";
      const conformances = parseConformance(header);
      const protocolsOnly = PROTOCOL_ONLY_RE.test(header);
      const protocols = protocolsOnly ? conformances : conformances.slice(1);
      if (protocolsOnly) cls.extends = null;
      for (const name of protocols) {
        if (!cls.implements.includes(name)) cls.implements.push(name);
      }
      if (cls.kind === "interface") {
        for (const m of cls.methods) {
          if ((lines[m.line - 1] ?? "").includes("{")) continue;
          m.endLine = m.line;
          m.calls = [];
          delete m.localTypes;
          delete m.requestAccess;
        }
      }
      // `private func` / `fileprivate init`: visible in its file only (a `private(set)` modifier is a property's setter's).
      for (const m of cls.methods) if (privateDeclaration(lines[m.line - 1] ?? "")) m.visibility = "private";
      markTypeMembers(lines, cls.methods);
      for (const m of cls.methods) if (m.name === "init" && /\bconvenience\s[^(]*\binit\b/.test(lines[m.line - 1] ?? "")) m.convenience = true;
      if (cls.endLine === cls.line && cls.properties.length === 0) cls.properties = oneLineProperties(lines[cls.line - 1] ?? "");
      cls.properties = applyInjectionKeys(cls.properties);
      dropWrappedInitializers(lines, cls);
    }
    nestedTypeNames(lines, classes);
    markPrivateTypes(lines, classes);
    // `extension Club { … }` adds to a type declared elsewhere: a part, not the type's declaration.
    for (const cls of classes) {
      if (!isSwiftExtension(lines, cls)) continue;
      cls.extension = true;
      // The members of a `private extension` are visible in its file only.
      if (/^\s*(?:private|fileprivate)\s+extension\b/.test(lines[cls.line - 1] ?? "")) {
        for (const m of cls.methods) {
          m.isExported = false;
          m.visibility = "private";
        }
      }
    }
    return classes;
  },

  // A method's loops and narrowings over the typed members of its own class (`for p in self.players`).
  postProcessClasses: (lines, classes) => {
    // Here, where the members only the tree-sitter reader finds (a second property of a line) are among them.
    for (const cls of classes) markProperties(lines, cls.methods);
    for (const cls of classes) for (const m of cls.methods) addMemberFlowLocals(lines, cls.properties, m);
    for (const cls of classes) for (const m of cls.methods) if (overriding(lines, m)) m.overrides = true;
    // A property declared with a function type written out (`let action: () -> Void`, `(Int) -> Void`, an optional of
    // one) is a callable member: a call through it, from any file, runs what the project stored in it.
    for (const cls of classes) for (const p of cls.properties) if (p.type && swiftFunctionType(p.type)) p.callable = true;
    // Writes and throws of a method, with the members its type's body declares (an extension's are the type's, elsewhere).
    for (const cls of classes) {
      const members = cls.extension ? null : swiftDeclaredMembers(lines, cls, classes);
      for (const m of cls.methods) applyEffects(m, swiftMemberEffects(lines, m, { members }));
    }
    statePathIds(classes);
    applySwiftTypeParameters(lines, classes, []);
    markSwiftTests(lines, [], classes);
    return classes;
  },

  // Writes through typed parameters and locals, and the types a free function throws.
  postProcessFunctions: (lines, fns) => {
    markProperties(lines, fns);
    for (const fn of fns) applyEffects(fn, swiftMemberEffects(lines, fn, null));
    applySwiftTypeParameters(lines, [], fns);
    markSwiftTests(lines, fns, []);
    return fns;
  },

  // A module is a SwiftPM target: `Sources/<Target>/…` (and its tests' `Tests/<Target>/…`).
  extractPackageName: (_lines, filePath) => filePath.match(/(?:^|\/)(?:Sources|Tests)\/([^/]+)\//)?.[1] ?? null,
  extractImports: swiftImports,
  extractHandedOnTypes: (lines, analysis) => swiftHandedOnTypes(lines, [...analysis.classes, ...analysis.functions]),
  importPatterns: [],

  callPatterns: [...swiftDiCallPatterns, SELF_MEMBER_CALL, CONSTRUCTION_CHAIN_CALL, UNNAMED_RECEIVER_CALL, TRAILING_CLOSURE_CALL],
  blockEnds: SWIFT_CODE.blockEnds,
  callSourceLines: SWIFT_CODE.callSourceLines,
  extractLocalTypes: extractSwiftLocalTypes,
  extractDiBindings: (lines) => extractSwiftDiBindings(lines),

  extractRoutes: (lines) => [...extractVaporRoutes(lines), ...extractSwiftUINavigation(lines), ...extractUIKitNavigation(lines)],
  extractDataSources: (lines) => extractSwiftDataSources(lines),
  extractRequestAccess: extractSwiftRequestAccess,
};
