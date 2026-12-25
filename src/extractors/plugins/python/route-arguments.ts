import type { Node } from "web-tree-sitter";
import { stripQuotes } from "../../shared/node-helpers.js";
import type { GuardAttr } from "../../shared/route-metadata.js";
import { collapse } from "./di.js";
import { PY_NAME } from "./identifiers.js";

// How the Python route readers read a call's arguments and a decorator: shared by `routes.ts` and `flask-wiring.ts`.

/** Module-level `NAME = "literal"` — what a `prefix=prefix` keyword names. */
export function collectModuleStrings(root: Node): Map<string, string> {
  const out = new Map<string, string>();
  for (const stmt of root.namedChildren) {
    if (stmt.type !== "expression_statement") continue;
    const assignment = stmt.namedChild(0);
    if (assignment?.type !== "assignment") continue;
    const left = assignment.childForFieldName("left");
    const right = assignment.childForFieldName("right");
    if (left?.type === "identifier" && right?.type === "string") out.set(left.text, stripQuotes(right.text));
  }
  return out;
}

/** A keyword argument's string value: a literal, or a module constant it names. Undefined when absent, null when unknowable. */
export function stringKeyword(args: Node, name: string, consts: ReadonlyMap<string, string>): string | null | undefined {
  const value = keywordArg(args, name);
  if (!value) return undefined;
  if (value.type === "string") return stringValue(value.text, consts);
  if (value.type === "identifier" && consts.has(value.text)) return consts.get(value.text)!;
  return null;
}

/**
 * A string literal's value: `"/clubs"`, `r"/clubs"`, and an f-string over module
 * constants (`f"{base_prefix}/kits"`); null when an interpolation is not one.
 */
export function stringValue(text: string, consts: ReadonlyMap<string, string>): string | null {
  const prefix = /^[rRbBuUfF]{0,2}/.exec(text)![0];
  const body = stripQuotes(text.slice(prefix.length));
  if (!/f/i.test(prefix)) return body;
  let unknown = false;
  const out = body.replace(/\{([^{}]*)\}/g, (_, name: string) => {
    const v = consts.get(name.trim());
    if (v === undefined) unknown = true;
    return v ?? "";
  });
  return unknown ? null : out;
}

/** The non-keyword arguments inside an `argument_list`. */
export function positionalArgs(args: Node): Node[] {
  return args.namedChildren.filter((c) => c.type !== "keyword_argument" && c.type !== "comment");
}

/** First non-keyword argument inside an `argument_list`. */
export function firstPositionalArg(args: Node): Node | null {
  for (const child of args.namedChildren) {
    if (child.type !== "keyword_argument" && child.type !== "comment") return child;
  }
  return null;
}

/** The `value` node of `name=…` in an argument list, or null. */
export function keywordArg(args: Node, name: string): Node | null {
  for (const child of args.namedChildren) {
    if (child.type !== "keyword_argument") continue;
    if (child.childForFieldName("name")?.text !== name) continue;
    return child.childForFieldName("value");
  }
  return null;
}

/** Value of `name="literal"` in an argument list, or null if absent/non-literal. */
export function literalKeywordArg(args: Node, name: string): string | null {
  const value = keywordArg(args, name);
  return value?.type === "string" ? stripQuotes(value.text) : null;
}

/** Root identifier of an attribute chain: `auth.router` → "auth"; `x` → "x". */
export function rootIdentifier(node: Node): string | null {
  let current: Node | null = node;
  while (current && current.type === "attribute") current = current.childForFieldName("object");
  return current?.type === "identifier" ? current.text : null;
}

/** Leaf name of a decorator's callee, or of a callable in a list: `auth.login_required` → login_required, `jwt_required()` → jwt_required. */
function calleeName(callee: Node | null): string | null {
  const target = callee?.type === "call" ? callee.childForFieldName("function") : callee;
  if (target?.type === "attribute") return target.childForFieldName("attribute")?.text ?? null;
  return target?.type === "identifier" ? target.text : null;
}

/**
 * String literals in an argument list or a list/tuple value, one level deep:
 * `roles_required("admin", "editor")` → both; `methods=["GET", "POST"]` → both.
 */
export function stringArgs(node: Node | null): string[] {
  const out: string[] = [];
  if (!node) return out;
  if (node.type === "string") return [stripQuotes(node.text)];
  for (const child of node.namedChildren) {
    if (child.type === "string") out.push(stripQuotes(child.text));
    else if (child.type === "list" || child.type === "tuple") {
      for (const item of child.namedChildren) if (item.type === "string") out.push(stripQuotes(item.text));
    }
  }
  return out;
}

/** Identifiers in a list/tuple argument: `permission_classes([IsAuthenticated, IsAdmin])`. */
export function identifierArgs(args: Node | null): string[] {
  const out: string[] = [];
  for (const child of args?.namedChildren ?? []) {
    const items = child.type === "list" || child.type === "tuple" ? child.namedChildren : [child];
    for (const item of items) if (item.type === "identifier" || item.type === "attribute") out.push(item.text);
  }
  return out;
}

export function joinPrefix(prefix: string, path: string): string {
  if (!prefix) return path;
  if (prefix.endsWith("/") && path.startsWith("/")) return prefix + path.slice(1);
  return prefix + path;
}

/**
 * A decorator that guards the view. Flask has no single convention, but the
 * extensions converge on `*_required` (`login_required`, `jwt_required()`,
 * `roles_required("admin")`, `permission_required("edit")`, `admin_required`)
 * and Django REST on `permission_classes([...])` / `authentication_classes([...])`.
 * Role decorators fill `roles`, class lists and permission strings `policies`,
 * JWT/authentication classes `schemes`; a bare `*_required` is a policy named
 * after itself.
 */
export function guardFromDecorator(dec: Node): GuardAttr | null {
  return guardFromCallable(dec.namedChild(0));
}

/** The same for a decorator named as a value: an item of a view's `decorators = [login_required]`. */
export function guardFromCallable(callee: Node | null): GuardAttr | null {
  const name = calleeName(callee);
  if (!callee || !name) return null;
  const args = callee.type === "call" ? callee.childForFieldName("arguments") : null;
  const text = collapse(callee.text);
  const guard = (fields: Partial<GuardAttr>): GuardAttr => ({ text, policies: [], roles: [], schemes: [], ...fields });

  if (/^jwt_(?:refresh_token_)?required$|^verify_jwt_in_request$/.test(name)) return guard({ schemes: ["jwt"] });
  if (name === "authentication_classes") return guard({ schemes: identifierArgs(args) });
  if (name === "permission_classes") return guard({ policies: identifierArgs(args) });
  if (/^roles?_(?:required|accepted)$|^requires?_roles?$/.test(name)) return guard({ roles: stringArgs(args) });
  if (/^permissions?_required$|^requires?_permissions?$/.test(name)) {
    const perms = stringArgs(args);
    return guard({ policies: perms.length > 0 ? perms : [name] });
  }
  if (/_required$|^requires?_/.test(name)) return guard({ policies: [name] });
  return null;
}

const CONVERTER = new RegExp(String.raw`<([\w.]+)(?:\([^)]*\))?:(${PY_NAME})>`, "gu");

/** Flask converters: `/x/<int:id>` → id: int. */
export function pathConverterTypes(path: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of path.matchAll(CONVERTER)) out.set(m[2]!, m[1]!);
  return out;
}

/**
 * The verbs a `methods=` keyword lists, upper-case: `["GET", "post"]`, a tuple or a set of them, and the members of
 * `http.HTTPMethod` (`HTTPMethod.DELETE`, `HTTPMethod.DELETE.value`). Empty when absent or not readable.
 */
export function listedMethods(args: Node | null): string[] {
  const value = args ? keywordArg(args, "methods") : null;
  return value ? methodNames(value) : [];
}

/** The verbs a list, tuple or set states (`listedMethods`). */
export function methodNames(list: Node): string[] {
  const out: string[] = [];
  for (const item of list.type === "string" ? [list] : list.namedChildren) {
    if (item.type === "string") out.push(stripQuotes(item.text).toUpperCase());
    else if (item.type === "attribute") {
      const member = /(?:^|\.)HTTPMethod\.([A-Z]+)(?:\.(?:value|name))?$/.exec(item.text);
      if (member) out.push(member[1]!);
    }
  }
  return out;
}
