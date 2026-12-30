/**
 * The text a front end parses: lines as `splitLines` counts them (ANTLR and tree-sitter count only `\n`, and a
 * CR-only file would read as one line), without a byte-order mark or the Ctrl-Z that ends a DOS text file, which are
 * no token of any grammar. Token offsets and columns index this text.
 */
export function normalizeSource(source: string): string {
  return withoutEndMark(source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n"));
}

/** `text` up to a Ctrl-Z that only blank space (or another Ctrl-Z) follows; one inside the text stays. */
function withoutEndMark(text: string): string {
  let cut = text.length;
  for (let at = text.length - 1; at >= 0; at--) {
    const c = text[at]!;
    if (c === "\x1a") cut = at;
    else if (c !== "\0" && !/\s/.test(c)) break;
  }
  return text.slice(0, cut);
}
