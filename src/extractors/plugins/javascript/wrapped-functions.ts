import type { Node } from "web-tree-sitter";
import { commonJsExport } from "./commonjs-exports.js";
import { escapeRegex } from "../shared/path-utils.js";

/** Function expressions — anonymous ones run on the enclosing function's behalf. */
export const FUNCTION_EXPRESSIONS: ReadonlySet<string> = new Set(["arrow_function", "function_expression"]);

/**
 * Wrappers that return (a memoized, debounced, observing or ref-forwarding
 * version of) the function they are given: `useCallback(fn, deps)`,
 * `memo(Component)`, `forwardRef(render)`, mobx-react's `observer(Component)`,
 * lodash `debounce(fn, ms)` / `throttle(fn, ms)`, VueUse `useDebounceFn(fn, ms)` / `useThrottleFn(fn, ms)`. A member callee counts by
 * its leaf (`React.memo`, `React.forwardRef`).
 */
const IDENTITY_WRAPPERS: ReadonlySet<string> = new Set([
  "useCallback", "useEvent", "useEffectEvent", "useMemoizedFn", "memo", "forwardRef", "observer", "debounce", "throttle", "useDebounceFn", "useThrottleFn",
]);

/** The wrappers of a function that run it unchanged, later or limited (not the ones of components). */
const CALLBACK_WRAPPERS: ReadonlySet<string> = new Set(["useCallback", "useEvent", "useEffectEvent", "useMemoizedFn", "debounce", "throttle", "useDebounceFn", "useThrottleFn"]);

/**
 * The function a wrapper is given BY NAME (`const onSearch = useDebounceFn(applySearch, 300)`,
 * `useCallback(saveClub, [])`): the binding runs it, so it is a function whose one call is that name.
 */
export function wrappedCalleeName(value: Node): string | null {
  if (value.type !== "call_expression") return null;
  const name = wrapperName(value);
  if (!name || !CALLBACK_WRAPPERS.has(name)) return null;
  const first = value.childForFieldName("arguments")?.namedChildren[0];
  return first && (first.type === "identifier" || (first.type === "member_expression" && /^[\w$]+(?:\.[\w$]+)+$/.test(first.text))) ? first.text : null;
}

/**
 * Wrappers whose binding runs the function they are given LAST: Redux
 * Toolkit's `createAsyncThunk("posts/fetch", async () => …)` — dispatching
 * the thunk runs its payload creator, so the binding names that body.
 */
const BODY_LAST_WRAPPERS: ReadonlySet<string> = new Set(["createAsyncThunk"]);

/** Expressions that only parenthesize or type what they hold. */
const TYPE_WRAPPERS = new Set(["parenthesized_expression", "satisfies_expression", "as_expression", "type_assertion", "non_null_expression"]);

/** The wrapper a call is — its callee's name, or a member callee's leaf (`React.memo` → `memo`). */
function wrapperName(call: Node): string | undefined {
  const callee = call.childForFieldName("function");
  return callee?.type === "identifier" ? callee.text : callee?.type === "member_expression" ? callee.childForFieldName("property")?.text : undefined;
}

/**
 * The function an identity wrapper call is given as its first argument (or a
 * body-last wrapper its last), if any — through nested identity wrappers
 * (`memo(forwardRef((props, ref) => …))`) — or a function only parenthesized
 * or typed (`(async () => …) satisfies PageLoad`).
 */
export function wrappedFunction(value: Node, depth = 0): Node | null {
  // `(async ({ url }) => { … }) satisfies PageLoad`, `(() => …) as Handler`: a typed function.
  const inner = peelTypes(value);
  if (inner !== value && FUNCTION_EXPRESSIONS.has(inner.type)) return inner;
  if (value.type !== "call_expression") return null;
  const name = wrapperName(value);
  if (!name) return null;
  const args = value.childForFieldName("arguments")?.namedChildren ?? [];
  if (BODY_LAST_WRAPPERS.has(name)) {
    const fn = [...args].reverse().find((a) => FUNCTION_EXPRESSIONS.has(a.type));
    return fn ?? null;
  }
  if (!IDENTITY_WRAPPERS.has(name)) return null;
  const first = args[0];
  if (first && FUNCTION_EXPRESSIONS.has(first.type)) return first;
  return first?.type === "call_expression" && depth < 3 ? wrappedFunction(first, depth + 1) : null;
}

/** Wrappers of a component whose default export still names that component: HOCs (`withRouter`, `withStyles(…)`), react-redux's `connect`, redux's `compose`, mobx-react's `inject`, plus the identity wrappers. */
const COMPONENT_WRAPPER = /^(?:with[A-Z]\w*|connect|compose|inject)$/;

/**
 * The component a wrapper call is handed — its first argument. `connect`, `compose` and `inject` are factories
 * until applied (`connect(map)(S)`), so they count only as the callee of a call; `memo`, `forwardRef`,
 * `observer` and `with*` wrap a component directly (`withRouter(S)`).
 */
function wrapperOperand(call: Node): Node | null {
  const callee = call.childForFieldName("function");
  const curried = callee?.type === "call_expression";
  const name = curried ? wrapperName(callee) : wrapperName(call);
  if (!name) return null;
  const known = curried ? IDENTITY_WRAPPERS.has(name) || COMPONENT_WRAPPER.test(name) : IDENTITY_WRAPPERS.has(name) || WITH_WRAPPER.test(name);
  return known ? call.childForFieldName("arguments")?.namedChildren[0] ?? null : null;
}

/** A direct HOC call: `withRouter(S)`, `withStyles(styles)` (whose operand the capital letter tells from a style object). */
const WITH_WRAPPER = /^with[A-Z]\w*$/;

/** `(S)`, `S as T`, `S satisfies T`, `S!`, `<T>S`: what a value holds once only parenthesized or typed (`kinds`: the node types that count as such). */
export function peelTypes(value: Node, kinds: ReadonlySet<string> = TYPE_WRAPPERS): Node {
  let inner = value;
  // `<Fc>Club` holds its type first and the expression last.
  while (kinds.has(inner.type) && inner.namedChildren.length > 0) inner = inner.type === "type_assertion" ? inner.namedChildren[inner.namedChildren.length - 1]! : inner.namedChildren[0]!;
  return inner;
}

/**
 * The name a module's default export gives what a component wrapper wraps:
 * `export default memo(function FancyBadge() {…})` → `FancyBadge`,
 * `export default observer(Garage)` → `Garage`, `withRouter(Garage)`,
 * `connect(map)(Garage)`, `compose(a, b)(Garage)` and the same typed
 * (`memo(Garage) as typeof Garage`). `aliasOf` reads a local name's initializer
 * (a `const` never reassigned), so `const Wrapped = memo(Garage); export default
 * Wrapped` reaches `Garage` too. Null for anything else — an anonymous function
 * has no name to give, and a wrapper of no known kind (`createRenderer(Garage)`)
 * makes something that is not the component.
 */
export function wrappedDefaultName(value: Node, aliasOf?: (name: string) => Node | null, depth = 0): string | null {
  const call = peelTypes(value);
  if (call.type !== "call_expression") return null;
  const first = wrapperOperand(call);
  if (!first) return null;
  const operand = peelTypes(first);
  if (operand.type === "identifier") {
    const held = depth < 3 ? aliasOf?.(operand.text) : null;
    const through = held ? wrappedDefaultName(held, aliasOf, depth + 1) : null;
    // A lower-case name is a map, a style object or an action creator, not a component, unless an alias led to one.
    return through ?? (/^[A-Z]/.test(operand.text) ? operand.text : null);
  }
  if (operand.type === "function_expression") return operand.childForFieldName("name")?.text ?? null;
  return operand.type === "call_expression" && depth < 3 ? wrappedDefaultName(operand, aliasOf, depth + 1) : null;
}

/**
 * Whether a function expression is the one a module-level binding names
 * through a wrapper — `const Tyre = observer(() => …)`, `export default
 * memo(function FancyBadge() {…})`: that binding is a function of its own, so
 * its calls are not the module's top level.
 */
export function boundThroughWrapper(fn: Node): boolean {
  let call: Node | null = fn.parent?.type === "arguments" ? fn.parent.parent : null;
  // Out through nested wrappers to the outermost call.
  while (call?.type === "call_expression" && call.parent?.type === "arguments" && call.parent.parent?.type === "call_expression") call = call.parent.parent;
  if (call?.type !== "call_expression" || wrappedFunction(call)?.id !== fn.id) return false;
  const holder = call.parent;
  if (holder?.type === "variable_declarator") return holder.childForFieldName("name")?.type === "identifier";
  return holder?.type === "export_statement" && fn.type === "function_expression" && !!fn.childForFieldName("name");
}

/**
 * The function a module-level binding made by handing it to a wrapper of the project or a library
 * runs — `export const main = handler(async (event) => {…})`, `export const getClub =
 * asyncHandler(async (req, res) => {…})`, `export const GET = withAuth(async (req) => {…})`: what the
 * binding runs is that function, so it names it. Only a handler-shaped argument — async, or (exported)
 * a block body; a factory returning an object (`create((set) => ({…}))`) is no handler. A binding no
 * one imports (`const getClubs = withAuth(async …)`, registered later) holds to `async`.
 */
export function handlerOf(value: Node, exported: boolean): Node | null {
  if (value.type !== "call_expression" || value.childForFieldName("function")?.type !== "identifier") return null;
  const first = value.childForFieldName("arguments")?.namedChildren[0];
  if (!first || !FUNCTION_EXPRESSIONS.has(first.type)) return null;
  const async = first.text.startsWith("async");
  return async || (exported && first.childForFieldName("body")?.type === "statement_block") ? first : null;
}

/**
 * The function a CommonJS module runs as an export's value: written in place (`module.exports = async (req, res) => …`) or
 * handed to a wrapper (`exports.listClubs = withAuth(async (req, res) => …)`, `handlerOf`). Null for a component wrapper.
 */
export function exportedFunction(value: Node): Node | null {
  if (FUNCTION_EXPRESSIONS.has(value.type)) return value;
  return value.type === "call_expression" && !wrappedFunction(value) ? handlerOf(value, true) : null;
}

/**
 * Whether a function expression is the handler a module-level binding names through a wrapper
 * (`handlerOf`): that binding is a function of its own, so its calls are not the module's top level.
 */
export function boundHandler(fn: Node): boolean {
  const call = fn.parent?.type === "arguments" ? fn.parent.parent : null;
  // `export default withAuth(async (req, res) => …)`: the module's default function.
  if (call?.type === "call_expression" && call.parent?.type === "export_statement" && call.parent.parent?.type === "program") return !wrappedFunction(call) && handlerOf(call, true)?.id === fn.id;
  // `module.exports = withAuth(async (req, res) => …)`, `exports.listClubs = withAuth(…)`: the CommonJS module's.
  let assign = call?.type === "call_expression" ? call.parent : null;
  while (assign?.type === "assignment_expression" && assign.parent?.type === "assignment_expression") assign = assign.parent;
  if (assign?.type === "assignment_expression" && assign.parent?.type === "expression_statement" && assign.parent.parent?.type === "program") {
    const exported = commonJsExport(assign);
    return exported !== null && exportedFunction(exported.value)?.id === fn.id;
  }
  const declarator = call?.parent;
  if (call?.type !== "call_expression" || declarator?.type !== "variable_declarator" || declarator.childForFieldName("name")?.type !== "identifier") return false;
  const declaration = declarator.parent;
  const holder = declaration?.parent;
  if (declaration?.type !== "lexical_declaration" && declaration?.type !== "variable_declaration") return false;
  const exported = holder?.type === "export_statement" && holder.parent?.type === "program";
  // Inside a function: the binding is the handler when the markup hands its name on.
  if (!exported && holder?.type !== "program") return holder?.type === "statement_block" && nestedHandlerOf(call, declarator.childForFieldName("name")?.text)?.id === fn.id;
  return handlerOf(call, exported)?.id === fn.id;
}

const FUNCTION_NODES: ReadonlySet<string> = new Set(["arrow_function", "function_expression", "function_declaration", "generator_function", "method_definition"]);

/**
 * Whether the markup of `scope` hands `name` on whole (`onClick={sellCar}`, `<Row onRemove={sellCar} />`). A nested
 * function that takes `name` as a parameter is another binding and is not read. No memo: plugins keep no module state,
 * and the caller only asks for a binding whose callee already proved a function wrapper.
 */
function handedToMarkup(scope: Node, name: string): boolean {
  const own = new RegExp(String.raw`(?<![\w$])${escapeRegex(name)}(?![\w$])`);
  const stack: Node[] = [...scope.namedChildren];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (FUNCTION_NODES.has(n.type) && n.id !== scope.id) {
      const params = n.childForFieldName("parameters") ?? n.childForFieldName("parameter");
      if (params && own.test(params.text)) continue;
    }
    if (n.type === "jsx_expression") {
      const only = n.namedChildren.length === 1 ? n.namedChildren[0] : null;
      if (only?.type === "identifier" && only.text === name) return true;
    }
    for (const c of n.namedChildren) stack.push(c);
  }
  return false;
}

/** The statement lists enclosing `at`, innermost first: the blocks and the program a name may be declared in. */
function* enclosingScopes(at: Node): Generator<Node> {
  for (let p = at.parent; p; p = p.parent) if (p.type === "statement_block" || p.type === "program") yield p;
}

/** The function a name declares in the file's scopes enclosing `site`: `function wrap(f) {…}`, `const wrap = (f) => …`, `const wrap = useCallback((f) => …, [])`. */
function declaredFunction(site: Node, name: string): Node | null {
  for (const scope of enclosingScopes(site)) {
    for (const stmt of scope.namedChildren) {
      const decl = stmt.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
      if (!decl) continue;
      if (decl.type === "function_declaration" && decl.childForFieldName("name")?.text === name) return decl;
      if (decl.type !== "lexical_declaration" && decl.type !== "variable_declaration") continue;
      for (const d of decl.namedChildren) {
        if (d.type !== "variable_declarator" || d.childForFieldName("name")?.text !== name) continue;
        const value = d.childForFieldName("value");
        if (!value) return null;
        return FUNCTION_EXPRESSIONS.has(value.type) ? value : wrappedFunction(value);
      }
    }
  }
  return null;
}

/**
 * Whether a function hands back a function: its expression body is one, or a `return` of its own (not a nested
 * function's) returns a function written in place or one of its own parameters (`return f`).
 */
function returnsFunction(fn: Node): boolean {
  const body = fn.childForFieldName("body");
  if (!body) return false;
  if (FUNCTION_EXPRESSIONS.has(body.type)) return true;
  if (body.type !== "statement_block") return false;
  const params = fn.childForFieldName("parameters")?.text ?? fn.childForFieldName("parameter")?.text ?? "";
  const stack: Node[] = [...body.namedChildren];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (FUNCTION_NODES.has(n.type)) continue;
    if (n.type === "return_statement") {
      const v = n.namedChildren[0];
      if (v && (FUNCTION_EXPRESSIONS.has(v.type) || (v.type === "identifier" && new RegExp(String.raw`(?<![\w$])${escapeRegex(v.text)}(?![\w$])`).test(params)))) return true;
      continue;
    }
    for (const c of n.namedChildren) stack.push(c);
  }
  return false;
}

/**
 * A project wrapper another module declares, by the name it is imported under: `useWrapAsyncOperation`, `withGuard`,
 * `wrapAction`. The extraction sees one file, so this is the spelling alone (a hook that makes a value — `useSelector`,
 * `useStore`, `useAtomValue`, `useQuery`, `compute`, `createSelector` — is none of these).
 */
const IMPORTED_WRAPPER = /^(?:use)?(?:[Ww]rap|[Ww]ith|[Gg]uard)(?:[A-Z]\w*)?$/;

/**
 * The function a binding INSIDE a function made by handing it to a wrapper of the project runs —
 * `const sellCar = wrap(async () => { await removeCar(id); })` in a component whose markup passes
 * `onClick={sellCar}`. What the wrapper returns is the handler, so the binding names that function. Only a callee
 * known to return a function counts: one this file declares whose body returns its function argument or a function
 * (`const wrap = (run) => async () => { try { await run(); } catch {} }`), or an imported one spelled as a wrapper
 * (`IMPORTED_WRAPPER`); `useSelector(...)`, `compute(...)`, `useStore(...)` hand back values. And only a name the
 * markup hands on whole: without that the call could hold a promise.
 */
export function nestedHandlerOf(value: Node, name: string | undefined): Node | null {
  const callee = value.childForFieldName("function");
  if (!name || value.type !== "call_expression" || callee?.type !== "identifier") return null;
  const first = value.childForFieldName("arguments")?.namedChildren[0];
  if (!first || !FUNCTION_EXPRESSIONS.has(first.type)) return null;
  const declared = declaredFunction(value, callee.text);
  if (declared ? !returnsFunction(declared) : !IMPORTED_WRAPPER.test(callee.text)) return null;
  let scope: Node | null = value.parent;
  while (scope && !FUNCTION_EXPRESSIONS.has(scope.type) && scope.type !== "function_declaration" && scope.type !== "program") scope = scope.parent;
  return scope && scope.type !== "program" && handedToMarkup(scope, name) ? first : null;
}
