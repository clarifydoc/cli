import type { ClassInfo } from "../types/analysis.js";

/**
 * Is class `outer` declared around class `inner` — a different class whose line range holds `inner`'s and is not
 * exactly it? One test for every place that reads nesting from lines (the symbol linker's family ancestors, the
 * type-reference extractor's outer type parameters).
 */
export function classEncloses(outer: ClassInfo, inner: ClassInfo): boolean {
  return outer !== inner && outer.line <= inner.line && inner.endLine <= outer.endLine && (outer.line < inner.line || inner.endLine < outer.endLine);
}
