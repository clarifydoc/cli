#!/usr/bin/env node
// Fails where the linker could read plugin data past `src/core/plugin-facts.ts`, the table that hands it over:
//
//  1. import — a file of the linker imports a value from the plugin registry that is not on the allow-list with a reason.
//     Without the import no alias and no value handed on can reach a plugin.
//  2. type — a file of the linker names a type of a whole plugin (`LanguagePluginManifest`, `CallExtractionHooks`, …),
//     which would give the data back that the table's own `manifestFor` and `pluginFor` leave out of what they return.
//
// What is read off those two is the compiler's part (`npm run lint`): a plugin's data is no member of their types.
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
const followed = (file) => (file.startsWith("src/core/") && file !== TABLE) || file === "src/parsers/language-map.ts";

const parser = await typescriptParser();

/** The imports of a file from files of the package: `{ file, names, types, line }`, the names it takes as values and as types; `*` is the whole module. */
function importsOf(file) {
  const out = [];
  const tree = parser.parse(readFileSync(join(root, file), "utf8"));
  const add = (node, source, names, types) => {
    const path = source?.text.slice(1, -1);
    if (path?.startsWith(".")) out.push({ file: posixFrom(root, join(root, dirname(file), path.replace(/\.js$/, ".ts"))), names, types, line: node.startPosition.row + 1 });
  };
  const isType = (node) => node.children.some((c) => c.type === "type");
  for (const node of tree.rootNode.descendantsOfType(["import_statement", "export_statement", "call_expression"])) {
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
  tree.delete();
  return out;
}

const pluginTypes = new Set(importsOf(LISTS).filter((i) => i.file === PLUGIN_TYPES).flatMap((i) => i.types));
if (pluginTypes.size === 0) throw new Error(`${LISTS} takes no type from ${PLUGIN_TYPES}`);
const problems = [];
const seen = new Set([START]);
const needed = new Set();
const need = (rule, file, line, name, advice) => {
  const key = `${file}:${name}`;
  needed.add(key);
  if (!allow.allows(key)) problems.push(`${file}:${line}  ${rule}  \`${name}\`\n    ${advice}; allow key: ${JSON.stringify(key)}`);
};
for (const file of seen) {
  for (const { file: target, names, types, line } of importsOf(file)) {
    if (names.length > 0 && followed(target) && existsSync(join(root, target))) seen.add(target);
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
