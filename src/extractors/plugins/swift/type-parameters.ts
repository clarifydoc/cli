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
 * A protocol's associated types (`associatedtype SwiftType`, `associatedtype Wire: Sendable`), read on the lines of its
 * body: the placeholders its requirements write, which each conforming type fills in (`typealias SwiftType = Data`, or
 * by its witnesses' signatures). A protocol body declares no nested type, so every such line is the protocol's own.
 */
export function swiftAssociatedTypes(cls: ClassInfo, lines: readonly string[]): string[] {
  if (cls.kind !== "interface") return [];
  const names: string[] = [];
  for (let n = cls.line; n < cls.endLine - 1 && n < lines.length; n++) {
    const name = /^associatedtype\s+([A-Za-z_]\w*)/.exec(lines[n]!.trimStart())?.[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Set `typeParameterNames` on a class (a protocol's associated types included) and on each of its methods and on the free functions. */
export function applySwiftTypeParameters(lines: readonly string[], classes: readonly ClassInfo[], fns: readonly FunctionInfo[]): void {
  for (const cls of classes) {
    const names = cls.extension ? [] : [...swiftTypeParameters(cls, lines), ...swiftAssociatedTypes(cls, lines)];
    if (names.length > 0) cls.typeParameterNames = names;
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
