#!/usr/bin/env node
// Fails on the two ways half a character gets into an output. A character outside the basic plane (an emoji) is two UTF-16
// units; one without the other is an escape no strict JSON reader accepts, and a replacement mark once it is encoded.
//
//  1. cut  — `text.slice(from, LIMIT)`, `.substring(…)` or `.substr(…)` whose end is a limit: a number of two digits or more, a
//            constant in upper case, or a name such as `max`, `maxWidth` or `limit`. Use `cutText` (src/core/cut-text.ts),
//            `textFrom` for a start, and `wholeText` around a cut at a fixed column.
//  2. json — `JSON.parse`, called or handed over, and `response.json()`: an escape in the text can spell half a character. Use
//            `parseJson` from the same file, unless this engine wrote the text itself.
//
// Read with tree-sitter's TypeScript grammar, in src/ (tests left out). It knows no types, so it leaves out what is plainly a
// list, a digest or a date, and a piece that is only looked at. It does not see a cut whose limit has another name, a start
// alone (`text.slice(at - 40)`), a single unit read as a character, or a length in bytes.
// A list or a look it cannot tell goes in scripts/text-cuts-allow.json as { "<path from the cli root>:<rule>:<call>": "reason" }.
// An entry nothing needs any more fails too: it would excuse the next cut written the same way in that file.
//
//   node scripts/check-text-cuts.mjs [folder] [allow-list]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allowList } from "./lib/allow-list.mjs";
import { CLI_ROOT, filesEndingWith, posixFrom } from "./lib/files.mjs";
import { typescriptParser } from "./lib/parsers.mjs";

const srcDir = process.argv[2] ?? join(CLI_ROOT, "src");
const allow = allowList(process.argv[3] ?? join(CLI_ROOT, "scripts", "text-cuts-allow.json"));
/** The helpers themselves: the one file that cuts and parses by hand. */
const HOME = "core/cut-text.ts";

const LIMIT_NUMBER = /(?<![\w.])\d[\d_]+\b/;
/** `CAP`, not `HEAD.length`: that one is where a text the code found ends. */
const LIMIT_CONSTANT = /(?<![\w.])[A-Z][A-Z0-9_]{2,}\b(?!\.length)/;
const LIMIT_NAME = /(?<![\w.])(?:limit|budget|cap|width|max(?:[A-Z]\w*)?)\b/;
/** A method that gives a list. */
const GIVES_LIST = /^(?:sort|toSorted|filter|map|flatMap|flat|concat|keys|values|entries|split|reverse|toReversed)$/;
/** A method that gives letters and digits only, and a name for such a text. */
const GIVES_ASCII = /^(?:digest|toISOString)$/;
const NAMES_ASCII = /(?:^|\.)(?:commit|hash|sha|analyzedAt)$/;
/** What only a list has, after the cut. */
const LIST_AFTER = /^(?:map|flatMap|filter|join|forEach|some|every|sort|find|findIndex|reduce|entries)$/;
/** A look at the piece: the piece itself goes nowhere. */
const LOOK_AFTER = /^(?:includes|indexOf|lastIndexOf|startsWith|endsWith|match|matchAll|search|length)$/;

const isLimit = (node) => LIMIT_NUMBER.test(node.text) || LIMIT_CONSTANT.test(node.text) || LIMIT_NAME.test(node.text);
const isWrapper = (node) => node?.type === "non_null_expression" || node?.type === "parenthesized_expression";
const methodOf = (call) => {
  const fn = call.childForFieldName("function");
  return fn?.type === "member_expression" ? (fn.childForFieldName("property")?.text ?? "") : "";
};

/** Whether the names of the file say that `name` is a list wherever it is declared: `name: T[]`, `name = []`, `name = x.filter(…)`. */
function listNames(tree) {
  const lists = new Map();
  const isList = (node) => {
    const type = node.childForFieldName("type")?.text ?? "";
    if (type) return /(?:\[\]|^:\s*(?:readonly\s+)?(?:Array|ReadonlyArray)<[^]*>)$/.test(type);
    let value = node.childForFieldName("value");
    while (isWrapper(value) || value?.type === "as_expression") value = value.namedChildren[0];
    return value?.type === "array" || (value?.type === "call_expression" && GIVES_LIST.test(methodOf(value)));
  };
  const stack = [tree.rootNode];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === "variable_declarator" || node.type === "required_parameter" || node.type === "optional_parameter") {
      const name = (node.childForFieldName("name") ?? node.childForFieldName("pattern"))?.text;
      if (name) lists.set(name, isList(node) && lists.get(name) !== false);
    }
    stack.push(...node.namedChildren);
  }
  return lists;
}

/** Whether the call cuts a list, a text that holds no such character, or a piece that is only looked at or mended at once. */
function isHarmless(call, lists) {
  let receiver = call.childForFieldName("function").childForFieldName("object");
  while (isWrapper(receiver)) receiver = receiver.namedChildren[0];
  if (receiver?.type === "array" || lists.get(receiver?.text)) return true;
  if (NAMES_ASCII.test(receiver?.text ?? "")) return true;
  if (receiver?.type === "call_expression" && (GIVES_LIST.test(methodOf(receiver)) || GIVES_ASCII.test(methodOf(receiver)))) return true;
  let up = call.parent;
  while (isWrapper(up)) up = up.parent;
  if (up?.type === "member_expression") {
    const next = up.childForFieldName("property")?.text ?? "";
    if (LIST_AFTER.test(next) || LOOK_AFTER.test(next)) return true;
  }
  if (up?.type === "spread_element" || up?.type === "for_in_statement") return true;
  if (up?.type === "binary_expression" && up.childForFieldName("operator")?.text === "??") up = up.parent;
  if (up?.type !== "arguments") return false;
  return /^(?:test|exec)$/.test(methodOf(up.parent)) || up.parent.childForFieldName("function")?.text === "wholeText";
}

const parser = await typescriptParser();

const CUTS = /^(?:slice|substring|substr)$/;

/** The rule `node` breaks, or null. */
function ruleOf(node, lists) {
  if (node.type === "member_expression") {
    // `rows.map(JSON.parse)`: the function itself is handed over.
    const called = node.parent?.type === "call_expression" && node.parent.childForFieldName("function")?.id === node.id;
    return node.text === "JSON.parse" && !called ? "json" : null;
  }
  if (node.childForFieldName("function")?.text === "JSON.parse") return "json";
  const name = methodOf(node);
  const args = node.childForFieldName("arguments")?.namedChildren ?? [];
  if (name === "json" && args.length === 0) return "json";
  return CUTS.test(name) && args.length === 2 && isLimit(args[1]) && !isHarmless(node, lists()) ? "cut" : null;
}

/** The findings of one file: `{ line, rule, call }`, the call on one line and its end only when it is long. */
function check(text) {
  const found = [];
  const tree = parser.parse(text);
  let lists;
  for (const node of tree.rootNode.descendantsOfType(["call_expression", "member_expression"])) {
    const rule = ruleOf(node, () => (lists ??= listNames(tree)));
    if (!rule) continue;
    const call = node.text.replace(/\s+/g, " ");
    found.push({ line: node.startPosition.row + 1, rule, call: call.length > 100 ? `…${call.slice(-99)}` : call });
  }
  tree.delete();
  return found;
}

const base = process.argv[2] ?? CLI_ROOT;
const problems = [];
let files = 0;
for (const file of filesEndingWith(srcDir, ".ts").sort()) {
  const rel = posixFrom(base, file);
  if (/\.(?:test|d)\.ts$/.test(rel) || rel.endsWith(HOME)) continue;
  const text = readFileSync(file, "utf8");
  if (!/\.(?:slice|substring|substr|json)\(|JSON\.parse/.test(text)) continue;
  files++;
  for (const f of check(text)) if (!allow.allows(`${rel}:${f.rule}:${f.call}`)) problems.push({ rel, ...f });
}
const ADVICE = {
  cut: "the end can fall inside a character: use cutText (src/core/cut-text.ts), or wholeText around a cut at a fixed column",
  json: "an escape in the text can spell half a character: use parseJson (src/core/cut-text.ts) unless this engine wrote the text",
};
// The list speaks of the whole of src/: beside another folder it is not asked for what it holds too much.
const unused = process.argv[2] && !process.argv[3] ? [] : allow.unused();
if (problems.length + unused.length > 0) {
  for (const p of problems) console.error(`${p.rel}:${p.line}  ${p.rule}  ${p.call}\n    ${ADVICE[p.rule]}\n    allow key: ${JSON.stringify(`${p.rel}:${p.rule}:${p.call}`)}`);
  for (const [key] of unused) console.error(`allow-list entry nothing needs any more, remove it: ${JSON.stringify(key)}`);
  console.error(`\ntext cuts: ${problems.length + unused.length} problem(s)`);
  process.exit(1);
}
console.log(`text cuts: no half character (${files} files)`);
