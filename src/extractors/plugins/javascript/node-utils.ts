/** Small readings of JS/TS syntax nodes that several of this plugin's extractors share. */
import type { Node, Tree } from "web-tree-sitter";

export function keyOf(pair: Node): string | null {
  const key = pair.childForFieldName("key");
  if (!key) return null;
  if (key.type === "string") return key.text.slice(1, -1);
  if (key.type === "property_identifier" || key.type === "identifier") return key.text;
  return null;
}

export function pairsOf(obj: Node): Map<string, Node> {
  const out = new Map<string, Node>();
  for (const p of obj.namedChildren) {
    if (p?.type !== "pair") continue;
    const k = keyOf(p);
    const v = p.childForFieldName("value");
    if (k && v) out.set(k, v);
  }
  return out;
}

export function keyText(key: Node | null | undefined): string | null {
  if (!key) return null;
  if (key.type === "property_identifier") return key.text;
  if (key.type === "string") {
    const t = key.text.slice(1, -1);
    return /^[A-Za-z_$][\w$]*$/.test(t) ? t : null;
  }
  return null;
}

/** A call, also awaited or parenthesized (`await apiUrl("/clubs")`); null for anything else. */
export function awaitedCall(node: Node | null): Node | null {
  let n = node;
  while (n?.type === "parenthesized_expression" || n?.type === "await_expression") n = n.namedChild(0);
  return n?.type === "call_expression" ? n : null;
}

const DECLARATIONS = new WeakMap<Tree, Map<number, ReadonlyMap<string, readonly Node[]>>>();

/**
 * What the statements of a block or a file declare, exported or not: each name with its functions (`function_declaration`) and
 * variables (`variable_declarator`), in their order. Read once for each scope of a tree.
 */
export function declarationsIn(scope: Node): ReadonlyMap<string, readonly Node[]> {
  const ofTree = DECLARATIONS.get(scope.tree) ?? DECLARATIONS.set(scope.tree, new Map()).get(scope.tree)!;
  const known = ofTree.get(scope.id);
  if (known) return known;
  const out = new Map<string, Node[]>();
  const add = (declared: Node) => {
    const name = declared.childForFieldName("name")?.text;
    if (name !== undefined) (out.get(name) ?? out.set(name, []).get(name)!).push(declared);
  };
  for (const stmt of scope.namedChildren) {
    const decl = stmt.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (decl?.type === "function_declaration") add(decl);
    else if (decl?.type === "lexical_declaration" || decl?.type === "variable_declaration") {
      for (const d of decl.namedChildren) if (d.type === "variable_declarator") add(d);
    }
  }
  ofTree.set(scope.id, out);
  return out;
}

/** The innermost declared function holding a line: the narrowest, then the last to start. */
export function innermost(functions: ReadonlyArray<{ name: string; line: number; endLine: number }>, line: number): string | null {
  let best: { name: string; line: number; endLine: number } | null = null;
  for (const f of functions) {
    if (f.line > line || f.endLine < line) continue;
    if (!best || f.endLine - f.line < best.endLine - best.line || (f.endLine - f.line === best.endLine - best.line && f.line > best.line)) best = f;
  }
  return best?.name ?? null;
}

/** `innermost` for a caller that asks about most lines of a file: the functions painted over a table of its lines, widest first. */
export function innermostByLine(functions: ReadonlyArray<{ name: string; line: number; endLine: number }>): (line: number) => string | null {
  const order = functions.map((f, i) => ({ f, i, span: f.endLine - f.line }));
  // The last one painted is the answer: the narrowest, of two as narrow the later one, of two on the same lines the first listed.
  order.sort((a, b) => b.span - a.span || a.f.line - b.f.line || b.i - a.i);
  const names: string[] = [];
  for (const { f } of order) for (let line = f.line; line <= f.endLine; line++) names[line] = f.name;
  return (line) => names[line] ?? null;
}
