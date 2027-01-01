import type { Node, Tree } from "web-tree-sitter";
import type { ClassInfo } from "../../../types/analysis.js";
import { ANY_MEMBER, GivenMembers } from "../shared/assigned-members.js";

/** Bodies whose statements are not the module's own; a class body is read apart, for its static blocks and constructor. */
const OWN_BODIES = new Set([
  "function_declaration", "generator_function_declaration", "function_expression", "generator_function", "arrow_function", "method_definition",
]);
const CLASS_NODES = new Set(["class_declaration", "abstract_class_declaration", "class"]);

/** The value behind `(Modal as any)`, `Modal!`, `<any>Modal`. */
function bare(node: Node | null): Node | null {
  let at = node;
  while (at && /^(?:parenthesized_expression|as_expression|satisfies_expression|non_null_expression|type_assertion)$/.test(at.type)) at = at.type === "type_assertion" ? at.namedChildren.at(-1) ?? null : at.namedChild(0);
  return at;
}

/** The name a string or a plain property key writes. */
const keyText = (node: Node | null | undefined): string | undefined =>
  !node ? undefined : node.type === "string" ? node.text.slice(1, -1) : node.type === "property_identifier" || node.type === "shorthand_property_identifier" ? node.text : undefined;

/** The names an object literal's keys write, `*` for one it computes or spreads; `*` alone for any other value. */
function literalKeys(node: Node | null): string[] {
  if (node?.type !== "object") return [ANY_MEMBER];
  return node.namedChildren.filter((c) => c.type !== "comment")
    .map((c) => keyText(c.type === "pair" ? c.childForFieldName("key") : c.type === "method_definition" ? c.childForFieldName("name") : c) ?? ANY_MEMBER);
}

/**
 * `ClassInfo.assignedMembers` for JavaScript and TypeScript: what the module's own statements give a class
 * (`Modal.shut = Sheet.shut`, `Object.assign(Modal, { shut })`), its static blocks, its constructor, a namespace merged with
 * it, and any member where it is given another prototype, handed to a function of the file or decorated by one.
 */
export function stateAssignedMembers(tree: Tree, classes: readonly ClassInfo[]): void {
  if (classes.length < 2) return;
  const names = new Set(classes.map((c) => c.name));
  const functions = new Set<string>();
  const given = new GivenMembers();

  /** The class a value is: its name, `this` in the class's own code, or its prototype. */
  const classOf = (node: Node | null, self?: string): string | undefined => {
    const at = bare(node);
    if (at?.type === "this") return self;
    if (at?.type === "identifier") return names.has(at.text) ? at.text : undefined;
    if (at?.type === "member_expression" && at.childForFieldName("property")?.text === "prototype") return classOf(at.childForFieldName("object"), self);
    return undefined;
  };
  /** The nodes still to be read, the next last, each with the class whose own code it stands in. */
  const open: Array<[Node, string?]> = [];
  const openAll = (nodes: readonly Node[], self?: string): void => {
    for (let i = nodes.length - 1; i >= 0; i--) open.push([nodes[i]!, self]);
  };
  const read = (node: Node, self?: string): void => {
    if (OWN_BODIES.has(node.type)) return;
    if (CLASS_NODES.has(node.type)) {
      const name = node.childForFieldName("name")?.text;
      const own = (node.childForFieldName("body")?.namedChildren ?? []).flatMap((member) => {
        const body = member.type === "class_static_block" ? member : member.type === "method_definition" && member.childForFieldName("name")?.text === "constructor" ? member.childForFieldName("body") : null;
        return body?.namedChildren ?? [];
      });
      openAll(own, name);
      return;
    }
    if (node.type === "assignment_expression") {
      const left = bare(node.childForFieldName("left"));
      if (left?.type === "identifier" && names.has(left.text)) given.add(left.text, ANY_MEMBER);
      else if (left?.type === "member_expression" || left?.type === "subscript_expression") {
        const cls = classOf(left.childForFieldName("object"), self);
        const member = keyText(left.childForFieldName("property") ?? left.childForFieldName("index"));
        if (cls) given.add(cls, member === undefined || member === "prototype" || member === "__proto__" ? ANY_MEMBER : member);
      }
    } else if (node.type === "call_expression") handOn(node, self);
    else if (node.type === "internal_module" || node.type === "module") {
      const name = node.childForFieldName("name")?.text;
      if (name && names.has(name)) {
        for (const c of node.childForFieldName("body")?.namedChildren ?? []) {
          const declared = c.type === "export_statement" ? c.childForFieldName("declaration") : null;
          for (const d of declared?.namedChildren ?? []) if (d.type === "variable_declarator") given.add(name, d.childForFieldName("name")?.type === "identifier" ? d.childForFieldName("name")!.text : ANY_MEMBER);
        }
      }
    }
    openAll(node.namedChildren, self);
  };
  const handOn = (call: Node, self?: string): void => {
    const args = call.childForFieldName("arguments")?.namedChildren ?? [];
    const cls = classOf(args[0] ?? null, self);
    const callee = call.childForFieldName("function");
    const [object, method] = callee?.type === "member_expression" ? [callee.childForFieldName("object")?.text, callee.childForFieldName("property")?.text] : [];
    if (object === "Object" || object === "Reflect") {
      if (!cls) return;
      if (method === "assign") for (const a of args.slice(1)) for (const k of literalKeys(a)) given.add(cls, k);
      else if (method === "defineProperties") for (const k of literalKeys(args[1] ?? null)) given.add(cls, k);
      else if (method === "defineProperty") given.add(cls, keyText(args[1]) ?? ANY_MEMBER);
      else if (method === "setPrototypeOf") given.add(cls, ANY_MEMBER);
      return;
    }
    const handed = new Set(args.flatMap((a) => (a.type === "array" ? a.namedChildren : [a])).flatMap((a) => classOf(a, self) ?? []));
    // A library that is handed one class alone (`register(Warmup)`) knows no other class of the file.
    if (handed.size > 1 || (callee?.type === "identifier" && functions.has(callee.text))) for (const c of handed) given.add(c, ANY_MEMBER);
  };

  for (const top of tree.rootNode.namedChildren) {
    const declared = top.type === "export_statement" ? top.childForFieldName("declaration") ?? top : top;
    if (/function_declaration$/.test(declared.type)) functions.add(declared.childForFieldName("name")?.text ?? "");
    else if (declared.type === "lexical_declaration" || declared.type === "variable_declaration") {
      for (const d of declared.namedChildren) if (/function/.test(d.childForFieldName("value")?.type ?? "")) functions.add(d.childForFieldName("name")?.text ?? "");
    }
  }
  openAll(tree.rootNode.namedChildren);
  for (let next = open.pop(); next; next = open.pop()) read(...next);
  // `@decorated class Decor {}`, `@decorated(Kit)`: by the function the decorator runs, not by what it is handed.
  for (const c of classes) if (c.decorators.some((d) => functions.has(/[\w$]+/.exec(d)?.[0] ?? ""))) given.add(c.name, ANY_MEMBER);
  given.state(classes);
}
