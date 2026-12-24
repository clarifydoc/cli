import { braceCodeHooks, type BraceLexicon } from "../shared/brace-code.js";
import type { CallPattern } from "../shared/regex-base.js";

const EXTENDED_STRING = /(#+)("""|")/y;

/** Swift's literal forms: `"""` blocks, quoted strings, and `#"…"#` / `#"""…"""#` raw strings. */
export const SWIFT_LEXICON: BraceLexicon = {
  lineComments: ["//"],
  blockComment: { open: "/*", close: "*/", nests: true },
  strings: [
    { open: '"""', close: '"""', escapes: true, multiline: true },
    { open: '"', close: '"', escapes: true, multiline: false },
  ],
  rawString: (text, i) => {
    if (text[i] !== "#") return -1;
    EXTENDED_STRING.lastIndex = i;
    const m = EXTENDED_STRING.exec(text);
    if (!m) return -1;
    const close = text.indexOf(`${m[2]}${m[1]}`, i + m[0].length);
    return close < 0 ? text.length : close + m[2]!.length + m[1]!.length;
  },
};

/** Block ends counted over code only; the call scan reads `"""` blocks, raw strings and comments blanked. */
export const SWIFT_CODE = braceCodeHooks(SWIFT_LEXICON);

/** A line that opens a property's block: the name (1), its type (2), the initializer before the block (3); not a requirement's `{ get set }`, of a `let` only one whose value starts with the block, and none named `` `init` ``, which would pass for an initializer. */
export const PROPERTY_BODY =
  /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|internal|fileprivate|open|package|static|class|final|override|nonisolated|lazy)(?:\([^)]*\))?\s+)*(?:var|let(?=[^={]*=\s*\{))\s+(?!`init`)`?([a-zA-Z_]\w*)`?\s*(:\s*[^={]+?)?\s*(=\s*[^{=]+?)?\s*\{(?!\s*(?:(?:get|set)(?:\s+(?:async|throws))*\s*)+\}\s*$)/;

/** The braces of code and the declaration words before them: the last word before a `{` says what the block is (`let actor = …` names no type, nor does the `let` of `<let seats: Int>`). */
const BLOCK_TOKENS = /[{};]|(?<![\w.`])(?:(?:class|struct|enum|actor|extension|protocol)(?=\s+[A-Za-z_`])|(?:func|init|deinit|subscript|var|(?<![<,]\s*)let)(?![\w`]))/g;

/** A line of conditional compilation: the branches it separates are read one at a time, each from the braces open before the first. */
const CONDITION_LINE = /^\s*#(if|elseif|else|endif)\b/;

const memberRows = new WeakMap<readonly string[], Uint8Array>();

/** 1 for each line that starts directly in a type's body, among its members; 0 in a function, an accessor, a closure and at the top of the file. */
function membersAt(lines: readonly string[]): Uint8Array {
  let rows = memberRows.get(lines);
  if (rows) return rows;
  memberRows.set(lines, (rows = new Uint8Array(lines.length)));
  let blocks: boolean[] = [];
  const conditions: boolean[][] = [];
  let word = "";
  const code = SWIFT_CODE.codeLines(lines);
  for (let i = 0; i < code.length; i++) {
    if (blocks.at(-1)) rows[i] = 1;
    const condition = CONDITION_LINE.exec(code[i]!)?.[1];
    if (condition) {
      if (condition === "if") conditions.push([...blocks]);
      else if (condition === "endif") conditions.pop();
      else blocks = [...(conditions.at(-1) ?? blocks)];
      word = "";
      continue;
    }
    for (const [token] of code[i]!.matchAll(BLOCK_TOKENS)) {
      if (token === "{") blocks.push(/^(?:class|struct|enum|actor|extension|protocol)$/.test(word));
      else if (token === "}") blocks.pop();
      else if (token !== ";") {
        word = token;
        continue;
      }
      word = "";
    }
  }
  return rows;
}

/**
 * Whether the `{` of a `PROPERTY_BODY` line opens the property's own code: an accessor block (`var ready: Bool {`), or
 * after an initializer one that observes (`= 0 { didSet {`). Another block after an initializer is the value's closure or
 * the body of the condition the name is bound in; only a type's stored property (`var check: Rule = { … }`, a `lazy` one
 * and a `let` too) keeps a function of its own for it, since no function around it owns the calls. A name with neither a type nor a
 * value (`if let club, var seat {`) is a binding. Read in code: a brace in a string opens nothing.
 */
export function swiftPropertyBody(lines: readonly string[], i: number): boolean {
  const code = SWIFT_CODE.codeLines(lines);
  const m = PROPERTY_BODY.exec(code[i] ?? "");
  if (!m) return false;
  if (!m[3]) return !!m[2];
  let row = i;
  let rest = code[i]!.slice(m[0].length);
  while (!rest.trim() && row + 1 < code.length) rest = code[++row]!;
  return /^\s*(?:willSet|didSet)\b/.test(rest) || membersAt(lines)[i] === 1;
}

/** Files whose blanking ran off their end: a `/*` of a regex literal or of a string inside an interpolation opened a comment nothing closes. */
const runaway = new WeakMap<readonly string[], boolean>();

/** Whether a class is declared in code, not in a comment block or a `"""` template. True where the file's blanking ran off its end. */
export function writtenInCode(lines: readonly string[], cls: { name: string; line: number }): boolean {
  const code = SWIFT_CODE.codeLines(lines);
  // The name: a head may follow a comment's end on its line (`*/ struct Club {`).
  if (SWIFT_CODE.startsInCode(lines, cls.line - 1) || (code[cls.line - 1] ?? "").includes(cls.name.split(/[.:]/).pop()!)) return true;
  let off = runaway.get(lines);
  if (off === undefined) {
    let last = lines.length - 1;
    while (last >= 0 && /^\s*(?:\/\/|$)/.test(lines[last]!)) last--;
    off = last >= 0 && !(code[last] ?? "").trim() && !lines[last]!.trimEnd().endsWith("*/");
    runaway.set(lines, off);
  }
  return off;
}

/** Lower-case words that open a block or declare something: `if x {`, `get {`, `didSet {`. */
const NOT_A_CALL = new Set(
  "if guard else do catch defer switch repeat while for in get set willSet didSet init deinit subscript func var let return throw throws rethrows where async await try case default some any is as lazy weak unowned mutating nonmutating override static class struct enum protocol extension import typealias associatedtype operator precedencegroup convenience required final open public private internal fileprivate inout actor nonisolated isolated macro package consuming borrowing".split(" "),
);

/**
 * A call whose only argument is a trailing closure: `try await withApp { app in
 * … }`, `DispatchQueue.main.async { … }`, `let task = makeTask { … }`. The
 * baseline sees no `(` there. Read only where an expression starts; a type
 * (`VStack {`) is a construction, and a member chained on a line before
 * (`.sink {`) has no receiver to name.
 */
export const TRAILING_CLOSURE_CALL: CallPattern = {
  pattern: /(?:^\s*|[=(,:]\s*|\breturn\s+)(?:(?:try[?!]?|await)\s+)*((?:[A-Za-z_]\w*\.)*[a-z_]\w*)\s*\{/g,
  buildName: (m) => {
    const name = m[1]!;
    const leafName = name.split(".").pop()!;
    // A keyword is never called; after a dot it is a member name (`queue.async {`).
    return NOT_A_CALL.has(name.split(".")[0]!) ? { name: "", leafName: "" } : { name, leafName };
  },
};

/**
 * A method on a fresh construction: `Club().sign(`, `try await Club(id: 7).squad(`,
 * `Club()!.save(`. Named as the tree-sitter reader names it (`Club.sign` on
 * `Club`); the baseline skips the member after `).` and would leave it unlinked.
 * Nested parentheses in the construction's arguments are not read.
 */
export const CONSTRUCTION_CHAIN_CALL: CallPattern = {
  pattern: /(?<![\w.])([A-Z]\w*)\s*\([^()]*\)\s*[!?]?\s*\.\s*([a-zA-Z_]\w*)\s*\(/g,
  buildName: (m) => ({ name: `${m[1]}.${m[2]}`, leafName: m[2]!, receiverType: m[1]! }),
};

/**
 * A call through a property of the object itself: `self.webView.loadMedia(`, `self?.coordinator?.show(`. Named by the
 * property and the method as the baseline names it (`webView.loadMedia`), and marked `selfMember`: the property is
 * the type's own, so a parameter of the same name is not what the call reads. Longer paths keep the baseline's reading.
 */
export const SELF_MEMBER_CALL: CallPattern = {
  pattern: /(?<![\w.$])self\s*\??\s*\.\s*([a-z_]\w*)\s*[?!]?\s*\.\s*([a-z_]\w*)\s*\(/g,
  buildName: (m) => (NOT_A_CALL.has(m[1]!) || NOT_A_CALL.has(m[2]!) ? { name: "", leafName: "" } : { name: `${m[1]}.${m[2]}`, leafName: m[2]!, selfMember: true as const }),
};

/**
 * A method on a receiver no name spells: a literal (`"lap".trimmed(`, `3.doubled(`), a tuple field (`lap.1.trimmed(`) or
 * a closure's `$0`. The bare method, as the baseline names it, stated not to be written without a receiver.
 */
export const UNNAMED_RECEIVER_CALL: CallPattern = {
  pattern: /(?:"|(?<![\w$])\$?\d\w*)[?!]?\.([a-z_]\w*)\s*\(/g,
  buildName: (m) => ({ name: m[1]!, leafName: m[1]!, receiverCut: true as const }),
};
