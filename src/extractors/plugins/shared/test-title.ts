/** A test title's text from a string literal as written: the `"""` or `"` pair dropped, whitespace runs folded to one space, trimmed; null when nothing is left. */
export function unquoteTitle(raw: string): string | null {
  return raw.replace(/^"""|"""$/g, "").replace(/^"|"$/g, "").replace(/\s+/g, " ").trim() || null;
}
