import type { TSNode } from "../../../parsers/parser-manager.js";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { bindsTwice, declaredBefore, nearerBinder, type BinderRules } from "../../shared/nearer-binder.js";
import { patternNearerReceiver, type PatternCallName } from "../shared/antlr-calls.js";
import { namedChildren } from "../shared/ts-nodes.js";
import { scalaCollectionElement } from "./collection-element.js";
import { codeOf, scalaInitializerType } from "./di.js";
import { argumentChain } from "./value-chains.js";

/**
 * The binding nearest to a call on a name the function binds more than once: a lambda's parameter, a generator, what a
 * `case` binds, a `val` or `var` of the block. A lambda's parameter, a generator and a `case` also hide a member of the
 * class. A binding that holds the value the name already had (`club match { case club => … }`, `club = club.copy(…)`) is none.
 */

const FUNCTIONS: ReadonlySet<string> = new Set(["function_definition", "lambda_expression"]);

/** Members that hand their lambda what the value they are called on holds, one at a time. */
const CALLBACKS: ReadonlySet<string> = new Set([
  "foreach", "map", "flatMap", "filter", "filterNot", "withFilter", "exists", "forall", "find", "collect", "collectFirst", "count", "partition",
  "groupBy", "sortBy", "maxBy", "minBy", "takeWhile", "dropWhile", "span", "indexWhere", "traverse", "flatTap", "tap", "foreachEntry",
]);
/** Members that give back a value holding the same elements. */
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([
  "filter", "filterNot", "withFilter", "sortBy", "sortWith", "sorted", "reverse", "take", "drop", "takeWhile", "dropWhile", "distinct", "tail", "init",
  "toList", "toSeq", "toVector", "toSet", "toArray", "iterator", "view",
]);

const parts = (node: TSNode | null | undefined): TSNode[] => (node ? namedChildren(node).filter((c) => !c.type.endsWith("comment")) : []);
const isType = (node: TSNode | undefined): boolean => !!node && /(?:^|_)type(?:_identifier)?$/.test(node.type);
const typed = (type: TSNode): NearerReceiver => ({ type: type.text });

/** `from` as a source the linker types, unless the name it starts with is one a nearer binding holds. */
function sourced(at: TSNode, from: string, rest: Omit<NearerReceiver, "from"> = {}): NearerReceiver {
  const head = /^\w+/.exec(from)?.[0];
  return !head || (head !== "this" && nearerBinder(at, head, BINDERS)) ? {} : { from, ...rest };
}

/** The type of the class parameter the bare `name` is at `at` (`class Squad(players: List[Player])`), no property of the class; null where a function binds it, or no class around does. */
function classParameterType(at: TSNode, name: string): string | null {
  for (let from = at, scope = at.parent; scope; from = scope, scope = scope.parent) {
    if (BINDERS.bindingAt(scope, from, name)) return null;
    if (scope.type !== "class_definition") continue;
    const list = parts(scope).find((c) => c.type === "class_parameters");
    return parts(list).find((p) => p.childForFieldName("name")?.text === name)?.childForFieldName("type")?.text ?? null;
  }
  return null;
}

/** The value read as a source: a name, a path of members, or a chain of calls; null for any other expression. */
function sourceOf(value: TSNode): { from: string; member?: true } | null {
  const text = value.text;
  if (/^(?:this\.)?[a-z_]\w*$/.test(text)) return { from: text.replace(/^this\./, "") };
  if (/^(?:this\.)?[A-Za-z_]\w*(?:\.[a-z_]\w*)+$/.test(text)) return { from: text.replace(/^this\./, ""), member: true };
  if (value.type !== "call_expression") return null;
  const chain = argumentChain(text.split("\n").map(codeOf).join("\n"));
  return chain ? { from: chain.replace(/^this\./, "") } : null;
}

/** What a value states: the type it constructs, looks up or casts to, or its source. */
function valueStated(value: TSNode | undefined): NearerReceiver {
  if (!value) return {};
  const made = scalaInitializerType(value.text);
  if (made) return made.qualifier ? {} : { type: made.type };
  const source = sourceOf(value);
  const parameter = source && classParameterType(value, source.from);
  if (parameter) return { type: parameter };
  return source ? sourced(value, source.from, source.member ? { member: true } : {}) : {};
}

const elementOf = (type: string): NearerReceiver => {
  const element = scalaCollectionElement(type);
  return element ? { type: element } : {};
};

/** What the value at `node` holds, past the calls that keep its elements. */
function elementStated(node: TSNode | null | undefined): NearerReceiver {
  let at = node ?? null;
  for (;;) {
    const member: TSNode | null = at?.type === "call_expression" ? at.childForFieldName("function") : at;
    const value = member?.type === "field_expression" && KEEPS_ELEMENTS.has(member.childForFieldName("field")?.text ?? "") ? member.childForFieldName("value") : null;
    if (!value) break;
    at = value;
  }
  const source = at && sourceOf(at);
  const parameter = source && classParameterType(at!, source.from);
  if (parameter) return elementOf(parameter);
  return source ? sourced(at!, source.from, { element: true }) : {};
}

/** The value whose elements the lambda or `case` block at `lambda` is handed one by one; null where its call is no such member. */
function handedBy(lambda: TSNode): TSNode | null {
  let from = lambda;
  let at = lambda.parent;
  while (at && (at.type === "block" || at.type === "arguments")) [from, at] = [at, at.parent];
  if (at?.type === "infix_expression") {
    const [value, member, handed] = parts(at);
    return handed?.id === from.id && CALLBACKS.has(member?.text ?? "") ? value! : null;
  }
  const member = at?.type === "call_expression" ? at.childForFieldName("function") : null;
  return member?.type === "field_expression" && CALLBACKS.has(member.childForFieldName("field")?.text ?? "") ? member.childForFieldName("value") : null;
}

/** The names a pattern binds. */
function patternNames(pattern: TSNode): string[] {
  if (pattern.type === "identifier") return /^[a-z_]/.test(pattern.text) ? [pattern.text] : [];
  return parts(pattern).flatMap((c) => (isType(c) || c.type === "guard" || c.type === "field_expression" ? [] : patternNames(c)));
}

/**
 * What `pattern` states of `name`, matched against the value `whole` and `held` describe (the value itself, what an `Option`
 * holds); null where it binds no such name, or binds the very value the name had.
 */
function patternStated(pattern: TSNode, name: string, value: TSNode | null, whole: () => NearerReceiver, held: () => NearerReceiver): NearerReceiver | null {
  const children = parts(pattern);
  if (pattern.type === "identifier") return pattern.text !== name || value?.text === name ? null : whole();
  if (pattern.type === "typed_pattern" && children[0]?.text === name) return children[1] ? typed(children[1]) : {};
  if (pattern.type === "capture_pattern" && children[0]?.text === name) {
    const type = children[1]?.type === "typed_pattern" ? parts(children[1])[1] : children[1]?.type === "case_class_pattern" ? parts(children[1])[0] : undefined;
    return type && type.text !== "Some" ? typed(type) : {};
  }
  if (pattern.type === "case_class_pattern" && children[0]?.text === "Some" && children[1]?.type === "identifier") return children[1].text === name ? held() : null;
  if (!patternNames(pattern).includes(name)) return null;
  for (const child of children) {
    const stated = patternStated(child, name, null, () => ({}), () => ({}));
    if (stated) return stated;
  }
  return {};
}

/** What one enumerator of a `for` states: `club <- clubs` an element, `club = clubs.head` the value. */
function enumeratorStated(enumerator: TSNode, name: string): NearerReceiver | null {
  const [pattern, value] = parts(enumerator);
  if (!pattern || !value) return null;
  const draws = childTypes(enumerator).includes("<-");
  if (!draws) return keeps(value, name) ? null : patternStated(pattern, name, value, () => valueStated(value), () => ({}));
  // `club <- clubs.find(id)`: the value inside whatever the call declares, an effect or a collection.
  return patternStated(pattern, name, null, () => elementStated(value), () => ({}));
}

const childTypes = (node: TSNode): string[] => Array.from({ length: node.childCount }, (_, i) => node.child(i)!.type);

/** Whether `value` is the value `name` already held, or a copy of it. */
const keeps = (value: TSNode, name: string): boolean => {
  const callee = value.type === "call_expression" ? value.childForFieldName("function") : null;
  return value.text === name || (callee?.type === "field_expression" && callee.childForFieldName("field")?.text === "copy" && callee.childForFieldName("value")?.text === name);
};

const enumeratorNames = (enumerator: TSNode): string[] => {
  const pattern = parts(enumerator)[0];
  return pattern && pattern.type !== "guard" ? patternNames(pattern).filter((n) => enumeratorStated(enumerator, n) !== null) : [];
};

const isLocal = (node: TSNode): boolean => node.type === "val_definition" || node.type === "var_definition";
const localPattern = (local: TSNode): TSNode | undefined => parts(local).find((c) => c.type !== "modifiers" && c.type !== "annotation");
const localNames = (statement: TSNode): string[] => {
  const pattern = isLocal(statement) ? localPattern(statement) : undefined;
  return pattern ? patternNames(pattern) : [];
};

function localStated(local: TSNode, name: string): NearerReceiver {
  const children = parts(local);
  const at = children.findIndex((c) => c.id === localPattern(local)!.id);
  const [type, value] = isType(children[at + 1]) ? [children[at + 1], children[at + 2]] : [undefined, children[at + 1]];
  return type && children[at]!.type === "identifier" ? typed(type) : patternStated(children[at]!, name, null, () => valueStated(value), () => elementStated(value)) ?? {};
}

/** The parameter of `lambda` called `name`: its place and the type written beside it. */
function lambdaParameter(lambda: TSNode, name: string): { at: number; type?: TSNode } | null {
  const children = parts(lambda);
  const head = children[0];
  if (head?.type === "identifier") return head.text === name && children.length > 1 ? { at: 0, ...(isType(children[1]) ? { type: children[1]! } : {}) } : null;
  if (head?.type !== "bindings") return null;
  const bindings = parts(head);
  const at = bindings.findIndex((b) => parts(b)[0]?.text === name);
  return at < 0 ? null : { at, ...(parts(bindings[at])[1] ? { type: parts(bindings[at])[1]! } : {}) };
}

/** The member names a class declares: the parameters of its constructor, the values of its body. */
const memberNames = (member: TSNode): string[] => (member.type === "class_parameter" ? [member.childForFieldName("name")?.text ?? ""] : localNames(member));

/** The names a node binds, for `bindsTwice`. */
function boundNames(node: TSNode): string[] {
  switch (node.type) {
    case "parameter":
    case "binding":
      return [(node.childForFieldName("name") ?? parts(node)[0])?.text ?? ""];
    case "lambda_expression":
      return parts(node)[0]?.type === "identifier" ? [parts(node)[0]!.text] : [];
    case "enumerator":
      return enumeratorNames(node);
    case "case_clause":
      return patternNames(node.childForFieldName("pattern") ?? node);
  }
  return localNames(node);
}

const BINDERS: BinderRules<NearerReceiver> = {
  functions: FUNCTIONS,
  bindsAgain: (scope, name) => bindsTwice(scope, name, boundNames),
  hidesMembers: new Set(["lambda_expression", "for_expression", "enumerators", "case_clause"]),
  declaresMember: (scope, name) =>
    scope.type === "template_body" ? !!declaredBefore(scope, null, name, memberNames)
      : scope.type === "class_definition" && parts(scope).some((c) => c.type === "class_parameters" && !!declaredBefore(c, null, name, memberNames)),
  bindingAt(scope, from, name) {
    switch (scope.type) {
      case "function_definition": {
        for (const list of parts(scope)) {
          if (list.type !== "parameters") continue;
          const parameter = parts(list).find((p) => p.type === "parameter" && p.childForFieldName("name")?.text === name);
          if (parameter) return { type: parameter.childForFieldName("type")?.text ?? "" };
        }
        return null;
      }
      case "lambda_expression": {
        const parameter = lambdaParameter(scope, name);
        if (!parameter) return null;
        const value = parameter.type || parameter.at > 0 || parts(parts(scope)[0]).length > 1 ? null : handedBy(scope);
        return parameter.type ? typed(parameter.type) : value ? elementStated(value) : {};
      }
      case "enumerators": {
        const enumerator = declaredBefore(scope, from, name, enumeratorNames);
        return enumerator && enumeratorStated(enumerator, name);
      }
      case "for_expression": {
        const enumerators = parts(scope).find((c) => c.type === "enumerators");
        const enumerator = enumerators && from.id !== enumerators.id ? declaredBefore(enumerators, null, name, enumeratorNames) : null;
        return enumerator && enumeratorStated(enumerator, name);
      }
      case "case_clause": {
        const local = declaredBefore(scope, from, name, localNames);
        if (local) return localStated(local, name);
        const pattern = scope.childForFieldName("pattern");
        if (!pattern || from.id === pattern.id) return null;
        const block = scope.parent;
        const matched = block?.parent?.type === "match_expression" ? block.parent.childForFieldName("value") : null;
        const handed = matched || !block ? null : handedBy(block);
        return patternStated(pattern, name, matched, () => (matched ? valueStated(matched) : elementStated(handed)), () => (matched ? elementStated(matched) : {}));
      }
      case "block":
      case "indented_block": {
        const local = declaredBefore(scope, from, name, localNames);
        return local && localStated(local, name);
      }
    }
    return null;
  },
};

/** What the nearest binding of the name a call's receiver starts with states, where it is not the function's only one. */
export const scalaNearerReceiver = (site: TSNode, call: PatternCallName): NearerReceiver | null => patternNearerReceiver(site, call, BINDERS);
