import type { ClassInfo } from "../../../types/analysis.js";
import { ownValue } from "../../shared/own-value.js";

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
      const value = hit ? (hit[2] ?? unescaped(hit[1]!)) : undefined;
      if (value !== undefined) m.returnsString = value;
    }
  }
}

/** The escapes of a double-quoted Go literal read as the character they write; any other (`\x41`, `é`, octal) is not. */
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" };

/** A double-quoted literal's text as the string it writes, undefined when it holds an escape `ESCAPES` does not read. */
function unescaped(text: string): string | undefined {
  if (!text.includes("\\")) return text;
  let ok = true;
  const out = text.replace(/\\(.)/g, (_, c: string) => ownValue(ESCAPES, c) ?? ((ok = false), ""));
  return ok ? out : undefined;
}
