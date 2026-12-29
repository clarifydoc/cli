import type { ComposedType } from "../../../types/language-plugin.js";

/** What stands before the one type of a slice or an array, a pointer and a channel. */
const PREFIXES: ReadonlyArray<readonly [wrapper: string, before: RegExp]> = [
  ["slice", /^\[(?:\d+|\.\.\.)?\]/],
  ["pointer", /^\*/],
  ["channel", /^(?:<-)?chan(?:<-)?/],
];

/**
 * The types a Go type is made of: the element of a slice or an array (`[]Club`, `[3]Club`: one wrapper), what a pointer points
 * at, what a channel of any direction carries, the key and the value of a map. Null for any other type. `type` has no spaces.
 */
export function goComposedType(type: string): ComposedType | null {
  for (const [wrapper, before] of PREFIXES) {
    const prefix = before.exec(type)?.[0];
    if (prefix !== undefined) return { wrapper, parts: [type.slice(prefix.length)] };
  }
  if (!type.startsWith("map[")) return null;
  let depth = 0;
  for (let i = 3; i < type.length; i++) {
    if (type[i] === "[") depth++;
    else if (type[i] === "]" && --depth === 0) {
      const parts = [type.slice(4, i), type.slice(i + 1)];
      return parts.every(Boolean) ? { wrapper: "map", parts } : null;
    }
  }
  return null;
}
