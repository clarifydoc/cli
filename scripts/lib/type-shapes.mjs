/**
 * Reads what TypeScript types say about the JSON written from them: which objects are records (a fixed set of field
 * names) and which are dictionaries (keys that are data). The result is what `src/core/canonical-json.ts` compares by.
 *
 *   const { shapes, table, unread } = await readShapes([{ name: "summary", file: "src/core/car.ts", type: "Car" }]);
 *
 * The types are read with tree-sitter's TypeScript grammar (the installed TypeScript has no compiler API) and followed
 * through relative imports. A construct this reader does not know (a conditional type, `ReturnType<…>`) becomes
 * `unknown` and is listed in `unread`, and so is what the grammar cannot parse: an object under it is then reported by
 * the comparison, not guessed.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { posixFrom } from "./files.mjs";

export const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

let loading;
/** A parser of TypeScript sources, loaded once. */
export function typescriptParser() {
  return (loading ??= (async () => {
    const { Language, Parser } = await import("web-tree-sitter");
    await Parser.init();
    const parser = new Parser();
    parser.setLanguage(await Language.load(createRequire(import.meta.url).resolve("tree-sitter-typescript/tree-sitter-typescript.wasm")));
    return parser;
  })());
}

const VALUE = { kind: "value" };
const UNKNOWN = { kind: "unknown" };
const isUnknown = (s) => s.kind === "unknown";
/** The named children that are no comment. */
const kids = (node) => node?.namedChildren.filter((n) => n.type !== "comment") ?? [];
const stringOf = (node) => node.text.slice(1, -1);

/** The declarations of one source file: its types by name, and where its imported names come from. */
function declarationsOf(tree) {
  const types = new Map();
  const imports = new Map();
  const reexports = [];
  const add = (node) => {
    const name = node.childForFieldName("name")?.text;
    if (!name) return;
    const list = types.get(name);
    // Two declarations of one interface are one type.
    if (list) list.push(node);
    else types.set(name, [node]);
  };
  for (const top of kids(tree.rootNode)) {
    const node = top.type === "export_statement" ? top.childForFieldName("declaration") : top;
    if (node?.type === "interface_declaration" || node?.type === "type_alias_declaration" || node?.type === "enum_declaration") add(node);
    else if (top.type === "import_statement" || top.type === "export_statement") {
      const from = top.childForFieldName("source");
      if (!from) continue;
      const source = stringOf(from);
      let named = false;
      const stack = [...kids(top)];
      while (stack.length) {
        const n = stack.pop();
        if (n.type === "import_specifier" || n.type === "export_specifier") {
          named = true;
          const name = n.childForFieldName("name").text;
          imports.set(n.childForFieldName("alias")?.text ?? name, { source, name });
        } else if (n.type === "namespace_import") {
          named = true;
          imports.set(kids(n)[0].text, { source, name: "*" });
        } else stack.push(...kids(n));
      }
      if (top.type === "export_statement" && !named) reexports.push(source);
    }
  }
  return { types, imports, reexports };
}

/**
 * @param roots - `{ name, file, type }`: the types to read, `file` relative to `root`
 * @param options.root - the folder the files are named from (default: the root of this package)
 * @returns `shapes` by root name, the `table` of named types they refer to, and `unread`: what became `unknown`
 */
export async function readShapes(roots, { root = CLI_ROOT } = {}) {
  const parser = await typescriptParser();
  const files = new Map();
  const table = Object.create(null);
  const unread = new Map();

  const load = (path) => {
    let file = files.get(path);
    if (!file) {
      const tree = parser.parse(readFileSync(path, "utf8"));
      files.set(path, (file = { path, name: posixFrom(root, path), tree, ...declarationsOf(tree) }));
    }
    return file;
  };
  const give = (file, node, why) => {
    const at = `${file.name}:${node.startPosition.row + 1}`;
    if (!unread.has(at)) unread.set(at, why);
    return UNKNOWN;
  };
  const target = (file, source) => {
    if (!source.startsWith(".")) return null;
    const base = resolve(dirname(file.path), source.replace(/\.js$/, ""));
    return [`${base}.ts`, join(base, "index.ts")].find((p) => existsSync(p)) ?? null;
  };

  /** Where a type name is declared: `{ file, nodes }`, or null for a name from outside. */
  const find = (file, name, seen = new Set()) => {
    const key = `${file.path}\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const nodes = file.types.get(name);
    if (nodes) return { file, name, nodes };
    const imported = file.imports.get(name);
    if (imported) {
      const path = target(file, imported.source);
      return path && imported.name !== "*" ? find(load(path), imported.name, seen) : null;
    }
    for (const source of file.reexports) {
      const path = target(file, source);
      const found = path && find(load(path), name, seen);
      if (found) return found;
    }
    return null;
  };

  /** The shape with every name at its top resolved: what `Omit` and an indexed access look into. */
  const open = (shape) => {
    let s = shape;
    for (let i = 0; s.kind === "named" && i < 20; i++) s = table[s.name] ?? UNKNOWN;
    if (s.kind !== "all") return s;
    const fields = Object.create(null);
    for (const member of s.members) {
      const part = open(member);
      if (part.kind !== "record") return UNKNOWN;
      for (const [name, field] of Object.entries(part.fields)) fields[name] = fields[name] ? { kind: "union", members: [fields[name], field] } : field;
    }
    return { kind: "record", fields };
  };
  /** The alternatives of a shape that are objects or arrays: `null` and `undefined` left out. */
  const parts = (shape) => {
    const s = open(shape);
    return s.kind === "union" ? s.members.flatMap(parts) : s.kind === "value" ? [] : [s];
  };
  const oneOf = (shapes) => (shapes.length === 0 ? VALUE : shapes.length === 1 ? shapes[0] : { kind: "union", members: shapes });

  /** The names a key type lists (`"a" | "b"`), or null when it is no list of names. */
  const names = (file, node) => {
    if (node.type === "parenthesized_type") return names(file, kids(node)[0]);
    if (node.type === "literal_type") return kids(node)[0]?.type === "string" ? [stringOf(kids(node)[0])] : null;
    if (node.type === "union_type") {
      const lists = kids(node).map((n) => names(file, n));
      return lists.every(Boolean) ? lists.flat() : null;
    }
    if (node.type === "type_identifier") {
      const found = find(file, node.text);
      const value = found?.nodes[0].type === "type_alias_declaration" ? found.nodes[0].childForFieldName("value") : null;
      return value ? names(found.file, value) : null;
    }
    return null;
  };

  const reference = (file, node, name, args, bound) => {
    const arg = (i) => read(file, args[i], bound);
    switch (name) {
      case "Array":
      case "ReadonlyArray":
      case "Set":
      case "ReadonlySet":
        return { kind: "array", items: arg(0) };
      case "Record":
      case "Map":
      case "ReadonlyMap":
        return { kind: "dictionary", values: arg(1) };
      case "Partial":
      case "Required":
      case "Readonly":
      case "NonNullable":
      case "Awaited":
      case "Promise":
        return arg(0);
      case "Omit":
      case "Pick": {
        const from = open(arg(0));
        const list = names(file, args[1]);
        if (from.kind !== "record" || !list) return give(file, node, `${name} of something this reader cannot take apart`);
        const keep = (field) => list.includes(field) === (name === "Pick");
        return { kind: "record", fields: Object.fromEntries(Object.entries(from.fields).filter(([field]) => keep(field))) };
      }
      case "Extract":
      case "Exclude":
        // One of the alternatives: described by all of them.
        return arg(0);
      case "Date":
      case "RegExp":
        return VALUE;
    }
    const found = find(file, name);
    if (!found) return give(file, node, `type ${name} is not declared in the sources`);
    const params = kids(found.nodes[0].childForFieldName("type_parameters")).filter((n) => n.type === "type_parameter");
    const inner = new Map();
    params.forEach((p, i) => {
      const fallback = kids(p.childForFieldName("value"))[0];
      inner.set(p.childForFieldName("name").text, args[i] ? read(file, args[i], bound) : fallback ? read(found.file, fallback, new Map()) : UNKNOWN);
    });
    const id = `${found.file.name}#${name}${params.length ? `<${JSON.stringify([...inner.values()])}>` : ""}`;
    if (!(id in table)) {
      table[id] = UNKNOWN; // a type that holds itself refers to the entry being made
      table[id] = declared(found.file, found.nodes, inner);
    }
    return { kind: "named", name: id };
  };

  const declared = (file, nodes, bound) => {
    const node = nodes[0];
    if (node.type === "enum_declaration") return VALUE;
    if (node.type === "type_alias_declaration") return read(file, node.childForFieldName("value"), bound);
    const members = [];
    for (const part of nodes) {
      members.push(body(file, part.childForFieldName("body"), bound));
      const broken = kids(part).find((n) => n.type === "ERROR");
      if (broken) give(file, broken, "a type that could not be parsed");
      for (const clause of kids(part)) if (clause.type === "extends_type_clause") for (const base of kids(clause)) members.push(read(file, base, bound));
    }
    return members.length === 1 ? members[0] : { kind: "all", members };
  };

  /** `{ a: X; [key: string]: Y }`. */
  const body = (file, node, bound) => {
    const fields = Object.create(null);
    let values;
    for (const member of kids(node)) {
      const annotation = member.childForFieldName("type");
      if (member.type === "property_signature") {
        const key = member.childForFieldName("name");
        const name = key.type === "string" ? stringOf(key) : key.text;
        fields[name] = annotation ? read(file, kids(annotation)[0], bound) : give(file, member, "a field with no type");
      } else if (member.type === "index_signature") {
        values = annotation ? read(file, kids(annotation)[0], bound) : UNKNOWN;
      } else if (member.type === "ERROR") {
        // The grammar cannot read a field called by a modifier (`abstract?: true`).
        const plain = /^(\w+)\??:\s*(?:true|false|string|number|boolean);?$/.exec(member.text);
        if (plain) fields[plain[1]] = VALUE;
        else give(file, member, "a member that could not be parsed");
      }
      // Methods are not written.
    }
    if (!values) return { kind: "record", fields };
    return Object.keys(fields).length === 0 ? { kind: "dictionary", values } : give(file, node, "fields beside an index signature");
  };

  const read = (file, node, bound) => {
    switch (node.type) {
      case "predefined_type":
        return node.text === "any" || node.text === "unknown" || node.text === "object" ? UNKNOWN : VALUE;
      case "literal_type":
      case "template_literal_type":
      case "index_type_query":
      case "function_type":
      case "asserts":
      case "type_predicate":
        return VALUE;
      case "parenthesized_type":
      case "readonly_type":
      case "rest_type":
        return read(file, kids(node)[0], bound);
      case "array_type":
        return { kind: "array", items: read(file, kids(node)[0], bound) };
      case "tuple_type": {
        const items = kids(node).map((n) => {
          const annotation = n.childForFieldName("type");
          if (annotation) return read(file, kids(annotation)[0], bound);
          if (n.type !== "rest_type") return read(file, n, bound);
          const rest = open(read(file, n, bound));
          return rest.kind === "array" ? rest.items : UNKNOWN;
        });
        return { kind: "array", items: oneOf(items) };
      }
      case "union_type":
        return oneOf(kids(node).map((n) => read(file, n, bound)));
      case "intersection_type":
        return { kind: "all", members: kids(node).map((n) => read(file, n, bound)) };
      case "object_type":
        return body(file, node, bound);
      case "type_identifier":
        return bound.get(node.text) ?? reference(file, node, node.text, [], bound);
      case "generic_type":
        return reference(file, node, node.childForFieldName("name").text, kids(node.childForFieldName("type_arguments")), bound);
      case "lookup_type": {
        const [of, by] = kids(node);
        const list = names(file, by);
        const from = parts(read(file, of, bound));
        const found = from.flatMap((s) => {
          if (s.kind === "array") return [s.items];
          if (s.kind === "dictionary") return [s.values];
          return s.kind === "record" && list ? list.filter((n) => n in s.fields).map((n) => s.fields[n]) : [];
        });
        if (found.length > 0) return oneOf(found);
        // A type that refers to a field of itself is still being read: the field is read where it is declared.
        const home = of.type === "type_identifier" && list ? find(file, of.text) : null;
        const fields = home?.nodes.flatMap((n) => kids(n.childForFieldName("body"))).filter((n) => n.type === "property_signature" && list.includes(n.childForFieldName("name").text)) ?? [];
        return fields.length > 0 ? oneOf(fields.map((n) => read(home.file, kids(n.childForFieldName("type"))[0], new Map()))) : give(file, node, "an indexed access this reader cannot follow");
      }
      case "member_expression": {
        // `import("./car.js").Car`
        const call = node.childForFieldName("object");
        const source = call?.type === "call_expression" ? kids(call.childForFieldName("arguments"))[0] : null;
        const path = source?.type === "string" ? target(file, stringOf(source)) : null;
        const name = node.childForFieldName("property").text;
        return path ? reference(load(path), node, name, [], new Map()) : give(file, node, "a type of a module outside the sources");
      }
      default:
        return give(file, node, `a ${node.type.replaceAll("_", " ")}`);
    }
  };

  const shapes = {};
  for (const { name, file, type } of roots) {
    const source = load(resolve(root, file));
    shapes[name] = reference(source, source.tree.rootNode, type, [], new Map());
    if (isUnknown(open(shapes[name]))) throw new Error(`${file}: ${type} could not be read as a type`);
  }
  for (const { tree } of files.values()) tree.delete();
  return { shapes, table, unread };
}

/** The type each file of an output folder is written from. Anything else in it is a source file's analysis. */
const OUTPUT_TYPES = {
  "project-summary.json": { file: "src/core/element-registry.ts", type: "NormalizedProjectAnalysis" },
  "report-data.json": { file: "src/core/report-payload.ts", type: "ReportPayload" },
  "summary-head.json": { file: "src/core/output-writer.ts", type: "SummaryHead" },
  "manifest.json": { file: "src/core/manifest.ts", type: "Manifest" },
  "impact-latest.json": { file: "src/core/impact-diff.ts", type: "ImpactDiffResult" },
  "lsp-enhancement.json": { file: "src/core/output-writer.ts", type: "LspEnhancement" },
  "lsp-ground-truth.json": { file: "src/core/output-writer.ts", type: "LspGroundTruth" },
  ".loop-shapes.json": { file: "src/core/loop-shape-cache.ts", type: "CacheFile" },
  ".deploy-rejects.json": { file: "src/core/deploy-rejects.ts", type: "CacheFile" },
};
const PER_FILE = { file: "src/core/element-registry.ts", type: "NormalizedFileAnalysis" };

/**
 * The shapes of everything an analysis writes. `of` gives the shape of one output file by its path in the output
 * folder; the options are those of {@link readShapes}.
 */
export async function outputShapes(options) {
  const roots = Object.entries(OUTPUT_TYPES).map(([name, { file, type }]) => ({ name, file, type }));
  const { shapes, table, unread } = await readShapes([...roots, { name: "file", ...PER_FILE }], options);
  return { table, unread, of: (path) => (Object.hasOwn(OUTPUT_TYPES, path) ? shapes[path] : shapes.file) };
}
