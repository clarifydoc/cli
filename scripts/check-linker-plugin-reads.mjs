#!/usr/bin/env node
// Fails where the linker could read plugin data past `src/core/plugin-facts.ts`, the table that hands it over:
//
//  1. import — a file of the linker imports a value from the plugin registry that is not on the allow-list with a reason.
//     Without the import no alias and no value handed on can reach a plugin.
//  2. type — a file of the linker names a type of a whole plugin (`LanguagePluginManifest`, `CallExtractionHooks`, …),
//     which would give the data back that the table's own `manifestFor` and `pluginFor` leave out of what they return.
//     What is read off those two is the compiler's part (`npm run lint`): a plugin's data is no member of their types.
//  3. presence — a function of a plugin is asked whether it is there: `if (hook)`, `!hook`, `hook && …`, `hook ?? …`,
//     `hook ? … : …`, `hook === undefined`. That a language has a function is a flag of the table (`has`, `hasLoaded`),
//     which a linker that holds no function can read too. An optional call, `hook?.(…)`, is none: no function and a
//     function that finds nothing give the same `undefined`.
//  4. in — the same question as `"hook" in plugin`.
//
// Rules 3 and 4 have no types to go by. They follow what `manifestFor` and `pluginFor` give through members, constants
// of a block and small functions of the file that return it; and they take a member named like a function of the lists
// in `src/types/plugin-facts.ts` for one, whatever it is read off. A parameter under another name is not seen.
//
// The files of the linker are `src/core/symbol-linker.ts` and what it imports as values, followed inside `src/core/` and
// to `src/parsers/language-map.ts`. The types of a plugin are those `src/types/plugin-facts.ts` picks the facts from.
//
// The allow-list is scripts/linker-plugin-reads-allow.json, { "<path from the cli root>:<name>": "reason" }. An entry
// nothing needs any more fails too, so the list only holds what is left.
//
//   node scripts/check-linker-plugin-reads.mjs [root] [allow-list]
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { allowList } from "./lib/allow-list.mjs";
import { CLI_ROOT, posixFrom } from "./lib/files.mjs";
import { typescriptParser } from "./lib/parsers.mjs";

const root = process.argv[2] ?? CLI_ROOT;
const allow = allowList(process.argv[3] ?? join(CLI_ROOT, "scripts", "linker-plugin-reads-allow.json"));
const START = "src/core/symbol-linker.ts";
const REGISTRY = "src/extractors/registry.ts";
const TABLE = "src/core/plugin-facts.ts";
const LISTS = "src/types/plugin-facts.ts";
const PLUGIN_TYPES = "src/types/language-plugin.ts";
const DOORS = ["manifestFor", "pluginFor"];
const isLinkerFile = (file) => (file.startsWith("src/core/") && file !== TABLE) || file === "src/parsers/language-map.ts";

const parser = await typescriptParser();

/** What `read` makes of the syntax tree of `source`. */
function withTree(source, read) {
  const tree = parser.parse(source);
  try {
    return read(tree.rootNode);
  } finally {
    tree.delete();
  }
}

/**
 * The source of a file without its `x!`, each `!` a space. The grammar takes `a && !x!.hook` for `(a && !x)!.hook`, so a
 * tree of the text as written has the condition around the wrong part.
 */
function sourceOf(file) {
  const source = readFileSync(join(root, file), "utf8");
  const marks = withTree(source, (program) => program.descendantsOfType("non_null_expression").map((node) => node.endIndex - 1));
  let out = "";
  let from = 0;
  for (const at of marks.sort((a, b) => a - b)) {
    out += `${source.slice(from, at)} `;
    from = at + 1;
  }
  return out + source.slice(from);
}

/** The imports of a file from files of the package: `{ file, names, types, line }`, the names it takes as values and as types; `*` is the whole module. */
function importsOf(program, file) {
  const out = [];
  const add = (node, source, names, types) => {
    const path = source?.text.slice(1, -1);
    if (path?.startsWith(".")) out.push({ file: posixFrom(root, join(root, dirname(file), path.replace(/\.js$/, ".ts"))), names, types, line: node.startPosition.row + 1 });
  };
  const isType = (node) => node.children.some((c) => c.type === "type");
  for (const node of program.descendantsOfType(["import_statement", "export_statement", "call_expression"])) {
    if (node.type === "call_expression") {
      if (node.childForFieldName("function")?.type === "import") add(node, node.childForFieldName("arguments")?.namedChild(0), ["*"], ["*"]);
      continue;
    }
    const specifiers = node.descendantsOfType(["import_specifier", "export_specifier"]);
    const asType = (s) => isType(node) || isType(s);
    const named = (list) => list.map((s) => s.childForFieldName("name").text);
    const whole = specifiers.length === 0 ? ["*"] : [];
    add(node, node.childForFieldName("source"), isType(node) ? [] : [...whole, ...named(specifiers.filter((s) => !asType(s)))], [...whole, ...named(specifiers.filter(asType))]);
  }
  return out;
}

/** The functions of a plugin that the lists of the table name. */
const listedHooks = (program) =>
  new Set(
    program
      .descendantsOfType("variable_declarator")
      .filter((list) => list.childForFieldName("name").text.endsWith("_HOOKS"))
      .flatMap((list) => list.descendantsOfType("array").flatMap((names) => names.descendantsOfType("string_fragment").map((name) => name.text))),
  );

const WRAPPED = new Set(["parenthesized_expression", "as_expression", "satisfies_expression"]);
const unwrapped = (node) => {
  while (node.parent && WRAPPED.has(node.parent.type)) node = node.parent;
  return node;
};
const enclosing = (node, types) => {
  while (node && !types.includes(node.type)) node = node.parent;
  return node;
};
const isField = (parent, field, node) => parent?.childForFieldName(field)?.id === node.id;

/** Whether `node` is asked if it is there. */
function isTested(node) {
  const whole = unwrapped(node);
  const { parent } = whole;
  switch (parent?.type) {
    case "unary_expression":
      return ["!", "typeof"].includes(parent.child(0).text);
    case "if_statement":
    case "while_statement":
    case "ternary_expression":
      return isField(parent, "condition", whole);
    case "binary_expression": {
      const operator = parent.childForFieldName("operator").text;
      const isLeft = isField(parent, "left", whole);
      if (["&&", "||", "??"].includes(operator)) return isLeft || isTested(parent);
      return ["===", "!==", "==", "!="].includes(operator) && ["undefined", "null"].includes(parent.childForFieldName(isLeft ? "right" : "left").text);
    }
    default:
      return false;
  }
}

/** Whether `node` is what a choice may give: a side of `c ? a : b`, `a && b`, `a || b` or `a ?? b`. */
function isSideOfChoice(node) {
  const { parent } = node;
  if (parent?.type === "ternary_expression") return !isField(parent, "condition", node);
  return parent?.type === "binary_expression" && ["&&", "||", "??"].includes(parent.childForFieldName("operator").text);
}

/** The places of a file that ask whether a plugin has a function: `{ rule, name, line }`. */
function hookTestsOf(program, imports) {
  const out = new Map();
  const followed = new Set();
  const add = (rule, node, name) => out.set(node.id, { rule, name, line: node.startPosition.row + 1 });
  /** Follows an expression that gives a plugin, or its member `name`, to every place it is used in. */
  const follow = (node, name) => {
    if (followed.has(node.id)) return;
    followed.add(node.id);
    if (name && isTested(node)) return add("presence", node, name);
    let whole = unwrapped(node);
    if (whole.parent?.type === "member_expression") return follow(whole.parent, whole.parent.childForFieldName("property").text);
    while (isSideOfChoice(whole)) whole = unwrapped(whole.parent);
    const { parent } = whole;
    if (parent?.type === "return_statement" || parent?.type === "arrow_function") {
      const returning = enclosing(parent, ["function_declaration", "arrow_function", "function_expression", "method_definition"]);
      return followCalls(returning.type === "arrow_function" ? returning.parent : returning, name);
    }
    if (parent?.type !== "variable_declarator") return;
    const kept = parent.childForFieldName("name");
    if (kept.type === "identifier") return followUses(parent, kept.text, name);
    for (const part of kept.namedChildren) followUses(parent, (part.childForFieldName("value") ?? part).text, (part.childForFieldName("key") ?? part).text);
  };
  const followUses = (declared, constant, name) => {
    const block = enclosing(declared, ["statement_block", "program"]);
    for (const use of block.descendantsOfType("identifier")) if (use.text === constant && use.startIndex >= declared.endIndex) follow(use, name);
  };
  const followCalls = (declared, name) => {
    const called = declared.childForFieldName("name")?.text;
    for (const call of calls) if (call.childForFieldName("function")?.text === called) follow(call, name);
  };

  const calls = program.descendantsOfType("call_expression");
  const doors = imports.filter((i) => i.file === TABLE).flatMap((i) => i.names.filter((name) => DOORS.includes(name)));
  for (const call of calls) if (doors.includes(call.childForFieldName("function")?.text)) follow(call);
  for (const member of program.descendantsOfType("member_expression")) {
    const name = member.childForFieldName("property").text;
    if (hooks.has(name) && !/\.has(?:Loaded)?$/.test(member.childForFieldName("object").text)) follow(member, name);
  }
  for (const asked of program.descendantsOfType("binary_expression")) {
    const left = asked.childForFieldName("left");
    const name = left?.type === "string" ? left.text.slice(1, -1) : "";
    if (asked.childForFieldName("operator").text === "in" && hooks.has(name)) add("in", asked, name);
  }
  return [...out.values()];
}

const { pluginTypes, hooks } = withTree(sourceOf(LISTS), (program) => ({
  pluginTypes: new Set(importsOf(program, LISTS).filter((i) => i.file === PLUGIN_TYPES).flatMap((i) => i.types)),
  hooks: listedHooks(program),
}));
if (pluginTypes.size === 0) throw new Error(`${LISTS} takes no type from ${PLUGIN_TYPES}`);
if (hooks.size === 0) throw new Error(`${LISTS} lists no function of a plugin`);
const problems = [];
const seen = new Set([START]);
const needed = new Set();
const need = (rule, file, line, name, advice) => {
  const key = `${file}:${name}`;
  needed.add(key);
  if (!allow.allows(key)) problems.push(`${file}:${line}  ${rule}  \`${name}\`\n    ${advice}; allow key: ${JSON.stringify(key)}`);
};
for (const file of seen) {
  const { imports, hookTests } = withTree(sourceOf(file), (program) => {
    const taken = importsOf(program, file);
    return { imports: taken, hookTests: hookTestsOf(program, taken) };
  });
  for (const { rule, name, line } of hookTests) need(rule, file, line, name, `whether a language has it is a flag of its record: \`factsFor(l)?.has\`, \`loadedFactsFor(l)?.hasLoaded\`, \`.calls.has\``);
  for (const { file: target, names, types, line } of imports) {
    if (names.length > 0 && isLinkerFile(target) && existsSync(join(root, target))) seen.add(target);
    if (target === REGISTRY) for (const name of names) need("import", file, line, name, `data and the plugins themselves come from ${TABLE}`);
    if (target === PLUGIN_TYPES) for (const name of types) if (name === "*" || pluginTypes.has(name)) need("type", file, line, name, `a plugin is typed by its functions alone (\`ManifestHooks\`, \`PluginHooks\`, \`CallHooks\` of ${LISTS})`);
  }
}
for (const [key] of allow.unused()) problems.push(`${key}  allow-list entry nothing needs any more: remove it`);

if (problems.length) {
  for (const p of problems) console.error(p);
  console.error(`\nlinker plugin reads: ${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`linker plugin reads: all through the table (${seen.size} files, ${needed.size} named exceptions)`);
