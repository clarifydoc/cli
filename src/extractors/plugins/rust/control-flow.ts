import type { ExpressionRole } from "../../../types/language-plugin.js";

/** What Rust's words do in a body, where a construct is an expression: `kick(match foot { … })`, `Shot::High => for … { … }`. */
export const RUST_WORDS: ReadonlyMap<string, ExpressionRole> = new Map([
  ["if", "branch"], ["else", "else"], ["while", "loop"], ["loop", "loop"], ["for", "each"], ["match", "choice"],
  ["fn", "function"], ["impl", "type"], ["trait", "type"],
  ["let", "pattern"], ["in", "value"],
  // `match unsafe { … } {`, `for shot in async move { … } {`
  ["unsafe", "block"], ["async", "block"], ["const", "block"], ["move", "block"],
  ["return", "plain"], ["break", "plain"], ["yield", "plain"], ["as", "plain"], ["mut", "plain"], ["ref", "plain"], ["dyn", "plain"], ["static", "plain"], ["where", "plain"],
]);
