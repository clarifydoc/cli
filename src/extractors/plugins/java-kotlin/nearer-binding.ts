import type { Node } from "web-tree-sitter";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { declaredBefore, nearerBinder, receiverHead, type BinderRules } from "../../shared/nearer-binder.js";
import { classOf, javaVariables, jvmRules, kotlinVariables } from "./element-types.js";
import { extractLocalTypes, kotlinTypeChild } from "./functions-classes.js";

type JkLang = "java" | "kotlin";

/**
 * The binding nearest to a call on a name the method binds more than once: a lambda's parameter, a loop variable, a `val` of
 * an inner block, a member or parameter of an object written in the body. What an untyped lambda parameter or loop variable
 * is handed is read with the method's other element facts (`ElementFacts.headOf`), so it states `{}` here.
 */

const FUNCTIONS: ReadonlySet<string> = new Set([
  "function_declaration", "anonymous_function", "secondary_constructor", "method_declaration", "constructor_declaration", "compact_constructor_declaration",
]);
/** Kotlin operators other than the collections' own that hand their lambda an `it`; any other lambda may take a receiver instead, and its `it` be the outer one. */
const HANDS_IT: ReadonlySet<string> = new Set(["let", "also", "takeIf", "takeUnless", "use"]);
/** Steps that hand back the value they are called on (`copy`: another of its data class), and calls that hand back their argument. */
const KEEPS_TYPE: ReadonlySet<string> = new Set(["also", "apply", "takeIf", "takeUnless", "copy"]);
const KEEPS_ARGUMENT: ReadonlySet<string> = new Set(["requireNotNull", "checkNotNull"]);

const nameIn = (node: Node | null | undefined): string | undefined => node?.namedChildren.find((c) => c.type === "simple_identifier")?.text;
/** A type as written, where a member call can land on it. */
export const statedType = (type: string | null | undefined): NearerReceiver => {
  const cls = type ? classOf(type) : null;
  return cls ? { type: cls } : {};
};
/** The type `variables` states of `name`; null where none of them is `name`. */
const statedOf = (variables: ReadonlyArray<[name: string | undefined, type: string | undefined]>, name: string): NearerReceiver | null => {
  const own = variables.find(([n]) => n === name);
  return own ? statedType(own[1]) : null;
};

/** What the parameter `name` of a function, a method or a lambda is written as; null where none of them has the name. */
function parameterStated(list: Node | null | undefined, name: string): NearerReceiver | null {
  if (!list) return null;
  if (list.type === "identifier") return list.text === name ? {} : null;
  for (const p of list.namedChildren) {
    switch (p.type) {
      case "identifier":
        if (p.text === name) return {};
        break;
      case "formal_parameter":
        if (p.childForFieldName("name")?.text === name) return statedType(p.childForFieldName("type")?.text);
        break;
      case "spread_parameter":
        if (p.namedChildren.find((c) => c.type === "variable_declarator")?.childForFieldName("name")?.text === name) return {};
        break;
      case "parameter":
      case "variable_declaration":
        if (nameIn(p) === name) return statedType(kotlinTypeChild(p)?.text);
        break;
      case "multi_variable_declaration":
        for (const v of p.namedChildren) if (nameIn(v) === name) return statedType(kotlinTypeChild(v)?.text);
        break;
      // `fun(club) { … }`: a parameter without a type, which the grammar reports as an error.
      case "ERROR":
        if (nameIn(p) === name) return {};
        break;
    }
  }
  return null;
}

/** Whether a Kotlin lambda without a parameter list is handed an `it`. */
function handsIt(lambda: Node): boolean {
  const call = lambda.parent?.type === "annotated_lambda" ? lambda.parent.parent?.parent : null;
  const callee = call?.type === "call_expression" ? call.child(0) : null;
  const suffix = callee?.type === "navigation_expression" ? callee.namedChildren[callee.namedChildCount - 1] : null;
  const method = suffix?.type === "navigation_suffix" ? nameIn(suffix) : undefined;
  return method !== undefined && (HANDS_IT.has(method) || jvmRules("kotlin").callbacks.has(method));
}

/** Whether `value` is still of the type `name` holds: `club ?: return`, `club!!`, `club.also { … }`, `requireNotNull(club)`, `if (x) club else load()`. */
function keepsType(value: Node | null | undefined, name: string): boolean {
  if (!value) return false;
  switch (value.type) {
    case "simple_identifier":
      return value.text === name;
    case "elvis_expression":
    case "parenthesized_expression":
      return keepsType(value.namedChildren[0], name);
    case "postfix_expression":
      return value.text.endsWith("!!") && keepsType(value.namedChildren[0], name);
    case "call_expression": {
      let callee = value.child(0);
      if (callee?.type === "navigation_expression") return KEEPS_TYPE.has(nameIn(callee.namedChildren[callee.namedChildCount - 1]) ?? "") && keepsType(callee.child(0), name);
      // `requireNotNull(club) { "none" }`: the lambda trails the call.
      const call = callee?.type === "call_expression" ? callee : value;
      callee = call.child(0);
      const args = call.namedChildren.find((c) => c.type === "call_suffix")?.namedChildren.find((c) => c.type === "value_arguments");
      return KEEPS_ARGUMENT.has(callee?.text ?? "") && keepsType(args?.namedChildren[0]?.namedChildren[0], name);
    }
    case "if_expression":
    case "when_expression":
      return value.namedChildren.some((c) => keepsType(c.type === "when_entry" ? c.namedChildren[c.namedChildCount - 1] : c.type === "control_structure_body" ? c : null, name));
    case "control_structure_body":
    case "statements":
      return keepsType(value.namedChildren[value.namedChildCount - 1], name);
  }
  return false;
}

const initializerOf = (declaration: Node): Node | null | undefined => declaration.children[declaration.children.findIndex((c) => c.type === "=") + 1];

/** What a local or a member declaration states of `name`: its type, or the call or member read it is initialized from. */
function declarationStated(declaration: Node, name: string, language: JkLang): NearerReceiver {
  if (declaration.type === "field_declaration") return statedOf(javaVariables(declaration), name) ?? {};
  const facts = extractLocalTypes(declaration, language).filter((l) => l.name === name);
  const fact = facts.length === 1 ? facts[0]! : null;
  if (!fact || fact.fromIndex !== undefined || fact.qualifier) return {};
  if (fact.type) return { type: fact.type };
  const head = /^[A-Za-z_$][\w$]*/.exec(fact.from ?? "")?.[0];
  if (!fact.from || !head) return {};
  // A source that starts with a name a nearer binding holds is typed by no declaration the linker finds: that binding's own type stands for it.
  const nearer = nearerBinder(declaration, head, rulesOf(language));
  if (nearer && !nearer.type) return {};
  return { from: nearer ? nearer.type + fact.from.slice(head.length) : fact.from, ...(fact.member ? { member: true as const } : {}), ...(fact.argTypes ? { argTypes: fact.argTypes } : {}) };
}

/** The names a statement or member declares for what stands after it; a Kotlin `val club = club ?: return` declares nothing new. */
function declaredNames(child: Node): string[] {
  switch (child.type) {
    case "property_declaration": {
      const names = kotlinVariables(child).flatMap(([n]) => (n ? [n] : []));
      return names.length === 1 && keepsType(initializerOf(child), names[0]!) ? [] : names;
    }
    case "local_variable_declaration":
    case "field_declaration":
      return javaVariables(child).flatMap(([n]) => (n ? [n] : []));
  }
  return [];
}

function bindingAt(scope: Node, from: Node, name: string, language: JkLang): NearerReceiver | null {
  switch (scope.type) {
    case "lambda_literal": {
      const list = scope.namedChildren.find((c) => c.type === "lambda_parameters");
      return list ? parameterStated(list, name) : name === "it" && handsIt(scope) ? {} : null;
    }
    case "lambda_expression":
    case "method_declaration":
    case "constructor_declaration":
      return parameterStated(scope.childForFieldName("parameters"), name);
    case "function_declaration":
    case "anonymous_function":
    case "secondary_constructor":
      return parameterStated(scope.namedChildren.find((c) => c.type === "function_value_parameters"), name);
    case "for_statement": {
      if (language === "java") {
        const init = scope.childForFieldName("init");
        return init?.type === "local_variable_declaration" && init.id !== from.id ? statedOf(javaVariables(init), name) : null;
      }
      return from.type === "control_structure_body" ? statedOf(kotlinVariables(scope), name) : null;
    }
    case "enhanced_for_statement":
      return from.id === scope.childForFieldName("body")?.id && scope.childForFieldName("name")?.text === name ? statedType(scope.childForFieldName("type")?.text) : null;
    case "catch_block":
      return nameIn(scope) === name ? statedType(scope.namedChildren.find((c) => c.type === "user_type")?.text) : null;
    case "catch_clause": {
      const caught = scope.namedChildren.find((c) => c.type === "catch_formal_parameter");
      return caught?.childForFieldName("name")?.text === name ? statedType(caught.namedChildren.find((c) => c.type === "catch_type")?.text) : null;
    }
    case "try_with_resources_statement": {
      const resource = from.id === scope.childForFieldName("body")?.id
        ? scope.childForFieldName("resources")?.namedChildren.find((r) => r.childForFieldName("name")?.text === name) : null;
      return resource ? statedType(resource.childForFieldName("type")?.text) : null;
    }
    case "when_expression": {
      const subject = scope.namedChildren.find((c) => c.type === "when_subject");
      const variable = subject?.id === from.id ? null : subject?.namedChildren.find((c) => c.type === "variable_declaration");
      return variable && nameIn(variable) === name && !keepsType(subject!.namedChildren[subject!.namedChildCount - 1], name) ? statedType(kotlinTypeChild(variable)?.text) : null;
    }
    case "class_body": {
      const member = declaredBefore(scope, null, name, declaredNames);
      return member && member.id !== from.id ? declarationStated(member, name, language) : null;
    }
    case "statements":
    case "block":
    case "constructor_body":
    case "switch_block_statement_group": {
      const declaration = declaredBefore(scope, from, name, declaredNames);
      return declaration ? declarationStated(declaration, name, language) : null;
    }
  }
  return null;
}

const RULES: Record<JkLang, BinderRules<NearerReceiver>> = {
  java: { functions: FUNCTIONS, bindingAt: (scope, from, name) => bindingAt(scope, from, name, "java") },
  kotlin: { functions: FUNCTIONS, bindingAt: (scope, from, name) => bindingAt(scope, from, name, "kotlin") },
};
const rulesOf = (language: JkLang): BinderRules<NearerReceiver> => RULES[language];

/** The hook `CallExtractionHooks.nearerReceiver` of `language`. */
export const jvmNearerReceiver = (language: JkLang) => (site: Node, name: string): NearerReceiver | null => {
  const head = receiverHead(name);
  return head ? nearerBinder(site, head, rulesOf(language)) : null;
};
