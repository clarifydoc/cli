import type { ClassInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";

/**
 * Is class `outer` declared around class `inner` — a different class whose line range holds `inner`'s and is not
 * exactly it? One test for every place that reads nesting from lines (the symbol linker's family ancestors, the
 * type-reference extractor's outer type parameters).
 */
export function classEncloses(outer: ClassInfo, inner: ClassInfo): boolean {
  return outer !== inner && outer.line <= inner.line && inner.endLine <= outer.endLine && (outer.line < inner.line || inner.endLine < outer.endLine);
}

/** `classes` in line order, the widest first where two start on one line: an owner comes before the classes it nests. Synthetic ones have no source and are left out. */
export function classesInOrder(classes: readonly ClassInfo[]): ClassInfo[] {
  return classes.filter((c) => !c.synthetic).sort((a, b) => a.line - b.line || b.endLine - a.endLine);
}

/** The innermost class around each nested one of `ordered` (`classesInOrder`), in that order: one sweep, not a scan per class. */
export function classesAround(ordered: readonly ClassInfo[]): Map<ClassInfo, ClassInfo> {
  const around = new Map<ClassInfo, ClassInfo>();
  const open: ClassInfo[] = [];
  for (const c of ordered) {
    while (open.length > 0 && !(open.at(-1)!.line < c.line && c.endLine <= open.at(-1)!.endLine)) open.pop();
    if (open.length > 0) around.set(c, open.at(-1)!);
    open.push(c);
  }
  return around;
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

/** The narrower holder of `cls`: `f` where its lines strictly hold the class's (it starts before or ends after it) and `held`'s are no fewer. */
function narrowerHolder(f: FunctionInfo, cls: ClassInfo, held: FunctionInfo | undefined): FunctionInfo | undefined {
  const holds = f.line <= cls.line && f.endLine >= cls.endLine && (f.line < cls.line || f.endLine > cls.endLine);
  return holds && (!held || f.endLine - f.line < held.endLine - held.line) ? f : held;
}

/** The narrowest function or method of the file whose lines strictly hold `cls`'s. */
export function classHolder(analysis: FileAnalysis, cls: ClassInfo): FunctionInfo | undefined {
  let out: FunctionInfo | undefined;
  for (const f of [...analysis.functions, ...analysis.classes.flatMap((c) => c.methods)]) out = narrowerHolder(f, cls, out);
  return out;
}

/**
 * `classHolder` of every class of the file that has one (a function-local class), or of those named in `names` alone. Each
 * function is asked of the classes starting among its lines only, so a file of many classes is not read once per class.
 */
export function classHolders(analysis: Pick<FileAnalysis, "classes" | "functions">, names?: ReadonlySet<string>): Map<ClassInfo, FunctionInfo> {
  const out = new Map<ClassInfo, FunctionInfo>();
  const classes = analysis.classes.filter((c) => !names || names.has(c.name)).sort((a, b) => a.line - b.line);
  if (classes.length === 0) return out;
  const functions = [...analysis.functions, ...analysis.classes.flatMap((c) => c.methods)].sort((a, b) => a.line - b.line);
  let first = 0;
  for (const f of functions) {
    while (first < classes.length && classes[first]!.line < f.line) first++;
    for (let i = first; i < classes.length && classes[i]!.line <= f.endLine; i++) {
      const holder = narrowerHolder(f, classes[i]!, out.get(classes[i]!));
      if (holder) out.set(classes[i]!, holder);
    }
  }
  return out;
}
