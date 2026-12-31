/**
 * Line splitting for every line-oriented extractor.
 *
 * Why this exists: JavaScript's `.` matches any character except a line
 * terminator, and `\r` IS a line terminator. So a rule shaped
 * `/^\s*sub\s+(\w+)\s*:(.+)$/` — a capture group followed by `$` — cannot
 * match a line that still carries its `\r`. Splitting a CRLF file on `"\n"`
 * leaves that `\r` on every line, and each such rule silently stops matching:
 * the file parses, the output looks well-formed, and the facts are simply
 * missing. That is how a Windows/autocrlf checkout lost every Catalyst route
 * in the Perl fixture while reporting no error.
 *
 * End-anchored rules are common across the regex plugins, so the fix belongs
 * at the split, not in each rule. A leaf module (no plugin/registry imports)
 * so `src/core` can use it without loading a plugin, like complexity-defaults.
 */

/**
 * The longest whitespace run, and the longest line, a per-line reader reads. About two hundred per-line patterns
 * hold two runs of whitespace with an optional part between them, and a failing match over a minified bundle's one
 * line of up to a megabyte tries every split of the run, which no pattern's bound can stop. A run past
 * {@link MAX_READ_RUN} is cut to that length (the line keeps what it says on both sides), and a line still past
 * {@link MAX_READ_LINE} is blanked (its line number stays). No hand-written line has either; generated markup and
 * data do, and the tree-sitter and ANTLR front ends read the whole text and are bound by neither.
 */
export const MAX_READ_RUN = 256;
export const MAX_READ_LINE = 100_000;
const LONG_RUN = new RegExp(String.raw`\s{${MAX_READ_RUN + 1},}`, "g");

/**
 * Split source into lines, dropping the carriage return of CRLF and CR-only
 * files. Line COUNT is unchanged versus splitting on `"\n"` for LF input, so
 * every 1-based line number downstream stays the same. A whitespace run longer
 * than {@link MAX_READ_RUN} reads as one that long, and a line still longer than
 * {@link MAX_READ_LINE} as an empty one.
 */
export function splitLines(sourceText: string): string[] {
  return boundedLines(sourceText, MAX_READ_LINE);
}

/**
 * The lines of an API description or another document. One in JSON keeps every line, however long: it is parsed whole,
 * no pattern reads its lines, and a tool often writes it on a single one. A document in YAML is read line by line with
 * patterns, so it has the bounds of {@link splitLines}.
 */
export function documentLines(sourceText: string): string[] {
  return boundedLines(sourceText, /^\s*\{/.test(sourceText) ? Infinity : MAX_READ_LINE);
}

function boundedLines(sourceText: string, longest: number): string[] {
  const lines = splitAllLines(sourceText);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    if (line.length <= MAX_READ_RUN) continue;
    line = line.replace(LONG_RUN, (run) => run.slice(0, MAX_READ_RUN));
    lines[i] = line.length > longest ? "" : line;
  }
  return lines;
}

/**
 * Every line whole, however long: for a reader that is bound by its own rules, not a pattern list (the secret
 * scanner reads a minified bundle's line for a key).
 */
export function splitAllLines(sourceText: string): string[] {
  return sourceText.split(/\r\n|\r|\n/);
}

/**
 * True when the text uses CR anywhere as a line terminator. Only useful for
 * diagnostics — extractors should just call `splitLines`.
 */
export function hasCarriageReturns(sourceText: string): boolean {
  return sourceText.includes("\r");
}

/** Physical line count of the raw source (a trailing newline does not add a line). */
export function countLines(source: string): number {
  if (source.length === 0) return 0;
  let n = 1;
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) n++;
  if (source.charCodeAt(source.length - 1) === 10) n--;
  return n;
}
