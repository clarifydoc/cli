#!/usr/bin/env node
// Fails where the linker reads plugin data past `src/core/plugin-facts.ts`, the table that hands it over:
//
//  1. import — a file of the linker imports a name from the plugin registry that is not on the allow-list with a reason.
//     Without the import no alias and no value handed on can reach a plugin.
//  2. read — a file that may import `manifestFor` or `pluginFor`, for the functions of a plugin, reads a fact of the
//     table off what they return, directly or through a variable.
//
// The files of the linker are `src/core/symbol-linker.ts` and what it imports as values, followed inside `src/core/` and
// to `src/parsers/language-map.ts`. The facts are the lists of `src/types/plugin-facts.ts`.
//
// The allow-list is scripts/linker-plugin-reads-allow.json, { "<path from the cli root>:<name>": "reason" }. An entry
// nothing needs any more fails too, so the list only holds what is left.
//
//   node scripts/check-linker-plugin-reads.mjs [root] [allow-list]
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { posixFrom } from "./lib/files.mjs";
import { CLI_ROOT, typescriptParser } from "./lib/type-shapes.mjs";

const root = process.argv[2] ?? CLI_ROOT;
const allow = JSON.parse(readFileSync(process.argv[3] ?? join(CLI_ROOT, "scripts", "linker-plugin-reads-allow.json"), "utf8"));
const START = "src/core/symbol-linker.ts";
const REGISTRY = "src/extractors/registry.ts";
const TABLE = "src/core/plugin-facts.ts";
const LISTS = "src/types/plugin-facts.ts";
const followed = (file) => (file.startsWith("src/core/") && file !== TABLE) || file === "src/parsers/language-map.ts";

const parser = await typescriptParser();
const parse = (file) => parser.parse(readFileSync(join(root, file), "utf8"));
const lineOf = (node) => node.startPosition.row + 1;
const problems = [];

/** The names of each list in `src/types/plugin-facts.ts`: `MANIFEST_FACTS` → its strings, and one list per member of `MIXED_FACTS`. */
function factLists() {
  const tree = parse(LISTS);
  const lists = new Map();
  const add = (name, value) => lists.set(name.text, new Set((value?.descendantsOfType("string_fragment") ?? []).map((s) => s.text)));
  for (const declarator of tree.rootNode.descendantsOfType("variable_declarator")) {
    const [name, value] = [declarator.childForFieldName("name"), declarator.childForFieldName("value")];
    if (name.text === "MIXED_FACTS") for (const pair of value.descendantsOfType("pair")) add(pair.childForFieldName("key"), pair.childForFieldName("value"));
    else add(name, value);
  }
  tree.delete();
  return lists;
}
const lists = factLists();
/** What each kind of value may not be asked for: the plugin itself, and the members of it that hold functions too. */
const FACTS = {
  plugin: new Set([...(lists.get("MANIFEST_FACTS") ?? []), ...(lists.get("LOADED_FACTS") ?? [])]),
  calls: lists.get("CALL_FACTS") ?? new Set(),
};
/** What reading a member gives: `calls` of the plugin, `resultApplication` of the calls. */
const MIXED = { plugin: ["calls", "valueOut", "structuralMatch"], calls: ["resultApplication"] };
for (const name of new Set(Object.values(MIXED).flat())) FACTS[name] ??= lists.get(name) ?? new Set();

/** The value imports of a file: `{ file, names, line }`, each name with what the file calls it; `*` is the whole module. */
function importsOf(file, tree) {
  const out = [];
  const add = (node, names) => {
    const source = node?.text.slice(1, -1);
    if (source?.startsWith(".")) out.push({ file: posixFrom(root, join(root, dirname(file), source.replace(/\.js$/, ".ts"))), names, line: lineOf(node) });
  };
  const nameOf = (specifier) => ({ name: specifier.childForFieldName("name").text, local: (specifier.childForFieldName("alias") ?? specifier.childForFieldName("name")).text });
  const whole = [{ name: "*" }];
  for (const node of tree.rootNode.descendantsOfType(["import_statement", "export_statement", "call_expression"])) {
    if (node.type === "call_expression") {
      if (node.childForFieldName("function")?.type === "import") add(node.childForFieldName("arguments")?.namedChild(0), whole);
      continue;
    }
    if (node.children.some((c) => c.type === "type")) continue;
    const specifiers = node.descendantsOfType(["import_specifier", "export_specifier"]);
    const values = specifiers.filter((s) => !s.children.some((c) => c.type === "type"));
    if (specifiers.length === 0 || values.length > 0) add(node.childForFieldName("source"), specifiers.length ? values.map(nameOf) : whole);
  }
  return out;
}

/** What a call of a function that looks a plugin up hands on. */
const handedOn = new Map(Object.keys(FACTS).map((kind) => [`() ${kind}`, kind]));

const SCOPES = new Set(["program", "statement_block", "arrow_function", "function_declaration", "function_expression", "method_definition", "for_statement", "for_in_statement"]);

/** The reads of a fact off what the functions `doors` return (`manifestFor`, `pluginFor`), or off a mixed member of it. */
function factReads(tree, doors) {
  const found = [];
  const scopes = [];
  const named = (name) => scopes.findLast((s) => s.has(name))?.get(name);
  /** What an expression holds: a kind of `FACTS`, a function that hands one on or undefined. */
  const held = (node) => {
    switch (node?.type) {
      case "call_expression": {
        const called = node.childForFieldName("function");
        return doors.has(called?.text) ? "plugin" : called?.type === "identifier" ? handedOn.get(named(called.text)) : undefined;
      }
      case "member_expression": {
        const member = node.childForFieldName("property").text;
        return MIXED[held(node.childForFieldName("object"))]?.includes(member) ? member : undefined;
      }
      case "identifier":
        return named(node.text);
      case "ternary_expression":
        return held(node.childForFieldName("consequence")) ?? held(node.childForFieldName("alternative"));
      case "binary_expression":
        return held(node.childForFieldName("left")) ?? held(node.childForFieldName("right"));
      case "parenthesized_expression": case "as_expression":
        return held(node.namedChild(0));
      case "non_null_expression": {
        // The grammar binds the postfix `!` weaker than an operator: `a && !plugin!.x` reads as `(a && !plugin)!.x`.
        let asserted = node.namedChild(0);
        while (asserted.type === "binary_expression" || asserted.type === "unary_expression") asserted = asserted.childForFieldName("right") ?? asserted.childForFieldName("argument");
        return held(asserted);
      }
      default:
        return undefined;
    }
  };
  const report = (kind, node) => {
    if (FACTS[kind]?.has(node.text)) found.push({ line: lineOf(node), name: node.text });
  };
  const walk = (node) => {
    const opens = SCOPES.has(node.type);
    if (opens) scopes.push(new Map());
    // A parameter hides a variable of its name.
    if (node.type === "required_parameter" || node.type === "optional_parameter") scopes.at(-1).set(node.childForFieldName("pattern")?.text, undefined);
    if (node.type === "arrow_function" && node.childForFieldName("parameter")) scopes.at(-1).set(node.childForFieldName("parameter").text, undefined);
    if (node.type === "member_expression") report(held(node.childForFieldName("object")), node.childForFieldName("property"));
    for (const child of node.namedChildren) walk(child);
    if (node.type === "variable_declarator") {
      const [name, value] = [node.childForFieldName("name"), node.childForFieldName("value")];
      // A function that only looks the plugin up (`(file) => pluginFor(…)?.calls`) hands it on to who calls it.
      const looksUp = value?.type === "arrow_function" ? held(value.childForFieldName("body")) : undefined;
      const kind = looksUp ? `() ${looksUp}` : held(value);
      if (name.type === "object_pattern") for (const key of name.descendantsOfType(["shorthand_property_identifier_pattern", "property_identifier"])) report(kind, key);
      else scopes.at(-1).set(name.text, kind);
    }
    if (node.type === "assignment_expression" && node.childForFieldName("left").type === "identifier") {
      const name = node.childForFieldName("left").text;
      (scopes.findLast((s) => s.has(name)) ?? scopes.at(-1)).set(name, held(node.childForFieldName("right")));
    }
    if (opens) scopes.pop();
  };
  walk(tree.rootNode);
  return found;
}

const seen = new Set([START]);
const needed = new Set();
for (const file of seen) {
  const tree = parse(file);
  const doors = new Set();
  for (const { file: target, names, line } of importsOf(file, tree)) {
    if (followed(target) && existsSync(join(root, target))) seen.add(target);
    if (target !== REGISTRY) continue;
    for (const { name, local } of names) {
      if (name === "manifestFor" || name === "pluginFor") doors.add(local);
      needed.add(`${file}:${name}`);
      if (!allow[`${file}:${name}`]) problems.push(`${file}:${line}  import  \`${name}\` from the plugin registry\n    data comes from ${TABLE}; allow key for a function: ${JSON.stringify(`${file}:${name}`)}`);
    }
  }
  if (doors.size > 0) for (const { line, name } of factReads(tree, doors)) problems.push(`${file}:${line}  read  \`${name}\` off the plugin\n    it is a fact of the table: ask \`factsFor\` or \`loadedFactsFor\` (${TABLE})`);
  tree.delete();
}
for (const key of Object.keys(allow)) if (!needed.has(key)) problems.push(`${key}  allow-list entry nothing needs any more: remove it`);

if (problems.length) {
  for (const p of problems) console.error(p);
  console.error(`\nlinker plugin reads: ${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`linker plugin reads: all through the table (${seen.size} files, ${needed.size} named exceptions)`);
