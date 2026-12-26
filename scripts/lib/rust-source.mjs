/**
 * Reads the Rust sources of native/ for the checks that need no compiler, so that they run in the suite where no Rust
 * is installed. What they look at stands inside macros as often as outside, where the grammar gives no structure but
 * its tokens; so a file is read as the list of its tokens, with the place of each bracket's partner.
 */
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

let loading;
/** A parser of Rust sources, loaded once. */
function rustParser() {
  return (loading ??= (async () => {
    const { Language, Parser } = await import("web-tree-sitter");
    await Parser.init();
    const parser = new Parser();
    parser.setLanguage(await Language.load(createRequire(import.meta.url).resolve("tree-sitter-rust/tree-sitter-rust.wasm")));
    return parser;
  })());
}

/** The Rust files under `folder`, without what a build left there. */
export function rustFiles(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .flatMap((e) => {
      if (e.isDirectory()) return e.name === "target" || e.name === "node_modules" || e.name.startsWith(".") ? [] : rustFiles(join(folder, e.name));
      return e.name.endsWith(".rs") ? [join(folder, e.name)] : [];
    })
    .sort();
}

/** Whether only tests are in the file at `path` (with `/` between the folders). */
export const isTestFile = (path) => /(?:^|\/)(?:(?:tests|benches|examples)\/.*|tests)\.rs$/.test(path);

const ATOMS = {
  string_literal: "string", raw_string_literal: "string", char_literal: "char", lifetime: "lifetime",
  line_comment: "comment", block_comment: "comment", integer_literal: "number", float_literal: "number",
};
const OPEN = { "(": ")", "[": "]", "{": "}" };

/** The text a string or character literal stands for. */
export function literalValue(written) {
  const raw = /^(?:b|c)?r(#*)"([\s\S]*)"\1$/.exec(written);
  if (raw) return raw[2];
  const body = written.slice(written.search(/["']/) + 1, -1);
  return body.replace(/\\(?:u\{([0-9a-fA-F_]+)\}|x([0-9a-fA-F]{2})|(\r?\n)\s*|([\s\S]))/g, (_, code, hex, line, c) => {
    if (code ?? hex) return String.fromCodePoint(parseInt((code ?? hex).replaceAll("_", ""), 16));
    return line ? "" : ({ n: "\n", r: "\r", t: "\t", 0: "\0" }[c] ?? c);
  });
}

/** Whether a `cfg(…)` whose tokens are `part` holds in a test build only. */
function onlyInTests(part) {
  if (part.length === 1) return part[0].text === "test";
  if (part[1]?.text !== "(") return false;
  const arms = [[]];
  let depth = 0;
  for (const token of part.slice(2, -1)) {
    if (token.text === "(") depth++;
    if (token.text === ")") depth--;
    if (token.text === "," && depth === 0) arms.push([]);
    else arms.at(-1).push(token);
  }
  const some = arms.filter((arm) => arm.length > 0).map(onlyInTests);
  return part[0].text === "all" ? some.includes(true) : part[0].text === "any" && some.length > 0 && !some.includes(false);
}

/**
 * The tokens of a Rust text, comments among them: `{ kind, text, line, start, end }` with kind `word` (names and
 * keywords), `string`, `char`, `number`, `lifetime`, `comment` or `mark`; a string has its `value` and a bracket has
 * `mate`, the index of its partner. `inTest` says that the token is compiled for tests only.
 */
export async function rustTokens(text) {
  const tree = (await rustParser()).parse(text);
  const tokens = [];
  const tests = [];
  const visit = (node) => {
    const kind = ATOMS[node.type];
    if (kind || node.childCount === 0) {
      const own = text.slice(node.startIndex, node.endIndex);
      if (own === "") return;
      const before = tokens.at(-1);
      // `'static` inside a macro comes as two tokens.
      if (before?.text === "'" && before.end === node.startIndex) {
        Object.assign(before, { kind: "lifetime", text: before.text + own, end: node.endIndex });
        return;
      }
      const token = { kind: kind ?? (/^[\w$]/.test(own) ? "word" : "mark"), text: own, line: node.startPosition.row + 1, start: node.startIndex, end: node.endIndex };
      if (kind === "string" || kind === "char") token.value = literalValue(own);
      tokens.push(token);
      return;
    }
    const from = tokens.length;
    for (const child of node.children) visit(child);
    if (node.type !== "attribute_item" && node.type !== "inner_attribute_item") return;
    const [name, ...rest] = tokens.slice(from).filter((t) => t.kind !== "comment" && !/^[#![\]]$/.test(t.text));
    if (!(name?.text === "cfg" ? onlyInTests(rest.slice(1, -1)) : name?.text === "test")) return;
    if (node.type === "inner_attribute_item") {
      tests.push([node.parent.startIndex, node.parent.endIndex]);
      return;
    }
    let item = node.nextNamedSibling;
    while (item && /^(?:attribute_item|line_comment|block_comment)$/.test(item.type)) item = item.nextNamedSibling;
    if (item) tests.push([node.startIndex, item.endIndex]);
  };
  visit(tree.rootNode);
  tree.delete();
  const open = [];
  tokens.forEach((token, i) => {
    token.inTest = tests.some(([from, to]) => token.start >= from && token.end <= to);
    if (token.kind !== "mark") return;
    if (OPEN[token.text]) open.push(i);
    else if (open.length > 0 && OPEN[tokens[open.at(-1)].text] === token.text) {
      token.mate = open.pop();
      tokens[token.mate].mate = i;
    }
  });
  return tokens;
}

/** The tokens without the comments, their brackets' partners counted anew. */
export function withoutComments(tokens) {
  const place = new Map();
  const kept = tokens.filter((t, i) => t.kind !== "comment" && place.set(i, place.size));
  return kept.map((t) => (t.mate === undefined ? t : { ...t, mate: place.get(t.mate) }));
}

/** The index, from `from` on, of the first token that `marks` matches outside the brackets opened since, or of the bracket that closes around it; `to` when none comes before. */
export function ahead(tokens, from, marks, to = tokens.length) {
  let i = from;
  while (i < to && !marks.test(tokens[i].text) && !(tokens[i].mate < i)) i = (tokens[i].mate ?? i) + 1;
  return i;
}

/** What `format!` reads in its text: an escaped brace, or a place for a value with its name or number and its form. */
export const HOLE = /\{\{|\}\}|\{([^{}:]*)(?::([^{}]*))?\}/g;

/** The parts of `tokens[from, to)` between the `mark`s outside its brackets. */
export function split(tokens, from, to, mark) {
  const parts = [];
  let start = from;
  for (let i = from; i < to; i++) {
    if (tokens[i].text === mark && tokens[i].kind === "mark") {
      parts.push({ tokens, from: start, to: i });
      start = i + 1;
    } else if (tokens[i].mate > i) i = tokens[i].mate;
  }
  if (start < to) parts.push({ tokens, from: start, to });
  return parts;
}

/** For each token whether it stands in a `use` declaration. */
export function importing(tokens) {
  let inside = false;
  return tokens.map((token, i) => {
    // `impl Goals + use<'a>` is no declaration.
    if (token.text === "use" && tokens[i + 1]?.text !== "<") inside = true;
    if (token.text === ";") inside = false;
    return inside;
  });
}
