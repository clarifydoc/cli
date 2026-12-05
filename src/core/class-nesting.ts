import type { ClassInfo } from "../types/analysis.js";

/**
 * Is class `outer` declared around class `inner` — a different class whose line range holds `inner`'s and is not
 * exactly it? One test for every place that reads nesting from lines (the symbol linker's family ancestors, the
 * type-reference extractor's outer type parameters).
 */
export function classEncloses(outer: ClassInfo, inner: ClassInfo): boolean {
  return outer !== inner && outer.line <= inner.line && inner.endLine <= outer.endLine && (outer.line < inner.line || inner.endLine < outer.endLine);
}

/**
 * The classes whose body holds `line`, innermost first (the smaller line span first; the file's order among equals).
 * One reading of "the class enclosing this line" for the linker's readers of a class's extent. A class that is only a
 * stand-in for a type declared elsewhere (`ClassInfo.memberSpanOnly`, a Go stub) spans just the members the file attaches
 * to it, so a free function written between two of them is not inside it and the class is left out. `skipSynthetic`
 * leaves out classes a plugin generated (no source of their own).
 */
export function classesOpenAt(classes: readonly ClassInfo[], line: number, skipSynthetic = false): ClassInfo[] {
  const open = classes.filter((c) => c.line <= line && line <= c.endLine && !c.memberSpanOnly && !(skipSynthetic && c.synthetic));
  return open.length > 1 ? open.sort((a, b) => (a.endLine - a.line) - (b.endLine - b.line)) : open;
}
