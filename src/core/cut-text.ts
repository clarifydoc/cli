/**
 * Text that is shortened, and text that comes in broken, without half a character in it.
 *
 * A string is counted and cut in UTF-16 units, and a character outside the basic plane (an emoji, for one) is two of them. A
 * cut between the two leaves half a character: `JSON.stringify` writes it as an escape no strict reader accepts, and an
 * encoder writes a replacement mark. So text on its way into an output is cut by `cutText`, `shortened` or `textFrom`, and text whose
 * source can already hold a half goes through `wholeText` or `parseJson`. A line cut at a fixed column (a card) goes through
 * `wholeText` too: the mark keeps the length and says a character stood there, where a shorter text could read as a complete
 * name. A piece that is only tested may be cut anywhere.
 * `scripts/check-text-cuts.mjs` finds the cuts and the readers that do neither. This file imports nothing, so a plugin and a
 * parser can use it too.
 */

/** Whether `text` is cut inside a character at `at`: its first half stands before, its second half after. */
export function insideCharacter(text: string, at: number): boolean {
  // Above 0xffff only for a first half whose second half follows.
  return (text.codePointAt(at - 1) ?? 0) > 0xffff;
}

/**
 * The first `max` characters of `text`, never half of a surrogate pair, and without a joiner left hanging after the first
 * part of a joined emoji.
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  if (insideCharacter(text, end)) end--;
  if (text.charCodeAt(end - 1) === 0x200d) end--;
  return text.slice(0, end);
}

/** `text`; one longer than `max` is cut to `kept` characters and ends in `mark`. */
export function shortened(text: string, max: number, kept = max, mark = "…"): string {
  return text.length > max ? cutText(text, kept) + mark : text;
}

/** `text` from `from` on, without the second half of a character that starts before it. */
export function textFrom(text: string, from: number): string {
  return text.slice(insideCharacter(text, from) ? from + 1 : from);
}

/** `text` with U+FFFD for each half of a character that stands alone. The length stays, so every position in it does too. */
export function wholeText(text: string): string {
  return text.replace(/\p{Cs}/gu, "\ufffd");
}

/**
 * In JSON text: an escaped backslash (matched so that its second backslash does not open an escape), an escaped character
 * outside the basic plane, or one half of one. Every other escape is passed over without a match: a large file holds many.
 */
const JSON_ESCAPE = /\\(?:\\|u[dD][89abAB][\da-fA-F]{2}\\u[dD][c-fC-F][\da-fA-F]{2}|(u[dD][89a-fA-F][\da-fA-F]{2}))/g;

/**
 * `JSON.parse` for JSON the engine did not write: an escape that spells half a character (`"\ud83c"`) reads as U+FFFD, in a
 * key and in a value. Only a text that holds such an escape costs more than the parse.
 */
export function parseJson(text: string): unknown {
  const whole = /\\u[dD][89a-fA-F]/.test(text) ? text.replace(JSON_ESCAPE, (escape, half?: string) => (half ? "\\ufffd" : escape)) : text;
  try {
    return JSON.parse(whole);
  } catch (err) {
    // V8 quotes the one unit it stopped at, and a warning can carry the message.
    if (err instanceof SyntaxError) err.message = wholeText(err.message);
    throw err;
  }
}
