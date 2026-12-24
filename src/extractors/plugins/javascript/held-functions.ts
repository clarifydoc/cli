import type { Node, Tree } from "web-tree-sitter";
import { subscriptionOf } from "./component-subscriptions.js";
import { reactiveCallbackName } from "./reactive-cells.js";
import { libraryCallbackName } from "./library-callbacks.js";
import { keyText } from "./node-utils.js";
import { angularMemberName } from "./angularjs.js";
import { invokedInPlace } from "./iife-locals.js";

/**
 * Function values written in place and handed on to run later — each a function of its own
 * (`CallExtractionHooks.heldFunction`), so whatever joins a later run to it lands on the function
 * itself, never on the whole function that wrote it:
 *
 *   - a callback subscribed to a dialog's output or outcome:
 *     `ref.componentInstance.saved.subscribe(() => this.reload())` → `<ClubEditDialog@saved@12>`;
 *   - an `on[A-Z]…` option of a component the script opens:
 *     `modal.open(ConfirmBox, { onConfirm: () => removeClub() })` → `<ConfirmBox:onConfirm@14>`;
 *   - a member assigned a function inside a function: `toast.action = () => reload()` → `<toast.action@17>`;
 *   - a member assigned a function in a block of the script's own level, which runs as the script loads:
 *     `if (worker) { self.onmessage = (e) => run(e.data); }` → `<self.onmessage@4>` (`inLoadTimeBlock`);
 *   - a member of an object in a declared array: `const items = [{ run: () => sell() }]` → `<items[].run@3>`;
 *   - an arrow handed to a component under a prop no `on…` name marks, that calls no function the file declares:
 *     `<Closer handleClose={() => axios.post('/x')} />` → `<Closer:handleClose@9>` (`jsxPropFunction`);
 *   - a watcher or effect callback a write in the file re-runs (`reactive-cells.ts`):
 *     `watch(query, () => search())` with `query.value = q` in a handler → `<watch@21>`;
 *   - an option callback a library object runs from its methods (`library-callbacks.ts`):
 *     `useVueTable({ onPaginationChange: (u) => load(u) })` → `<useVueTable:onPaginationChange@21>`.
 *
 * The function that wrote it hands it on (`passed: "argument"`), so whatever reached the writer's
 * calls still reaches them, one `passes` hop further.
 */

const FUNCTION_VALUES: ReadonlySet<string> = new Set(["arrow_function", "function_expression"]);
/** Statements whose blocks run where they are written. */
const LOAD_TIME_BLOCKS: ReadonlySet<string> = new Set([
  "if_statement", "else_clause", "try_statement", "catch_clause", "finally_clause", "statement_block",
  "switch_statement", "switch_body", "switch_case", "switch_default",
  "for_statement", "for_in_statement", "while_statement", "do_statement", "labeled_statement",
]);
/** What stands between an IIFE and the statement it is: `(function () { … }).call(this);`, `!function () { … }();`. */
const IIFE_WRAPPERS: ReadonlySet<string> = new Set(["parenthesized_expression", "call_expression", "member_expression", "unary_expression", "expression_statement"]);
/** Wrappers a declared array may sit in: `ref([…])`, `computed(() => […])`. */
const ARRAY_WRAPPERS = /^(?:ref|shallowRef|reactive|shallowReactive|readonly|computed|signal|useState|useMemo|useRef)$/;
/** Object keys a component's options hand its props under (`open(Box, { props: { onConfirm } })`). */
const PROPS_KEYS: ReadonlySet<string> = new Set(["props", "componentProps", "propsData", "attrs"]);
/** Keys of a declared array's objects that hold no callback the template runs, but a lazily loaded module or a nested route. */
const NOT_CALLBACK_KEYS: ReadonlySet<string> = new Set(["component", "components", "loader", "lazy", "loadChildren", "loadComponent", "children", "redirect", "redirectTo", "resolve", "canActivate", "canDeactivate", "beforeEnter"]);

let memoTree: Tree | null = null;
let memo = new Map<number, string>();
let memoNodes: Array<{ name: string; node: Node }> = [];

/** The held functions of a tree: function node id → its name. Read once per tree. */
export function heldFunctionsOf(tree: Tree): ReadonlyMap<number, string> {
  if (tree === memoTree) return memo;
  memoTree = tree;
  memo = new Map();
  memoNodes = [];
  let imported: Set<string> | null = null;
  const taken = new Set<string>();
  // One native query for the function expressions, in source order; each is judged by its parents alone.
  for (const n of tree.rootNode.descendantsOfType([...FUNCTION_VALUES])) {
    if (!n) continue;
    let name = heldName(n, () => (imported ??= importedNames(tree.rootNode)));
    if (!name) continue;
    // Two in one line under one key (`[{ run: () => a() }, { run: () => b() }]`): each keeps its own name.
    if (taken.has(name) && !name.endsWith(">")) continue;
    for (let i = 2; taken.has(name); i++) name = name.replace(/(?:#\d+)?>$/, `#${i}>`);
    taken.add(name);
    memo.set(n.id, name);
    memoNodes.push({ name, node: n });
  }
  return memo;
}

/**
 * The held function's name for a function node, or null when it is no held function.
 *
 * Extracts a function expression no declarator names as a function of its own, named for where it is held: a dialog
 * output's `subscribe(() => …)` → `<ClubEditDialog@saved@12>`, an `on[A-Z]` option of a component the script opens →
 * `<ConfirmBox:onConfirm@14>`, a member assigned in a function → `<toast.action@17>`, an object of a declared array →
 * `<items[].run@3>`, a watcher/effect callback a write in the file re-runs → `<watch@21>`, `<useEffect@7>`,
 * `<effect@15>` (see `FileAnalysis.reactiveCells`), an option callback a library object runs →
 * `<useVueTable:onPaginationChange@21>`.
 *
 * The walk stops at a held function and records the enclosing function handing it on (`passed: "argument"`; module
 * code hands it on from `<setup>`). Ordinary inline arrows (`onClick={() => save()}`, a `useEffect` nothing re-runs,
 * `.then`) stay the writer's.
 */
export function heldFunction(node: Node): string | null {
  if (!FUNCTION_VALUES.has(node.type)) return null;
  return heldFunctionsOf(node.tree).get(node.id) ?? null;
}

/**
 * Whether a held function is assigned to a member in a load-time block (`if (debug) { League.kickoff = () => … }`). The
 * block may not run, so the object's own `kickoff` may be the one called: no call through the object is joined to it.
 */
export function mayBeAssigned(fn: Node): boolean {
  return fn.parent?.type === "assignment_expression" && inLoadTimeBlock(fn.parent);
}

/** Every held function of a tree, with its node, in source order. */
export function heldFunctionNodes(tree: Tree): ReadonlyArray<{ name: string; node: Node }> {
  heldFunctionsOf(tree);
  return memoNodes;
}

function heldName(fn: Node, imported: () => ReadonlySet<string>): string | null {
  const line = fn.startPosition.row + 1;
  const parent = fn.parent;
  if (!parent) return null;
  // `this.load = function …` in an AngularJS service, `$scope.save = function …` in its controller: the member of the registered name.
  if (parent.type === "assignment_expression" || parent.type === "pair") {
    const member = angularMemberName(fn);
    if (member) return member;
  }
  const reactive = parent.type === "arguments" ? reactiveCallbackName(fn) : null;
  if (reactive) return reactive;
  // `x.subscribe(() => …)`, `x.subscribe({ next: () => … })`, `ref.result.then((r) => …)`.
  const call = parent.type === "arguments" ? parent.parent : parent.type === "pair" && parent.childForFieldName("key")?.text === "next" ? parent.parent?.parent?.parent : null;
  if (call?.type === "call_expression" && firstArgument(call)?.id === (parent.type === "arguments" ? fn.id : parent.parent!.id)) {
    const sub = subscriptionOf(call);
    if (sub) return `<${sub.component.replace(/^this\./, "")}@${sub.event}@${line}>`;
  }
  if (parent.type === "arguments") {
    const handed = hookPropCallback(fn, parent, line);
    if (handed) return handed;
  }
  if (parent.type === "jsx_expression") return jsxPropFunction(fn, parent, line);
  if (parent.type === "pair") return libraryCallbackName(fn) ?? pairName(parent, line, imported);
  // `toast.action = () => …` inside a function or a load-time block: what runs when the holder's member is called.
  if (parent.type === "assignment_expression" && parent.childForFieldName("right")?.id === fn.id) {
    const left = parent.childForFieldName("left");
    const path = left?.type === "member_expression" ? left.text.replace(/\s+/g, "") : "";
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(path) || /^(?:this|module|exports)\./.test(path)) return null;
    if (inLoadTimeBlock(parent)) return `<${path}@${line}>`;
    if (/^(?:window|globalThis)\./.test(path) || path.includes(".prototype.")) return null;
    return insideFunction(parent) ? `<${path}@${line}>` : null;
  }
  return null;
}

/**
 * `useFixtureList((params) => props.fetcher(params))`: an arrow handed to a hook that only calls a function the
 * component's own props hold → `<useFixtureList:arg0@34>`. The hook runs it later; the prop is bound by whoever renders
 * the component, which a link from the arrow's own function reaches once the props are joined.
 *
 * An arrow handed to a hook that only calls one of the component's props (`useFixtureList((p) => props.fetcher(p))`)
 * is held as `<useFixtureList:arg0@34>`.
 */
function hookPropCallback(fn: Node, args: Node, line: number): string | null {
  const callee = args.parent?.type === "call_expression" ? args.parent.childForFieldName("function") : null;
  if (callee?.type !== "identifier" || !/^use[A-Z][\w$]*$/.test(callee.text)) return null;
  let body = fn.childForFieldName("body");
  if (body?.type === "statement_block" && body.namedChildCount === 1) {
    const only = body.namedChild(0);
    body = only?.type === "expression_statement" || only?.type === "return_statement" ? only.namedChild(0) : null;
  }
  if (body?.type === "await_expression") body = body.namedChild(0);
  const called = body?.type === "call_expression" ? body.childForFieldName("function") : null;
  if (!called || !/^props\.[A-Za-z_$][\w$]*$/.test(called.text)) return null;
  const index = args.namedChildren.filter((a) => a?.type !== "comment").findIndex((a) => a!.id === fn.id);
  return index < 0 ? null : `<${callee.text}:arg${index}@${line}>`;
}

/**
 * `<Closer handleClose={() => setOpen(false)} />`: an arrow written under a prop of a component tag that no event name marks.
 * One that hands on a function the file declares (`order={(s) => orderKit(s)}`) is that function's handoff already
 * (`jsxFunctionProps`), so it stays unnamed.
 *
 * An arrow under a JSX prop no `on…` marks that calls no function of the file is held as `<Tag:prop@line>`; project
 * components only, never a library's.
 */
function jsxPropFunction(fn: Node, expression: Node, line: number): string | null {
  const attr = expression.parent;
  if (attr?.type !== "jsx_attribute" || expression.namedChild(0)?.id !== fn.id) return null;
  const name = attr.namedChild(0);
  const tag = attr.parent?.childForFieldName("name")?.text ?? "";
  if (name?.type !== "property_identifier" || /^on[A-Z]/.test(name.text) || !/^[A-Z][\w$]*$/.test(tag)) return null;
  // The project's own component (declared here, or imported from a relative / aliased path), never a library's (`<Select getLabel={…} />`).
  if (!projectComponent(fn.tree, tag)) return null;
  const body = fn.childForFieldName("body");
  const call = body?.type === "call_expression" ? body : body?.descendantsOfType("call_expression")[0] ?? null;
  const callee = call?.childForFieldName("function");
  const handed = callee?.type === "identifier" ? callee.text : callee?.type === "member_expression" && /^this\.[A-Za-z_$][\w$]*$/.test(callee.text) ? callee.text.slice(5) : null;
  if (handed && declaredFunctionNames(fn.tree).has(handed)) return null;
  return `<${tag}:${name.text}@${line}>`;
}

/** `Tag:prop` for an array written in a prop's `{…}` of a project component's tag (no `on…` prop: that is an event), else null. */
function jsxArrayHolder(expression: Node): string | null {
  const attr = expression.parent;
  if (attr?.type !== "jsx_attribute") return null;
  const name = attr.namedChild(0);
  const tag = attr.parent?.childForFieldName("name")?.text ?? "";
  if (name?.type !== "property_identifier" || /^on[A-Z]/.test(name.text) || !/^[A-Z][\w$]*$/.test(tag)) return null;
  return projectComponent(expression.tree, tag) ? `${tag}:${name.text}` : null;
}

/** Whether the file declares `tag` or imports it from a path of the project (`./x`, `../x`, `@/x`, `~/x`, `#x`). */
function projectComponent(tree: Tree, tag: string): boolean {
  for (const stmt of tree.rootNode.namedChildren) {
    if (stmt?.type === "import_statement") {
      const clause = stmt.namedChildren.find((c) => c?.type === "import_clause");
      const source = stmt.childForFieldName("source")?.text.slice(1, -1) ?? "";
      if (clause?.descendantsOfType("identifier").some((id) => id?.text === tag)) return /^(?:\.{1,2}\/|@\/|~\/|#)/.test(source);
    }
  }
  return declaredFunctionNames(tree).has(tag) || tree.rootNode.descendantsOfType(["class_declaration"]).some((c) => c?.childForFieldName("name")?.text === tag);
}

let declaredTree: Tree | null = null;
let declaredNames = new Set<string>();

/** The functions and methods a file declares by name: declarations, `const f = () => …`, methods and function-valued fields. */
function declaredFunctionNames(tree: Tree): ReadonlySet<string> {
  if (tree === declaredTree) return declaredNames;
  declaredTree = tree;
  declaredNames = new Set();
  const root = tree.rootNode;
  for (const n of root.descendantsOfType(["function_declaration", "generator_function_declaration", "method_definition"])) {
    const id = n?.childForFieldName("name");
    if (id) declaredNames.add(id.text);
  }
  for (const n of root.descendantsOfType(["variable_declarator", "public_field_definition", "field_definition"])) {
    const value = n?.childForFieldName("value");
    if (value && FUNCTION_VALUES.has(value.type)) {
      const id = n!.childForFieldName("name") ?? n!.childForFieldName("property");
      if (id) declaredNames.add(id.text);
    }
  }
  return declaredNames;
}

/** An option callback of a component the script opens, or a callback of an object in a declared array. */
function pairName(pair: Node, line: number, imported: () => ReadonlySet<string>): string | null {
  const key = keyText(pair.childForFieldName("key"));
  const object = pair.parent;
  if (!key || object?.type !== "object") return null;
  if (/^on[A-Z]\w*$/.test(key)) {
    let options: Node = object;
    const outer = object.parent;
    if (outer?.type === "pair" && PROPS_KEYS.has(keyText(outer.childForFieldName("key")) ?? "") && outer.parent?.type === "object") options = outer.parent;
    const args = options.parent;
    const first = args?.type === "arguments" ? args.namedChildren.filter((a) => a?.type !== "comment") : [];
    if (first.length >= 2 && first[1]!.id === options.id && first[0]!.type === "identifier" && /^[A-Z]/.test(first[0]!.text) && imported().has(first[0]!.text)) {
      return `<${first[0]!.text}:${key}@${line}>`;
    }
  }
  if (object.parent?.type !== "array" || NOT_CALLBACK_KEYS.has(key)) return null;
  const holder = arrayHolder(object.parent);
  // A function under a prop's array that returns markup (`cell: () => <b />`) renders, it is no handler to follow.
  if (holder?.includes(":") && pair.childForFieldName("value")?.descendantsOfType(["jsx_element", "jsx_self_closing_element", "jsx_fragment"]).length) return null;
  return holder ? `<${holder}[].${key}@${line}>` : null;
}

/** The name a declared array is held under: `const items = […]`, `items = […]` (a field), `items: […]`, `computed(() => […])`, `items() { return […]; }`. */
function arrayHolder(array: Node): string | null {
  let at: Node = array;
  for (let hop = 0; hop < 6; hop++) {
    const p = at.parent;
    if (!p) return null;
    if (p.type === "variable_declarator" && p.childForFieldName("value")?.id === at.id) return identifierText(p.childForFieldName("name"));
    if ((p.type === "public_field_definition" || p.type === "field_definition") && p.childForFieldName("value")?.id === at.id) {
      return identifierText(p.childForFieldName("name") ?? p.childForFieldName("property"));
    }
    if (p.type === "pair" && p.childForFieldName("value")?.id === at.id) return keyText(p.childForFieldName("key"));
    // `<ActionBar actions={[{ run: () => award() }]} />`: the array a project component's tag hands down under a prop.
    if (p.type === "jsx_expression" && hop === 0) return jsxArrayHolder(p);
    if (p.type === "parenthesized_expression" || p.type === "as_expression" || p.type === "satisfies_expression") {
      at = p;
      continue;
    }
    if (p.type === "arguments") {
      const call = p.parent;
      const callee = call?.type === "call_expression" ? call.childForFieldName("function") : null;
      if (callee?.type !== "identifier" || !ARRAY_WRAPPERS.test(callee.text)) return null;
      at = call!;
      continue;
    }
    // `computed(() => [...])`: the arrow's body is the array.
    if (p.type === "arrow_function" && p.childForFieldName("body")?.id === at.id) {
      at = p;
      continue;
    }
    // `items() { return [...]; }`, `get items() { return [...]; }`.
    if (p.type === "return_statement") {
      const block = p.parent;
      const method = block?.type === "statement_block" ? block.parent : null;
      if (method?.type === "method_definition") return keyText(method.childForFieldName("name"));
      if (method?.type === "arrow_function" || method?.type === "function_expression") {
        at = method;
        continue;
      }
      return null;
    }
    return null;
  }
  return null;
}

function firstArgument(call: Node): Node | null {
  return call.childForFieldName("arguments")?.namedChildren.find((a) => a?.type !== "comment") ?? null;
}

function identifierText(n: Node | null | undefined): string | null {
  return n && (n.type === "identifier" || n.type === "property_identifier") ? n.text : null;
}

/** Whether a node sits in a function's body, not at a script's own level or in an IIFE wrapping it. */
function insideFunction(n: Node): boolean {
  for (let p = n.parent; p; p = p.parent) {
    if (p.type === "method_definition" || p.type === "function_declaration" || p.type === "generator_function_declaration") return true;
    if (p.type === "arrow_function" || p.type === "function_expression") {
      let callee: Node = p;
      while (callee.parent?.type === "parenthesized_expression") callee = callee.parent;
      return !(callee.parent?.type === "call_expression" && callee.parent.childForFieldName("function")?.id === callee.id);
    }
  }
  return false;
}

/**
 * Whether an assignment is a statement in a block that runs as the script loads: an `if`, `try`, `switch` or loop at the
 * top of the file or of the IIFE that wraps it. The held name says where the function stands and is no name a call can
 * spell: a polyfill (`if (!Array.from) { Array.from = function … }`) or an override takes no `from()`, import, class or
 * page handler of its last name, and the head of its path (`db.trace = …`) does not become a name of the file.
 */
function inLoadTimeBlock(assign: Node): boolean {
  let at: Node | null = assign.parent;
  if (at?.type !== "expression_statement") return false;
  let block = false;
  for (at = at.parent; at && LOAD_TIME_BLOCKS.has(at.type); at = at.parent) {
    // A function's own body is no block of its own.
    if (at.type === "statement_block" && at.parent && FUNCTION_VALUES.has(at.parent.type)) {
      const wrapper = at.parent;
      if (!block || !invokedInPlace(wrapper)) return false;
      for (at = wrapper.parent; at && IIFE_WRAPPERS.has(at.type); ) at = at.parent;
      return at?.type === "program";
    }
    block = true;
  }
  return block && at?.type === "program";
}

/** The names the file's top level imports. */
function importedNames(root: Node): Set<string> {
  const out = new Set<string>();
  for (const stmt of root.namedChildren) {
    if (stmt?.type !== "import_statement") continue;
    const clause = stmt.namedChildren.find((c) => c?.type === "import_clause");
    if (!clause) continue;
    for (const id of clause.descendantsOfType("identifier")) if (id) out.add(id.text);
  }
  return out;
}
