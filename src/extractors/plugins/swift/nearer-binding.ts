import type { TSNode } from "../../../parsers/parser-manager.js";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { bindsTwice, declaredBefore, headIsFree, type BinderRules } from "../../shared/nearer-binder.js";
import { patternNearerReceiver, type PatternCallName } from "../shared/antlr-calls.js";
import { codeChildren } from "../shared/ts-nodes.js";
import { initializerType } from "./di.js";
import { isSwiftLibraryProperty } from "./library-types.js";
import { ELEMENT_CALLBACKS, KEEPS_ELEMENTS, callFrom } from "./local-flow.js";

/**
 * The binding nearest to a call on a name the function binds more than once: a closure's parameter, a `for` variable, what
 * `if let`, `guard let`, `while let`, a `case` or a `catch` binds, a `let` or `var` of the block. A closure's parameter or
 * captured value, a loop variable and a name out of a `case` pattern also hide a property of the type, one a library
 * superclass hands down (`view`) included. A binding that may
 * hold the very value the name already had (`if let club`, `guard let club = club`, `club ?? Club()`) is none.
 */

const FUNCTIONS: ReadonlySet<string> = new Set(["function_declaration", "init_declaration", "lambda_literal"]);
/** The bodies a type's members stand in. */
export const TYPE_BODIES: ReadonlySet<string> = new Set(["class_body", "enum_class_body"]);
const CONDITIONS: ReadonlySet<string> = new Set(["if_statement", "while_statement", "guard_statement"]);
const CALLBACKS: ReadonlySet<string> = new Set(ELEMENT_CALLBACKS.split("|"));

const isClosureType = (parameter: TSNode): boolean => parameterType(parameter)?.type === "function_type";

const parts = (node: TSNode | null | undefined): TSNode[] => (node ? codeChildren(node) : []);

/** The name a parameter binds: the last one before its type (`for club: Club` binds `club`). */
const parameterName = (parameter: TSNode): string | undefined => parts(parameter).filter((c) => c.type === "simple_identifier").at(-1)?.text;
const parameterType = (parameter: TSNode): TSNode | undefined => parts(parameter).filter((c) => c.type !== "simple_identifier" && c.type !== "attribute" && c.type !== "parameter_modifiers").at(-1);

/** Whether `value` may be the very value `name` held: the name (`club`, `club!`, `self.club`), or an operand of `??`. */
function mayKeep(value: TSNode, name: string): boolean {
  if (value.type === "simple_identifier") return value.text === name;
  if (value.type === "navigation_expression") return value.text === `self.${name}`;
  return (value.type === "postfix_expression" || value.type === "nil_coalescing_expression" || value.type === "ternary_expression" || value.type === "tuple_expression" || value.type === "value_argument") && parts(value).some((c) => mayKeep(c, name));
}

/**
 * `from` as a source the linker types, unless the name it starts with is one a nearer binding holds. In the value of `own`
 * itself (`let club = club.promoted()`) the name is the one bound outside, whatever the value's own binding adds.
 */
function sourced(at: TSNode, from: string, rest: Omit<NearerReceiver, "from"> = {}, own?: string): NearerReceiver {
  const ownValue = own !== undefined && from.split(/\W/, 1)[0] === own;
  return headIsFree(at, from, "self", ownValue ? ENCLOSING : BINDERS) ? { from, ...rest } : {};
}

/** `club`, `self.club!`: the one name a value is; undefined for any other. */
const plainName = (text: string): string | undefined => /^(?:self\s*\.\s*)?([a-z_]\w*)\s*[!?]?$/.exec(text)?.[1];

/** `club.squad`, `self.club!.squad`: a path of members read off a name, spelled for `NearerReceiver.from`; null for any other. */
function memberPath(text: string): string | null {
  const path = text.replace(/[!?\s]/g, "").replace(/^self\./, "");
  return /^[a-z_]\w*(?:\.[a-z_]\w*)+$/.test(path) ? path : null;
}

/** What a value states: the type it constructs or casts to, the call it is, the name it is. */
function valueStated(value: TSNode | undefined, own?: string): NearerReceiver {
  if (!value) return {};
  const text = value.text;
  const made = initializerType(text);
  if (made) return made.type && !made.qualifier ? { type: made.type } : {};
  const name = plainName(text);
  if (name) return sourced(value, name);
  const path = memberPath(text);
  if (path) return sourced(value, path, { member: true }, own);
  const call = callFrom(text, true);
  return call ? sourced(value, call.from, call.awaited ? { awaited: true } : {}, own) : {};
}

/** The element of the collection `node` is, past the calls that keep its elements. */
function elementStated(node: TSNode | undefined): NearerReceiver {
  let at = node;
  for (let target = keptTarget(at); target; target = keptTarget(at)) at = target;
  if (!at) return {};
  const name = plainName(at.text);
  const from = name ?? memberPath(at.text);
  if (from) return sourced(at, from, { element: true });
  const call = callFrom(at.text, true);
  return call ? sourced(at, call.from, { ...(call.awaited ? { awaited: true } : {}), element: true }) : {};
}

/** `clubs` of `clubs.filter { … }` or `clubs.lazy`: what a call or member that keeps the elements is read off; null for any other. */
function keptTarget(node: TSNode | undefined): TSNode | null {
  const member = node?.type === "call_expression" ? node.namedChild(0) : node;
  return member?.type === "navigation_expression" && KEEPS_ELEMENTS.has(memberName(member) ?? "") ? member.childForFieldName("target") : null;
}

const memberName = (navigation: TSNode): string | undefined => navigation.childForFieldName("suffix")?.childForFieldName("suffix")?.text;

/** The names the members of a class body or a file declare, a function's with `()`. */
const memberNames = (member: TSNode): string[] =>
  member.type === "function_declaration" ? [`${parts(member).find((c) => c.type === "simple_identifier")?.text}()`]
    : member.type === "property_declaration" ? parts(member).flatMap((c) => (c.type === "pattern" ? [c.text] : [])) : [];

/** The type the one function `name` around `closure` declares for parameter `at` of the closure it takes (`func enqueue(_ work: (Club) -> Void)`). */
function declaredFor(closure: TSNode, name: string, at: number): NearerReceiver {
  for (let scope = closure.parent; scope; scope = scope.parent) {
    if (scope.type !== "class_body" && scope.type !== "source_file") continue;
    const fn = declaredBefore(scope, null, `${name}()`, memberNames);
    if (!fn) continue;
    const taken = declaredBefore(scope, fn, `${name}()`, memberNames) ? [] : parts(fn).filter((p) => p.type === "parameter" && isClosureType(p));
    if (taken.length !== 1) return {};
    const own = parts(parameterType(taken[0]!))[0];
    // `@Sendable (Club) async -> Void`: the grammar reads the parameter list as the attribute's arguments.
    const listed = own?.type === "tuple_type" ? parts(own) : parts(parts(parts(taken[0]!).find((c) => c.type === "type_modifiers")).at(-1)).slice(1);
    return listed[at] ? { type: listed[at].text } : {};
  }
  return {};
}

/** What the closure parameter at `at` is handed: the element of the collection its call is made on, the observed object itself, what the called function of this file declares. */
function handedTo(closure: TSNode, at: number, name: string): NearerReceiver | null {
  let call = closure.parent;
  while (call && (call.type === "value_argument" || call.type === "value_arguments" || call.type === "call_suffix")) call = call.parent;
  const callee = call?.type === "call_expression" ? call.namedChild(0) : null;
  if (callee?.type === "simple_identifier") return declaredFor(closure, callee.text, at);
  const method = callee?.type === "navigation_expression" ? memberName(callee) : undefined;
  const target = callee?.childForFieldName("target") ?? undefined;
  if (method && target?.text === "self") return declaredFor(closure, method, at);
  // `club.observe(\.rank) { club, _ in … }`: a key path is observed on the object the closure is handed.
  if (method === "observe" && at === 0 && call!.descendantsOfType("key_path_expression").length > 0) return target && mayKeep(target, name) ? null : valueStated(target);
  if (!method || !CALLBACKS.has(method)) return {};
  const pairs = method === "sorted" || method === "sort" || method === "min" || method === "max";
  return (method === "reduce" ? at === 1 : at === 0 || pairs) ? elementStated(target) : {};
}

/** What a `case` or `catch` pattern states of `name`: the type it is cast to (`let club as Club`); null where it binds no such name. */
function patternStated(pattern: TSNode, name: string): NearerReceiver | null {
  const names = pattern.descendantsOfType("simple_identifier").filter((n) => n?.text === name && n.parent?.type === "pattern");
  const bound = names.find((n) => {
    for (let p = n!.parent; p; p = p.parent) {
      if (parts(p).some((c) => c.type === "value_binding_pattern")) return true;
      if (p.id === pattern.id) return false;
    }
    return false;
  });
  if (!bound) return null;
  for (let p = bound.parent; p; p = p.parent) {
    // Behind the name: in `case Goal.scored(let club)` the type before the case is the enum's.
    const cast = parts(p).at(-1);
    if (cast?.type === "user_type") return { type: cast.text };
    if (p.id === pattern.id) break;
  }
  return payloadStated(bound);
}

/** The names the `let` of a pattern binds out of the case it stands before (`club` of `case let .shown(club, _)`), nested cases included. */
function namesOutOfCase(binder: TSNode): TSNode[] {
  const whole = binder.parent;
  if (!whole || whole.type === "property_declaration") return [];
  const following = caseParts(whole, binder).filter((c) => c.startIndex > binder.startIndex);
  // `case let club as Club`: the cast types the name, as a local of the case's body.
  if (following[0]?.type === "pattern" && following.at(-1)?.type === "user_type") return [];
  return following.filter((c) => c.type === "pattern")
    .flatMap((c) => c.descendantsOfType("simple_identifier").flatMap((n) => (n?.parent?.type === "pattern" && parts(n.parent).at(-1)?.id === n.id ? [n] : [])));
}

/**
 * The nodes of the case pattern `at` is a part of: all of a `pattern` node's, and in a condition, whose cases the grammar
 * lays flat (`if case let .shown(club) = goal, let cup`), those no `=` or `case` parts from it.
 */
function caseParts(whole: TSNode, at: TSNode): TSNode[] {
  const children = parts(whole);
  if (whole.type === "pattern") return children;
  const text = whole.text;
  const joined = (from: number, to: number): boolean => !/=|\bcase\b/.test(text.slice(from - whole.startIndex, to - whole.startIndex));
  return children.filter((c) => c.id === at.id || (c.endIndex <= at.startIndex ? joined(c.endIndex, at.startIndex) : joined(at.endIndex, c.startIndex)));
}

/** What the condition `if case let .shown(club) = goal` binds `name` to in its part `pattern`, the `let` standing before the case; null where it does not. */
function conditionPatternStated(statement: TSNode, pattern: TSNode, name: string): NearerReceiver | null {
  if (!pattern.descendantsOfType("simple_identifier").some((n) => n?.text === name)) return null;
  const binder = caseParts(statement, pattern).find((c) => c.type === "value_binding_pattern" && c.startIndex < pattern.startIndex);
  const bound = binder && namesOutOfCase(binder).find((n) => n.text === name);
  return bound ? payloadStated(bound) : null;
}

const enumCases = new WeakMap<object, Map<string, string[] | null>>();

/** The type of the associated value `bound` takes out of a case (`case .shown(let club)`), where one enum of the file declares a case of that name. */
function payloadStated(bound: TSNode): NearerReceiver {
  const item = bound.parent;
  const whole = item?.parent;
  if (!whole || !item || (whole.type !== "pattern" && !CONDITIONS.has(whole.type)) || parts(item).at(-1)?.id !== bound.id) return {};
  const siblings = caseParts(whole, item);
  const label = siblings.find((c) => c.type === "simple_identifier");
  const items = siblings.filter((c) => c.type === "pattern");
  let cases = enumCases.get(bound.tree);
  if (!cases) {
    enumCases.set(bound.tree, (cases = new Map()));
    for (const entry of bound.tree.rootNode.descendantsOfType("enum_entry")) {
      const children = parts(entry);
      children.forEach((child, i) => {
        if (child.type !== "simple_identifier") return;
        const types = children[i + 1]?.type === "enum_type_parameters" ? parts(children[i + 1]).filter((c) => c.type !== "simple_identifier").map((c) => c.text) : [];
        cases!.set(child.text, cases!.has(child.text) ? null : types);
      });
    }
  }
  const types = label ? cases.get(label.text) : undefined;
  const type = types?.length === items.length ? types[items.findIndex((c) => c.id === item.id)] : undefined;
  return type ? { type: type.replace(/^(?:any|some)\s+/, "") } : {};
}

/** What the conditions of an `if`, `while` or `guard` that end before `before` bind `name` to: the last one that binds it. */
function conditionStated(statement: TSNode, before: number, name: string): NearerReceiver | null {
  const children = parts(statement);
  let stated: NearerReceiver | null = null;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.endIndex > before || child.type === "statements" || child.type === "else") break;
    const next = children[i + 1];
    if (child.type === "pattern") {
      // `case .some(let club) = maybe`: the value the optional holds.
      const bound = patternStated(child, name) ?? conditionPatternStated(statement, child, name);
      // In the value the pattern takes apart, its names are not bound yet.
      const value = children.slice(i + 1).find((c) => c.type !== "pattern" && c.type !== "user_type");
      if (!bound || (value && value.endIndex > before)) continue;
      const optional = children[i - 1]?.text === "some";
      if (next?.type === "user_type") stated = { type: next.text };
      else if (!(optional && value && mayKeep(value, name))) stated = optional ? valueStated(value, name) : bound;
    } else if (child.type === "value_binding_pattern" && next?.type === "simple_identifier" && next.text === name) {
      const value: TSNode | undefined = children[i + 2];
      if (value && (value.type === "type_annotation" || value.endIndex > before)) return value.type === "type_annotation" ? { type: value.namedChild(0)?.text ?? "" } : stated;
      // `if let club`, `if let club = club`: the value the name had.
      const shorthand = !value || value.type === "statements" || value.type === "else" || value.type === "value_binding_pattern" || !/^\s*=/.test(statement.text.slice(next.endIndex - statement.startIndex));
      if (!shorthand && !mayKeep(value, name)) stated = valueStated(value, name);
    }
  }
  return stated;
}

/** The plain names a statement of a block binds for what follows it. */
function namesAfter(statement: TSNode): string[] {
  if (statement.type === "property_declaration") {
    const value = parts(statement).at(-1);
    return parts(statement).filter((c) => c.type === "pattern").flatMap((p) => p.descendantsOfType("simple_identifier").flatMap((n) => (n && !(value && mayKeep(value, n.text)) ? [n.text] : [])));
  }
  if (statement.type !== "guard_statement") return [];
  const names = statement.descendantsOfType("simple_identifier").flatMap((n) => (n && (n.parent?.id === statement.id || n.parent?.type === "pattern") ? [n.text] : []));
  return [...new Set(names)].filter((n) => conditionStated(statement, statement.endIndex, n) !== null);
}

function declarationStated(statement: TSNode, name: string): NearerReceiver {
  if (statement.type === "guard_statement") return conditionStated(statement, statement.endIndex, name) ?? {};
  const children = parts(statement);
  const at = children.findIndex((c) => c.type === "pattern");
  if (children[at]?.namedChildCount !== 1 || children[at]!.text !== name) return {};
  const annotation = children[at + 1]?.type === "type_annotation" ? children[at + 1]!.namedChild(0) : null;
  return annotation ? { type: annotation.text } : valueStated(children[at + 1], name);
}

/** The value a closure captures under a name of its own (`{ [club = squad.first] in … }`); null for `[club]`, `[weak self]` and one that may be what the name held. */
function capturedValue(item: TSNode): { name: string; value: TSNode } | null {
  const [name, value] = parts(item).filter((c) => c.type !== "ownership_modifier");
  return name?.type === "simple_identifier" && value && !mayKeep(value, name.text) ? { name: name.text, value } : null;
}

/**
 * The names a node binds, for `bindsTwice`. One a case pattern binds is counted at its `let` as well as at itself, so the
 * pattern is the nearest binding also where it is the function's only one: nothing else states that the name is no property.
 */
function boundNames(node: TSNode): string[] {
  switch (node.type) {
    case "parameter":
    case "lambda_parameter":
      return [parameterName(node) ?? ""];
    case "pattern":
      return parts(node).filter((c) => c.type === "simple_identifier").map((c) => c.text);
    case "value_binding_pattern": {
      const names = namesOutOfCase(node).map((n) => n.text);
      return names.length === 0 && node.nextNamedSibling?.type === "simple_identifier" ? [node.nextNamedSibling.text] : names;
    }
    case "capture_list_item":
      return [capturedValue(node)?.name ?? ""];
  }
  return [];
}

const BINDERS: BinderRules<NearerReceiver> = {
  functions: FUNCTIONS,
  bindsAgain: (scope, name) => bindsTwice(scope, name, boundNames),
  hidesMembers: new Set(["lambda_literal", "for_statement"]),
  declaresMember: (scope, name) =>
    TYPE_BODIES.has(scope.type) && (isSwiftLibraryProperty(name) || !!declaredBefore(scope, null, name, memberNames)),
  bindingAt(scope, from, name) {
    switch (scope.type) {
      case "function_declaration":
      case "init_declaration": {
        const parameter = parts(scope).find((c) => c.type === "parameter" && parameterName(c) === name);
        return parameter ? { type: parameterType(parameter)?.text ?? "" } : null;
      }
      case "lambda_literal": {
        const list = parts(parts(scope).find((c) => c.type === "lambda_function_type")).find((c) => c.type === "lambda_function_type_parameters");
        const parameters = parts(list).filter((c) => c.type === "lambda_parameter");
        const at = parameters.findIndex((p) => parameterName(p) === name);
        if (at < 0) {
          if (from.type === "capture_list") return null;
          const captured = parts(parts(scope).find((c) => c.type === "capture_list")).map(capturedValue).find((c) => c?.name === name);
          return captured ? valueStated(captured.value, name) : null;
        }
        const type = parameterType(parameters[at]!);
        return type ? { type: type.text } : handedTo(scope, at, name);
      }
      case "for_statement": {
        const [pattern, collection] = parts(scope);
        if (!pattern || from.id === pattern.id || from.id === collection?.id) return null;
        if (!pattern.descendantsOfType("simple_identifier").some((n) => n?.text === name && n.parent?.type === "pattern")) return null;
        if (/^(?:case\s+)?(?:let\s+|var\s+)?\w+\??$/.test(pattern.text)) return elementStated(collection);
        const member = collection?.type === "call_expression" ? collection.namedChild(0) : null;
        const second = parts(pattern)[1]?.text === name && parts(pattern).length === 2;
        return second && member?.type === "navigation_expression" && memberName(member) === "enumerated" ? elementStated(member.childForFieldName("target") ?? undefined) : {};
      }
      case "if_statement":
      case "while_statement": {
        const otherwise = parts(scope).find((c) => c.type === "else");
        return otherwise && from.startIndex >= otherwise.startIndex ? null : conditionStated(scope, from.startIndex, name);
      }
      case "guard_statement":
        return from.type === "statements" ? null : conditionStated(scope, from.startIndex, name);
      case "catch_block":
      case "switch_entry": {
        if (from.type !== "statements") return null;
        for (const p of parts(scope)) {
          const stated = p.type === "pattern" || p.type === "switch_pattern" ? patternStated(p, name) : null;
          // `case let .some(club)`: the value the optional holds.
          const held = stated && /^\s*(?:let\s+|var\s+)?(?:Optional\s*)?\.some\s*\(\s*(?:let\s+|var\s+)?\w+\s*\)$/.test(p.text) ? parts(scope.parent)[0] : undefined;
          if (stated) return !held ? stated : mayKeep(held, name) ? null : valueStated(held);
        }
        return null;
      }
      case "statements": {
        const declaration = declaredBefore(scope, from, name, namesAfter);
        return declaration ? declarationStated(declaration, name) : null;
      }
    }
    return null;
  },
};

/**
 * What the function around `site` binds `name` to itself at that place: a bare call there runs what that binding holds, no
 * member, file-level function or import of the name. Null where it binds none, or one that may hold the value the name already
 * had (`if let onGoal`).
 */
export function boundAround(site: TSNode, name: string): NearerReceiver | null {
  for (let from = site, scope = site.parent; scope && !TYPE_BODIES.has(scope.type); from = scope, scope = scope.parent) {
    const bound = BINDERS.bindingAt(scope, from, name);
    if (bound) return bound;
  }
  return null;
}

/** The bindings around a site alone. */
const ENCLOSING: BinderRules<NearerReceiver> = { ...BINDERS, bindsAgain: undefined };

/** What the nearest binding of the name a call's receiver starts with states, where it is not the function's only one. */
export const swiftNearerReceiver = (site: TSNode, call: PatternCallName): NearerReceiver | null => patternNearerReceiver(site, call, BINDERS);
