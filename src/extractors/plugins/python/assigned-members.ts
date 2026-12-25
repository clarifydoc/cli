import type { Node, Tree } from "web-tree-sitter";
import type { ClassInfo } from "../../../types/analysis.js";
import { ANY_MEMBER, GivenMembers } from "../shared/assigned-members.js";
import { classBodyNames } from "./module-names.js";

/** Bodies whose statements are not the module's own. */
const OWN_BODIES = new Set(["function_definition", "class_definition", "decorated_definition", "lambda"]);

const IDENTIFIER = /[A-Za-z_]\w*/g;

/**
 * `ClassInfo.assignedMembers` for Python: what the module's own statements, in its blocks too, give a class
 * (`Warmup.draw = KitTraining.draw`, `setattr(Warmup, "draw", …)`, a loop over `(Warmup, Friendly)`), the names its body
 * binds in a tuple or a block, and any member where the class is bound anew, handed to a function of the file, decorated
 * by one, or given a metaclass outside its header (`@six.add_metaclass(Registry)`, `__metaclass__ = Registry`).
 */
export function stateAssignedMembers(tree: Tree, sourceText: string, classes: readonly ClassInfo[]): void {
  if (classes.length < 2) return;
  const names = new Set(classes.map((c) => c.name));
  const given = new GivenMembers();
  const functions = new Set<string>();
  const statements: Node[] = [];
  const collect = (node: Node): void => {
    const declared = node.type === "decorated_definition" ? node.childForFieldName("definition") : node;
    if (declared?.type === "function_definition") {
      const name = declared.childForFieldName("name")?.text;
      if (name) functions.add(name);
      if (sourceText.includes("global ")) for (const g of declared.descendantsOfType("global_statement")) for (const n of g.namedChildren) if (names.has(n.text)) given.add(n.text, ANY_MEMBER);
    } else if (declared?.type === "class_definition") {
      const body = declared.childForFieldName("body");
      const name = declared.childForFieldName("name")?.text;
      if (body && name) for (const n of classBodyNames(body)) given.add(name, n === "__metaclass__" ? ANY_MEMBER : n);
      for (const c of body?.namedChildren ?? []) if ((c.type === "decorated_definition" ? c.childForFieldName("definition") : c)?.type === "class_definition") collect(c);
    } else if (OWN_BODIES.has(node.type)) return;
    else if (node.type === "expression_statement") statements.push(node);
    else {
      if (node.type === "for_statement") statements.push(node);
      for (const c of node.namedChildren) collect(c);
    }
  };
  for (const top of tree.rootNode.namedChildren) collect(top);

  // The classes a name stands for: itself, or those a loop of the module runs over.
  const standsFor = new Map<string, readonly string[]>();
  for (const s of statements) {
    const left = s.type === "for_statement" ? s.childForFieldName("left") : null;
    const over = left?.type === "identifier" ? s.childForFieldName("right")?.namedChildren.filter((n) => names.has(n.text)).map((n) => n.text) ?? [] : [];
    if (left && over.length > 0) standsFor.set(left.text, [...(standsFor.get(left.text) ?? []), ...over]);
  }
  const classesOf = (node: Node | null): readonly string[] =>
    node?.type !== "identifier" ? [] : names.has(node.text) ? [node.text] : standsFor.get(node.text) ?? [];
  const target = (node: Node | null): void => {
    if (node?.type === "attribute") for (const c of classesOf(node.childForFieldName("object"))) given.add(c, node.childForFieldName("attribute")?.text ?? ANY_MEMBER);
    else if (node?.type === "identifier") { if (names.has(node.text)) given.add(node.text, ANY_MEMBER); }
    else if (node && /_pattern$|^pattern_list$/.test(node.type)) for (const c of node.namedChildren) target(c);
  };
  const visit = (node: Node): void => {
    if (OWN_BODIES.has(node.type)) return;
    if (node.type === "assignment") target(node.childForFieldName("left"));
    else if (node.type === "call") {
      const callee = node.childForFieldName("function");
      const args = node.childForFieldName("arguments")?.namedChildren ?? [];
      if (callee?.text === "setattr") {
        const literal = args[1]?.type === "string" ? /^["'](\w+)["']$/.exec(args[1].text)?.[1] : undefined;
        for (const c of classesOf(args[0] ?? null)) given.add(c, literal ?? ANY_MEMBER);
      } else {
        const handed = new Set(args.flatMap((a) => (a.type === "list" || a.type === "tuple" ? a.namedChildren : [a.type === "keyword_argument" ? a.childForFieldName("value") : a])).flatMap(classesOf));
        // A library that is handed one class alone (`register(Warmup)`) knows no other class of the file.
        if (handed.size > 1 || (callee?.type === "identifier" && functions.has(callee.text))) for (const c of handed) given.add(c, ANY_MEMBER);
      }
    }
    for (const c of node.namedChildren) visit(c);
  };
  for (const s of statements) if (s.type === "expression_statement") visit(s);
  for (const c of classes) {
    if (c.decorators.some((d) => d.match(IDENTIFIER)?.some((n) => functions.has(n) || names.has(n)))) given.add(c.name, ANY_MEMBER);
  }
  given.state(classes);
}
