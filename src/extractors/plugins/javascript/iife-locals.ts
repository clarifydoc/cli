import type { Node } from "web-tree-sitter";

/**
 * `FunctionInfo.iifeLocal`: a function declared in the body of an immediately invoked function expression is a
 * local name of that body. The IIFE is no function of the file, so its locals read as file-level names by their
 * spans, and a `this.lap()` in an unrelated method could reach one; this states what the spans cannot.
 */

/** The callables a declaration can sit in; the nearest one is its scope. */
const FUNCTIONS: ReadonlySet<string> = new Set([
  "function_declaration", "generator_function_declaration", "function_expression", "function", "generator_function",
  "arrow_function", "method_definition", "class_static_block",
]);
/** A function value an IIFE is made of. */
const EXPRESSIONS: ReadonlySet<string> = new Set(["function_expression", "function", "generator_function", "arrow_function"]);

let memo: { tree: unknown; values: Map<number, Set<string>> } | null = null;

/**
 * Whether `decl` (a `function` declaration, or the declarator binding `name` to a function value) is a local of an
 * IIFE: the nearest function around it is called where it is written (`(function () { function lap() {} })()`,
 * `!function () {…}()`, `(() => {…})()`, `(function () {…}).call(this)`), and that body names it only to call it
 * or to declare it. A body that also stores, returns or hands it on (`Club.prototype = { lap: lap }`, `return
 * { lap }`) may make it a member of an object: it is left unmarked.
 */
export function iifeLocal(decl: Node, name: string): boolean {
  if (decl.type !== "function_declaration" && decl.type !== "generator_function_declaration" && decl.type !== "variable_declarator") return false;
  let scope = decl.parent;
  while (scope && !FUNCTIONS.has(scope.type)) scope = scope.parent;
  if (!scope || !invokedInPlace(scope)) return false;
  const body = scope.childForFieldName("body");
  return !!body && !valueNames(body).has(name);
}

/** Whether a function value is called where it is written. */
export function invokedInPlace(fn: Node): boolean {
  if (!EXPRESSIONS.has(fn.type)) return false;
  let held: Node = fn;
  let parent = fn.parent;
  while (parent?.type === "parenthesized_expression") {
    held = parent;
    parent = parent.parent;
  }
  if (parent?.type === "call_expression") return parent.childForFieldName("function")?.id === held.id;
  // `(function () {…}).call(this)`
  if (parent?.type !== "member_expression" || parent.childForFieldName("object")?.id !== held.id) return false;
  const verb = parent.childForFieldName("property")?.text;
  return (verb === "call" || verb === "apply") && parent.parent?.type === "call_expression" && parent.parent.childForFieldName("function")?.id === parent.id;
}

// A comment or a quoted string is one token, read past; every other token here is an identifier. Each alternative
// matches to its own end or the text's, so the text is read once.
const TOKEN = /\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|[A-Za-z_$][\w$]*/g;
const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";

/**
 * The names a body uses as values, read from its text in one pass: every identifier that is no member access
 * (`.lap`), no callee (`lap(`), no declared name (`function lap`) and no assignment target (`lap =`). Comments and
 * quoted strings are read past; a template literal's text counts, which only leaves a function unmarked.
 */
function valueNames(body: Node): Set<string> {
  if (memo?.tree !== body.tree) memo = { tree: body.tree, values: new Map() };
  const known = memo.values.get(body.id);
  if (known) return known;
  const text = body.text;
  const names = new Set<string>();
  let previous = "";
  let previousEnd = 0;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    const start = m.index;
    const end = start + m[0].length;
    if (!/^[A-Za-z_$]/.test(m[0])) {
      previous = "";
      previousEnd = end;
      continue;
    }
    const before = text[start - 1];
    // `1e5`, an escaped `A`: the tail of another token.
    const insideToken = before !== undefined && /[\w$\\]/.test(before);
    // The gap since the previous identifier: read once, so a whitespace run is read once.
    let gap = previousEnd;
    while (gap < start && (isSpace(text[gap]) || text[gap] === "*")) gap++;
    const declared = previous === "function" && gap === start;
    let back = start - 1;
    while (back >= previousEnd && isSpace(text[back])) back--;
    const member = text[back] === ".";
    let next = end;
    while (next < text.length && isSpace(text[next])) next++;
    const after = text[next];
    const called = after === "(";
    const assigned = after === "=" && text[next + 1] !== "=" && text[next + 1] !== ">";
    if (!insideToken && !declared && !member && !called && !assigned) names.add(m[0]);
    previous = m[0];
    previousEnd = end;
  }
  memo.values.set(body.id, names);
  return names;
}
