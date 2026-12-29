/**
 * The functions of a TypeScript source, and its constants: what `scripts/ported-functions.mjs` compares with the Rust
 * ones, and what a coverage reading is asked about.
 */
import { createHash } from "node:crypto";
import { typescriptParser } from "./parsers.mjs";

const FUNCTIONS = new Set(["function_declaration", "generator_function_declaration", "function_expression", "generator_function", "arrow_function", "method_definition"]);
const CLASSES = new Set(["class_declaration", "abstract_class_declaration", "class"]);

/** A top-level function, by the line it starts on. */
const TOP_LEVEL = /^(?:export +)?(?:default +)?(?:async +)?function\*? *([\w$]+)/;

/** A name without the blanks a computed one may hold. */
const wordOf = (name) => name.text.replace(/\s+/g, "");

/**
 * What a function is called: by its own name, by the variable, field or property that holds it, or by what it is
 * handed to: `(map)`. No blank is in it, so that a comment can hold it as one word.
 */
function nameOf(node) {
  const own = node.childForFieldName("name");
  let holder = node.parent;
  while (holder && ["parenthesized_expression", "as_expression", "satisfies_expression"].includes(holder.type)) holder = holder.parent;
  const holds = { variable_declarator: "name", public_field_definition: "name", pair: "key", assignment_expression: "left" };
  const name = own ?? (holds[holder?.type] && holder.childForFieldName(holds[holder.type]));
  if (name) return wordOf(name);
  if (CLASSES.has(node.type)) return null;
  const call = holder?.type === "arguments" ? holder.parent : null;
  const callee = call?.childForFieldName("function") ?? call?.childForFieldName("constructor");
  const word = callee?.childForFieldName("property") ?? callee;
  return `(${word && /^[\w$#]+$/.test(word.text) ? word.text : "fn"})`;
}

/** A hash of a function's tokens, which neither a comment nor the layout changes, and the line of each, `line` being the text's first. */
function tokensOf(node, line) {
  const hash = createHash("sha256");
  const tokens = [];
  const walk = (n) => {
    if (n.type === "comment") return;
    if (n.childCount === 0) {
      hash.update(`${n.text}\0`);
      tokens.push(n.startPosition.row + line);
    } else for (const child of n.children) walk(child);
  };
  walk(node);
  return { hash: hash.digest("hex").slice(0, 12), tokens };
}

/** The functions of one parsed text whose first line is `line` of its file. */
function functionsIn(tree, line) {
  const out = [];
  const taken = new Map();
  const at = (p) => ({ line: p.row + line, column: p.column });
  const walk = (node, within, nested) => {
    let [scope, inside] = [within, nested];
    if (FUNCTIONS.has(node.type) && node.childForFieldName("body")) {
      const own = nameOf(node);
      let name = within ? `${within}.${own}` : own;
      const n = (taken.get(name) ?? 0) + 1;
      taken.set(name, n);
      if (n > 1) name += `~${n}`;
      out.push({ name, line: node.startPosition.row + line, nested, ...(nested ? { hash: null } : tokensOf(node, line)), start: at((node.childForFieldName("name") ?? node).startPosition), end: at(node.childForFieldName("body").endPosition) });
      [scope, inside] = [name, true];
    } else if (CLASSES.has(node.type)) {
      const own = nameOf(node);
      if (own) scope = within ? `${within}.${own}` : own;
    } else if (node.type === "variable_declarator" && ["object", "call_expression"].includes(node.childForFieldName("value")?.type)) {
      // The methods of an object literal go by the object's name.
      const own = wordOf(node.childForFieldName("name"));
      scope = within ? `${within}.${own}` : own;
    }
    for (const child of node.namedChildren) walk(child, scope, inside);
  };
  walk(tree.rootNode, "", false);
  return out;
}

/**
 * The variables at the top of a source that hold no function, by name, each with a hash of its tokens: a list of
 * patterns, a table of words. The hash covers the whole of `NAME: Type = value`.
 */
export async function constantsOf(source) {
  const tree = (await typescriptParser()).parse(source);
  const out = new Map();
  for (const statement of tree.rootNode.namedChildren) {
    const declaration = statement.type === "export_statement" ? statement.childForFieldName("declaration") : statement;
    if (!["lexical_declaration", "variable_declaration"].includes(declaration?.type)) continue;
    for (const variable of declaration.namedChildren) {
      const [name, value] = ["name", "value"].map((field) => variable.childForFieldName?.(field));
      if (name?.type === "identifier" && value && !FUNCTIONS.has(value.type)) out.set(name.text, { name: name.text, line: variable.startPosition.row + 1, hash: tokensOf(variable, 1).hash });
    }
  }
  tree.delete();
  return out;
}

/**
 * Every function of a source, in the order they start.
 *
 * `name` is unique in the file, holds no blank and does not change with the lines around the function: `linkCalls`,
 * `Garage.open`, `linkCalls.visit` for one inside another, and `linkCalls.(map)` for one without a name; a repeated
 * name gets `~2`. `nested` marks what is inside another function, whose text holds it. `start` is where its name is,
 * or where it starts when it has none, and `end` where its body ends (1-based line, 0-based column in UTF-16 units).
 * `tokens` has the line of each token the hash is over; a nested function has neither.
 *
 * The grammar stumbles over some valid code (a variable called `using`) and then drops the function around it. Such a
 * top-level function is read again on its own; one that cannot be read so either is hashed by its text.
 */
export async function functionsOf(source) {
  const parser = await typescriptParser();
  const tree = parser.parse(source);
  let out = functionsIn(tree, 1);
  if (tree.rootNode.hasError) {
    const lines = source.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const name = TOP_LEVEL.exec(lines[i])?.[1];
      if (!name || out.some((f) => f.line === i + 1 && !f.nested && f.name.replace(/~\d+$/, "") === name)) continue;
      let last = i;
      while (last < lines.length - 1 && lines[last].trimEnd() !== "}") last++;
      const text = lines.slice(i, last + 1).join("\n");
      const own = parser.parse(text);
      // A signature without a body is no function.
      if (!own.rootNode.hasError || lines[i].trimEnd().endsWith("{")) {
        const start = { line: i + 1, column: lines[i].indexOf(name, lines[i].indexOf("function") + 8) };
        const read = own.rootNode.hasError
          ? [{ name, line: i + 1, nested: false, hash: createHash("sha256").update(text.replace(/\s+/g, " ")).digest("hex").slice(0, 12), tokens: lines.slice(i, last + 1).flatMap((l, k) => l.split(/\s+/).filter(Boolean).map(() => i + k + 1)), start, end: { line: last + 1, column: lines[last].length } }]
          : functionsIn(own, i + 1);
        out = [...out.filter((f) => f.line <= i || f.line > last + 1), ...read].sort((a, b) => a.start.line - b.start.line || a.start.column - b.start.column);
      }
      own.delete();
    }
  }
  tree.delete();
  return out;
}
