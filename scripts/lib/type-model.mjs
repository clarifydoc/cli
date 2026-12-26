/**
 * Reads TypeScript types into plain data, with nothing left out: literals, `null`, optional marks, tuple positions and
 * the alternatives of a union stay apart.
 *
 *   const { types, table, unread } = await readTypes([{ name: "summary", file: "src/core/car.ts", type: "Car" }]);
 *
 * A type is one of
 *
 *   { kind: "string" | "number" | "boolean" | "null" | "undefined" | "unknown" | "function" | "regexp" }
 *   { kind: "literal", value }                     "text", 3, true
 *   { kind: "template", text }                     `dispatch:${string}`, as written between the backticks
 *   { kind: "array", items, set, sorted }          `set`: a Set, which JSON cannot carry; `sorted`: a Set in a `Plain`
 *   { kind: "tuple", name, items: [{ type, optional, rest, label }] }
 *   { kind: "dictionary", keys, values, map }      Record, an index signature; `map`: a Map, which JSON cannot carry
 *   { kind: "record", name, at, fields: { [name]: { type, optional, of } } }
 *   { kind: "union", name, members }
 *   { kind: "named", name }                        an entry of `table`
 *   { kind: "unread", why }                        a construct this reader does not know
 *
 * A record, a tuple and a union are called after their declaration; one with no name of its own after its owner and field
 * (`Car.doors`). `at` is the place a record is written at, `of` the record and field a field is declared as, which an
 * `Omit` or a `Partial` keeps.
 * `Omit`, `Pick`, `Partial`, `Required`, `NonNullable`, `A & B` and indexed access are worked out: what they give is a
 * record like any other; a `Pick` reads no more of an interface than the fields it takes. Keys may be the items of a
 * constant list (`(typeof BENCH)[number]`). `Plain` of `src/types/plugin-facts.ts`, the one conditional type there is,
 * has a rule of its own (`plain`). What needs itself to be read (`bench: Car["bench"]`) is `unread`. Every `unread` type
 * is listed in `unread` with its place, and so is every syntax error of a declaration, so a caller that needs all of them
 * can fail.
 *
 * The types are read with tree-sitter's TypeScript grammar (the installed TypeScript has no compiler API) and followed
 * through relative imports.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CLI_ROOT, posixFrom } from "./files.mjs";
import { typescriptParser } from "./parsers.mjs";

/** The named children that are no comment. */
const kids = (node) => node?.namedChildren.filter((n) => n.type !== "comment") ?? [];
/** The source of each tree: a tree is made of a text without its inline imports (`withoutInlineImports`). */
const SOURCES = new WeakMap();
/** What stands between the quotes of a text. */
const stringOf = (node) => SOURCES.get(node.tree).slice(node.startIndex + 1, node.endIndex - 1);
const isNothing = (type) => type.kind === "null" || type.kind === "undefined";

/** The name and the `?` of a field called by a modifier (`abstract?: true`), which the grammar takes for an error. */
const flagOf = (member) => (member.isError ? /^(\w+)(\??):\s*true;?$/.exec(member.text) : null);

const isBody = (node) => node.type === "interface_body" || node.type === "object_type";
/** Whether a member of an object is read: of a list of fields these, and the index signature for one that is not declared. */
const isWanted = (member, only) => {
  if (!only || member.isError) return true;
  if (member.type !== "index_signature") return only.includes(fieldName(member));
  const declared = kids(member.parent).map(fieldName);
  return only.some((field) => !declared.includes(field));
};
/** The field a member declares; undefined for an index signature, whose `name` is that of its key. */
const fieldName = (member) => {
  const key = member.type === "index_signature" ? null : member.childForFieldName("name");
  return key?.type === "string" ? stringOf(key) : key?.text;
};

/** What the grammar could not read in a declaration, or missed there, but for the fields that are read all the same or not at all. */
function syntaxErrors(node, only) {
  if (node.isMissing || node.isError) return [node];
  if (!node.hasError) return [];
  if (isBody(node)) return node.children.filter((child) => !flagOf(child) && isWanted(child, only)).flatMap((child) => syntaxErrors(child));
  return node.children.flatMap((child) => syntaxErrors(child, only));
}

/** What `Plain` makes of a regular expression. */
const PATTERN = { kind: "record", name: "Pattern", at: "RegExp", fields: Object.fromEntries(["source", "flags"].map((field) => [field, { type: { kind: "string" }, optional: false, of: `Pattern.${field}` }])) };

/** The value behind `as const` and `satisfies`. */
const bare = (node) => (node?.type === "as_expression" || node?.type === "satisfies_expression" ? bare(kids(node)[0]) : node);

/** One type for several alternatives, a union in a union taken apart. */
function unionOf(types, name) {
  const members = types.flatMap((t) => (t.kind === "union" ? t.members : [t]));
  return members.length === 1 ? members[0] : { kind: "union", name, members };
}

/**
 * The text of a source file with a name of the same width for every `import("./car.js").Car`, and where each comes from:
 * behind one of those, the grammar loses its way at a `[`.
 */
function withoutInlineImports(text) {
  const imports = new Map();
  const plain = text.replace(/\bimport\((["'])([^"']+)\1\)\.(\w+)/g, (written, _, source, name) => {
    const alias = `$import${imports.size}`;
    imports.set(alias, { source, name });
    return alias.padEnd(written.length);
  });
  return { plain, imports };
}

/** The declarations of one source file: its types and its constants by name, and where its imported names come from. */
function declarationsOf(tree, imports) {
  const types = new Map();
  const constants = new Map();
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
    else if (node?.type === "lexical_declaration") for (const constant of kids(node)) constants.set(constant.childForFieldName("name")?.text, constant.childForFieldName("value"));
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
  return { types, constants, reexports };
}

/**
 * @param roots - `{ name, file, type }`: the types to read, `file` relative to `root`
 * @param options.root - the folder the files are named from (default: the root of this package)
 * @returns `types` by root name, the `table` of named types they refer to (`src/core/car.ts#Car`), and `unread`: the
 *   place of every construct that could not be read, with why
 */
export async function readTypes(roots, { root = CLI_ROOT } = {}) {
  const parser = await typescriptParser();
  const files = new Map();
  const table = Object.create(null);
  const unread = new Map();

  const load = (path) => {
    let file = files.get(path);
    if (!file) {
      const text = readFileSync(path, "utf8");
      const { plain, imports } = withoutInlineImports(text);
      const tree = parser.parse(plain);
      SOURCES.set(tree, text);
      files.set(path, (file = { path, name: posixFrom(root, path), tree, imports, ...declarationsOf(tree, imports) }));
    }
    return file;
  };
  const placeOf = (file, node) => `${file.name}:${node.startPosition.row + 1}:${node.startPosition.column + 1}`;
  const give = (file, node, why) => {
    const at = `${file.name}:${node.startPosition.row + 1}`;
    if (!unread.has(at)) unread.set(at, why);
    return { kind: "unread", why };
  };
  const target = (file, source) => {
    if (!source.startsWith(".")) return null;
    const base = resolve(dirname(file.path), source.replace(/\.js$/, ""));
    return [`${base}.ts`, join(base, "index.ts")].find((p) => existsSync(p)) ?? null;
  };

  /** Where a name is declared: `{ file, name, nodes }`, a type's declarations or a constant's value, or null for one from outside. */
  const find = (file, name, among = "types", seen = new Set()) => {
    const key = `${file.path}\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const nodes = file[among].get(name);
    if (nodes) return { file, name, nodes };
    const imported = file.imports.get(name);
    if (imported) {
      const path = target(file, imported.source);
      return path && imported.name !== "*" ? find(load(path), imported.name, among, seen) : null;
    }
    for (const source of file.reexports) {
      const path = target(file, source);
      const found = path && find(load(path), name, among, seen);
      if (found) return found;
    }
    return null;
  };

  /** The type behind a name; null for one that is still being read. */
  const open = (type) => {
    let t = type;
    for (let i = 0; t?.kind === "named" && i < 20; i++) t = table[t.name];
    return t ?? null;
  };

  /** The value `typeof BENCH` or `typeof SQUAD.bench` speaks of. */
  const constantOf = (file, node) => {
    if (node.type === "identifier") return bare(find(file, node.text, "constants")?.nodes);
    const of = node.type === "member_expression" ? constantOf(file, node.childForFieldName("object")) : null;
    const field = node.childForFieldName("property")?.text;
    const pair = of?.type === "object" ? kids(of).find((n) => n.type === "pair" && n.childForFieldName("key").text === field) : null;
    return bare(pair?.childForFieldName("value"));
  };

  /** The names a key type lists (`"a" | "b"`, `(typeof BENCH)[number]`), or null when it is no list of names. */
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
    if (node.type === "lookup_type") {
      const [of, by] = kids(node);
      const query = of.type === "parenthesized_type" ? kids(of)[0] : of;
      const list = query.type === "type_query" && by.text === "number" ? constantOf(file, kids(query)[0]) : null;
      return list?.type === "array" && kids(list).every((n) => n.type === "string") ? kids(list).map(stringOf) : null;
    }
    return null;
  };

  /**
   * What `Plain` makes of a type (`src/types/plugin-facts.ts`): a regular expression becomes its source and flags, a Map
   * an object, a Set a sorted list, and so in everything a type holds. A named type stays one, `plain:` before its name.
   * `file` and `node`: where the `Plain` stands.
   */
  const plain = (file, node, type) => {
    const within = (inner) => plain(file, node, inner);
    const field = ([name, declared]) => [name, { ...declared, type: within(declared.type) }];
    switch (type.kind) {
      case "regexp":
        return PATTERN;
      case "array":
        return type.set ? { kind: "array", items: type.items, sorted: true } : { ...type, items: within(type.items) };
      case "tuple":
        return { ...type, items: type.items.map((item) => ({ ...item, type: within(item.type) })) };
      case "dictionary":
        return { ...type, values: within(type.values), map: false };
      case "record":
        return { ...type, fields: Object.fromEntries(Object.entries(type.fields).map(field)) };
      case "union":
        return { ...type, members: type.members.map(within) };
      case "named": {
        const name = `plain:${type.name}`;
        if (!(name in table)) {
          table[name] = null;
          table[name] = table[type.name] ? within(table[type.name]) : give(file, node, "`Plain` of a type that holds it");
        }
        return { kind: "named", name };
      }
      default:
        return type;
    }
  };

  /** The interfaces of which some fields are being read, with these fields. */
  const asked = new Set();
  /** A type of which no field but those in `list` is asked: only these are read when it is an interface. */
  const some = (file, node, list, bound, hint) => {
    const found = node.type === "type_identifier" && !bound.has(node.text) ? find(file, node.text) : null;
    const wide = found?.nodes[0].type === "interface_declaration" && !found.nodes[0].childForFieldName("type_parameters");
    if (!wide) return read(file, node, bound, hint);
    const key = `${found.file.name}#${found.name}: ${list}`;
    if (asked.has(key)) return give(file, node, `${list.join(", ")} of ${found.name}, asked for by itself`);
    asked.add(key);
    const type = declared(found.file, found.nodes, new Map(), found.name, list);
    asked.delete(key);
    return type;
  };

  /** `A & B`, or the parts of an interface: one record with the fields of all; a later part's field replaces an earlier one's. */
  const together = (file, node, parts, name) => {
    const opened = parts.map(open);
    const choice = opened.findIndex((t) => t?.kind === "union");
    if (choice >= 0) return unionOf(opened[choice].members.map((member) => together(file, node, parts.with(choice, member), name)), name);
    const fields = Object.create(null);
    for (const part of opened) {
      if (part?.kind !== "record") return give(file, node, "an intersection of something else than objects");
      Object.assign(fields, part.fields);
    }
    return { kind: "record", name, at: placeOf(file, node), fields };
  };

  const reference = (file, node, name, args, bound, hint) => {
    const arg = (i) => read(file, args[i], bound, hint);
    switch (name) {
      case "Array":
      case "ReadonlyArray":
        return { kind: "array", items: arg(0) };
      case "Set":
      case "ReadonlySet":
        return { kind: "array", items: arg(0), set: true };
      case "Record":
      case "Map":
      case "ReadonlyMap":
        return { kind: "dictionary", keys: arg(0), values: arg(1), map: name !== "Record" };
      case "Readonly":
        return arg(0);
      case "Partial":
      case "Required": {
        const of = open(arg(0));
        if (of?.kind === "dictionary") return of;
        if (of?.kind !== "record") return give(file, node, `${name} of something else than an object`);
        const optional = name === "Partial";
        const fields = Object.fromEntries(Object.entries(of.fields).map(([field, declared]) => [field, { ...declared, optional }]));
        return { kind: "record", name: hint, at: placeOf(file, node), fields };
      }
      case "NonNullable": {
        const type = arg(0);
        const of = open(type);
        return of?.kind === "union" ? unionOf(of.members.filter((m) => !isNothing(m)), of.name) : type;
      }
      case "Omit":
      case "Pick": {
        const list = names(file, args[1]);
        const of = open(name === "Pick" && list ? some(file, args[0], list, bound, hint) : arg(0));
        if (of?.kind !== "record" || !list) return give(file, node, `${name} of something this reader cannot take apart`);
        const none = list.find((field) => !(field in of.fields));
        if (none !== undefined) return give(file, node, `${name} of a field the type does not have: ${none}`);
        const fields = Object.fromEntries(Object.entries(of.fields).filter(([field]) => list.includes(field) === (name === "Pick")));
        return { kind: "record", name: hint, at: placeOf(file, node), fields };
      }
      case "Extract":
      case "Exclude": {
        const [of, by] = [arg(0), arg(1)].map((t) => alternatives(t, table));
        if (![...of, ...by].every((t) => t?.kind === "literal")) return give(file, node, `${name} of something else than literals`);
        return unionOf(of.filter((t) => by.some((b) => b.value === t.value) === (name === "Extract")), hint);
      }
      case "Date":
        return { kind: "string" };
      case "RegExp":
        return { kind: "regexp" };
    }
    const found = find(file, name);
    if (!found) return give(file, node, `type ${file.imports.get(name)?.name ?? name} is not declared in the sources`);
    if (found.name === "Plain" && found.nodes[0].childForFieldName("value")?.type === "conditional_type") return plain(file, node, arg(0));
    const params = kids(found.nodes[0].childForFieldName("type_parameters")).filter((n) => n.type === "type_parameter");
    const inner = new Map();
    params.forEach((p, i) => {
      const fallback = kids(p.childForFieldName("value"))[0];
      const type = args[i] ? arg(i) : fallback ? read(found.file, fallback, new Map(), found.name) : { kind: "unknown" };
      inner.set(p.childForFieldName("name").text, type);
    });
    const id = `${found.file.name}#${found.name}${params.length ? `<${JSON.stringify([...inner.values()])}>` : ""}`;
    if (!(id in table)) {
      table[id] = null; // a type that holds itself refers to the entry being made
      table[id] = declared(found.file, found.nodes, inner, found.name);
    }
    return { kind: "named", name: id };
  };

  const declared = (file, nodes, bound, name, only) => {
    const type = declaredAs(file, nodes, bound, name, only);
    for (const broken of nodes.flatMap((node) => syntaxErrors(node, only))) give(file, broken, "a syntax error");
    return type;
  };

  const declaredAs = (file, nodes, bound, name, only) => {
    const node = nodes[0];
    if (node.type === "enum_declaration") return give(file, node, "an enum");
    if (node.type === "type_alias_declaration") return read(file, node.childForFieldName("value"), bound, name);
    const parts = [];
    for (const part of nodes) {
      for (const clause of kids(part)) if (clause.type === "extends_type_clause") for (const base of kids(clause)) parts.push(only ? some(file, base, only, bound, name) : read(file, base, bound, name));
      parts.push(body(file, part.childForFieldName("body"), bound, name, only));
    }
    return parts.length === 1 ? parts[0] : together(file, node, parts, name);
  };

  /** `{ a: X; b?: Y }` or `{ [key: string]: Z }`; `only`: the fields that are read. */
  const body = (file, node, bound, name, only) => {
    const fields = Object.create(null);
    let values;
    for (const member of kids(node)) {
      if (!isWanted(member, only)) continue;
      const annotation = member.childForFieldName("type");
      if (member.type === "property_signature") {
        const field = fieldName(member);
        const optional = member.children.some((c) => c.type === "?");
        fields[field] = { type: annotation ? read(file, kids(annotation)[0], bound, `${name}.${field}`) : give(file, member, "a field with no type"), optional, of: `${name}.${field}` };
      } else if (member.type === "index_signature") {
        values = annotation ? read(file, kids(annotation)[0], bound, name) : give(file, member, "a field with no type");
      } else if (member.type === "method_signature") {
        const field = fieldName(member);
        fields[field] = { type: { kind: "function" }, optional: member.children.some((c) => c.type === "?"), of: `${name}.${field}` };
      } else {
        const flag = flagOf(member);
        if (flag) fields[flag[1]] = { type: { kind: "literal", value: true }, optional: flag[2] === "?", of: `${name}.${flag[1]}` };
        else give(file, member, "a member that could not be parsed");
      }
    }
    if (!values) return { kind: "record", name, at: placeOf(file, node), fields };
    if (Object.keys(fields).length > 0) return give(file, node, "fields beside an index signature");
    return { kind: "dictionary", keys: { kind: "string" }, values, map: false };
  };

  const literal = (file, node) => {
    const value = kids(node)[0];
    if (!value) return { kind: node.text };
    switch (value.type) {
      case "string":
        return { kind: "literal", value: stringOf(value) };
      case "true":
      case "false":
        return { kind: "literal", value: value.type === "true" };
      case "number":
      case "unary_expression":
        return { kind: "literal", value: Number(value.text) };
      case "null":
      case "undefined":
        return { kind: value.type };
      default:
        return give(file, node, `a ${value.type.replaceAll("_", " ")}`);
    }
  };

  const tupleItem = (file, node, bound, hint) => {
    if (node.type === "rest_type") {
      const rest = open(read(file, kids(node)[0], bound, hint));
      return { type: rest?.kind === "array" ? rest.items : give(file, node, "the rest of a tuple"), optional: false, rest: true };
    }
    const annotation = node.childForFieldName("type");
    // `...through: FileRef[]`: the grammar puts the dots in the name.
    if (annotation && node.childForFieldName("name")?.type === "rest_pattern") {
      const rest = open(read(file, kids(annotation)[0], bound, hint));
      const label = kids(node.childForFieldName("name"))[0]?.text;
      return { type: rest?.kind === "array" ? rest.items : give(file, node, "the rest of a tuple"), optional: false, rest: true, label };
    }
    const label = node.childForFieldName("name")?.text;
    if (annotation) return { type: read(file, kids(annotation)[0], bound, label ? `${hint}.${label}` : hint), optional: node.type === "optional_parameter", rest: false, label };
    if (node.type === "optional_type") return { type: read(file, kids(node)[0], bound, hint), optional: true, rest: false };
    return { type: read(file, node, bound, hint), optional: false, rest: false };
  };

  const read = (file, node, bound, hint) => {
    switch (node.type) {
      case "predefined_type":
        return { kind: node.text === "any" || node.text === "object" ? "unknown" : node.text };
      case "literal_type":
        return literal(file, node);
      case "template_literal_type":
        return { kind: "template", text: stringOf(node) };
      case "function_type":
        return { kind: "function" };
      case "parenthesized_type":
      case "readonly_type":
        return read(file, kids(node)[0], bound, hint);
      case "array_type":
        return { kind: "array", items: read(file, kids(node)[0], bound, hint) };
      case "tuple_type":
        return { kind: "tuple", name: hint, items: kids(node).map((n) => tupleItem(file, n, bound, hint)) };
      case "union_type":
        return unionOf(kids(node).map((n) => read(file, n, bound, hint)), hint);
      case "intersection_type":
        return together(file, node, kids(node).map((n) => read(file, n, bound, hint)), hint);
      case "object_type":
        return body(file, node, bound, hint);
      case "type_identifier":
        return bound.get(node.text) ?? reference(file, node, node.text, [], bound, hint);
      case "generic_type":
        return reference(file, node, node.childForFieldName("name").text, kids(node.childForFieldName("type_arguments")), bound, hint);
      case "lookup_type": {
        const [of, by] = kids(node);
        const listed = names(file, node);
        if (listed) return unionOf(listed.map((value) => ({ kind: "literal", value })), hint);
        const list = names(file, by);
        const from = open(list ? some(file, of, list, bound, hint) : read(file, of, bound, hint));
        const found = (from?.kind === "union" ? from.members.map(open) : [from]).flatMap((t) => {
          if (t?.kind === "array") return [t.items];
          if (t?.kind === "tuple") return t.items.map((item) => item.type);
          if (t?.kind === "dictionary") return [t.values];
          if (t?.kind !== "record" || !list) return [];
          return list.filter((n) => n in t.fields).flatMap((n) => (t.fields[n].optional ? [t.fields[n].type, { kind: "undefined" }] : [t.fields[n].type]));
        });
        return found.length > 0 ? unionOf(found, hint) : give(file, node, "an indexed access this reader cannot follow");
      }
      default:
        return give(file, node, `a ${node.type.replaceAll("_", " ")}`);
    }
  };

  const types = {};
  for (const { name, file, type } of roots) {
    const source = load(resolve(root, file));
    types[name] = reference(source, source.tree.rootNode, type, [], new Map(), type);
    if (open(types[name])?.kind === "unread") throw new Error(`${file}: ${type} could not be read as a type`);
  }
  for (const { tree } of files.values()) tree.delete();
  return { types, table, unread };
}

/** The alternatives of a type, names and unions taken apart. */
export function alternatives(type, table) {
  let t = type;
  while (t?.kind === "named") t = table[t.name];
  return t?.kind === "union" ? t.members.flatMap((member) => alternatives(member, table)) : [t];
}

/** The pattern a template type stands for: every `${string}` is any text. */
const templatePattern = (text) => new RegExp(`^${text.split(/\$\{[^}]*\}/).map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("[^]*")}$`);

/**
 * Where a parsed JSON value is not what its type says, each field once: `Map { "links[].line" => "text, where the type
 * says number" }`. A field the type does not state is one, and so is a required field that is not there.
 */
export function misfits(value, type, table) {
  const found = new Map();
  walk(value, type, "", found);
  return found;

  function walk(value, type, field, out) {
    const note = (why) => void (out.has(field) || out.set(field, why));
    const all = alternatives(type, table);
    if (all.some((t) => t.kind === "unknown")) return;
    if (value === null || typeof value !== "object") {
      const kind = value === null ? "null" : typeof value;
      const fits = all.some((t) => t.kind === kind || (t.kind === "literal" && t.value === value) || (t.kind === "template" && kind === "string" && templatePattern(t.text).test(value)));
      if (!fits) note(`${value === null ? "null" : `${kind} ${JSON.stringify(value)}`}, where the type says ${[...new Set(all.map(saysOf))].join(" | ")}`);
      return;
    }
    const kinds = Array.isArray(value) ? ["array", "tuple"] : ["record", "dictionary"];
    const forms = all.filter((t) => kinds.includes(t.kind));
    if (forms.length === 0) return note(`${Array.isArray(value) ? "a list" : "an object"}, where the type says ${[...new Set(all.map(saysOf))].join(" | ")}`);
    // Of several forms, the one that fits; when none does, the one with the fewest misfits says where.
    let best;
    for (const form of forms) {
      const inner = new Map();
      into(value, form, field, inner);
      if (!best || inner.size < best.size) best = inner;
      if (best.size === 0) return;
    }
    for (const [at, why] of best) if (!out.has(at)) out.set(at, why);
  }

  function into(value, form, field, out) {
    if (form.kind === "array") for (const item of value) walk(item, form.items, `${field}[]`, out);
    else if (form.kind === "dictionary") for (const item of Object.values(value)) walk(item, form.values, `${field}{}`, out);
    else if (form.kind === "tuple") {
      const rest = form.items.at(-1)?.rest ? form.items.at(-1) : null;
      const count = form.items.length - (rest ? 1 : 0);
      if (value.length < form.items.filter((item) => !item.optional && !item.rest).length || (!rest && value.length > count)) out.set(field, `${value.length} items, where the type says ${count}`);
      value.forEach((item, i) => {
        const at = i < count ? form.items[i] : rest;
        if (at) walk(item, at.type, `${field}[${i < count ? i : ""}]`, out);
      });
    } else {
      const dot = field ? `${field}.` : "";
      for (const [name, item] of Object.entries(value)) {
        if (Object.hasOwn(form.fields, name)) walk(item, form.fields[name].type, `${dot}${name}`, out);
        else out.set(`${dot}${name}`, "a field the type does not state");
      }
      for (const [name, { optional, type }] of Object.entries(form.fields)) {
        if (!optional && !Object.hasOwn(value, name) && !alternatives(type, table).some((t) => ["undefined", "unknown", "function"].includes(t.kind))) out.set(`${dot}${name}`, "a required field that is not there");
      }
    }
  }
}

const saysOf = (type) => (type.kind === "literal" ? JSON.stringify(type.value) : type.kind);
