import type { Node } from "web-tree-sitter";
import type { DeclaredReceiver } from "../../../types/analysis.js";
import { declaredBefore } from "../../shared/nearer-binder.js";

/**
 * The one declaration a call's receiver reads in Java, by the scopes of the syntax tree: a local, a parameter, a loop, `catch` or
 * resource variable, a field of the class around the call. Where a binding states no type (`var`, an untyped lambda parameter), or
 * one this file does not show may be nearer (a pattern variable, an inherited field), nothing is known, and nothing is stated.
 */

interface Declaration {
  type: Node | null;
}
/** The name is bound here, or may be, and what to is not read. */
const UNREAD: Declaration = { type: null };

/** The bodies whose declarations are members: they hold for the whole body, whatever their order. */
const BODIES: ReadonlySet<string> = new Set(["class_body", "enum_body", "interface_body", "annotation_type_body"]);

const nameOf = (node: Node | null | undefined): string | undefined => node?.childForFieldName("name")?.text;
/** The names a local, a field or a constant declares. */
const declaredNames = (node: Node): string[] =>
  node.type === "local_variable_declaration" || node.type === "field_declaration" || node.type === "constant_declaration"
    ? node.namedChildren.flatMap((c) => (c.type === "variable_declarator" ? [nameOf(c) ?? ""] : [])) : [];
/** The names the statements of a `case` declare: a later `case` still sees them. */
const namesOfGroup = (group: Node): string[] => (group.type === "switch_block_statement_group" ? group.namedChildren.flatMap(declaredNames) : []);

const typed = (declaration: Node): Declaration => ({ type: declaration.childForFieldName("type") });

/** The parameter `name` of `list`; undefined where none has the name. */
function parameter(list: Node | null, name: string): Declaration | undefined {
  if (!list) return undefined;
  if (list.type === "identifier") return list.text === name ? UNREAD : undefined;
  for (const p of list.namedChildren) {
    if (p.type === "identifier" ? p.text === name : p.type === "spread_parameter" && p.namedChildren.some((c) => nameOf(c) === name)) return UNREAD;
    if (p.type === "formal_parameter" && nameOf(p) === name) return typed(p);
  }
  return undefined;
}

/** The member `name` of a class body, a record's components included. */
function memberOf(body: Node, name: string): Declaration | undefined {
  const holder = body.type === "enum_body" ? body.namedChildren.find((c) => c.type === "enum_body_declarations") : body;
  const field = holder && declaredBefore(holder, null, name, declaredNames);
  if (field) return typed(field);
  return body.parent?.type === "record_declaration" ? parameter(body.parent.childForFieldName("parameters"), name) : undefined;
}

/** Whether a class body may hold members its text does not show: it has a base, or is one written in place (`new Bay() { … }`). */
const inherits = (body: Node): boolean =>
  body.parent?.type === "object_creation_expression" || !!body.parent?.namedChildren.some((c) => c.type === "superclass" || c.type === "super_interfaces" || c.type === "extends_interfaces");

/** What `scope` declares `name` as for code inside its child `from`; undefined where it does not. */
function declaredIn(scope: Node, from: Node, name: string): Declaration | undefined {
  switch (scope.type) {
    case "block":
    case "constructor_body":
    case "switch_block_statement_group": {
      const local = declaredBefore(scope, from, name, declaredNames);
      return local ? typed(local) : undefined;
    }
    case "switch_block":
      return declaredBefore(scope, from, name, namesOfGroup) ? UNREAD : undefined;
    case "for_statement": {
      const init = scope.childrenForFieldName("init").find((c) => c && declaredNames(c).includes(name));
      return init ? typed(init) : undefined;
    }
    case "enhanced_for_statement":
      return nameOf(scope) === name && from.id === scope.childForFieldName("body")?.id ? typed(scope) : undefined;
    case "lambda_expression":
    case "method_declaration":
    case "constructor_declaration":
      return parameter(scope.childForFieldName("parameters"), name);
    case "catch_clause": {
      const caught = scope.namedChildren.find((c) => c.type === "catch_formal_parameter");
      const types = nameOf(caught) === name ? caught!.namedChildren.find((c) => c.type === "catch_type")?.namedChildren : undefined;
      return types ? { type: types.length === 1 ? types[0]! : null } : undefined;
    }
    case "try_with_resources_statement": {
      if (from.type === "catch_clause" || from.type === "finally_clause") return undefined;
      const resource = scope.childForFieldName("resources")?.namedChildren.find((r) => nameOf(r) === name);
      return resource ? (from.type === "block" ? typed(resource) : UNREAD) : undefined;
    }
  }
  return undefined;
}

const patterns = new WeakMap<object, Map<number, Set<string>>>();

/** Whether a pattern anywhere in `member` binds `name` (`o instanceof Kit kit`, `case Tray(var kit)`): how far such a name reaches is a matter of flow, not of blocks. */
function bindsPattern(member: Node, name: string): boolean {
  let ofTree = patterns.get(member.tree);
  if (!ofTree) patterns.set(member.tree, (ofTree = new Map()));
  let names = ofTree.get(member.id);
  if (!names) {
    ofTree.set(member.id, (names = new Set()));
    for (const node of member.descendantsOfType(["instanceof_expression", "type_pattern", "record_pattern_component"])) {
      const bound = node!.type === "instanceof_expression" ? nameOf(node) : node!.namedChildren.filter((c) => c.type === "identifier").pop()?.text;
      if (bound) names.add(bound);
    }
  }
  return names.has(name);
}

/** The declaration `name` reads at `site`, `own` a member of the instance (`this.kit`); null where nothing certain is known. */
function declarationAt(site: Node, name: string, own: boolean): Declaration | null {
  for (let from = site, scope = site.parent; scope; from = scope, scope = scope.parent) {
    if (!BODIES.has(scope.type)) {
      // `Kit kit = open(), spare = kit.copy()`: the call stands in the declaration itself.
      if (!own && declaredNames(from).includes(name)) return null;
      const local = own ? undefined : declaredIn(scope, from, name);
      if (local) return local;
      continue;
    }
    if (!own && bindsPattern(from, name)) return null;
    const member = memberOf(scope, name);
    if (member || own || inherits(scope)) return member ?? null;
  }
  return null;
}

/** A type written through a package or an outer class, without its arguments and array brackets (`org.example.gear.Kit`); null for a bare one. */
function pathOf(type: Node | null): string | null {
  let named = type;
  while (named && (named.type === "array_type" || named.type === "generic_type")) named = named.type === "array_type" ? named.childForFieldName("element") : named.namedChildren[0] ?? null;
  const text = named?.type === "scoped_type_identifier" ? named.text.replace(/\s/g, "") : "";
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(text) ? text : null;
}

/** The hook `CallExtractionHooks.declaredReceiverAt` of Java. */
export function javaDeclaredReceiver(site: Node, callName: string): DeclaredReceiver | null {
  const head = /^(this\.)?([A-Za-z_$][\w$]*)[[.]/.exec(callName);
  if (!head || head[2] === "this" || head[2] === "super") return null;
  const path = pathOf(declarationAt(site, head[2]!, !!head[1])?.type ?? null);
  return path ? { path } : null;
}
