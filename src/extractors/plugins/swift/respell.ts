import { blankCode } from "../shared/brace-code.js";
import { applyTextEdits, type TextEdit } from "../shared/text-scan.js";
import { SWIFT_LEXICON } from "./code.js";

/** A spelling tree-sitter-swift refuses, looked for in code with strings and comments blanked, and what is written instead. */
interface Respelling {
  pattern: RegExp;
  /** The replacement of the match, as long as it, so every line and column stays. */
  write: (m: RegExpMatchArray) => string;
}

const spaces = (text: string): string => text.replace(/[^\n]/g, " ");
const blank = (m: RegExpMatchArray): string => spaces(m[0]);

const RESPELLINGS: readonly Respelling[] = [
  // `.success(())`, `return ()`, `{ _ in () }`: the empty tuple as a value. `V_` reads as a value and as a type of no known
  // name; a function type (`(() -> Void)?`), a closure's empty parameters and an optional call (`done?()`) are left.
  {
    pattern: /(?:[([{,=:]|\?(?=\s)|(?<![\w.`])(?:in|return)(?!\w))\s*\(\)(?!\s*(?:->|(?:in|async|throws|rethrows)\b))/g,
    write: (m) => `${m[0].slice(0, -2)}V_`,
  },
  // `{ (self: Self, _) in … }`: a closure parameter named `self`. The body's `self` stays the name it is.
  { pattern: /[{\]]\s*\(\s*self(?=\s*:)/g, write: (m) => `${m[0].slice(0, -4)}_   ` },
  // `{ (club: Club!) in … }`: an implicitly unwrapped closure parameter.
  { pattern: /!(?=\s*\)\s*(?:->\s*[\w.()]+\s*)?in\b)/g, write: () => "?" },
  // `nonisolated(unsafe) let club = club`, on a local.
  { pattern: /(?<![\w.`])nonisolated\(unsafe\)/g, write: blank },
  // `if let club = await store.club {`, `switch await club.state {`: only before a name, which no line above can take as
  // its continuation.
  { pattern: /(?<![\w.`])await(?=\s+[A-Za-z_])/g, write: blank },
  // `case signed(_: Player)`: a value whose label is written as none.
  { pattern: /(?<![\w.`])case\s+\w+\s*\(\s*_\s*:/g, write: (m) => m[0].replace(/_\s*:$/, spaces) },
  // `@available(iOS 26, *)` above a freestanding macro (`#Preview { … }`).
  { pattern: /@available\([^()]*\)(?=\s*#[A-Z])/g, write: blank },
  // `#if swift(>=5.8)` / `@_documentation(visibility: private)` / `#endif`: a directive around attributes alone, never
  // around a declaration written on the attribute's line.
  { pattern: /(?<=\n)[ \t]*#if\b[^\n]*\n[ \t]*(?:@[\w.]+(?:\([^()\n]*\))?[ \t]*)+\n[ \t]*#endif\b/g, write: blank },
];

/** `@NSManaged func addToPlayers(_ value: Player)`: a class member Core Data supplies the body of. */
const MANAGED_FUNCTION = /@NSManaged\b(?:[^\n{}@]|@(?!NSManaged\b))*(?<=\s)func\s[^\n{}]*/g;

/**
 * A file tree-sitter-swift refuses with the valid Swift it cannot read written another way, or null where it holds none.
 * The grammar gives up a whole file for one such spelling, and the patterns that read it then state no argument of a
 * call. Rows never move, nor the column of a name; the reader takes the result only where it parses without an error.
 */
export function respellSwift(text: string): string | null {
  const code = blankCode(text, SWIFT_LEXICON);
  const edits: TextEdit[] = [];
  for (const { pattern, write } of RESPELLINGS) {
    for (const m of code.matchAll(pattern)) edits.push({ at: m.index, del: m[0].length, text: write(m) });
  }
  for (const m of code.matchAll(MANAGED_FUNCTION)) {
    edits.push({ at: m.index + m[0].trimEnd().length, del: 0, text: " {}" });
  }
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.at - b.at || a.del - b.del);
  return applyTextEdits(text, edits);
}
