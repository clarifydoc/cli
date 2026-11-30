import { collectionElementText } from "../../shared/collection-element.js";

/**
 * The element a Go range, index or receive over a declared collection type hands out: a slice's or array's element
 * (`[]*Club`, `[3]Club`), a map's value (`map[string]*Club`) and a channel's payload (`chan *Club`, `<-chan *Club`).
 * Null for any other type.
 */
export function goCollectionElement(type: string): string | null {
  const t = type.trim().replace(/^\*/, "");
  const slice = collectionElementText(t);
  if (slice) return slice;
  let rest: string | null = null;
  if (t.startsWith("map[")) {
    let depth = 0;
    for (let i = 3; i < t.length; i++) {
      if (t[i] === "[") depth++;
      else if (t[i] === "]" && --depth === 0) { rest = t.slice(i + 1); break; }
    }
  } else {
    const chan = /^(?:<-\s*)?chan(?:\s+|(?=<-))(?:<-\s*)?(.+)$/.exec(t);
    if (chan) rest = chan[1]!;
  }
  const element = rest?.trim().replace(/^\*+/, "") ?? "";
  return /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/.test(element) ? element : null;
}
