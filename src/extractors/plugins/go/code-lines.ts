import { goCollection } from "./element-types.js";
import { literalEnd } from "./syntax.js";
import { braceCodeHooks, covered, type BraceLexicon } from "../shared/brace-code.js";
import { blankStringLiterals } from "../shared/regex-base.js";

/** Go's literal forms: interpreted strings, runes, and backtick raw strings that may span lines. */
const GO_LEXICON: BraceLexicon = {
  lineComments: ["//"],
  blockComment: { open: "/*", close: "*/" },
  strings: [
    { open: '"', close: '"', escapes: true, multiline: false },
    { open: "`", close: "`", escapes: false, multiline: true },
  ],
  charLiterals: true,
};

/**
 * Block ends counted over code only, and the call scan's lines with raw strings
 * and block comments blanked. So is what else reads like a call there: the `func` of a
 * function literal or type (`func(t *testing.T) {`; covered, so that the name before it
 * calls nothing either: `var pass func(int)`), the type of a list or a map that a value is
 * turned into (`[]byte(text)`), the methods of an interface on one line
 * (`x.(interface{ Rest(int) })`), and the keyword of a grouped declaration (`import (`,
 * `var (`, `const (`, `type (`).
 */
export const GO_CODE = braceCodeHooks(GO_LEXICON, (line) => {
  let code = line.includes("func") ? line.replace(/\bfunc\b/g, covered) : line;
  if (code.includes("interface")) code = code.replace(/\binterface\s*\{[^{}]*\}/g, (type) => " ".repeat(type.length));
  if (code.includes("]")) code = code.replace(/(?<=\])[A-Za-z_][\w.]*(?=\s*\()/g, covered);
  return code.replace(/^(\s*)(import|var|const|type)(?=\s*\()/, (_m, indent: string, keyword: string) => indent + " ".repeat(keyword.length));
}, { coverStrings: true });

/**
 * A statement whole, where the lines behind its own hold the rest of it: a call or a literal of a collection that is not
 * closed there (`club, err := league.Find(` … `)`), a chain that goes on behind a `.` at the end of a line. It ends where
 * its line does or at a `;`, and before the `{` of the block that it heads. `code` gives the lines without comments
 * (`commentFreeLines`), asked for only where one behind it is read; `next` is the place of the first of these. A statement
 * that ends on its line, or never, is given as it is.
 */
export function wholeStatement(statement: string, code: () => readonly string[], next: number): string {
  let whole = "";
  let depth = 0;
  for (let at = next - 1; at < next || at < code().length; at++) {
    const isFirst = at < next;
    const line = isFirst ? statement : blankStringLiterals(code()[at]!);
    let end = line.length;
    let isEnded = false;
    for (let i = 0; i < end; i++) {
      const c = line[i]!;
      if (c === '"' || c === "`" || c === "'") {
        const close = literalEnd(line, i);
        // A raw string of several lines: what it holds is no code.
        if (close >= line.length && c === "`") end = i;
        i = close;
        continue;
      }
      const isBlock = c === "{" && depth === 0 && !(isFirst && opensCollection(line.slice(0, i)));
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      if (isBlock || depth < 0 || (c === ";" && depth === 0)) {
        end = i;
        isEnded = true;
      }
    }
    const read = line.slice(0, end).trimEnd();
    whole += isFirst ? read : read.trimStart();
    if (isEnded || (depth === 0 && !read.endsWith("."))) return isFirst ? statement : whole;
  }
  return statement;
}

/** Whether a value begins with the type of a collection of named elements, up to the brace that follows. */
function opensCollection(before: string): boolean {
  const type = /(?:=|\brange\s)\s*&?\s*((?:\[|map\s*\[)[^={(]*)$/.exec(before)?.[1];
  return type !== undefined && goCollection(type) !== null;
}
