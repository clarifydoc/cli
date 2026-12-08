import type { ClassInfo } from "../../../types/analysis.js";

/** A method whose whole body is one `return` of a string literal, from its header to its closing brace. */
const RETURNS_STRING = /^[^{]*\{\s*return\s+(?:"((?:[^"\\\n]|\\.)*)"|`([^`]*)`)\s*\}[^\S\n]*(?:\/\/[^\n]*)?$/;

/**
 * `FunctionInfo.returnsString` on the methods taking no parameter whose body is one `return` of a string literal
 * (`func (s *Source) Name() string { return "derby" }`): what a registrar reads off a value it is handed
 * (`name := factory().Name()`). A body with anything else (a field, a branch, a comment) states nothing.
 */
export function withReturnedStrings(lines: readonly string[], classes: ClassInfo[]): void {
  for (const cls of classes) {
    for (const m of cls.methods) {
      if (m.params.length > 0 || !m.endLine || m.endLine - m.line > 4) continue;
      const hit = RETURNS_STRING.exec(lines.slice(m.line - 1, m.endLine).join("\n"));
      if (hit) m.returnsString = hit[1] ?? hit[2]!;
    }
  }
}
