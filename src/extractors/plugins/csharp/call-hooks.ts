import type { Node } from "web-tree-sitter";
import type { CallExtractionHooks } from "../../../types/language-plugin.js";
import { genericResolveCallName } from "../../shared/call-graph.js";
import { codeText } from "../../shared/node-helpers.js";
import { csharpReceiverTypeOf } from "./local-types.js";
import { csharpNearerReceiver } from "./nearer-binding.js";
import { csharpArgOriginsOf } from "./arg-origins.js";
import { csharpHandedArguments } from "./element-types.js";
import { csharpArgKinds, csharpOverloadTypeKey, csharpRefusesArgument } from "./arg-kinds.js";
import { csharpHangfireArgs } from "./hangfire-triggers.js";
import { csharpLibraryAncestors } from "./library-exceptions.js";

/**
 * `Foo x = new();` — a target-typed construction names its class only in the
 * declaration it initializes (local or field). Anywhere else (an argument, a
 * `return`) the type would need inference: no call.
 */
function implicitCreationName(node: Node): string | null {
  const declarator = node.parent;
  if (declarator?.type !== "variable_declarator") return null;
  const type = declarator.parent?.type === "variable_declaration" ? declarator.parent.childForFieldName("type") : null;
  if (!type || type.type === "implicit_type") return null;
  return `new ${type.text}`;
}

/**
 * A method group handed on: `Register(Save)`, `Bus.On(this.Save)`. Methods are PascalCase where locals
 * and parameters are not; a property of that spelling is no callable, and the linker drops it. `nameof(Save)` only names it.
 */
function csharpMethodGroups(call: Node): Array<{ name: string; node: Node; ownMember?: boolean; nameOnly?: boolean }> {
  const args = call.childForFieldName("arguments");
  const callee = call.childForFieldName("function");
  const nameOnly = callee?.type === "identifier" && callee.text === "nameof";
  const out: ReturnType<typeof csharpMethodGroups> = [];
  for (const arg of args?.namedChildren ?? []) {
    if (arg.type !== "argument" || arg.namedChildren.length !== 1) continue;
    const value = arg.namedChildren[0]!;
    if (value.type === "identifier" && /^[A-Z]\w*$/.test(value.text)) out.push({ name: value.text, node: value, nameOnly });
    else if (value.type === "member_access_expression" && /^this\.[A-Z]\w*$/.test(value.text)) out.push({ name: value.text, node: value, ownMember: true });
  }
  return out;
}

// `global::` and an extern alias (`LeagueV1::Com.Example.League.Club.Sign()`) only anchor the namespace that follows.
const dropGlobalAlias = (name: string | null): string | null => (name?.includes("::") ? name.replace(/\b[A-Za-z_]\w*::/g, "") : name);

/**
 * `extractCalls` does not enter a childless node whose type no step of its walk reads — 60% of a C# body's nodes
 * (`READ_TYPES_BY_LANGUAGE`); a hook that acts on only some node types is gated on them before it reads text
 * (Hangfire/`ToTable` arguments, `is`-pattern narrowing), and the per-call cost of the argument hooks
 * (arg-kinds.ts, arg-origins.ts) is what is left of `extractCalls`.
 */
export const csharpCallHooks: CallExtractionHooks = {
  callNodeTypes: new Set(["invocation_expression", "object_creation_expression", "implicit_object_creation_expression"]),
  passedArguments: csharpMethodGroups,
  // A PascalCase name the member declares or assigns itself (`const int MaxPath = 260;`,
  // `AppFolder = root;`) is a value when handed on, never a method group.
  bindingSites: {
    variable_declarator: ["name"],
    assignment_expression: ["left"],
  },
  nestedScopeTypes: ["local_function_statement", "anonymous_method_expression", "lambda_expression"],
  // A lambda passed as an argument (a LINQ predicate, a DI factory
  // `sp => new Foo(..)`, a `Task.Run(() => …)`, an event handler) runs on
  // behalf of the member that wires it — its calls are that member's. So is
  // one bound to a local (`Func<int> f = () => …`: `localDeclarationTypes`); a field's stays outside every member.
  anonymousScopeTypes: ["lambda_expression", "anonymous_method_expression"],
  localDeclarationTypes: ["local_declaration_statement"],

  // `new global::League.Match()` is `new League.Match()`: `global::` only anchors the namespace at the root.
  resolveCallName: (node) => dropGlobalAlias(genericResolveCallName(node, {
    extraCallee(callee, call) {
      if (callee.type === "identifier_name") return callee.text;
      // member_access_expression is already covered generically; kept for parity
      if (callee.type === "member_access_expression") return codeText(callee);
      // `_maybe?.Maybe()` → `_maybe?.Maybe` (core normalizes the `?`). An
      // element access (`a?[0]()`) is not a member call.
      if (callee.type === "conditional_access_expression") {
        const last = callee.namedChild(callee.namedChildCount - 1);
        return last?.type === "member_binding_expression" ? codeText(callee) : null;
      }
      if (call.type === "implicit_object_creation_expression") return implicitCreationName(call);
      return null;
    },
  })),

  // `sp.GetRequiredService<IPricing>().Quote(o)` → receiver typed IPricing.
  receiverTypeOf: csharpReceiverTypeOf,
  // The nearest binding of a receiver's name types it, never one further out (nearer-binding.ts).
  nearerReceiver: csharpNearerReceiver,
  argCountOf: csharpArgCount,
  // What each argument is, so the linker tells overloads of one arity apart.
  argKindsOf: csharpArgKinds,
  overloadTypeKey: csharpOverloadTypeKey,
  handedArguments: csharpHandedArguments,
  refusesArgument: csharpRefusesArgument,
  libraryAncestors: csharpLibraryAncestors,
  argsOf: (node) => csharpTableArgs(node) ?? csharpHangfireArgs(node),
  // Where each argument comes from: a parameter, a request value, a literal (named arguments by name).
  argOriginsOf: csharpArgOriginsOf,
};

/**
 * The table an EF fluent `ToTable("league_clubs")` names — the one call whose
 * arguments a project pass reads (`reconcileProject` maps the entity the
 * enclosing `Entity<T>(…)` or `IEntityTypeConfiguration<T>` configures to it).
 */
function csharpTableArgs(node: Node): string[] | null {
  if (node.type !== "invocation_expression") return null;
  const fn = node.childForFieldName("function");
  if (fn?.type !== "member_access_expression") return null;
  const nameNode = fn.childForFieldName("name");
  // "ToTable" is 7 characters: the length rules out the name before its text is cut.
  if (!nameNode || nameNode.endIndex - nameNode.startIndex !== 7 || nameNode.text !== "ToTable") return null;
  const first = node.childForFieldName("arguments")?.namedChildren.find((c) => c.type === "argument")?.namedChildren[0];
  return first?.type === "string_literal" ? [first.text] : null;
}

/** A C# call's argument count: the `argument_list`'s arguments (named ones included). */
function csharpArgCount(node: Node): number | null {
  const args = node.childForFieldName("arguments") ?? node.children.find((c) => c.type === "argument_list");
  if (!args) return null;
  return args.namedChildren.filter((c) => c.type === "argument").length;
}
