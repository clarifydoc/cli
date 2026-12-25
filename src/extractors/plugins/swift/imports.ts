import type { ImportInfo } from "../../../types/analysis.js";
import { lineIndex } from "../shared/text-scan.js";
import { SWIFT_CODE } from "./code.js";

/**
 * An import and the module it names: `@testable import Club`, `@_spi(Testing) import Club`, `internal import Club`,
 * `import struct Club.Player`, a name in backticks.
 */
const IMPORT = /^\s*((?:@\w+(?:\([^()]*\))?\s+)*)(?:(?:public|package|internal|private|fileprivate)\s+)?import\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func)\s+)?`?(\w+)/;

/** A line of attributes alone: they belong to the statement below it. */
const ATTRIBUTES = /^\s*(?:@\w+(?:\([^()]*\))?\s*)+(?:\/\/.*)?$/;

/** A line that ends in `import`: the module's name stands below it. */
const OPEN_IMPORT = /^\s*(?:@\w+(?:\([^()]*\))?\s+)*(?:(?:public|package|internal|private|fileprivate)\s+)?import\s*(?:\/\/.*)?$/;

/** An alias of a module's type under the type's own name (`typealias Kickoff = Design.Kickoff`), with the word that keeps it to its file. */
const SAME_NAME_ALIAS = /(?:\b(private|fileprivate)\s+)?\btypealias\s+`?(\w+)`?\s*(?:<[^<>={}]*>\s*)?=\s*`?(\w+)`?\s*\.\s*`?\2\b`?(?!\s*\.)/g;

/** `line` without the block comments that end on it, one opened on a line above included. */
function withoutComments(line: string): string {
  let out = "";
  let at = 0;
  for (let close = line.indexOf("*/"); close >= 0; close = line.indexOf("*/", at)) {
    const open = line.slice(at, close).indexOf("/*");
    if (open >= 0) out += `${line.slice(at, at + open)} `;
    at = close + 2;
  }
  return out + line.slice(at);
}

/**
 * The imports of a file, each of several on one line (`import Club; import Match`) included. The linker takes a module
 * no import names for one the file cannot see, so every spelling counts. `@_exported`, on the import's line or above it,
 * hands the module on (`ImportInfo.reexported`).
 */
export function swiftImports(lines: readonly string[]): ImportInfo[] {
  const imports: ImportInfo[] = [];
  let above = "";
  lines.forEach((line, i) => {
    let rest = line.includes("*/") ? withoutComments(line) : line;
    if ((rest.includes("@") && ATTRIBUTES.test(rest)) || (rest.includes("import") && OPEN_IMPORT.test(rest))) {
      above += `${rest.replace(/\/\/.*/, "").trim()} `;
      return;
    }
    if (rest.includes("import") || above.includes("import")) {
      for (let m = IMPORT.exec(above + rest); m; m = IMPORT.exec(rest)) {
        const reexported = /@_exported\b/.test(m[1]!) ? { reexported: true as const } : {};
        imports.push({ source: m[2]!, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: i + 1, ...reexported });
        const end = /^[\w.`\s]*;/.exec((above + rest).slice(m[0].length));
        if (!end) break;
        rest = (above + rest).slice(m[0].length + end[0].length);
        above = "";
      }
    }
    if (above && !/^\s*(?:\/\/|$)/.test(rest)) above = "";
  });
  return imports;
}

/**
 * The types of other modules the file hands on under their own name (`FileAnalysis.handedOnTypes`): who sees the alias
 * writes `Kickoff(…)` without importing `Design`. An alias inside one of `bodies` (a type's, a function's) means the name there
 * alone, a private one in its own file, which imports the module anyway.
 */
export function swiftHandedOnTypes(lines: readonly string[], bodies: ReadonlyArray<{ line: number; endLine: number }>): Array<{ name: string; module: string }> {
  if (!lines.some((l) => l.includes("typealias"))) return [];
  const text = SWIFT_CODE.codeLines(lines).join("\n");
  const out: Array<{ name: string; module: string }> = [];
  const lineOf = lineIndex(text);
  for (const m of text.matchAll(SAME_NAME_ALIAS)) {
    const line = lineOf(m.index);
    if (!m[1] && !bodies.some((b) => b.line <= line && line <= b.endLine)) out.push({ name: m[2]!, module: m[3]! });
  }
  return out;
}
