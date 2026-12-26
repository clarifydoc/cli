/**
 * The Rust types of the TypeScript types, as text: which form each type takes (`native/model/src/macros.rs` has the
 * forms), its name, and the arenas. `model-layout.mjs` says what the types do not. Every type gets exactly one form; one
 * that has none is an error with its place, so nothing is left out in silence.
 */
import { CLI_ROOT } from "./files.mjs";
import * as defaultLayout from "./model-layout.mjs";
import { alternatives, readTypes } from "./type-model.mjs";

/** Words Rust keeps for itself; `r#` before one makes it a name. */
const KEYWORDS = new Set(
  "abstract as async await become box break const continue do dyn else enum extern false final fn for gen if impl in let loop macro match mod move mut override priv pub ref return static struct trait true try type typeof union unsafe unsized use virtual where while yield".split(" "),
);
/** The keywords `r#` makes no name of. */
const PATHS = new Set(["crate", "self", "super"]);
/** The names of `native/model/src` a generated type cannot have. */
const TAKEN = new Set(
  "Arena Box Dict Entry FileId FileRef Files ForwardedKey HasArenas HasModel Id Key Kind List Literal Model ModelArenas ModuleMembersKey None Num Ok Opaque Option Ordered Output OutputArenas Problem Rare RareFields RareRow Read Reader ScopedNameKey Set Slot Some Stored Str String Strings True Value Vec Writer".split(" "),
);
/** The kind of JSON value a type is written as, as `Kind` names it. */
const JSON_KINDS = { string: "Text", template: "Text", texts: "Text", number: "Number", boolean: "Boolean", array: "List", tuple: "List", record: "Object", dictionary: "Object" };
const HEADER = "// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.\n";

const words = (name) => name.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
const pascal = (name) => words(name).map((word) => word[0].toUpperCase() + word.slice(1)).join("");
const quoted = (text) => JSON.stringify(text).replace(/\\u([0-9a-f]{4})/g, "\\u{$1}");

/** A field or an arena in Rust. */
function snake(name) {
  const snaked = words(name).join("_").toLowerCase();
  return PATHS.has(snaked) ? `${snaked}_` : KEYWORDS.has(snaked) ? `r#${snaked}` : snaked;
}

/** A variant for one of the texts, numbers or booleans of a union. */
function variant(value) {
  const text = String(value);
  const name = pascal(/[a-z]/.test(text) ? text : text.toLowerCase());
  if (name === "") return value === "" ? "Empty" : [...value].map((c) => `U${c.codePointAt(0).toString(16)}`).join("");
  return /^\d/.test(name) ? `N${name}` : name === "Self" ? "Itself" : name;
}

const kindOf = (type) => JSON_KINDS[type.kind === "literal" ? typeof type.value : type.kind];
const isText = (type) => type.kind === "template" || (type.kind === "literal" && typeof type.value === "string");
const literal = (value) => `${JSON_KINDS[typeof value]}(${typeof value === "string" ? quoted(value) : value})`;

/**
 * @param options.root - the folder the types are read from (default: the root of this package)
 * @param options.layout - the exports of `model-layout.mjs`
 * @returns the text of each generated file by its path from that root
 */
export async function modelFiles({ root = CLI_ROOT, layout = defaultLayout } = {}) {
  const roots = layout.CRATES.flatMap(({ files }) => files.flatMap((file) => file.roots));
  const named = roots.map((r) => ({ name: `${r.file}#${r.type}`, ...r }));
  const { types, table, unread } = await readTypes(named, { root });
  const problems = [...unread].map(([place, why]) => `${place}: ${why}`);
  const fail = (path, why) => {
    problems.push(`${path}: ${why}`);
    return "()";
  };

  // The entries of the layout, each marked once a type has it.
  const used = new Set();
  const byPath = (lists) => new Map(Object.entries(lists).flatMap(([type, paths]) => paths.map((path) => [path, type])));
  const entries = { NUMBERS: byPath(layout.NUMBERS), FILES: byPath(layout.FILES), OPAQUE: new Map(layout.OPAQUE.map((path) => [path, true])), MEMORY: byPath(layout.MEMORY), INLINE: new Map(Object.entries(layout.INLINE)), NAMES: new Map(Object.entries(layout.NAMES)), SIZES: new Map(Object.entries(layout.SIZES)) };
  const laidOut = (list, path) => {
    if (!entries[list].has(path)) return undefined;
    used.add(`${list} ${path}`);
    return entries[list].get(path);
  };

  /** Rust name → the text of its definition, for all crates: a name means one type everywhere. */
  const defined = new Map();
  /** Rust type → the folder of the crate its arena is in. */
  const arenas = new Map();
  let out;

  /** Writes the definition of a type once, also of one that holds itself. Two types of one name must say the same. */
  const define = (form, name, path, type, bodyOf) => {
    if (TAKEN.has(name)) fail(path, `the name ${name} is taken, give it one in NAMES`);
    const known = defined.get(name);
    if (known?.open) return known.type === type ? name : fail(path, `the name ${name} is that of the type it lies in (${known.path})`);
    if (known?.type === type && known.path === path) return name;
    const entry = { path, type, open: true, body: known?.body };
    defined.set(name, entry);
    const slot = known ? undefined : out.push({ form, name, body: "" }) - 1;
    const target = out;
    const body = bodyOf();
    if (known && known.body !== body) fail(path, `the name ${name} is that of another type too (${known.path})`);
    if (slot !== undefined) target[slot].body = body;
    Object.assign(entry, { open: false, body });
    return name;
  };

  const inArena = (type) => {
    if (!arenas.has(type)) arenas.set(type, layout.CRATES[at].folder);
    return type;
  };

  /** The names of types that would have the one of the union they lie in. */
  const items = new Map();

  /** What a name stands for; a type is called after its declaration, or after the field at `path`. */
  const resolve = (type, path) => {
    if (type.kind !== "named") return { type, own: type.name ?? path, name: items.get(type) ?? pascal(type.name ?? path) };
    const target = table[type.name];
    if (target.kind === "named") return resolve(target, path);
    const own = type.name.split("#")[1];
    return { type: target, own, name: laidOut("NAMES", type.name) ?? pascal(own) };
  };

  /** The Rust type of a TypeScript type. `inField`: it lies in a field, so a record is one of an arena. */
  const rustOf = (given, path, { inField = false, small = false } = {}) => {
    const { type, own, name } = resolve(given, path);
    // The layout speaks of the field, whatever the type is called.
    if (laidOut("OPAQUE", path)) return "Opaque";
    switch (type.kind) {
      case "string":
        return laidOut("FILES", path) ?? "Str";
      case "number":
        return laidOut("NUMBERS", path) ?? (small ? "Num" : "u32");
      case "boolean":
        return "bool";
      case "literal":
        return type.value === true ? "True" : literals([type], name, own, type);
      case "template":
        return literals([type], name, own, type);
      case "texts":
        return literals(type.members, name, own, type);
      case "array":
        if (type.set) return fail(path, "a Set, which JSON cannot carry: say so in MEMORY");
        if (type.sorted) return sorted(type, path);
        return `List<${inArena(rustOf(item(type.items, path), path))}>`;
      case "dictionary": {
        if (type.map) return fail(path, "a Map, which JSON cannot carry: say so in MEMORY");
        const key = resolve(type.keys, path).type.kind === "string" ? "Str" : rustOf(type.keys, path);
        const value = rustOf(type.values, path);
        inArena(`Entry<${key}, ${value}>`);
        return key === "Str" ? `Dict<${value}>` : `Dict<${value}, ${key}>`;
      }
      case "tuple":
        return whole(tuple(type, name, own), inField);
      case "record":
        return whole(record(type, name, own), inField);
      case "union":
        return union(type, { name, own, path, inField, small });
      default:
        return fail(path, `${type.kind}${type.why ? ` (${type.why})` : ""} has no form in Rust`);
    }
  };
  /** The type of an item of a list, which JSON writes also when it is `undefined`. */
  const item = (type, path) => {
    if (alternatives(type, table).some((t) => t?.kind === "undefined")) fail(path, "an item that can be undefined, which JSON writes as null: its type must say null");
    return type;
  };
  /** A Set the types write as a sorted list: of texts, which alone have an order in both languages. */
  const sorted = (type, path) => {
    const items = alternatives(type.items, table);
    if (!items.every((t) => t.kind === "string" || isText(t))) return fail(path, "a Set of something else than texts, which has no order");
    return `Set<${inArena(rustOf(type.items, path))}>`;
  };
  const whole = (name, inField) => (inField ? `Id<${inArena(name)}>` : name);

  const record = (type, name, path) =>
    define("records", name, path, type, () => {
      const inline = laidOut("INLINE", path);
      const groups = { only: [], required: [], optional: [], rare: [], memory: [] };
      const names = new Set();
      for (const [field, { type: of, optional: marked, of: where }] of Object.entries(type.fields)) {
        const kinds = alternatives(of, table).map((t) => t?.kind);
        const optional = marked || kinds.includes("undefined");
        const own = snake(field);
        if (names.has(own)) fail(`${path}.${field}`, `a second field ${own}`);
        names.add(own);
        const memory = laidOut("MEMORY", where);
        if (memory) {
          if (memory === "rust") groups.memory.push(`${own}: ${rustOf(of, where, { inField: true, small: true })} = ${quoted(field)},`);
          if (!optional && !kinds.includes("function")) fail(where, "a field that is always there is in JSON too");
          continue;
        }
        if (!optional && of.kind === "literal" && typeof of.value === "string") {
          groups.only.push(`${quoted(field)}: ${quoted(of.value)},`);
          continue;
        }
        const group = !optional ? "required" : inline && !inline.includes(field) ? "rare" : "optional";
        if (group === "required" && inline?.includes(field)) fail(where, "is always there, INLINE need not name it");
        groups[group].push(`${own}: ${rustOf(of, where, { inField: true, small: optional })} = ${quoted(field)},`);
      }
      for (const field of inline ?? []) if (!Object.hasOwn(type.fields, field)) fail(`${path}.${field}`, "INLINE names a field the type does not have");
      const blocks = Object.entries(groups).filter(([, lines]) => lines.length > 0);
      if (blocks.length === 0) return "{ required {} }";
      return groupsOf(blocks);
    });

  const tuple = (type, name, path) =>
    define("tuples", name, path, type, () => {
      const groups = { required: [], optional: [], rest: [] };
      type.items.forEach((given, at) => {
        const label = given.label ?? `at${at}`;
        const group = given.rest ? "rest" : given.optional ? "optional" : "required";
        const rust = rustOf(given.optional ? given.type : item(given.type, `${path}.${label}`), `${path}.${label}`, { inField: !given.rest, small: group === "optional" });
        groups[group].push(`${snake(label)}: ${given.rest ? inArena(rust) : rust} = ${quoted(label)},`);
      });
      const blocks = Object.entries(groups).filter(([group, lines]) => group === "required" || lines.length > 0);
      return groupsOf(blocks);
    });

  /** A union of texts, numbers and booleans. */
  const literals = (members, name, path, type) => {
    const open = members.filter((m) => m.kind === "template");
    const closed = members.filter((m) => m.kind === "literal");
    const lines = closed.map((m) => [variant(m.value), open.length > 0 ? quoted(m.value) : literal(m.value)]);
    const starts = open.map((m) => {
      const start = /^([^$`\\]+)\$\{string\}$/.exec(m.text)?.[1];
      return start === undefined ? [fail(path, `the template \`${m.text}\` is more than a start`), ""] : [`${variant(start)}Of`, quoted(start)];
    });
    const names = [...lines, ...starts].map(([n]) => n);
    if (new Set(names).size < names.length) fail(path, `two values with one name: ${names.filter((n, i) => names.indexOf(n) !== i).join(", ")}`);
    if (open.length > 0 && closed.some((m) => typeof m.value !== "string")) fail(path, "a union of a template and of something that is no text");
    const list = (all) => all.map(([n, value]) => `        ${n} = ${value},\n`).join("");
    if (open.length > 0) return define("open_literals", name, path, type, () => `{\n${list(lines)}    } open {\n${list(starts)}    }`);
    return define("literals", name, path, type, () => `{\n${list(lines)}    }`);
  };

  const union = (given, at) => {
    const { name, own, path, inField, small, whole: type = given } = at;
    const members = given.members.filter((m) => m.kind !== "undefined" && m.kind !== "null");
    if (given.members.some((m) => m.kind === "null")) return `Option<${union({ ...given, members }, { ...at, small: true, whole: type })}>`;
    if (members.length === 1) return rustOf(members[0], path, { inField, small });
    const plain = members.map((m) => resolve(m, path).type);
    if (plain.every((m) => m.kind === "literal" || m.kind === "template")) return literals(plain, name, own, type);
    if (plain.every((m) => m.kind === "string" || isText(m))) return laidOut("FILES", path) ?? "Str";
    if (plain.every((m) => m.kind === "record")) return variants(members, plain, name, own, type);
    // Several texts beside something else are one of its kinds.
    const texts = plain.filter(isText);
    if (texts.length > 1) return union({ ...given, members: [...members.filter((_, i) => !isText(plain[i])), { kind: "texts", name: `${own}.text`, members: texts }] }, { ...at, whole: type });
    const kinds = plain.map(kindOf);
    if (kinds.includes(undefined) || new Set(kinds).size < kinds.length) return fail(path, `its values cannot be told apart: ${plain.map((m) => m.kind).join(", ")}`);
    // One without a name in a list is called after the same field as this union.
    for (const m of members) if (m.kind === "array" && m.items.name === own) items.set(m.items, `${name}Item`);
    return define("choices", name, own, type, () => `{\n${members.map((m, i) => `        ${kinds[i]}(${rustOf(m, plain[i].kind === "literal" ? `${path}.${plain[i].value}` : path, { inField: true })}) = ${kinds[i]},\n`).join("")}    }`);
  };

  /** A union of objects: by a field that holds other texts in each, else by one that only one of them has. */
  const variants = (members, records, name, path, type) => {
    const textsOf = ({ type, optional }) => {
      const texts = alternatives(type, table).map((t) => (t.kind === "literal" ? t.value : undefined));
      return !optional && texts.every((t) => typeof t === "string") ? texts : [];
    };
    const differs = (key) => {
      const texts = records.map((r) => (Object.hasOwn(r.fields, key) ? textsOf(r.fields[key]) : []));
      return texts.every((t) => t.length > 0) && new Set(texts.flat()).size === texts.flat().length;
    };
    const by = Object.keys(records[0].fields).find(differs);
    const onlyIn = (r) => Object.keys(r.fields).find((key) => !r.fields[key].optional && records.every((other) => other === r || !Object.hasOwn(other.fields, key)));
    const marks = records.map((r) => (by === undefined ? [onlyIn(r)] : textsOf(r.fields[by])));
    if (marks.flat().includes(undefined)) return fail(path, "its objects cannot be told apart");
    return define("variants", name, path, type, () => {
      const lines = members.map((m, i) => {
        const own = marks[i].map(variant).join("Or");
        const rust = m.kind === "named" ? rustOf(m, path) : record(records[i], name + own, `${path}.${marks[i].join("|")}`);
        return `        ${own}(${inArena(rust)}) = ${marks[i].map(quoted).join(" | ")},\n`;
      });
      return `by ${by === undefined ? "field" : quoted(by)} {\n${lines.join("")}    }`;
    });
  };

  const files = new Map();
  let at = 0;
  for (; at < layout.CRATES.length; at++) {
    const { folder, store, macros, arenas: all, files: parts } = layout.CRATES[at];
    const enums = [];
    const head = `${HEADER}\nuse crate::*;\n${macros === "crate" ? "" : "use model::*;\n"}`;
    const path = (name) => `native/${folder}/src/generated/${name}.rs`;
    for (const part of parts) {
      out = [];
      for (const r of part.roots) inArena(rustOf(types[`${r.file}#${r.type}`], r.type));
      const texts = out.filter((d) => d.form === "literals" || d.form === "open_literals");
      enums.push(...texts);
      files.set(path(part.name), head + forms(out.filter((d) => !texts.includes(d)), macros, store));
    }
    files.set(path("enums"), HEADER + forms(enums, macros, undefined));
    const own = [...arenas].filter(([, of]) => of === folder).map(([type]) => type);
    const names = own.map((type) => snake(type.replace(/[<>, ]+/g, " ")));
    const text = `\n${macros}::arenas! { ${store}; ${all} {\n${own.map((type, i) => `    ${names[i]}: ${type},\n`).join("")}} }\n`;
    files.set(path("arenas"), head + text);
  }

  const sizes = [...entries.SIZES].map(([path, most]) => {
    const name = [...defined].find(([, d]) => d.path === path)?.[0];
    if (!name) return fail(path, "SIZES names no record");
    used.add(`SIZES ${path}`);
    return `const _: () = assert!(size_of::<${name}>() <= ${most});\n`;
  });
  files.set("native/model/src/generated/sizes.rs", `${HEADER}\nuse crate::*;\n\n${sizes.join("")}`);

  for (const [list, all] of Object.entries(entries)) for (const path of all.keys()) if (!used.has(`${list} ${path}`)) fail(path, `${list} names nothing in the types`);
  if (problems.length > 0) throw new Error(`The types have no form in Rust:\n  ${[...new Set(problems)].join("\n  ")}`);
  return files;
}

/** The fields of a record or a tuple by group. */
function groupsOf(blocks) {
  return `{\n${blocks.map(([group, lines]) => `        ${group === "rare" ? "rare(Rare)" : group} {\n${lines.map((line) => `            ${line}\n`).join("")}        }\n`).join("")}    }`;
}

/** The macro calls for some definitions, one for each form. */
function forms(definitions, macros, store) {
  const texts = [];
  for (const form of ["literals", "open_literals", "records", "tuples", "variants", "choices"]) {
    const own = definitions.filter((d) => d.form === form);
    if (own.length === 0) continue;
    const head = form.endsWith("literals") ? "" : ` ${store};`;
    texts.push(`\n${macros}::${form}! {${head}\n${own.map((d) => `    ${d.name} ${d.body}\n`).join("")}}\n`);
  }
  return texts.join("");
}
