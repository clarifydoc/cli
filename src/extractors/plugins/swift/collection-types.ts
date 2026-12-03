import type { ValueHop, ValueOutHook } from "../../../types/language-plugin.js";

/** `[Club]`, `Array<Club>`, `Set<League.Club>`, `[Club]?`: the element type of a plain typed collection. Leaf: the manifest uses it. */
export function elementType(type: string | null | undefined): string | null {
  const m = /^\s*(?:\[\s*([A-Z][\w.]*)\s*\]|(?:Array|Set|ContiguousArray|ArraySlice)\s*<\s*([A-Z][\w.]*)\s*>)\s*[?!]?\s*$/.exec(type ?? "");
  return m?.[1] ?? m?.[2] ?? null;
}

/** `[String: Car]`, `Dictionary<String, Car>`, `[String: Car]?`: the value type of a plain typed dictionary. */
export function dictionaryValueType(type: string | null | undefined): string | null {
  const m = /^\s*(?:\[\s*[\w.]+\s*:\s*([A-Z][\w.]*)\s*\]|Dictionary\s*<\s*[\w.]+\s*,\s*([A-Z][\w.]*)\s*>)\s*[?!]?\s*$/.exec(type ?? "");
  return m?.[1] ?? m?.[2] ?? null;
}

/** Members and calls that hand out one element of an array (an optional of it, which a call passes through). */
const ELEMENT_MEMBERS: ReadonlySet<string> = new Set(["first", "last"]);
const ELEMENT_CALLS: ReadonlySet<string> = new Set(["randomElement", "popLast", "removeFirst", "removeLast"]);

const ELEMENT_HOP = Object.freeze({ wrapper: false, element: true });

/**
 * What one read of a declared collection hands out: `cars[0]`, `cars.first`, `cars.last`, `cars.randomElement()`,
 * `cars.popLast()` over `[Car]` / `Array<Car>` is a `Car`; a `[String: Car]` subscript is a `Car` (a dictionary's
 * `first` is an entry, so it is no element). The call scan spells a subscript `cars[]`.
 */
export const swiftValueOut: ValueOutHook = {
  index: "subscript",
  takes: (hop: ValueHop) => (hop.index || (hop.call ? ELEMENT_CALLS.has(hop.name) : ELEMENT_MEMBERS.has(hop.name)) ? ELEMENT_HOP : null),
  at(declared: string, hop: ValueHop) {
    const type = elementType(declared) ?? (hop.index ? dictionaryValueType(declared) : null);
    return type ? { type, wrapper: "", kind: "element" } : null;
  },
};
