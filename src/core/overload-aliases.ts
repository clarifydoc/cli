import type { FileAnalysis } from "../types/analysis.js";

/**
 * The type aliases the overload pass folds through (`typedef uint32_t Address;`): a parameter or a variable typed by an
 * alias of a primitive is typed by that primitive, so an `int` argument meets `Address` as the integer it is. Only an
 * alias that ends on a primitive key folds (`isValue`): one of a class (`using StringView = BasicView<char>`) keeps its own
 * key, since an argument reaches a class by a converting constructor the kinds cannot state, and the alias name is the
 * one spelling both sides share. An alias is read as the plugin's `calls.overloadTypeKey` folds it, and only where it is
 * unambiguous: the caller's own file first, else the one definition (or several that agree) in the run. An alias a class
 * declares (`using size_type = …;` in a body) means that name only inside the class, so it folds nothing; a name that is a
 * class of the project is that class, never an alias; a template alias (`Vec<int>`) keeps its arguments and is left alone.
 */
export interface OverloadAliases {
  /** `key` (an already folded identifier) as the alias seen from `file` stands for it, folded again; `key` itself when it is no alias or ends on no primitive. */
  fold(key: string, file: string, typeKey: (t: string) => string, isClass: (name: string) => boolean, isValue: (key: string) => boolean): string;
  /** Whether some file declares an alias of the name, in any scope: where `fold` left it alone, it still stands for a type this pass cannot name. */
  declares(name: string): boolean;
}

const MAX_HOPS = 4;
const IDENTIFIER = /^[A-Za-z_]\w*$/;

export function buildOverloadAliases(analyses: readonly FileAnalysis[]): OverloadAliases | null {
  const byName = new Map<string, Array<{ file: string; type: string }>>();
  const declared = new Set<string>();
  for (const a of analyses) {
    for (const alias of a.typeAliases ?? []) {
      const name = alias.name.split(/::|\./).pop()!;
      if (alias.type.trim() === name) continue;
      declared.add(name);
      if (a.classes.some((c) => alias.line >= c.line && alias.line <= c.endLine)) continue;
      const list = byName.get(name);
      if (list) list.push({ file: a.filePath, type: alias.type });
      else byName.set(name, [{ file: a.filePath, type: alias.type }]);
    }
  }
  if (declared.size === 0) return null;
  return {
    declares: (name) => declared.has(name),
    fold(key, file, typeKey, isClass, isValue) {
      let at = file;
      let current = key;
      for (let hop = 0; hop < MAX_HOPS && IDENTIFIER.test(current); hop++) {
        const defs = byName.get(current);
        if (!defs || isClass(current)) return isValue(current) && current !== key ? current : key;
        const own = defs.filter((d) => d.file === at);
        const pool = own.length > 0 ? own : defs;
        // Two definitions that disagree name nothing.
        if (pool.some((d) => d.type !== pool[0]!.type)) return key;
        const next = typeKey(pool[0]!.type);
        if (next === current) return key;
        current = next;
        at = pool[0]!.file;
      }
      return current !== key && isValue(current) ? current : key;
    },
  };
}
