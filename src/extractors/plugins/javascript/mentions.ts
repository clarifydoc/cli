import { escapeRegex } from "../shared/path-utils.js";

/**
 * The places where a text has each of these names standing for itself: no letter, digit, `_` or `$` before it or behind it.
 * The text is read once for all of them.
 */
export function placesOf(text: string, names: Iterable<string>): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (const name of names) {
    if (found.has(name)) continue;
    const places: number[] = [];
    found.set(name, places);
    // A name with other letters is no run of these signs.
    if (!/^[\w$]+$/.test(name)) for (const m of text.matchAll(new RegExp(`(?<![\\w$])${escapeRegex(name)}(?![\\w$])`, "g"))) places.push(m.index);
  }
  for (const word of text.matchAll(/[\w$]+/g)) found.get(word[0])?.push(word.index);
  return found;
}
