import type { Node } from "web-tree-sitter";
import type { CallExtractionHooks } from "../../../types/language-plugin.js";
import { genericResolveCallName } from "../../shared/call-graph.js";
import { pythonReceiverTypeOf } from "./di.js";
import { pythonArgOriginsOf } from "./arg-origins.js";
import { djangoCommandKey } from "./django/commands.js";
import { drfSerializerKey } from "./django/drf.js";

export const pythonCallHooks: CallExtractionHooks = {
  callNodeTypes: new Set(["call"]),
  nestedScopeTypes: ["function_definition", "class_definition", "lambda"],
  // `self._wrap(lambda: self.service.seed())`: a lambda is never a symbol of its own, so what it
  // calls runs on behalf of the function holding it.
  anonymousScopeTypes: ["lambda"],
  // `on_ready = lambda: start()` is a function of its own: passing it is a reference.
  namedBindingTypes: ["assignment"],
  // A lambda assigned in a function is a value the function holds (no symbol): `kickoff = lambda: 2; kickoff()`.
  unextractedFunctionValues: ["lambda"],
  callbackArgNodeTypes: ["call"],
  // `Thread(target=worker)`, `register(self.handle)`, `schedule(cb=self.tick)`: a function handed on.
  passedArguments(call) {
    const out: Array<{ name: string; node: Node; ownMember?: boolean }> = [];
    for (const arg of call.childForFieldName("arguments")?.namedChildren ?? []) {
      const value = arg.type === "keyword_argument" ? arg.childForFieldName("value") : arg;
      if (!value) continue;
      if (value.type === "attribute" && /^(?:self|cls)\.[A-Za-z_]\w*$/.test(value.text)) out.push({ name: value.text, node: value, ownMember: true });
      else if (arg.type === "keyword_argument" && value.type === "identifier" && /^[A-Za-z_]/.test(value.text)) out.push({ name: value.text, node: value });
    }
    return out;
  },
  // `map(lambda referee: referee(), xs)`: a parameter of a lambda written in place is the value handed in, never a module function.
  callbackBoundAt: lambdaParameterAt,
  // `super(Club, self).save()` looks `save` up from the bases of `Club`.
  superStartClass: (head) => /^super\(\s*([A-Za-z_]\w*)\s*,/.exec(head)?.[1] ?? null,
  // `ys = list(map(lambda x: referee(), xs))` at module level: the lambda runs as the module loads.
  runsAtTopLevel: lambdaHandedToCall,
  // Module code runs top to bottom: `referee()` on line 3 and again on line 9 are two `<setup>` rows.
  topLevelRowPerLine: true,
  // A name the function binds itself is a value when passed as an argument,
  // not a callback reference (see CallExtractionHooks.bindingSites).
  bindingSites: {
    function_definition: ["parameters"],
    lambda: ["parameters"],
    assignment: ["left"],
    augmented_assignment: ["left"],
    for_statement: ["left"],
    for_in_clause: ["left"],
    named_expression: ["name"],
    as_pattern: ["alias"], // with … as f, except E as e
    nonlocal_statement: ["*"], // the enclosing function's local, never the module's import
  },
  bindingPatterns: {
    parameters: ["*"],
    lambda_parameters: ["*"],
    typed_parameter: ["*"], // the annotation's node is `type`, which binds nothing
    default_parameter: ["name"],
    typed_default_parameter: ["name"],
    list_splat_pattern: ["*"],
    dictionary_splat_pattern: ["*"],
    pattern_list: ["*"],
    tuple_pattern: ["*"],
    list_pattern: ["*"],
    as_pattern_target: ["*"],
    tuple: ["*"], // `as (u, v)` parses its target as a tuple expression
  },

  resolveCallName(node) {
    // Python `call` nodes resolve via the "function" field, falling back to
    // the first child (never the constructor/name fields other grammars use).
    if (node.type === "call") {
      const named = memberNamedByGetattr(node.childForFieldName("function"));
      if (named) return named;
      return genericResolveCallName(node, {
        calleeOverride: node.childForFieldName("function") ?? node.child(0),
      });
    }
    return genericResolveCallName(node);
  },

  // @decorator counts as a call to decorator
  perNodeTypes: ["decorator"],
  collectExtraCalls(node, addResult, resolve) {
    if (node.type === "decorator") {
      const expr = node.child(1); // after @
      if (expr) {
        const name = expr.type === "call" ? resolve(expr) : expr.text;
        if (name) addResult(name, expr);
      }
    }
  },

  // snake_case instance → PascalCase import (user_service → UserService)
  qualifiedRootCandidates(root) {
    if (!root.includes("_")) return [];
    return [root.split("_").map(s => s.charAt(0).toUpperCase() + s.slice(1)).join("")];
  },

  // `injector.get(UserRepo).find()`, `container.repo().find()` — a container
  // lookup chained straight into the call types its receiver (see di.ts).
  receiverTypeOf: pythonReceiverTypeOf,
  // Positional and keyword arguments alike; `*xs` / `**kw` hide the count.
  argCountOf(node) {
    const args = node.childForFieldName("arguments");
    if (!args) return null;
    if (args.type === "generator_expression") return 1;
    let n = 0;
    for (const a of args.namedChildren) {
      if (a.type === "comment") continue;
      if (a.type === "list_splat" || a.type === "dictionary_splat") return null;
      n++;
    }
    return n;
  },
  noOverloads: true,
  // `call_command("close_season")` runs a Django management command by name: `DjangoCommandResolver` joins the key.
  // `ClubSerializer(club, data=…)` states what its `save()` calls: `DrfSerializerResolver` reads the key.
  keyOf: (node, name) => djangoCommandKey(node, name) ?? drfSerializerKey(node, name),
  argsOf: pythonClassArgs,
  // Where each argument comes from: a parameter, a request value, a literal (keyword arguments by name).
  argOriginsOf: pythonArgOriginsOf,
};

/** `getattr(match, "kickoff")` as a callee: the member it names, spelled `match.kickoff`; null unless the object is a plain path and the name a literal. */
function memberNamedByGetattr(callee: Node | null): string | null {
  if (callee?.type !== "call" || callee.childForFieldName("function")?.text !== "getattr") return null;
  const [object, name] = (callee.childForFieldName("arguments")?.namedChildren ?? []).filter((a) => a.type !== "comment");
  if (!object || name?.type !== "string" || !/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(object.text)) return null;
  const member = /^(['"])([A-Za-z_]\w*)\1$/.exec(name.text)?.[2];
  return member ? `${object.text}.${member}` : null;
}

/** Builtins handed a class that is never a model to query (`isinstance(x, Club)`, `cast(Club, x)`). */
const TYPE_TAKING_BUILTINS = new Set(["isinstance", "issubclass", "cast", "getattr", "hasattr", "setattr", "type", "super", "print", "repr", "str", "vars", "id"]);

/**
 * The positional arguments of a call that hands a class on — a construction
 * given one (`ClubRepo(session, Club)`, `CRUDBase[Club](Club)`), a base
 * constructor call (`super().__init__(session, model)`), what lets the project
 * pass read the class an instance attribute holds — or a call of a function or
 * an own method handed a class by name (`model_count(Club)`,
 * `self._count(session, Player)`), what lets core bind a parameter a statement
 * names as its model. Every other call reports none.
 */
function pythonClassArgs(node: Node): string[] | null {
  if (node.type !== "call") return null;
  let fn = node.childForFieldName("function");
  if (fn?.type === "subscript") fn = fn.childForFieldName("value");
  if (!fn || (fn.type !== "identifier" && fn.type !== "attribute")) return null;
  const leaf = fn.type === "attribute" ? fn.childForFieldName("attribute")?.text ?? "" : fn.text;
  const base = leaf === "__init__";
  if (!base && !/^[A-Z]/.test(leaf)) return helperClassArgs(node, fn);
  const args = (node.childForFieldName("arguments")?.namedChildren ?? []).filter((a) => a.type !== "comment");
  const positional: string[] = [];
  for (const a of args) {
    if (a.type === "keyword_argument" || a.type === "dictionary_splat") break;
    if (a.type === "list_splat") return null;
    positional.push(a.text);
  }
  const handsClass = positional.some((t) => /^(?:[a-z_]\w*\.)*[A-Z]\w*$/.test(t));
  return (base ? positional.some((t) => /^[A-Za-z_]\w*$/.test(t)) : handsClass) ? positional : null;
}

/**
 * `model_count(Club)`, `self._count(session, models.Player)`, `model_count(model=Club)`: the positional
 * arguments, then each keyword one as `name=value`, when one is a class by name — or, to follow a
 * helper that hands its own parameter on (`def a(model): return b(model)`), a parameter of the
 * enclosing function.
 */
function helperClassArgs(node: Node, fn: Node): string[] | null {
  if (fn.type === "identifier" ? TYPE_TAKING_BUILTINS.has(fn.text) : !/^(?:self|cls)\.[a-z_]\w*$/.test(fn.text)) return null;
  const out: string[] = [];
  const values: string[] = [];
  for (const a of node.childForFieldName("arguments")?.namedChildren ?? []) {
    if (a.type === "comment") continue;
    if (a.type === "keyword_argument") {
      const name = a.childForFieldName("name")?.text;
      const value = a.childForFieldName("value")?.text;
      if (name && value) {
        out.push(`${name}=${value}`);
        values.push(value);
      }
      continue;
    }
    if (a.type === "list_splat") return null;
    if (a.type === "dictionary_splat") break;
    out.push(a.text);
    values.push(a.text);
  }
  const isClass = (t: string) => /^(?:[a-z_]\w*\.)*[A-Z](?=\w*[a-z])\w*$/.test(t);
  return values.some((t) => isClass(t) || (/^[a-z_]\w*$/.test(t) && t !== "self" && t !== "cls" && isParameterOfEnclosing(t, node))) ? out : null;
}

/** `name` is a parameter of the function that encloses `at`. */
function isParameterOfEnclosing(name: string, at: Node): boolean {
  let fn: Node | null = at.parent;
  while (fn && fn.type !== "function_definition" && fn.type !== "lambda") fn = fn.parent;
  if (fn?.type !== "function_definition") return false;
  return (fn.childForFieldName("parameters")?.namedChildren ?? []).some((p) => {
    const id = p.type === "identifier" ? p : p.childForFieldName("name") ?? (p.type === "typed_parameter" ? p.namedChildren[0] : null);
    return id?.type === "identifier" && id.text === name;
  });
}

/** Per tree, whether it holds a lambda at all: a file without one is never walked (a memo that lives and dies with its tree). */
const lambdaTrees = new WeakMap<Node["tree"], boolean>();
function hasLambda(tree: Node["tree"]): boolean {
  let known = lambdaTrees.get(tree);
  if (known === undefined) lambdaTrees.set(tree, (known = tree.rootNode.descendantsOfType("lambda").length > 0));
  return known;
}

/** The names a lambda's parameter list binds: plain, defaulted and `*args` / `**kw` ones. */
function lambdaParameterNames(lambda: Node): Set<string> {
  const names = new Set<string>();
  for (const p of lambda.childForFieldName("parameters")?.namedChildren ?? []) {
    const id = p.type === "identifier" ? p : p.type === "default_parameter" ? p.childForFieldName("name") : p.namedChildren[0];
    if (id?.type === "identifier") names.add(id.text);
  }
  return names;
}

/**
 * The hook `CallExtractionHooks.callbackBoundAt`: true where `name` is a parameter of a lambda written in place around
 * `site` (`list(map(lambda x, referee=f: referee(x), xs))` calls a value handed in, never a module function `referee`).
 * A lambda bound to a name (`sel = lambda referee: referee()`) is a function the linker reads the parameters of; a
 * `def` or class ends the walk, its parameters being the linker's too.
 */
function lambdaParameterAt(site: Node, name: string): boolean {
  if (name.includes(".") || !hasLambda(site.tree)) return false;
  let child: Node = site;
  for (let p = site.parent; p; child = p, p = p.parent) {
    if (p.type === "function_definition" || p.type === "class_definition") return false;
    // A default value is evaluated where the lambda is written, outside its body.
    if (p.type === "lambda" && child.id === p.childForFieldName("body")?.id && lambdaParameterNames(p).has(name)) return p.parent?.type !== "assignment";
  }
  return false;
}

/** A lambda written as an argument of a call (`sorted(xs, key=lambda x: referee())`): module code runs it in place, a name-bound or stored one is a value. */
function lambdaHandedToCall(node: Node): boolean {
  if (node.type !== "lambda") return false;
  const at = node.parent?.type === "keyword_argument" ? node.parent.parent : node.parent;
  return at?.type === "argument_list" && at.parent?.type === "call";
}
