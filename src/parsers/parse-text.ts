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
 * The stack the runtime keeps its C calls on, in its own memory: 64 KB for every grammar and parser together. A call that
 * returns gives its part back; an error thrown through one leaves the part taken, until the stack is full and no grammar
 * can read a text (the parse throws, or never returns).
 */
interface CallStack {
  top(): number;
  restore(top: number): void;
}
let callStack: CallStack | null = null;

/** Called with each instance of the runtime, before a text is parsed with it. */
export function useCallStack(exports: WebAssembly.Exports): void {
  const { emscripten_stack_get_current: top, _emscripten_stack_restore: restore } = exports;
  callStack = typeof top === "function" && typeof restore === "function" ? ({ top, restore } as CallStack) : null;
}

/** Where the runtime's stack stands (it grows down); undefined before a runtime is loaded and for one that does not say. */
export function callStackTop(): number | undefined {
  return callStack?.top();
}

/**
 * `parser.parse` of a whole text, null where the parser gives up. Every text goes to a tree-sitter parser through here:
 * given a string, the runtime can hand its lexer half a character (`textPiece`).
 *
 * A grammar can throw on a text (a failed check in its scanner, a heredoc word of 256 characters in Ruby). The error is
 * the caller's; the parser, which every later file of the grammar shares, is put back to where it was before the text:
 * else the next correct text throws too, or gets the tree of another one.
 */
export function parseText(parser: Parser, text: string): Tree | null {
  const top = callStackTop();
  try {
    return parser.parse((index) => textPiece(text, index));
  } catch (error) {
    if (top !== undefined) callStack?.restore(top);
    parser.reset();
    throw error;
  }
}
