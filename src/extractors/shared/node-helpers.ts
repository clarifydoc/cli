import type { Node } from "web-tree-sitter";

/** Strip surrounding single, double, or backtick quotes from a string. */
export function stripQuotes(s: string): string {
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith("`") && s.endsWith("`"))
  ) {
    return s.slice(1, -1);
  }
  return s;
}

/** What a grammar calls a comment, or a directive line that adds and drops no code (C# `#pragma warning disable …`, `#region`). */
const NOT_CODE_TYPES = [
  "comment", "line_comment", "block_comment", "multiline_comment", "documentation_comment", "html_comment",
  "preproc_pragma", "preproc_region", "preproc_endregion", "preproc_nullable",
];
/** Whether a child is code: a grammar puts a comment among the children wherever one is written, between the links of a chain too. */
export const isCode = (node: { type: string }): boolean => !NOT_CODE_TYPES.includes(node.type);
/** Text that may hold a comment of some grammar: only then is the tree asked. */
const MAY_HOLD_COMMENT = /\/[/*]|#|<!--|\(\*|\{/;
/** Each tree's comments as start/end offsets in order, found once: every link of a long chain asks for them. */
const COMMENTS_OF_TREE = new WeakMap<object, number[]>();

function commentsOf(node: Node): number[] {
  const hit = COMMENTS_OF_TREE.get(node.tree);
  if (hit) return hit;
  const spans: number[] = [];
  let last = 0;
  for (const c of node.tree.rootNode.descendantsOfType(NOT_CODE_TYPES)) {
    if (!c || c.startIndex < last) continue;
    last = c.endIndex;
    spans.push(c.startIndex, last);
  }
  COMMENTS_OF_TREE.set(node.tree, spans);
  return spans;
}

/**
 * A node's text without the comments inside it: a chain `club\n  // the first team\n  .save` reads as its uncommented twin
 * `club\n  .save`. A comment goes with the whitespace on one side of it, so one on a line of its own takes the line
 * along; two words it alone kept apart stay apart. The tree says what a comment is, so `"https://…"` or `'#fff'` in an argument stays.
 */
export function codeText(node: Node): string {
  return codeOfSpan(node, node.text, node.startIndex);
}

/** How far past its limit `shortCodeText` reads: room for a comment or two in a short chain, never a whole block. */
const COMMENT_ROOM = 2000;

/** A node's `codeText` where that is at most `max` long, else null: a long comment makes no short chain long. A far longer span is not read. */
export function shortCodeText(node: Node, max: number): string | null {
  if (node.endIndex - node.startIndex > max + COMMENT_ROOM) return null;
  const text = codeText(node);
  return text.length > max ? null : text;
}

/** `codeText` of `text`, the source from offset `base` on: a run of sibling nodes no one node spans. `at` is any node of the tree. */
export function codeOfSpan(at: Node, text: string, base: number): string {
  if (!MAY_HOLD_COMMENT.test(text)) return text;
  const spans = commentsOf(at);
  // The first comment starting inside the text.
  let lo = 0;
  let hi = spans.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid * 2]! < base) lo = mid + 1;
    else hi = mid;
  }
  let out = "";
  let from = 0;
  for (let i = lo * 2; i < spans.length && spans[i + 1]! - base <= text.length; i += 2) {
    let cut = spans[i]! - base;
    let next = spans[i + 1]! - base;
    const spaced = cut > from && /\s/.test(text[cut - 1]!);
    // Code after it on its line keeps the whitespace before the comment (`club\n  /* first */ .save`), else the line goes.
    let code = next;
    while (text[code] === " " || text[code] === "\t") code++;
    if (spaced && code < text.length && text[code] !== "\n" && text[code] !== "\r") next = code;
    else while (cut > from && /\s/.test(text[cut - 1]!)) cut--;
    out += text.slice(from, cut);
    from = next;
    if (/\w/.test(text[cut - 1] ?? "") && /\w/.test(text[from] ?? "")) out += " ";
  }
  return from === 0 ? text : out + text.slice(from);
}

/** A node whose body runs when it is called, not when the file loads (JS/TS grammars). */
export const FUNCTION_NODE = /^(?:function_declaration|function_expression|function|arrow_function|method_definition|generator_function_declaration|generator_function)$/;

/** The function (or method, arrow, callback) `node` sits in; null at module level. */
export function enclosingFunctionNode(node: Node): Node | null {
  let fn: Node | null = node.parent;
  while (fn && !FUNCTION_NODE.test(fn.type)) fn = fn.parent;
  return fn;
}

/** The names a function binds as parameters, in order (a destructured one is a blank). */
export function paramNames(fn: Node): string[] {
  const single = fn.childForFieldName("parameter");
  if (single) return [single.text];
  return (fn.childForFieldName("parameters")?.namedChildren ?? []).filter((p): p is Node => !!p && p.type !== "comment").map((p) => {
    const pattern = p.childForFieldName("pattern") ?? p;
    const name = pattern.type === "assignment_pattern" ? pattern.childForFieldName("left") : pattern;
    return name?.type === "identifier" ? name.text : "";
  });
}

/** `x as T`, `x satisfies T`, `(x)`, `x!` — the expression underneath (the node itself when it wraps nothing). */
export function unwrapExpression(node: Node | null): Node | null {
  let n = node;
  while (n && (n.type === "as_expression" || n.type === "satisfies_expression" || n.type === "parenthesized_expression" || n.type === "non_null_expression")) {
    n = n.namedChild(0);
  }
  return n;
}

/**
 * The text of a string literal, through `as const` / `satisfies` / parentheses / `!`; null when
 * the value is not a literal. A template with a substitution is null unless `holes` keeps it as
 * written; `replace` also looks through a template's `.replace('{id}', id)` call to the template.
 */
export function literalString(node: Node | null | undefined, opts: { holes?: boolean; replace?: boolean } = {}): string | null {
  let n: Node | null = unwrapExpression(node ?? null);
  while (n && opts.replace && n.type === "call_expression") {
    const fn = n.childForFieldName("function");
    if (fn?.type !== "member_expression" || fn.childForFieldName("property")?.text !== "replace") break;
    n = unwrapExpression(fn.childForFieldName("object"));
  }
  if (!n) return null;
  if (n.type === "string") return stripQuotes(n.text);
  if (n.type === "template_string" && (opts.holes || !n.namedChildren.some((c) => c?.type === "template_substitution"))) return stripQuotes(n.text);
  return null;
}

/** Determine access visibility from a node's text or children. */
export function getVisibility(
  node: Node,
): "public" | "private" | "protected" | null {
  // C#: explicit modifier child nodes
  for (const child of node.children) {
    if (child.type === "modifier") {
      if (child.text === "public") return "public";
      if (child.text === "private") return "private";
      if (child.text === "protected") return "protected";
    }
  }
  // JS/TS/Java/Kotlin: the keyword in the declaration's head — before its name
  // or body, never in its members (a public class with a private field is public).
  const end = node.childForFieldName("name") ?? node.childForFieldName("body");
  const unannotated = (s: string) => s.replace(/@[\w.]+(?:\s*\((?:[^()]|\([^()]*\))*\))?/g, "");
  const head = end ? unannotated(node.text.slice(0, end.startIndex - node.startIndex)) : unannotated(node.text).split(/[{(=;]/)[0]!;
  const word = /\b(private|protected|public)\b/.exec(head)?.[1];
  return (word as "public" | "private" | "protected" | undefined) ?? null;
}

/** Check whether a node has a direct child with type `modifier` and the given text. */
export function hasModifier(node: Node, modifier: string): boolean {
  for (const child of node.children) {
    if (child.type === "modifier" && child.text === modifier) return true;
  }
  return false;
}

/**
 * Extract a node's name using tree-sitter field access first, then child scanning.
 */
export function getNameFromNode(node: Node): string | null {
  // Primary: field-based access (most reliable)
  const nameNode = node.childForFieldName("name");
  if (nameNode) return nameNode.text;

  // Fallback: scan children for identifier-like types
  for (const child of node.children) {
    if (
      child.type === "identifier" ||
      child.type === "type_identifier" ||
      child.type === "property_identifier" ||
      child.type === "simple_identifier"
    ) {
      return child.text;
    }
  }
  return null;
}

/**
 * Traverse a member_expression / scoped_identifier chain and return the full
 * qualified name (e.g., "foo.bar.Baz").
 */
export function getQualifiedName(node: Node): string {
  if (
    node.type === "member_expression" ||
    node.type === "scoped_identifier" ||
    node.type === "attribute" ||
    node.type === "qualified_name" ||
    node.type === "nested_identifier"
  ) {
    return node.text;
  }
  if (node.type === "identifier" || node.type === "type_identifier") {
    return node.text;
  }
  return node.text;
}

/**
 * Extract the function/method name from a call expression node.
 * Handles simple calls, method calls (obj.method), and scoped calls.
 */
export function getCallName(node: Node): string | null {
  const callee =
    node.childForFieldName("function") ?? // JS/TS/Go/Rust
    node.childForFieldName("name") ?? // Java method_invocation
    node.child(0);

  if (!callee) return null;

  if (callee.type === "identifier") return callee.text;

  if (
    callee.type === "member_expression" ||
    callee.type === "attribute" ||
    callee.type === "field_expression" ||
    callee.type === "selector_expression"
  ) {
    const prop =
      callee.childForFieldName("property") ??
      callee.childForFieldName("field") ??
      callee.childForFieldName("attribute");
    return prop?.text ?? callee.text;
  }

  if (callee.type === "scoped_identifier" || callee.type === "qualified_name") {
    return callee.text;
  }

  return null;
}

/** Extract JS/TS decorators from preceding siblings. */
export function extractJsDecorators(node: Node): string[] {
  const decorators: string[] = [];
  // A decorator run belongs to the member right after it: read backwards from the node and stop at the first other
  // named sibling (a comment inside the run, like `// legacy index` between two decorators, is part of it).
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
    if (sibling.type === "decorator") {
      const expr = sibling.child(1);
      decorators.push(expr?.text ?? sibling.text.replace(/^@/, ""));
    } else if (sibling.isNamed && sibling.type !== "comment") break;
  }
  return decorators.reverse();
}

/** Extract Java/Kotlin annotations from a node's children and modifiers block. */
export function extractAnnotations(node: Node): string[] {
  const annotations: string[] = [];
  for (const child of node.children) {
    if (
      child.type === "annotation" ||
      child.type === "marker_annotation" ||
      child.type === "single_element_annotation"
    ) {
      annotations.push(child.text.replace(/^@/, ""));
    }
    if (child.type === "modifiers") {
      for (const mod of child.children) {
        if (
          mod.type === "annotation" ||
          mod.type === "marker_annotation" ||
          mod.type === "single_element_annotation"
        ) {
          annotations.push(mod.text.replace(/^@/, ""));
        }
      }
    }
  }
  return annotations;
}

/** Extract C# attributes from a node's attribute_list children. */
export function extractCsharpAttributes(node: Node): string[] {
  const decorators: string[] = [];
  for (const child of node.children) {
    if (child.type === "attribute_list") {
      for (const attr of child.children) {
        if (attr.type === "attribute") {
          // Full attribute text, arguments included — `Authorize(Policy = X)`,
          // `ApiVersion("2", Deprecated = true)`. The arguments are where
          // routing, auth and serialization semantics live; the bare name was
          // useless to every consumer that needed them. Matches what the
          // JS/Python decorator helpers keep. Whitespace collapsed so a
          // multi-line attribute is one line.
          decorators.push(attr.text.replace(/\s+/g, " "));
        }
      }
    }
  }
  return decorators;
}

/** Extract Python decorators from a decorated_definition's children. */
export function extractPythonDecorators(node: Node): string[] {
  const decorators: string[] = [];
  for (const child of node.children) {
    if (child.type === "decorator") {
      decorators.push(child.text.replace(/^@/, ""));
    }
  }
  return decorators;
}

/** Find the first child node of a given type. */
export function findChildByType(node: Node, type: string): Node | null {
  for (const child of node.children) {
    if (child.type === type) return child;
  }
  return null;
}

/** Check if a node has a child of the given type. */
export function hasChildType(node: Node, type: string): boolean {
  for (const child of node.children) {
    if (child.type === type) return true;
  }
  return false;
}

export function unwrapParenthesized(node: Node | null | undefined): Node | null {
  let n = node ?? null;
  while (n?.type === "parenthesized_expression") n = n.namedChild(0);
  return n;
}
