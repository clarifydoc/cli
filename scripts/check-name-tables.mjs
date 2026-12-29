#!/usr/bin/env node
// Fails where a table is asked for a name in a way that a plain object answers wrongly. The analyzed source chooses the name,
// and `TABLE["constructor"]` is a function every object inherits: such a class, method or package then ends the analysis, or
// the function's own text gets into the output.
//
//  1. read   — `TABLE[name]` on a constant `Record<string, …>` of the file, or one it imports, with a key that is computed;
//              the same on a table without a written type that `Object.fromEntries` builds, or that a map of tables gives.
//              Use `ownValue(TABLE, name)` (src/extractors/shared/own-value.ts), or make the table a `Map`.
//  2. in     — `name in TABLE`, which is true for what is inherited too. Use `Object.hasOwn(TABLE, name)`.
//  3. filled — a `Record<string, …>` that starts as `{}`, is filled by a computed key and read by one. Start it as
//              `Object.create(null)`.
//  4. field  — `facts.field[name]` where the types of src/ declare the field as `Record<string, …>` and as nothing else, or
//              where `facts` is itself a field of a type that does (`match.facts.field`), or a name that is declared with such a
//              type or set from such a field. Use `ownValue`. A local that holds such a field (`const known = facts.field`)
//              is a table as in 1 and 2.
//
// Read with tree-sitter's TypeScript grammar, in src/core, src/extractors and src/parsers (tests left out). It knows no types: a
// table whose type is not written beside it, one handed on as a parameter, and a key typed by a union are not seen.
// A key that can be no such name (a bracket, a route, an id of the engine) goes in scripts/name-tables-allow.json as
// { "<path from the cli root>:<rule>:<expression>": "reason" }, and so does a known misread, which its reason calls one. An
// entry nothing needs any more fails too.
//
//   node scripts/check-name-tables.mjs [folder] [allow-list]
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { allowList } from "./lib/allow-list.mjs";
import { CLI_ROOT, filesEndingWith, posixFrom } from "./lib/files.mjs";
import { typescriptParser } from "./lib/parsers.mjs";

const base = process.argv[2] ?? CLI_ROOT;
const allow = allowList(process.argv[3] ?? join(CLI_ROOT, "scripts", "name-tables-allow.json"));
const READ_FOLDERS = /^src\/(?:core|extractors|parsers)\//;
/** The helper itself. */
const HOME = "src/extractors/shared/own-value.ts";
const NAME_TABLE = /^:?\s*(?:(?:Readonly|Partial|Required)<\s*)*(?:Record<\s*string\s*,|\{\s*(?:readonly\s+)?\[\w+:\s*string\]\s*:)/;
const MAP_OF_TABLES = /^:?\s*(?:Readonly)?Map<[^<>,]+,\s*(?:Readonly<\s*)?Record<\s*string\s*,/;
const SCOPES = new Set(["statement_block", "program", "function_declaration", "arrow_function", "method_definition", "function_expression", "for_statement", "for_in_statement", "switch_body"]);

const parser = await typescriptParser();
const isWrapper = (node) => /^(?:non_null_expression|parenthesized_expression|as_expression|satisfies_expression)$/.test(node?.type ?? "");
const bare = (node) => {
  while (isWrapper(node)) node = node.namedChildren[0];
  return node;
};

/** Whether the key is written out, or has a written part that no inherited name has. */
function isWritten(key) {
  const node = bare(key);
  if (node?.type === "string" || node?.type === "number") return true;
  return node?.type === "template_string" && node.namedChildren.some((part) => part.type === "string_fragment" && /[^\w$]/.test(part.text));
}

/** What a declared name holds: a `full` table, an `empty` one that is filled later, a `map` of tables, or another value. */
function heldBy(declarator) {
  const type = declarator.childForFieldName("type")?.text;
  const value = bare(declarator.childForFieldName("value"));
  if (MAP_OF_TABLES.test(type ?? "") || (!type && value?.type === "new_expression" && MAP_OF_TABLES.test(value.text.replace(/^new\s+/, "")))) return "map";
  if (!type && /^Object\.fromEntries\(/.test(value?.text ?? "")) return "full";
  if (!NAME_TABLE.test(type ?? "")) return "other";
  if (value?.type === "object") return value.namedChildren.some((c) => c.type !== "comment") ? "full" : "empty";
  return value && /^Object\.(?:freeze|fromEntries)\(/.test(value.text) ? "full" : "other";
}

const scopeOf = (node) => {
  let up = node.parent;
  while (up && !SCOPES.has(up.type)) up = up.parent;
  return up;
};

/** Every declaration of the file by name: where it holds, and what it is. A parameter hides a table of its name. */
function declarations(root) {
  const found = new Map();
  const add = (name, scope, held, node) => (found.get(name) ?? found.set(name, []).get(name)).push({ from: scope.startIndex, to: scope.endIndex, held, node });
  for (const node of root.descendantsOfType(["variable_declarator", "required_parameter", "optional_parameter"])) {
    const name = node.childForFieldName("name") ?? node.childForFieldName("pattern");
    if (name?.type !== "identifier") continue;
    const scope = scopeOf(node);
    if (scope) add(name.text, scope, node.type === "variable_declarator" ? heldBy(node) : "other", node);
  }
  return found;
}

/** The one type that an annotation names, beside `undefined` and `null`: `Club` for `: Club | undefined`. */
function namedType(annotation) {
  const types = (annotation ?? "").replace(/^\s*:/, "").split("|").map((type) => type.trim()).filter((type) => type !== "" && type !== "undefined" && type !== "null");
  return types.length === 1 && /^\w+$/.test(types[0]) ? types[0] : undefined;
}

const files = filesEndingWith(join(base, "src"), ".ts").sort().map((file) => ({ rel: posixFrom(base, file), text: readFileSync(file, "utf8") })).filter((f) => !/\.(?:test|d)\.ts$/.test(f.rel) && !/testkit\.ts$/.test(f.rel));
const trees = new Map(files.map((f) => [f.rel, parser.parse(f.text)]));

/** The tables a file gives others, and the fields its types declare as tables. */
const exported = new Map();
const fields = new Set();
const mapFields = new Set();
const others = new Set(["env"]);
/** The tables of each interface, and the types of each field: they tell `shapes.values`, a table, from a `values` that is a list. */
const tablesOf = new Map();
const typesOf = new Map();
for (const { rel } of files) {
  const root = trees.get(rel).rootNode;
  const names = new Set();
  for (const node of root.namedChildren) {
    if (node.type !== "export_statement") continue;
    for (const d of node.descendantsOfType("variable_declarator")) if (d.parent?.parent?.id === node.id && heldBy(d) === "full") names.add(d.childForFieldName("name").text);
  }
  exported.set(rel, names);
  for (const p of root.descendantsOfType(["property_signature", "public_field_definition"])) {
    const type = p.childForFieldName("type")?.text ?? "";
    const name = p.childForFieldName("name").text;
    (NAME_TABLE.test(type) ? fields : others).add(name);
    const owner = p.parent.parent.childForFieldName("name")?.text;
    if (owner && NAME_TABLE.test(type)) (tablesOf.get(owner) ?? tablesOf.set(owner, new Set()).get(owner)).add(name);
    const named = namedType(type);
    if (named) (typesOf.get(name) ?? typesOf.set(name, new Set()).get(name)).add(named);
    if (MAP_OF_TABLES.test(type) || MAP_OF_TABLES.test(p.childForFieldName("value")?.text.replace(/^new\s+/, "") ?? "")) mapFields.add(p.childForFieldName("name").text);
  }
}
for (const name of others) fields.delete(name);

/** The names a file imports that are such tables where they come from. */
function importedTables(rel, root) {
  const names = new Set();
  for (const node of root.namedChildren) {
    if (node.type !== "import_statement") continue;
    const source = node.childForFieldName("source")?.text.slice(1, -1) ?? "";
    if (!source.startsWith(".")) continue;
    const given = exported.get(normalize(join(dirname(rel), source)).split("\\").join("/").replace(/\.js$/, ".ts"));
    if (!given?.size) continue;
    for (const s of node.descendantsOfType("import_specifier")) if (given.has(s.childForFieldName("name").text)) names.add((s.childForFieldName("alias") ?? s.childForFieldName("name")).text);
  }
  return names;
}

/** Whether the look-up is written to and not read: the left side of `=`, or what `delete` takes. */
function isWrite(node) {
  let at = node;
  while (isWrapper(at.parent)) at = at.parent;
  if (at.parent?.type === "assignment_expression") return at.parent.childForFieldName("left").id === at.id;
  return at.parent?.type === "unary_expression" && at.parent.childForFieldName("operator")?.text === "delete";
}

/** Whether the look-up is read and written in one: the left side of `+=`, `??=` and the like, or what `++` counts. */
function bothAt(node) {
  let at = node;
  while (isWrapper(at.parent)) at = at.parent;
  if (at.parent?.type === "augmented_assignment_expression") return at.parent.childForFieldName("left").id === at.id;
  return at.parent?.type === "update_expression";
}

function check(rel) {
  const root = trees.get(rel).rootNode;
  const declared = declarations(root);
  const imported = importedTables(rel, root);
  const found = [];
  /** What `name` is at `node`: the innermost declaration around it, or an import. */
  const heldAt = (name, node) => {
    const around = (declared.get(name) ?? []).filter((d) => d.from <= node.startIndex && node.endIndex <= d.to).sort((a, b) => b.from - a.from || b.node.startIndex - a.node.startIndex)[0];
    return around ?? (imported.has(name) ? { held: "full" } : undefined);
  };
  /** The types that what a field is read from may have: those of the field that it is itself, or of the declaration of its name. */
  const typesOfReceiver = (node) => {
    if (node?.type === "member_expression") return [...(typesOf.get(node.childForFieldName("property")?.text) ?? [])];
    const declaration = node?.type === "identifier" ? heldAt(node.text, node)?.node : undefined;
    const annotation = declaration?.childForFieldName("type");
    if (annotation) return [namedType(annotation.text)];
    const value = bare(declaration?.childForFieldName("value"));
    return value?.type === "member_expression" ? typesOfReceiver(value) : [];
  };
  /** Whether `club.nicknames` is a table: by its name alone, or by the type of what it is read from (`match.club.nicknames`). */
  const isTableField = (node) => {
    if (node?.type !== "member_expression") return false;
    const name = node.childForFieldName("property")?.text;
    return fields.has(name) || typesOfReceiver(bare(node.childForFieldName("object"))).some((type) => tablesOf.get(type)?.has(name));
  };
  /** Whether the value is a table that a map of tables gives: `basesOf.get(file)`. */
  const isFromMap = (value) => {
    const call = bare(value);
    const callee = call?.type === "call_expression" ? call.childForFieldName("function") : undefined;
    if (callee?.type !== "member_expression" || callee.childForFieldName("property")?.text !== "get") return false;
    const map = bare(callee.childForFieldName("object"));
    return map?.type === "identifier" ? heldAt(map.text, call)?.held === "map" : map?.type === "member_expression" && mapFields.has(map.childForFieldName("property")?.text);
  };
  /** Whether the value is a field that the types declare as a table, with or without another table in its absence. */
  const isField = (value) => {
    let node = bare(value);
    while (node?.type === "binary_expression" && /^(?:\?\?|\|\|)$/.test(node.childForFieldName("operator")?.text)) node = bare(node.childForFieldName("left"));
    return isTableField(node);
  };
  /** Whether a name holds a table that is not its own to fill. */
  const isFull = (at) => {
    if (at?.held !== "other" || at.node.type !== "variable_declarator") return at?.held === "full";
    const value = at.node.childForFieldName("value");
    return isFromMap(value) || isField(value);
  };
  /** Whether the key is written in the file: in place, or as the constant it names. */
  const written = (key) => {
    const node = bare(key);
    return isWritten(node) || (node?.type === "identifier" && isWritten(heldAt(node.text, node)?.node?.childForFieldName("value")));
  };
  const report = (node, rule) => found.push({ line: node.startPosition.row + 1, rule, call: node.text.replace(/\s+/g, " ").slice(0, 120) });
  const filled = new Map();
  for (const node of root.descendantsOfType(["subscript_expression", "binary_expression"])) {
    if (node.type === "binary_expression") {
      if (node.childForFieldName("operator")?.text !== "in") continue;
      const table = bare(node.childForFieldName("right"));
      const at = table?.type === "identifier" ? heldAt(table.text, node) : undefined;
      const isTable = isFull(at) || at?.held === "empty" || isFromMap(table) || isField(table);
      if (isTable && !written(node.childForFieldName("left"))) report(node, "in");
      continue;
    }
    const table = bare(node.childForFieldName("object"));
    if (written(node.childForFieldName("index"))) continue;
    const write = isWrite(node);
    if (table?.type === "member_expression") {
      if (!write && isTableField(table)) report(node, "field");
      continue;
    }
    if (isFromMap(table) && !write) report(node, "read");
    if (table?.type !== "identifier") continue;
    const at = heldAt(table.text, node);
    if (isFull(at) && !write) report(node, "read");
    if (at?.held === "empty") {
      const seen = filled.get(at.node.id) ?? filled.set(at.node.id, { node: at.node, read: false, written: false }).get(at.node.id);
      if (write) seen.written = true;
      else seen.read = true;
      // `counts[name] += 1` and `(groups[name] ??= []).push(…)` do both.
      if (bothAt(node)) seen.written = true;
    }
  }
  for (const table of filled.values()) if (table.read && table.written) report(table.node, "filled");
  return found;
}

const problems = [];
for (const { rel } of files) {
  if (!READ_FOLDERS.test(rel) || rel === HOME) continue;
  for (const f of check(rel)) if (!allow.allows(`${rel}:${f.rule}:${f.call}`)) problems.push({ rel, ...f });
}
const ADVICE = {
  read: "a plain object answers `constructor` with what it inherits: use ownValue (src/extractors/shared/own-value.ts)",
  in: "true for what a plain object inherits: use Object.hasOwn",
  filled: "filled and read by names of the source: start it as Object.create(null)",
  field: "a plain object answers `constructor` with what it inherits: use ownValue (src/extractors/shared/own-value.ts)",
};
// The list speaks of the whole of src/: beside another folder it is not asked for what it holds too much.
const unused = process.argv[2] && !process.argv[3] ? [] : allow.unused();
if (problems.length + unused.length > 0) {
  for (const p of problems) console.error(`${p.rel}:${p.line}  ${p.rule}  ${p.call}\n    ${ADVICE[p.rule]}\n    allow key: ${JSON.stringify(`${p.rel}:${p.rule}:${p.call}`)}`);
  for (const [key] of unused) console.error(`allow-list entry nothing needs any more, remove it: ${JSON.stringify(key)}`);
  console.error(`\nname tables: ${problems.length + unused.length} problem(s)`);
  process.exit(1);
}
console.log(`name tables: each is asked for its own entries (${files.length} files)`);
