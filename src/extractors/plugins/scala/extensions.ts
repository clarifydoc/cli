import type { FileAnalysis, FunctionInfo } from "../../../types/analysis.js";
import { splitTopLevel } from "../../shared/split-top-level.js";

/**
 * Scala 3 extension methods:
 *
 * ```scala
 * extension (club: Club)
 *   def promote(): Unit = …      // club.promote()
 * extension [T](c: Car) { def tune(): Unit = … }
 * extension (c: Car) def wash(): Unit = …
 * ```
 *
 * The plugin reads each `def` as a free function; this pass gives every `def` an extension header owns the block's
 * parameter as its receiver (`isReceiver`, as Kotlin's `fun Club.promote()`), which is what lets the linker resolve
 * `club.promote()` on the type of `club`. The parameter stays a typed local of the body (`club.save()` inside it).
 */
const HEADER_RE = /^(\s*)extension\s*(?:\[[^\]]*\]\s*)?\(\s*(?:using\s+)?([A-Za-z_]\w*)\s*:\s*([^)]+?)\s*\)/;

export function applyScalaExtensions(analysis: FileAnalysis, raw: string): void {
  const implicit = raw.includes("implicit");
  if (!raw.includes("extension") && !implicit) return;
  const lines = raw.split(/\r?\n/);
  if (implicit) applyImplicitClasses(analysis, lines);
  if (!raw.includes("extension")) return;
  const indentOf = (s: string): number => s.length - s.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    const header = HEADER_RE.exec(lines[i]!);
    if (!header) continue;
    const [whole, lead, name, type] = header as unknown as [string, string, string, string];
    const rest = lines[i]!.slice(whole.length);
    let from = i + 1;
    let to = i + 1; // 1-based inclusive range of owned lines
    if (/\S/.test(rest.replace(/\/\/.*$/, ""))) {
      // `extension (c: Car) def wash() = …` or `extension (c: Car) { def a… }` on one line: the rest of this line,
      // and for a brace opened here the lines up to its match.
      to = from = i + 1;
      if (/\{\s*$/.test(rest.trim()) || rest.trim() === "{") to = braceEnd(lines, i);
    } else {
      let j = i + 1;
      while (j < lines.length && lines[j]!.trim() === "") j++;
      if (j >= lines.length) continue;
      if (lines[j]!.trim().startsWith("{")) {
        from = j + 1;
        to = braceEnd(lines, j);
      } else {
        const base = indentOf(lead);
        let k = j;
        while (k + 1 < lines.length && (lines[k + 1]!.trim() === "" || indentOf(lines[k + 1]!) > base)) k++;
        from = i + 2;
        to = k + 1;
      }
    }
    const owned: FunctionInfo[] = analysis.functions.filter((f) => f.line >= from && f.line <= to && !f.params.some((p) => p.isReceiver));
    if (owned.length === 0) continue;
    // Only the block's own members: a `def` nested in an extension method is a local one.
    const top = Math.min(...owned.map((f) => indentOf(lines[f.line - 1] ?? "")));
    for (const fn of owned) {
      if (indentOf(lines[fn.line - 1] ?? "") !== top && fn.line !== i + 1) continue;
      fn.params.unshift({ name: "this", type: type.trim(), defaultValue: null, isReceiver: true });
      (fn.localTypes ??= []).push({ name, type: type.trim() });
    }
  }
}

/** The 1-based line holding the `}` that closes the first `{` at or after line `start` (0-based). */
function braceEnd(lines: string[], start: number): number {
  let depth = 0;
  let opened = false;
  for (let i = start; i < lines.length; i++) {
    for (const c of lines[i]!.replace(/\/\/.*$/, "")) {
      if (c === "{") {
        depth++;
        opened = true;
      } else if (c === "}") depth--;
    }
    if (opened && depth <= 0) return i + 1;
  }
  return lines.length;
}

const IMPLICIT_CLASS_RE = /^\s*(?:(?:final|private|protected|sealed)\s+)*implicit\s+(?:(?:final|private|protected)\s+)*class\s+([A-Za-z_]\w*)/;

/** The index just past the bracket pair opened at `at` (`[` or `(`), or -1 where it does not close. */
function pastPair(text: string, at: number): number {
  const open = text[at]!;
  const close = open === "[" ? "]" : ")";
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i + 1;
  }
  return -1;
}

/** Each method of an `implicit class` takes the class's one constructor parameter as its receiver (`isReceiver`). */
function applyImplicitClasses(analysis: FileAnalysis, lines: string[]): void {
  for (let i = 0; i < lines.length; i++) {
    const header = IMPLICIT_CLASS_RE.exec(lines[i]!);
    if (!header) continue;
    const cls = analysis.classes.find((c) => c.name === header[1] && c.line === i + 1);
    if (!cls) continue;
    // The header up to the end of its parameter list, which may wrap over lines.
    const text = lines.slice(i, i + 8).join("\n");
    let at = header[0].length;
    while (/\s/.test(text[at] ?? "")) at++;
    if (text[at] === "[") {
      at = pastPair(text, at);
      while (at > 0 && /\s/.test(text[at] ?? "")) at++;
    }
    if (at < 0 || text[at] !== "(") continue;
    const end = pastPair(text, at);
    if (end < 0) continue;
    const params = splitTopLevel(text.slice(at + 1, end - 1), { brackets: "()[]{}", quotes: "\"'", tail: "keep" });
    // A parameter list holding more than the one value (an implicit evidence after it is a later list) is no extension.
    const one = params.length === 1 ? /^\s*(?:implicit\s+)?(?:(?:private|protected)\s+)?(?:val\s+)?([A-Za-z_]\w*)\s*:\s*([\s\S]+?)\s*$/.exec(params[0]!) : null;
    if (!one) continue;
    const [, name, type] = one as unknown as [string, string, string];
    // One typed field for the parameter (its methods read `col.s()` through it), never a local row per method.
    if (!cls.properties.some((p) => p.name === name)) cls.properties.push({ name, type, visibility: "private", isStatic: false, isReadonly: true, isRequired: true });
    for (const m of cls.methods) {
      if (m.params.some((p) => p.isReceiver) || m.name === cls.name) continue;
      m.params.unshift({ name: "this", type, defaultValue: null, isReceiver: true });
    }
  }
}
