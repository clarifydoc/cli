import { verbCallee } from "./call-verb.js";
import { localRequireBinding } from "./imports-exports.js";
import { enclosingFunctionNode } from "../../shared/node-helpers.js";
import type { Node } from "web-tree-sitter";
import type { DeclarationSpan } from "../../../types/analysis.js";
import { SKIP, walkNamedNodes } from "../../shared/tree-walk.js";

/**
 * Block scope for a call site (`CallExtractionHooks.boundAt`): which declarations of the function body hide a name
 * at one site. The call walk's function-wide set cannot tell `{ const save = make(); save(); } save();` apart.
 *
 * A name is bound at a site when a `let`/`const`/`class` of an enclosing block (the function's own body included)
 * declares it, a `var` anywhere in the function does, or an enclosing `for` / `catch` binds it. A declarator whose
 * value is a function is no value binding: the plugin extracts that function as a symbol of its own, and the linker
 * answers the call from it. Parameters are not read here — the linker holds them against a bare call itself.
 */

/** Where a function's own scope ends: a block directly under one of these is the function's body. */
export const FUNCTION_BOUNDARIES: ReadonlySet<string> = new Set([
  "function_declaration", "generator_function_declaration", "function_expression", "generator_function",
  "arrow_function", "method_definition", "class_body", "program",
]);
/** Stops the walk upward: a function that is a symbol of its own (an inline callback is not). */
export const SYMBOL_BOUNDARIES: ReadonlySet<string> = new Set(["function_declaration", "generator_function_declaration", "method_definition", "class_body", "program"]);
/** A block directly under one of these is a function's (or a class's) own body, not a block scope of its own. */
export const BLOCK_OWNERS: ReadonlySet<string> = new Set(["function_declaration", "generator_function_declaration", "function_expression", "generator_function", "arrow_function", "method_definition", "class_static_block"]);
/** Values that are a function (or class) written in place. */
export const FUNCTION_VALUES: ReadonlySet<string> = new Set(["arrow_function", "function_expression", "generator_function", "class"]);

interface ScopeMemo { blocks: Map<number, Set<string>>; fnBlocks: Map<number, Set<string>>; vars: Map<number, Set<string>>; allVars: Map<number, Set<string>>; allBlocks: Map<number, Set<string>>; tops: Map<number, Set<string>>; params: Map<number, Set<string>>; declaredFns: Map<number, Set<string>>; everyName: Map<number, Set<string>>; loaded: Map<number, Set<string>>; loadedVars: Map<number, Set<string>>; loadedAnywhere: Map<number, Set<string>>; stated?: Map<string, string | null>; wrapperExports: Map<number, Set<string>>; mayRequire?: boolean; classNames?: ReadonlySet<string>; published?: Set<string>; declared?: Set<string>; declarations: Map<number, Map<string, Node | null>>; declarators: Map<number, Map<string, Node>>; blockFunctions?: Map<number, Set<string>> }
/** One memo per tree, dropped with it: a tree object never reads another file's facts. */
const memos = new WeakMap<object, ScopeMemo>();
const memo = (node: Node): ScopeMemo => {
  let m = memos.get(node.tree);
  if (!m) memos.set(node.tree, m = { blocks: new Map(), fnBlocks: new Map(), vars: new Map(), allVars: new Map(), allBlocks: new Map(), tops: new Map(), params: new Map(), declaredFns: new Map(), everyName: new Map(), loaded: new Map(), loadedVars: new Map(), loadedAnywhere: new Map(), wrapperExports: new Map(), declarations: new Map(), declarators: new Map() });
  return m;
};

/** Where a node stands: 1-based lines, 0-based columns, the end exclusive. */
export function spanOf(node: Node): DeclarationSpan {
  return { line: node.startPosition.row + 1, endLine: node.endPosition.row + 1, column: node.startPosition.column, endColumn: node.endPosition.column };
}

/**
 * Whether the file publishes `name` under `path` (`YAHOO.widget.Club = Club`) and declares `function name` itself: the assignments of a plain name to a member
 * path, read once per tree.
 */
function publishes(decl: Node, path: string, name: string): boolean {
  const m = memo(decl);
  if (!m.published) {
    m.published = new Set();
    for (const a of decl.tree.rootNode.descendantsOfType("assignment_expression")) {
      const left = a.childForFieldName("left");
      const right = a.childForFieldName("right");
      if (left?.type === "member_expression" && right?.type === "identifier") m.published.add(`${left.text.replace(/\s+/g, "")}=${right.text}`);
    }
  }
  if (!m.declared) {
    m.declared = new Set();
    for (const f of decl.tree.rootNode.descendantsOfType(["function_declaration", "generator_function_declaration"])) {
      const n = f.childForFieldName("name");
      if (n) m.declared.add(n.text);
    }
  }
  return m.published.has(`${path}=${name}`) && m.declared.has(name);
}

/** The names a pattern binds; a default (`{ order = rank }`, `(order = rank)`) and a renamed property's key are only read. */
export function patternNames(pattern: Node | null | undefined, into: Set<string>): void {
  if (!pattern || pattern.type === "type_annotation") return;
  if (pattern.type === "identifier" || pattern.type === "shorthand_property_identifier_pattern") into.add(pattern.text);
  else if (pattern.type === "pair_pattern") patternNames(pattern.childForFieldName("value"), into);
  else if (pattern.type === "assignment_pattern" || pattern.type === "object_assignment_pattern") patternNames(pattern.childForFieldName("left"), into);
  else for (const child of pattern.namedChildren) patternNames(child, into);
}

/**
 * The name `var Club = YAHOO.widget.Club` declares where the file sets `YAHOO.widget.Club = Club` from its own function: an
 * alias of that function, which a call of the name reaches, never another value hiding it. Null for any other declarator.
 */
function publishedAlias(decl: Node): string | null {
  const value = decl.childForFieldName("value");
  const name = decl.childForFieldName("name");
  if (value?.type !== "member_expression" || name?.type !== "identifier" || value.childForFieldName("property")?.text !== name.text) return null;
  return publishes(decl, value.text.replace(/\s+/g, ""), name.text) ? name.text : null;
}

function declaratorNames(decl: Node, into: Set<string>, functionValues = false): void {
  for (const d of decl.namedChildren) {
    if (d.type !== "variable_declarator") continue;
    const value = d.childForFieldName("value");
    if (!functionValues && value && FUNCTION_VALUES.has(value.type)) continue;
    if (publishedAlias(d)) continue;
    patternNames(d.childForFieldName("name"), into);
  }
}

/** The names the statements directly in `block` declare. */
export function declaredIn(block: Node): Set<string> {
  const m = memo(block);
  const hit = m.blocks.get(block.id);
  if (hit) return hit;
  const out = new Set<string>();
  const read = (stmt: Node): void => {
    if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") declaratorNames(stmt, out);
    else if (stmt.type === "class_declaration" || stmt.type === "abstract_class_declaration") {
      const name = stmt.childForFieldName("name");
      if (name) out.add(name.text);
    } else if (stmt.type === "switch_case" || stmt.type === "switch_default") for (const s of stmt.namedChildren) read(s);
  };
  for (const stmt of block.namedChildren) read(stmt);
  m.blocks.set(block.id, out);
  return out;
}

/**
 * The names a `let`/`const` directly in `block` binds to a function value: the functions `blockScopeOf`
 * (functions-classes.ts) states `FunctionInfo.blockScope` for. Empty for a function's own body.
 */
function functionValuesIn(block: Node): Set<string> {
  const m = memo(block);
  const hit = m.fnBlocks.get(block.id);
  if (hit) return hit;
  const out = new Set<string>();
  if (block.parent && !BLOCK_OWNERS.has(block.parent.type)) {
    for (const stmt of block.namedChildren) {
      if (stmt.type !== "lexical_declaration") continue;
      for (const d of stmt.namedChildren) {
        const name = d.type === "variable_declarator" ? d.childForFieldName("name") : null;
        const value = d.childForFieldName("value");
        if (name?.type === "identifier" && value && FUNCTION_VALUES.has(value.type) && value.type !== "class") out.add(name.text);
      }
    }
  }
  m.fnBlocks.set(block.id, out);
  return out;
}

/**
 * The hook `CallExtractionHooks.blockFunctionAt`: the nearest enclosing block that binds `name` to a function value
 * of its own, as its start position, or null. The linker reads that function only from calls inside the block.
 */
export function blockFunctionAt(site: Node, name: string): string | null {
  for (let p = site.parent; p && p.type !== "program"; p = p.parent) {
    if (p.type === "statement_block" && functionValuesIn(p).has(name)) return `${p.startPosition.row}:${p.startPosition.column}`;
  }
  return null;
}

/**
 * The `var` names a function declares anywhere in its body (hoisted), not entering nested functions; with
 * `functionValues`, a `var` holding a function value (`var r = function () {}`) too.
 */
export function varsOf(fn: Node, functionValues = false): Set<string> {
  const m = memo(fn);
  const store = functionValues ? m.allVars : m.vars;
  const hit = store.get(fn.id);
  if (hit) return hit;
  const out = new Set<string>();
  walkNamedNodes(fn, (n) => {
    if (n === fn) return;
    if (FUNCTION_BOUNDARIES.has(n.type)) return SKIP;
    if (n.type === "variable_declaration") declaratorNames(n, out, functionValues);
  });
  store.set(fn.id, out);
  return out;
}

/**
 * The functions the statements directly in a function's body
 * declare (`function lap() {}`), and the aliases of the file's own functions it declares (`publishedAlias`). Such a name is that function throughout the body, whatever an outer scope binds.
 */
function declaredFunctionNames(fn: Node): Set<string> {
  const out = new Set<string>();
  const body = fn.childForFieldName("body");
  if (body?.type !== "statement_block") return out;
  for (const stmt of body.namedChildren) {
    if (stmt.type === "variable_declaration" || stmt.type === "lexical_declaration") {
      for (const d of stmt.namedChildren) {
        const alias = d.type === "variable_declarator" ? publishedAlias(d) : null;
        if (alias) out.add(alias);
      }
      continue;
    }
    if (stmt.type !== "function_declaration" && stmt.type !== "generator_function_declaration") continue;
    const name = stmt.childForFieldName("name");
    if (name) out.add(name.text);
  }
  return out;
}

/**
 * The names `decls` bind to a module their function loads (`const { kickOff } = require("./match")`): imports of that
 * scope (`ImportInfo.scope`), never values it makes. A name one of them gives another value is none.
 */
function loadedBy(decls: readonly Node[]): Set<string> {
  const out = new Set<string>();
  const others = new Set<string>();
  for (const d of decls) {
    const loaded = localRequireBinding(d);
    if (loaded) for (const name of loaded.specifiers) out.add(name);
    else if (d.childForFieldName("value")) patternNames(d.childForFieldName("name"), others);
  }
  for (const name of others) out.delete(name);
  return out;
}

/** The declarators of `fn`'s body and the blocks of it, not of a nested function; `varsOnly`: the hoisted ones. */
export function declaratorsOf(fn: Node, varsOnly: boolean): Node[] {
  const out: Node[] = [];
  walkNamedNodes(fn, (n) => {
    if (n === fn) return;
    if (FUNCTION_BOUNDARIES.has(n.type)) return SKIP;
    if (n.type === "variable_declarator" && (!varsOnly || n.parent?.type === "variable_declaration")) out.push(n);
  });
  return out;
}

/** The declarators of the statements directly in `block` (those `declaredIn` reads). */
export function declaratorsIn(block: Node): Node[] {
  return block.namedChildren.flatMap((stmt) =>
    stmt.type === "switch_case" || stmt.type === "switch_default" ? declaratorsIn(stmt)
      : stmt.type === "lexical_declaration" || stmt.type === "variable_declaration" ? stmt.namedChildren.filter((d) => d.type === "variable_declarator") : []);
}

function loadedOnce(store: "loaded" | "loadedVars" | "loadedAnywhere", scope: Node): Set<string> {
  const m = memo(scope);
  const hit = m[store].get(scope.id);
  if (hit) return hit;
  m.mayRequire ??= /\brequire\s*\(/.test(scope.tree.rootNode.text);
  const out = m.mayRequire ? loadedBy(store === "loaded" ? declaratorsIn(scope) : declaratorsOf(scope, store === "loadedVars")) : new Set<string>();
  m[store].set(scope.id, out);
  return out;
}

/** True where the nearest binding of `name` around `site` is a module the function loads, by that very declaration. */
function loadedAt(site: Node, name: string): boolean {
  for (let p = site.parent; p && p.type !== "program"; p = p.parent) {
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (declaredIn(p).has(name)) return loadedOnce("loaded", p).has(name);
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, name)) return false;
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      if (varsOf(p).has(name)) return loadedOnce("loadedVars", p).has(name);
      if (parametersOnce(p).has(name)) return false;
    }
  }
  return false;
}

/**
 * The hook `CallExtractionHooks.declaredFunctionNames`: the functions a scope's body declares (`declaredFunctionNames`)
 * and the names it binds to a module it loads, which a closure inside it calls as that module's. A name a block of the
 * scope binds to another value is left out: which of the two a closure sees is not told apart here.
 */
export function closureFunctionNames(fn: Node): Set<string> {
  const out = new Set(declaredFunctionsOnce(fn));
  for (const name of loadedOnce("loadedAnywhere", fn)) out.add(name);
  return out;
}

/** Whether the loop head or catch clause `p` binds `name` for its body. */
export function headBinds(p: Node, name: string): boolean {
  const out = new Set<string>();
  if (p.type === "for_statement") {
    const init = p.childForFieldName("initializer");
    if (init?.type === "lexical_declaration") declaratorNames(init, out);
  } else if (p.type === "for_in_statement") {
    patternNames(p.childForFieldName("left"), out);
  } else if (p.type === "catch_clause") {
    patternNames(p.childForFieldName("parameter"), out);
  }
  return out.has(name);
}

/** The names a function's parameter list binds. */
export function parameterNames(fn: Node): Set<string> {
  const out = new Set<string>();
  const list = fn.childForFieldName("parameters") ?? fn.childForFieldName("parameter");
  if (!list) return out;
  if (list.type === "identifier") out.add(list.text);
  else for (const p of list.namedChildren) patternNames(p.childForFieldName("pattern") ?? p, out);
  return out;
}

/** True where a binding of `name` made inside the function (not its parameters) is in scope at `site`. */
export function boundInFunctionAt(site: Node, name: string): boolean {
  for (let p = site.parent; p; p = p.parent) {
    if (p.type === "program") return false;
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (declaredIn(p).has(name)) return true;
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, name)) return true;
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      if (varsOf(p).has(name)) return true;
      // A function this scope declares is that name here, though a scope outside it binds a `var` of it.
      if (declaredFunctionsOnce(p).has(name)) return false;
      if (SYMBOL_BOUNDARIES.has(p.type) || p.parent?.type === "variable_declarator") return false;
    }
  }
  return false;
}

/**
 * True where `site` reads a parameter `name` of its function that a NESTED block's own declaration hides: the
 * binding is in a block that is not the function's body, and it states no value type a receiver could read
 * (`let v = make()`). The call's receiver is then that local, never the parameter.
 */
export function parameterShadowedAt(site: Node, name: string): boolean {
  let shadowed = false;
  for (let p = site.parent; p; p = p.parent) {
    if (p.type === "program") return false;
    if (p.type === "statement_block" && p.parent && !FUNCTION_BOUNDARIES.has(p.parent.type)) {
      if (declaredIn(p).has(name)) shadowed = true;
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, name)) shadowed = true;
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      if (parametersOnce(p).has(name)) return shadowed;
      if (SYMBOL_BOUNDARIES.has(p.type) || p.parent?.type === "variable_declarator") return false;
    }
  }
  return false;
}

/**
 * True where `fn` is a dependency-injected factory: handed to a call beside a list of dependency names
 * (`define("club", ["base", "kit"], function (Base, Kit) {…})`, `app.run(["Kit", function (Kit) {…}])`). Its parameters
 * are the modules the list names, which a file of the project declares: no value the call site passes in.
 */
function injectedFactory(fn: Node): boolean {
  const holder = fn.parent;
  // A list of dependency names holds strings only, the factory last (a data list beside a callback is no list of modules).
  const names = (list: Node): boolean => list.namedChildren.length > 0 && list.namedChildren.every((n) => n.type === "string" || n.id === fn.id);
  const last = (list: Node): boolean => list.namedChildren[list.namedChildren.length - 1]?.id === fn.id;
  if (holder?.type === "array") return names(holder) && last(holder);
  if (holder?.type !== "arguments" || !last(holder) || !holder.namedChildren.some((a) => a.type === "array" && names(a))) return false;
  // `define("club", […], fn)` / `require([…], fn)`, or a module's registration (`app.run([…], fn)`): never `each([…], fn)`.
  const callee = holder.parent?.childForFieldName("function");
  const verb = callee?.type === "member_expression" ? callee.childForFieldName("property")?.text : callee?.text;
  return verb !== undefined && INJECTING_CALLS.has(verb);
}

/** Calls that hand a factory its dependencies by the names listed beside it (AMD loaders, module registrations). */
const INJECTING_CALLS: ReadonlySet<string> = new Set([
  "define", "require", "requirejs", "run", "config", "controller", "factory", "service", "directive", "provider", "component", "filter", "module",
]);

/** The parameter names and the functions declared in the body of `fn`, read once per function (a bundle's wrapper holds thousands of statements, and every call under it asks). */
export function parametersOnce(fn: Node): Set<string> {
  const m = memo(fn);
  let out = m.params.get(fn.id);
  if (!out) m.params.set(fn.id, (out = parameterNames(fn)));
  return out;
}
function declaredFunctionsOnce(fn: Node): Set<string> {
  const m = memo(fn);
  let out = m.declaredFns.get(fn.id);
  if (!out) m.declaredFns.set(fn.id, (out = declaredFunctionNames(fn)));
  return out;
}

/**
 * True where a parameter of a function around `site` is `name`: a value handed in, whichever function it is (a callback
 * written in place included: `each(["home"], function (side, referee) { referee(side); })`). A function a nearer scope
 * declares by that name (`function referee() {}` in a body between the site and the parameter) is the name instead.
 */
export function parameterAround(site: Node, name: string): boolean {
  for (let p = site.parent; p; p = p.parent) {
    if (!FUNCTION_BOUNDARIES.has(p.type)) continue;
    if (parametersOnce(p).has(name)) return !injectedFactory(p);
    if (declaredFunctionsOnce(p).has(name)) return false;
  }
  return false;
}

/**
 * The hook `CallExtractionHooks.callbackBoundAt`: true where a parameter of a callback written in place around `site` is
 * `name`: `each(["home"], function (side, referee) { referee(side); })` and `!function (e, t, n) { t(n); }()` call values
 * handed in, never the module function of that name. A function that is a symbol of its own (a declaration, a method, a
 * function bound to a variable) is read through: its parameters are the linker's, and a callback around it still binds the
 * name for the calls inside (`new Promise(function (resolve) { function done() { resolve(); } })`); one that declares the
 * name nearer, or takes it as a parameter itself, ends the walk. A dependency-injected factory's parameters name modules.
 */
export function callbackParameterAt(site: Node, name: string): boolean {
  if (name.includes(".")) return false;
  for (let p = site.parent; p; p = p.parent) {
    // A `let`/`const`/`var` directly in a block between the call and the parameter binds the name, a function value too.
    if (p.type === "statement_block" && boundInBlock(p).has(name)) return false;
    if (!FUNCTION_BOUNDARIES.has(p.type)) continue;
    const symbol = SYMBOL_BOUNDARIES.has(p.type) || p.parent?.type === "variable_declarator";
    // A shorthand destructured parameter names the property it binds (`then(({ kickoff }) => kickoff())` takes a module's
    // export), and a `var` of the name in the body is a local the function assigns: neither is a value handed in. A renamed
    // one (`({ chain: t }) => t()`) is.
    if (parametersOnce(p).has(name)) return !symbol && !injectedFactory(p) && !shorthandParameter(p, name) && !varsOf(p, true).has(name);
    // A nearer function declaring the name (`function (e) { var r = function () {}; … r(x) }` inside a factory taking `r`).
    if (declaredFunctionsOnce(p).has(name) || varsOf(p, true).has(name)) return false;
  }
  return false;
}

/** The names the declarations directly in `block` bind, function values included. */
function boundInBlock(block: Node): Set<string> {
  const m = memo(block);
  const hit = m.allBlocks.get(block.id);
  if (hit) return hit;
  const out = new Set<string>();
  for (const stmt of block.namedChildren) {
    if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") declaratorNames(stmt, out, true);
  }
  m.allBlocks.set(block.id, out);
  return out;
}

/** True where `fn` binds `name` through a shorthand destructured property (`{ name }`, `{ name = x }`), at any depth. */
function shorthandParameter(fn: Node, name: string): boolean {
  const list = fn.childForFieldName("parameters") ?? fn.childForFieldName("parameter");
  if (!list || list.type === "identifier") return false;
  const walk = (n: Node): boolean =>
    n.type === "shorthand_property_identifier_pattern" ? n.text === name : !FUNCTION_BOUNDARIES.has(n.type) && n.namedChildren.some(walk);
  return walk(list);
}

/** The names the file's class expressions give themselves (`var Club = class e {…}`), read once per tree: almost every file has none. */
function classExpressionNames(node: Node): ReadonlySet<string> {
  const m = memo(node);
  if (m.classNames) return m.classNames;
  const root = node.tree.rootNode;
  const names = /\bclass\b/.test(root.text) ? root.descendantsOfType("class").map((c) => c?.childForFieldName("name")?.text) : [];
  return (m.classNames = new Set(names.filter((n) => n !== undefined)));
}

/**
 * True where `name` at `site` is the name a class expression around it gives itself (`var Club = class e { static make() { return
 * new e(); } }`): visible in that class alone, and the class is listed under the name it is bound to, so no function or class of
 * the file is meant. A class bound under its own name (`const Club = class Club {}`) is the one listed.
 */
function ownClassNameAt(site: Node, name: string): boolean {
  if (!classExpressionNames(site).has(name)) return false;
  for (let p = site.parent; p && p.type !== "program"; p = p.parent) {
    if (p.type === "class") {
      if (p.childForFieldName("name")?.text !== name) continue;
      return p.parent?.type !== "variable_declarator" || p.parent.childForFieldName("name")?.text !== name;
    }
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (everyNameIn(p).has(name)) return false;
    } else if (FUNCTION_BOUNDARIES.has(p.type) && (parametersOnce(p).has(name) || varsOf(p, true).has(name))) return false;
  }
  return false;
}

/**
 * The hook: a bare name by the function's own bindings at the site (and, for a call through `.call` / `.apply`, the
 * parameters of every enclosing function: `handler.apply(me, arguments)` in a closure runs the value handed in); a
 * dotted one by its head, a parameter shadowed.
 */
export function boundAtSite(site: Node, name: string): boolean {
  const dot = name.indexOf(".");
  if (dot < 0) return (boundInFunctionAt(site, name) && !loadedAt(site, name)) || (verbCallee(site) !== null && parameterAround(site, name)) || ownClassNameAt(site, name);
  const head = name.slice(0, dot).replace(/[?!]$/, "");
  return /^[A-Za-z_$][\w$]*$/.test(head) && parameterShadowedAt(site, head);
}

/**
 * Where the nearest binding of a name is at a site: a scope below the top level, the module's own, or none. With
 * `stop`, the walk ends at that node (exclusive) and answers "inner" or "none" only.
 */
export function bindingScopeAt(site: Node, name: string, stop?: Node): "inner" | "module" | "none" {
  for (let p = site.parent; p; p = p.parent) {
    if (stop && p.id === stop.id) return "none";
    if (p.type === "program") return topLevelNames(p).has(name) ? "module" : "none";
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (declaredIn(p).has(name)) return "inner";
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, name)) return "inner";
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      if (varsOf(p).has(name) || parametersOnce(p).has(name)) return "inner";
    }
  }
  return "none";
}

/**
 * What `member` of CommonJS's `exports` / `module.exports` (`object`) is at `site`, or null where the call is no export of
 * the file. Where nothing binds `object` it is the file's own export object; `local` is then the name the module's own
 * statements export under it (`statedExports`). Where it is the parameter of a
 * function written in place that wraps a module (`define(function (require, exports, module) {…})`,
 * `(function (exports) {…})(this.league = {})`) it is that module's own, one of several in a bundle: only a member the
 * wrapper states to be the function it declares (`exports.kickOff = kickOff`) is answered. A local, the file's own
 * declaration or another function's parameter of that name is another value.
 */
export function ownExportAt(site: Node, object: string, member: string): { name: string; local?: string } | null {
  for (let p = site.parent; p; p = p.parent) {
    if (p.type === "program") {
      if (topLevelNames(p).has(object)) return null;
      const local = statedExports(p).get(member);
      return { name: member, ...(local ? { local } : {}) };
    }
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (declaredIn(p).has(object)) return null;
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, object)) return null;
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      if (varsOf(p).has(object)) return null;
      if (parametersOnce(p).has(object)) return wrapperExports(p).has(member) ? { name: member, local: member } : null;
    }
  }
  return null;
}

/**
 * The local name each export of a CommonJS module is given by the statements of its own level and their blocks
 * (`exports.kickOff = begin`, `module.exports = { begin, kickOff: begin }`); null for one that is given another value (a
 * function written in place, `training.warmUp`) or two names.
 */
function statedExports(program: Node): Map<string, string | null> {
  const m = memo(program);
  if (m.stated) return m.stated;
  const out = (m.stated = new Map<string, string | null>());
  const state = (name: string, value: Node | null): void => {
    // `exports.kickOff = void 0;`: a compiler's placeholder for the assignment below it.
    if (value && /^(?:void\s+0|undefined|null)$/.test(value.text)) return;
    const local = value && (value.type === "identifier" || value.type === "shorthand_property_identifier") ? value.text : null;
    out.set(name, out.has(name) && out.get(name) !== local ? null : local);
  };
  const assigned = (a: Node): void => {
    const targets: string[] = [];
    let value: Node | null = a;
    for (; value?.type === "assignment_expression"; value = value.childForFieldName("right")) targets.push(value.childForFieldName("left")?.text.replace(/\s+/g, "") ?? "");
    for (const t of targets) {
      const member = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/.exec(t)?.[1];
      if (member) state(member, value);
      else if (t === "module.exports" && value?.type === "object") {
        for (const p of value.namedChildren) {
          if (p.type === "shorthand_property_identifier") state(p.text, p);
          else if (p.type === "pair") state((p.childForFieldName("key")?.text ?? "").replace(/^(["'])(.*)\1$/s, "$2"), p.childForFieldName("value"));
          else if (p.type === "method_definition") state(p.childForFieldName("name")?.text ?? "", null);
        }
      }
    }
  };
  const walk = (n: Node): void => {
    for (const c of n.namedChildren) {
      if (FUNCTION_BOUNDARIES.has(c.type)) continue;
      if (c.type === "assignment_expression") assigned(c);
      else if (c.type === "expression_statement" || c.type === "sequence_expression" || c.type === "variable_declarator" || /(?:_statement|_declaration|_block|_clause)$/.test(c.type)) walk(c);
    }
  };
  walk(program);
  return out;
}

/**
 * The functions a wrapper at the module's own level declares and exports under their own names, by statements of its
 * body (`exports.kickOff = kickOff`, `module.exports.kickOff = kickOff`). Empty for any other function.
 */
function wrapperExports(fn: Node): Set<string> {
  const store = memo(fn).wrapperExports;
  const hit = store.get(fn.id);
  if (hit) return hit;
  const out = new Set<string>();
  store.set(fn.id, out);
  const inPlace = (fn.type === "function_expression" || fn.type === "arrow_function") && !enclosingFunctionNode(fn);
  if (!inPlace) return out;
  const declared = declaredFunctionsOnce(fn);
  for (const stmt of fn.childForFieldName("body")?.namedChildren ?? []) {
    const set = stmt.type === "expression_statement" ? stmt.namedChildren[0] : null;
    if (set?.type !== "assignment_expression") continue;
    const left = set.childForFieldName("left");
    const right = set.childForFieldName("right");
    if (left?.type !== "member_expression" || right?.type !== "identifier") continue;
    const object = left.childForFieldName("object")?.text;
    const name = left.childForFieldName("property")?.text;
    if ((object === "exports" || object === "module.exports") && name === right.text && declared.has(name)) out.add(name);
  }
  return out;
}

/**
 * True where `name` at `site` is a binding of the module itself: no enclosing block, loop, catch or function
 * (parameters included) between the site and the top level binds it, and the top level declares or imports it.
 */
export function moduleBindingAt(site: Node, name: string): boolean {
  return bindingScopeAt(site, name) === "module";
}

/**
 * True where a parameter, local, loop or catch binding of an enclosing scope hides `name` at `site`
 * (`CallExtractionHooks.receiverReboundAt`): a call through it is on that binding, never on a module's namesake. A
 * module the function loads itself is an import there, as at the top level.
 */
export function reboundBelowModuleAt(site: Node, name: string): boolean {
  return bindingScopeAt(site, name) === "inner" && !loadedAt(site, name);
}

/** Every name the statements directly in `block` bind: variables whatever they hold, functions and classes. */
function everyNameIn(block: Node): Set<string> {
  const m = memo(block);
  const hit = m.everyName.get(block.id);
  if (hit) return hit;
  const out = new Set<string>();
  const read = (stmt: Node): void => {
    if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") declaratorNames(stmt, out, true);
    else if (stmt.type === "switch_case" || stmt.type === "switch_default") for (const s of stmt.namedChildren) read(s);
    else if (stmt.type === "function_declaration" || stmt.type === "generator_function_declaration" || stmt.type === "class_declaration" || stmt.type === "abstract_class_declaration") {
      const name = stmt.childForFieldName("name");
      if (name) out.add(name.text);
    }
  };
  for (const stmt of block.namedChildren) read(stmt);
  m.everyName.set(block.id, out);
  return out;
}

/**
 * True where `name` at `site` is bound by any scope below the top level, so it is never the module's binding of that name: as
 * `reboundBelowModuleAt`, and by a function or a function value a scope around the site declares too, which that one leaves to
 * the linker (`build((e) => { function kickoff() {} function play() { kickoff(); } })` beside a module-level `var kickoff`).
 */
export function boundBelowModuleAt(site: Node, name: string): boolean {
  for (let p = site.parent; p && p.type !== "program"; p = p.parent) {
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (everyNameIn(p).has(name)) return true;
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, name)) return true;
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      if (parametersOnce(p).has(name) || varsOf(p, true).has(name)) return true;
    }
  }
  return false;
}

/** The functions declared in the blocks of `fn`'s body, not directly in it nor in a nested function; read once per tree, as few functions hold any. */
function blockFunctionNames(fn: Node): ReadonlySet<string> | undefined {
  const m = memo(fn);
  if (!m.blockFunctions) {
    m.blockFunctions = new Map();
    for (const d of fn.tree.rootNode.descendantsOfType(["function_declaration", "generator_function_declaration"])) {
      const name = d.childForFieldName("name");
      const block = d.parent;
      let owner = block;
      while (owner && !FUNCTION_BOUNDARIES.has(owner.type)) owner = owner.parent;
      if (!name || !owner || (block!.type === "statement_block" && block!.parent?.id === owner.id)) continue;
      const names = m.blockFunctions.get(owner.id);
      if (names) names.add(name.text);
      else m.blockFunctions.set(owner.id, new Set([name.text]));
    }
  }
  return m.blockFunctions.get(fn.id);
}

/** Every name the statements (or, for a function, its hoisted `var`s) of `scope` declare, with the declaration; null for a name two of them do. */
function declarationsOf(scope: Node, hoisted: boolean): Map<string, Node | null> {
  const m = memo(scope);
  const hit = m.declarations.get(scope.id);
  if (hit) return hit;
  const out = new Map<string, Node | null>();
  const add = (name: string, decl: Node): void => void out.set(name, out.has(name) ? null : decl);
  const bind = (d: Node): void => {
    // An alias of the file's own function stands for a declaration elsewhere.
    const alias = publishedAlias(d);
    if (alias) return void out.set(alias, null);
    const names = new Set<string>();
    patternNames(d.childForFieldName("name"), names);
    for (const name of names) add(name, d);
  };
  const read = (stmt: Node): void => {
    if (stmt.type === "export_statement" || stmt.type === "switch_case" || stmt.type === "switch_default") for (const s of stmt.namedChildren) read(s);
    else if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
      for (const d of stmt.namedChildren) if (d.type === "variable_declarator") bind(d);
    } else if (stmt.type.endsWith("_declaration")) {
      const name = stmt.childForFieldName("name");
      if (name) add(name.text, stmt);
    }
  };
  if (hoisted) {
    for (const d of declaratorsOf(scope, true)) bind(d);
    // A function a block declares is the block's own in a module, the whole function's in a sloppy script: not told apart.
    for (const name of blockFunctionNames(scope) ?? []) out.set(name, null);
  } else for (const stmt of scope.namedChildren) read(stmt);
  m.declarations.set(scope.id, out);
  return out;
}

/**
 * The one declaration `name` is bound to at `site`: of the nearest scope that binds it, a block's, a function's or the file's.
 * Null where that is a parameter, a loop or catch binding, or a name the scope declares twice.
 */
export function declarationAt(site: Node, name: string): Node | null {
  const bound = bindingAt(site, name);
  return bound && /(?:_declaration|_declarator|^class)$/.test(bound.type) ? bound : null;
}

/**
 * The node that binds `name` at `site`: as `declarationAt`, or the parameters, loop head, catch clause or named function
 * expression that does. Null too for a parameter that names a module (`injectedFactory`) or the property it is taken from
 * (`shorthandParameter`): a function of that name elsewhere may be what it holds.
 */
export function bindingAt(site: Node, name: string): Node | null {
  return nearestBinding(site, name) ?? null;
}

/** `bindingAt`, with undefined where no scope around the site binds the name: an import does, or nothing in the file. */
export function nearestBinding(site: Node, name: string): Node | null | undefined {
  for (let p = site.parent; p; p = p.parent) {
    if (p.type === "statement_block" || p.type === "switch_body" || p.type === "program") {
      const found = declarationsOf(p, false).get(name);
      if (found !== undefined) return found;
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, name)) return p.childForFieldName(p.type === "for_statement" ? "initializer" : p.type === "catch_clause" ? "parameter" : "left");
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      const found = declarationsOf(p, true).get(name);
      if (found !== undefined) return found;
      if (parametersOnce(p).has(name)) return injectedFactory(p) || shorthandParameter(p, name) ? null : p.childForFieldName("parameters") ?? p.childForFieldName("parameter");
      if ((p.type === "function_expression" || p.type === "generator_function") && p.childForFieldName("name")?.text === name) return p;
    } else if (p.type === "class" && p.childForFieldName("name")?.text === name) {
      return p;
    }
  }
  return undefined;
}

/** Whether an object literal (through `as`/`satisfies`) holds `key`: a pair, a method or a shorthand member. */
function objectHasKey(value: Node | null, key: string): boolean {
  let v = value;
  while (v && (v.type === "as_expression" || v.type === "satisfies_expression" || v.type === "parenthesized_expression")) v = v.namedChildren[0] ?? null;
  if (v?.type !== "object") return false;
  return v.namedChildren.some((m) => {
    if (m.type === "shorthand_property_identifier") return m.text === key;
    if (m.type !== "pair" && m.type !== "method_definition") return false;
    const k = m.childForFieldName("key") ?? m.childForFieldName("name");
    return !!k && (k.type === "string" ? k.text.slice(1, -1) : k.text) === key;
  });
}

/** The first declarator of each name among the statements directly in `block`. */
function firstDeclaratorsIn(block: Node): ReadonlyMap<string, Node> {
  const m = memo(block);
  const hit = m.declarators.get(block.id);
  if (hit) return hit;
  const out = new Map<string, Node>();
  for (const stmt of block.namedChildren) {
    if (stmt.type !== "lexical_declaration" && stmt.type !== "variable_declaration") continue;
    for (const d of stmt.namedChildren) {
      const name = d.type === "variable_declarator" ? d.childForFieldName("name")?.text : undefined;
      if (name !== undefined && !out.has(name)) out.set(name, d);
    }
  }
  m.declarators.set(block.id, out);
  return out;
}

/**
 * True where the nearest binding of `head` below the module is a `const`/`let`/`var` whose initializer is an object
 * literal holding `key`: a call `head.key(…)` there is that object's own member, not a rebound value.
 */
export function ownMemberObjectAt(site: Node, head: string, key: string): boolean {
  for (let p = site.parent; p; p = p.parent) {
    if (p.type === "program") return false;
    if (p.type === "statement_block" || p.type === "switch_body") {
      if (!declaredIn(p).has(head)) continue;
      const declarator = firstDeclaratorsIn(p).get(head);
      return !!declarator && objectHasKey(declarator.childForFieldName("value"), key);
    } else if (p.type === "for_statement" || p.type === "for_in_statement" || p.type === "catch_clause") {
      if (headBinds(p, head)) return false;
    } else if (FUNCTION_BOUNDARIES.has(p.type)) {
      if (varsOf(p).has(head) || parametersOnce(p).has(head)) return false;
    }
  }
  return false;
}

/** The names a program's top level declares, exports or imports. */
function topLevelNames(program: Node): Set<string> {
  const m = memo(program);
  const hit = m.tops.get(program.id);
  if (hit) return hit;
  const out = new Set(declaredIn(program));
  for (const stmt of program.namedChildren) {
    if (stmt.type === "export_statement") {
      const decl = stmt.childForFieldName("declaration");
      if (decl?.type === "lexical_declaration" || decl?.type === "variable_declaration") declaratorNames(decl, out);
    } else if (stmt.type === "import_statement") {
      const clause = stmt.namedChildren.find((c) => c.type === "import_clause");
      for (const id of clause?.descendantsOfType("identifier") ?? []) if (id) out.add(id.text);
    }
  }
  m.tops.set(program.id, out);
  return out;
}

/** True where a parameter of a function enclosing `site` binds `name`: a value handed in. */
export function boundByParameterAt(site: Node, name: string): boolean {
  for (let p = site.parent; p && p.type !== "program"; p = p.parent) if (FUNCTION_BOUNDARIES.has(p.type) && parametersOnce(p).has(name)) return true;
  return false;
}

/** True where an enclosing scope strictly between `site` and `scope` (a block or function body) rebinds `name`. */
export function reboundBefore(site: Node, name: string, scope: Node): boolean {
  return bindingScopeAt(site, name, scope) === "inner";
}
