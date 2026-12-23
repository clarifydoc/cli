import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";

/**
 * The generic parameters a Swift declaration binds (`func pick<Player>(_ p: Player)`, `struct Squad<Car>`,
 * `init<Kit: Sendable>`), read from the declaration's own line: the name a `<…>` list right after the declared name
 * writes, each entry's constraint dropped (`T: Equatable`, `each T`). A written type of that name inside the
 * declaration is a placeholder, no project type (`FunctionInfo.typeParameterNames`).
 */
function listAfter(line: string, head: RegExp): string[] {
  const at = head.exec(line);
  if (!at) return [];
  const names: string[] = [];
  let depth = 0;
  let entry = "";
  for (let k = at.index + at[0].length; k < line.length; k++) {
    const c = line[k]!;
    if (c === "<" || c === "(" || c === "[") depth++;
    else if ((c === ">" && line[k - 1] !== "-") || c === ")" || c === "]") {
      if (depth === 0) break;
      depth--;
    } else if (c === "," && depth === 0) {
      names.push(entry);
      entry = "";
      continue;
    }
    entry += c;
  }
  names.push(entry);
  return names.map((e) => /^\s*(?:each\s+)?([A-Za-z_]\w*)/.exec(e)?.[1]).filter((n): n is string => !!n);
}

/** A type declaration's own list (`struct Squad<Car>`): the line holding its keyword and name. */
export function swiftTypeParameters(cls: ClassInfo, lines: readonly string[]): string[] {
  const line = lines[cls.line - 1] ?? "";
  const name = cls.name.slice(cls.name.lastIndexOf(".") + 1);
  return listAfter(line, new RegExp(String.raw`\b(?:class|struct|enum|actor)\s+${name}\s*<`));
}

/** A function's own list (`func pick<Player>`, `init<Kit>`): the line its declaration starts on. */
export function swiftFunctionTypeParameters(fn: FunctionInfo, lines: readonly string[]): string[] {
  const line = lines[fn.line - 1] ?? "";
  return listAfter(line, fn.name === "init" ? /\binit\s*[?!]?\s*</ : new RegExp(String.raw`\bfunc\s+${fn.name}\s*<`));
}

/**
 * The statements a type's body holds at its own level, trimmed, in order: split at line ends, `;` and braces, those
 * of nested bodies (a nested type's, a member's) left out, comments and string literals skipped. The body opens at the
 * first `{` from the declaration's line and the walk stops where it closes, a one-line body included.
 */
function ownBodyStatements(cls: ClassInfo, lines: readonly string[]): string[] {
  const out: string[] = [];
  let depth = 0;
  let text = "";
  let block = false;
  const flush = (): void => {
    const t = text.trim();
    if (t) out.push(t);
    text = "";
  };
  for (let n = cls.line - 1; n < cls.endLine && n < lines.length; n++) {
    const line = lines[n]!;
    for (let k = 0; k < line.length; k++) {
      const c = line[k]!;
      if (block) {
        if (c === "*" && line[k + 1] === "/") {
          block = false;
          k++;
        }
        continue;
      }
      if (c === "/" && line[k + 1] === "/") break;
      if (c === "/" && line[k + 1] === "*") {
        block = true;
        k++;
        continue;
      }
      if (c === '"') {
        // A string literal on one line: its braces are text, never a body.
        const close = line.indexOf('"', k + 1);
        if (close < 0) break;
        if (depth === 1) text += '""';
        k = close;
        continue;
      }
      if (c === "{" || c === "}" || c === ";") {
        if (depth === 1) flush();
        if (c === "{") depth++;
        else if (c === "}" && depth > 0 && --depth === 0) return out;
        continue;
      }
      if (depth === 1) text += c;
    }
    if (depth === 1) flush();
  }
  return out;
}

/**
 * A protocol's associated types (`associatedtype SwiftType`, `associatedtype Wire: Sendable`), read in its body: the
 * placeholders its requirements write, which each conforming type fills in (`typealias SwiftType = Data`, or by its
 * witnesses' signatures).
 */
export function swiftAssociatedTypes(cls: ClassInfo, lines: readonly string[]): string[] {
  if (cls.kind !== "interface") return [];
  const names: string[] = [];
  for (const statement of ownBodyStatements(cls, lines)) {
    const name = /^associatedtype\s+([A-Za-z_]\w*)/.exec(statement)?.[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The type aliases a type's own body declares (`typealias SwiftType = Data`), name → the aliased type as written:
 * how a conforming type binds a protocol's associated type (`ClassInfo.memberTypeAliases`). A generic alias
 * (`typealias Pair<T> = …`) binds none, nor does one an `#if` writes twice differently; a nested type's aliases are its
 * own. Read on every type and extension: the conformance may stand on another part of it.
 */
export function swiftMemberTypeAliases(cls: ClassInfo, lines: readonly string[]): Record<string, string> | undefined {
  if (cls.kind === "interface") return undefined;
  const found = new Map<string, string | null>();
  for (const statement of ownBodyStatements(cls, lines)) {
    const m = /^(?:(?:public|internal|fileprivate|private|open|package)\s+)?typealias\s+([A-Za-z_]\w*)\s*=(.+)$/.exec(statement);
    if (!m) continue;
    const type = m[2]!.trim();
    found.set(m[1]!, found.has(m[1]!) && found.get(m[1]!) !== type ? null : type);
  }
  const bound = [...found].filter((e): e is [string, string] => e[1] !== null);
  return bound.length > 0 ? Object.fromEntries(bound) : undefined;
}

/**
 * Set `typeParameterNames` on a class (a protocol's associated types included) and on each of its methods and on the free
 * functions, and `memberTypeAliases` on a type or extension.
 */
export function applySwiftTypeParameters(lines: readonly string[], classes: readonly ClassInfo[], fns: readonly FunctionInfo[]): void {
  for (const cls of classes) {
    const names = cls.extension ? [] : [...swiftTypeParameters(cls, lines), ...swiftAssociatedTypes(cls, lines)];
    if (names.length > 0) cls.typeParameterNames = names;
    const aliases = swiftMemberTypeAliases(cls, lines);
    if (aliases) cls.memberTypeAliases = aliases;
    for (const m of cls.methods) {
      const own = swiftFunctionTypeParameters(m, lines);
      if (own.length > 0) m.typeParameterNames = own;
    }
  }
  for (const fn of fns) {
    const own = swiftFunctionTypeParameters(fn, lines);
    if (own.length > 0) fn.typeParameterNames = own;
  }
}
