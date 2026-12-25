import type { Parser, Tree } from "web-tree-sitter";

/**
 * The most UTF-16 units web-tree-sitter takes of a string its input callback returns: its buffer holds 10 KB, the last
 * two bytes of them the closing NUL. It drops whatever the string has beyond, wherever that cuts it.
 */
export const PIECE_UNITS = 5_119;

/**
 * The piece of `text` from `start` a parser is handed: what the runtime would take, but ended one unit early where that
 * would end between the two halves of a surrogate pair. The lexer reads a pair cut in two as two characters, neither
 * one a letter. A half without its partner is a character of its own wherever it stands.
 */
export function textPiece(text: string, start: number): string {
  const end = start + PIECE_UNITS;
  // Above 0xffff only for a first half whose second half follows.
  const cutsPair = (text.codePointAt(end - 1) ?? 0) > 0xffff;
  return text.slice(start, cutsPair ? end - 1 : end);
}

/**
 * `parser.parse` of a whole text, null where the parser gives up. Every text goes to a tree-sitter parser through here:
 * given a string, the runtime can hand its lexer half a character (`textPiece`).
 */
export function parseText(parser: Parser, text: string): Tree | null {
  return parser.parse((index) => textPiece(text, index));
}
