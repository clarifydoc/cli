import { collectionElementText } from "../../shared/collection-element.js";
import { matchingClose } from "./syntax.js";

/**
 * The element a Go range, index or receive over a declared collection type hands out: a slice's or array's element
 * (`[]*Club`, `[3]Club`), a map's value (`map[string]*Club`) and a channel's payload (`chan *Club`, `<-chan *Club`).
 * Null for any other type. `as: "received"` (the one variable of a `range`): only a channel's payload, since over a slice,
 * an array or a map that variable is the index or the key.
 */
export function goCollectionElement(type: string, as?: "iterated" | "dereferenced" | "received"): string | null {
  const t = type.trim().replace(/^\*/, "");
  const slice = as === "received" ? null : collectionElementText(t);
  if (slice) return slice;
  let rest: string | null = null;
  if (t.startsWith("map[") && as !== "received") {
    const close = matchingClose(t, 3);
    if (close > 0) rest = t.slice(close + 1);
  } else {
    const chan = /^(?:<-\s*)?chan(?:\s+|(?=<-))(?:<-\s*)?(.+)$/.exec(t);
    if (chan) rest = chan[1]!;
  }
  const element = rest?.trim().replace(/^\*+/, "") ?? "";
  return /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/.test(element) ? element : null;
}
