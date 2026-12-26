#!/usr/bin/env node
// Fails where the linker could read plugin data past `src/core/plugin-facts.ts`, the table that hands it over:
//
//  1. import — a file of the linker imports a value from the plugin registry that is not on the allow-list with a reason.
//     Without the import no alias and no value handed on can reach a plugin.
//  2. type — a file of the linker names a type of a whole plugin (`LanguagePluginManifest`, `CallExtractionHooks`, …),
//     which would give the data back that the table's own `hooksFor` leaves out of what it returns. What is read off that
//     is the compiler's part (`npm run lint`): a plugin's data is no member of its type.
//  3. presence — a function of a plugin is asked whether it is there: `if (hook)`, `!hook`, `hook && …`, `hook ?? …`,
//     `hook ? … : …`, `hook === undefined`. That a language has a function is a flag of the table (`has`, `hasLoaded`),
//     which a linker that holds no function can read too. An optional call, `hook?.(…)`, is none: no function and a
//     function that finds nothing give the same `undefined`.
//  4. in — the same question as `"hook" in plugin`.
//  5. identity — a function or a member of a plugin is compared with another (`callsOf(a) === callsOf(b)`), or is the key
//     of a map or an entry of a set. What it stands for there is its language, so the language is compared.
//  6. door — a file of the linker takes a plugin from the table by a second lookup. There is one, `hooksFor`, which throws
//     for a language nothing loaded; one that answers with the manifest alone would say of some functions that none is there.
//  7. list — a function is read off a plugin that no list of `src/types/plugin-facts.ts` names, or a list names one no file
//     of the linker reads. The lists are what a linker outside this process may call back.
//
// Rules 3 to 5 and 7 have no types to go by. They follow what `hooksFor` gives, and a parameter typed by the functions of a
// plugin (`CallHooks`), through members, constants of a block and functions of the file that return it; and they take a
// member named like a function of `MANIFEST_HOOKS`, `LOADED_HOOKS` or `CALL_HOOKS` for one, whatever it is read off: a
// member of the linker's own that bears such a name needs an exception, and so does a constant that takes the name of one
// around it which holds a plugin's functions.
//
// Not seen are
//  - a function handed on as `(t: string) => string`, or to a function of the file that tests it, one kept under another
//    name in an object, a map or a class, one a `let` takes later, and a parameter only its context types;
//  - `hooksFor` under another name;
//  - a presence asked by `do … while (hook)`, by the condition of a `for`, by `Boolean(hook)` or `.filter(Boolean)`, by
//    `Object.hasOwn(plugin, "hook")` or of `plugin["hook"]`;
//  - an identity asked by `.includes(hook)` or `new Set([hook])`;
//  - what a file outside the linker asks for it: `isStandardImport` and `resolveImportByFiles` of the registry and
//    `buildFilePathMap` of `extractors/shared/link-scoring.ts` test and call a plugin's function themselves.
//
// The files of the linker are `src/core/symbol-linker.ts` and what it imports as values, followed inside `src/core/` and
// to `src/parsers/language-map.ts`. The types of a plugin are those `src/types/plugin-facts.ts` picks the facts from.
//
// The allow-list is scripts/linker-plugin-reads-allow.json, { "<path from the cli root>:<name>": "reason" }, from rule 3 on
// with the rule before the name. An entry nothing needs any more fails too, so the list only holds what is left.
//
//   node scripts/check-linker-plugin-reads.mjs [root] [allow-list]
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { allowList } from "./lib/allow-list.mjs";
import { CLI_ROOT, isMain, posixFrom } from "./lib/files.mjs";
import { typescriptParser } from "./lib/parsers.mjs";

const START = "src/core/symbol-linker.ts";
const REGISTRY = "src/extractors/registry.ts";
const TABLE = "src/core/plugin-facts.ts";
const LISTS = "src/types/plugin-facts.ts";
const PLUGIN_TYPES = "src/types/language-plugin.ts";
const DOOR = "hooksFor";
/** The registry's own lookups, which the table once gave on. */
const OTHER_DOORS = ["manifestFor", "pluginFor"];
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
function sourceOf(root, file) {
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
function importsOf(root, program, file) {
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

/**
 * The functions of a plugin that the lists of the table name, each with its line. `hooks` leaves out those inside another
 * member (`takes`, `at`), whose names say nothing of what they are read off.
 */
function listedHooks(program) {
  const lists = program.descendantsOfType("variable_declarator").filter((list) => list.childForFieldName("name").text.endsWith("_HOOKS"));
  const named = (of) => new Map(of.flatMap((list) => list.childForFieldName("value").descendantsOfType("array")).flatMap((names) => names.descendantsOfType("string_fragment")).map((name) => [name.text, name.startPosition.row + 1]));
  return { hooks: named(lists.filter((list) => list.descendantsOfType("pair").length === 0)), listed: named(lists), holders: new Set(["calls", ...lists.flatMap((list) => list.descendantsOfType("pair")).map((pair) => pair.childForFieldName("key").text)]) };
}

const WRAPPED = new Set(["parenthesized_expression", "as_expression", "satisfies_expression"]);
const unwrapped = (node) => {
  while (node.parent && WRAPPED.has(node.parent.type)) node = node.parent;
  return node;
};
const enclosing = (node, types) => {
  while (node && !types.includes(node.type)) node = node.parent;
  return node;
};
const EQUALITY = ["===", "!==", "==", "!="];
const NOTHING = ["undefined", "null"];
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
      return EQUALITY.includes(operator) && NOTHING.includes(parent.childForFieldName(isLeft ? "right" : "left").text);
    }
    default:
      return false;
  }
}

/** Whether `node` is compared with something that is there, or is looked up in a map or a set. */
function isIdentity(node) {
  const whole = unwrapped(node);
  const { parent } = whole;
  if (parent?.type === "binary_expression") {
    const other = parent.childForFieldName(isField(parent, "left", whole) ? "right" : "left");
    return EQUALITY.includes(parent.childForFieldName("operator").text) && !NOTHING.includes(other.text);
  }
  if (parent?.type !== "arguments" || parent.namedChild(0).id !== whole.id) return false;
  const asked = parent.parent.childForFieldName("function");
  return asked?.type === "member_expression" && ["get", "has", "set", "add", "delete"].includes(asked.childForFieldName("property").text);
}

/** Whether `node` is what a choice may give: a side of `c ? a : b`, `a && b`, `a || b` or `a ?? b`. */
function isSideOfChoice(node) {
  const { parent } = node;
  if (parent?.type === "ternary_expression") return !isField(parent, "condition", node);
  return parent?.type === "binary_expression" && ["&&", "||", "??"].includes(parent.childForFieldName("operator").text);
}

/** The places of a file that rules 3 to 5 and 7 report, `{ rule, name, line }`, and the members it reads off a plugin. */
function hookReadsOf(program, imports, { hooks, listed, holders }) {
  const out = new Map();
  const members = new Set();
  const followed = new Set();
  const add = (rule, node, name) => out.set(node.id, { rule, name, line: node.startPosition.row + 1 });
  const read = (node, name) => {
    members.add(name);
    if (!listed.has(name) && !holders.has(name)) add("list", node, name);
  };
  /** Follows an expression that gives a plugin, or its member `name`, to every place it is used in. */
  const follow = (node, name) => {
    if (followed.has(node.id)) return;
    followed.add(node.id);
    if (name && isTested(node)) return add("presence", node, name);
    if (name && isIdentity(node)) return add("identity", node, name);
    let whole = unwrapped(node);
    if (whole.parent?.type === "member_expression") {
      const member = whole.parent.childForFieldName("property").text;
      read(whole.parent, member);
      return follow(whole.parent, member);
    }
    while (isSideOfChoice(whole)) whole = unwrapped(whole.parent);
    const { parent } = whole;
    if (parent?.type === "return_statement" || parent?.type === "arrow_function") {
      const returning = enclosing(parent, ["function_declaration", "arrow_function", "function_expression", "method_definition"]);
      return followCalls(returning.type === "arrow_function" ? returning.parent : returning, name);
    }
    if (parent?.type !== "variable_declarator") return;
    const kept = parent.childForFieldName("name");
    const block = enclosing(parent, ["statement_block", "program"]);
    if (kept.type === "identifier") return followUses(block, parent, kept.text, name);
    for (const part of kept.namedChildren) {
      const member = (part.childForFieldName("key") ?? part).text;
      read(part, member);
      followUses(block, parent, (part.childForFieldName("value") ?? part).text, member);
    }
  };
  const followUses = (block, declared, constant, name) => {
    for (const use of block.descendantsOfType("identifier")) if (use.text === constant && use.startIndex >= declared.endIndex) follow(use, name);
  };
  const followCalls = (declared, name) => {
    for (const call of callsTo.get(declared.childForFieldName("name")?.text) ?? []) follow(call, name);
  };

  const callsTo = Map.groupBy(program.descendantsOfType("call_expression"), (call) => call.childForFieldName("function")?.text);
  for (const call of callsTo.get(DOOR) ?? []) follow(call);
  const types = imports.filter((i) => i.file === LISTS).flatMap((i) => i.types.filter((name) => name.endsWith("Hooks")));
  const isTyped = (node) => node?.descendantsOfType("type_identifier").some((name) => types.includes(name.text));
  for (const alias of program.descendantsOfType("type_alias_declaration")) if (isTyped(alias.childForFieldName("value"))) types.push(alias.childForFieldName("name").text);
  for (const parameter of program.descendantsOfType(["required_parameter", "optional_parameter"])) {
    const name = parameter.childForFieldName("pattern");
    if (name?.type === "identifier" && isTyped(parameter.childForFieldName("type"))) followUses(parameter.parent.parent, parameter, name.text, name.text);
  }
  for (const member of program.descendantsOfType("member_expression")) {
    const name = member.childForFieldName("property").text;
    if (hooks.has(name) && !/\.has(?:Loaded)?$/.test(member.childForFieldName("object").text)) {
      members.add(name);
      follow(member, name);
    }
  }
  for (const asked of program.descendantsOfType("binary_expression")) {
    const left = asked.childForFieldName("left");
    const name = left?.type === "string" ? left.text.slice(1, -1) : "";
    if (asked.childForFieldName("operator").text === "in" && hooks.has(name)) add("in", asked, name);
  }
  return { places: [...out.values()], members };
}

const FLAGS = "whether a language has it is a flag of its record: `factsFor(l)?.has`, `loadedFactsFor(l)?.hasLoaded`, `….calls.has`";
const ADVICE = {
  presence: FLAGS,
  in: FLAGS,
  identity: "compare the languages: a function is the same one only where the language is",
  list: `name it in the \`_HOOKS\` list of ${LISTS} it belongs to`,
};

/** What is wrong in the linker under `root`, each problem as it is reported, with how many files and named exceptions there are. */
export function linkerPluginReads(root, allow) {
  const { pluginTypes, ...lists } = withTree(sourceOf(root, LISTS), (program) => ({
    pluginTypes: new Set(importsOf(root, program, LISTS).filter((i) => i.file === PLUGIN_TYPES).flatMap((i) => i.types)),
    ...listedHooks(program),
  }));
  if (pluginTypes.size === 0) throw new Error(`${LISTS} takes no type from ${PLUGIN_TYPES}`);
  if (lists.hooks.size === 0) throw new Error(`${LISTS} lists no function of a plugin`);
  const problems = [];
  const seen = new Set([START]);
  const needed = new Set();
  const readOff = new Set();
  const need = (rule, file, line, name, advice) => {
    const key = `${file}:${["import", "type"].includes(rule) ? "" : `${rule} `}${name}`;
    needed.add(key);
    if (!allow.allows(key)) problems.push(`${file}:${line}  ${rule}  \`${name}\`\n    ${advice}; allow key: ${JSON.stringify(key)}`);
  };
  for (const file of seen) {
    const { imports, hookReads } = withTree(sourceOf(root, file), (program) => {
      const taken = importsOf(root, program, file);
      return { imports: taken, hookReads: hookReadsOf(program, taken, lists) };
    });
    for (const { rule, name, line } of hookReads.places) need(rule, file, line, name, ADVICE[rule]);
    for (const name of hookReads.members) readOff.add(name);
    for (const { file: target, names, types, line } of imports) {
      if (names.length > 0 && isLinkerFile(target) && existsSync(join(root, target))) seen.add(target);
      if (target === REGISTRY) for (const name of names) need("import", file, line, name, `data and the plugins themselves come from ${TABLE}`);
      if (target === TABLE) for (const name of names) if (OTHER_DOORS.includes(name)) need("door", file, line, name, `a plugin comes from \`${DOOR}\` alone`);
      if (target === PLUGIN_TYPES) for (const name of types) if (name === "*" || pluginTypes.has(name)) need("type", file, line, name, `a plugin is typed by its functions alone (\`ManifestHooks\`, \`PluginHooks\`, \`CallHooks\` of ${LISTS})`);
    }
  }
  for (const [name, line] of lists.listed) if (!readOff.has(name)) need("list", LISTS, line, name, "no file of the linker reads it: take it off the list");
  for (const [key] of allow.unused()) problems.push(`${key}  allow-list entry nothing needs any more: remove it`);
  return { problems, files: seen.size, exceptions: needed.size };
}

if (isMain(import.meta.url)) {
  const allow = allowList(process.argv[3] ?? join(CLI_ROOT, "scripts", "linker-plugin-reads-allow.json"));
  const { problems, files, exceptions } = linkerPluginReads(process.argv[2] ?? CLI_ROOT, allow);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(`\nlinker plugin reads: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`linker plugin reads: all through the table (${files} files, ${exceptions} named exceptions)`);
}
