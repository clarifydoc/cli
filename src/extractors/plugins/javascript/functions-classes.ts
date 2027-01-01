/**
 * Also reads: keyed registries (`extractKeyedRegistry`): `export const saveClub = createThunk(SAVE_CLUB)` and a
 * `[SAVE_CLUB]: handler` entry share only the constant, so the entry becomes a function `[SAVE_CLUB]` (an inline
 * handler's body, or a factory call's calls — `createSaveHandler(section, '/config/club')`, whose URL core's
 * request-factory pass fills at that call) and the creator a function calling it. An entry counts in an object handed
 * to a call (`handleThunks({ … })`) or in a table a property holds (`export default { actionHandlers: { … } }`,
 * registered by another file) where a creator in the same file is made with that key; a computed key in an object
 * written for a value (`headers: { [SessionHeader]: token }`) makes nothing.
 *
 * ES5 constructors: methods also come from `Ctor['prototype'] = { … }` and
 * `Object.defineProperty(Ctor.prototype, "m", { value: fn })` (and `Ctor['prototype']`), including a `value`/`get`
 * naming a function of the file; a call whose `Object` is a shadowed parameter adds none (`prototypeClasses`).
 *
 * A parameter's default that is a callback calling one function (`fetcher = (p) => ClubsApi.list(p)`) is
 * `ParamInfo.defaultCallback` (`=>ClubsApi.list`): with agreeing sites it joins beside them; where they disagree a
 * site passing fewer arguments runs the default as its own instance (a hook called with none states `CallInfo.args`
 * `[]`, else `argCount`). `const onSearch = useDebounceFn(applySearch, 300)` is a function calling `applySearch`.
 */

import { responsesOf } from "./responses.js";
import { exportedFactoryNames } from "./imports-exports.js";
import { BLOCK_OWNERS } from "./block-scope.js";
import { derivedLocalsOf } from "./arg-origins.js";
import { extractZodSchemas } from "./zod-schemas.js";
import { stateAssignedMembers } from "./assigned-members.js";
import type { Node, Tree } from "web-tree-sitter";
import { renderUrlExpr } from "./url-expr.js";
import { FunctionClassExtractor } from "../../functions-classes/base.js";
import type { FunctionInfo, ClassInfo, ParamInfo, PropertyInfo, Language } from "../../functions-classes/base.js";
import type { CallInfo, RouteParamInfo, ValueFlowFact } from "../../../types/analysis.js";
import { getVisibility, extractJsDecorators, stripQuotes } from "../../shared/node-helpers.js";
import { escapeRegex } from "../shared/path-utils.js";
import { REQUEST_PARAM_NAMES, scanRequestAccess } from "./request-access.js";
import { callChainText, extractCalls } from "../../shared/call-graph.js";
import { testCaseFunctions } from "./test-cases.js";
import { heldFunctionNodes } from "./held-functions.js";
import { angularMember, injectedTypes, readAngularFacts } from "./angularjs.js";
import { fieldValueFlow, valueFlowOf } from "./value-flow.js";
import { markOnlyCalled } from "./only-called.js";
import { memberEffectsOf, withJsDocThrows } from "./member-effects.js";
import { contractHandlerObjects } from "./contract-handlers.js";
import { HOOK_NAME, VUE_MACROS } from "./vue-macros.js";
import { namesConvex } from "./routes/convex.js";
import { foldValue, type ValueExpr } from "../../shared/value-resolver.js";
import { astToValueExpr } from "./value-capture.js";
import {
  collectInjectionTokenTypes,
  initializerType,
  injectionOf,
  namesReceiverType,
  restatesType,
  type InjectedType,
} from "./di.js";
import { jsDocImplements, jsDocIsInterface, jsDocParamTypes, jsDocReturnType, jsDocTypeTag, precedingJsDoc } from "./jsdoc.js";
import { commonJsExport } from "./commonjs-exports.js";
import { exportedFunction, FUNCTION_EXPRESSIONS, handlerOf, nestedHandlerOf, wrappedCalleeName, wrappedFunction } from "./wrapped-functions.js";
import { optionsWatchers } from "./reactive-cells.js";
import { isMemberLoaderBody, loadedDefaultSource, loadedMemberCall } from "./loaded-members.js";
import { recordEntries, recordIndexOrigin, recordMemberChain, switchRecordEntries } from "./dispatch-maps.js";
import { ELEMENT_CALLBACKS, KEEPS_ELEMENTS, collectionElement } from "./element-types.js";
import { destructuredParamTypes, inlineParamMembers, objectTypesOf, paramNameSet, type ObjectTypes } from "./destructured-params.js";
import { awaitedCall } from "./node-utils.js";
import { callbackTarget } from "./call-hooks.js";
import { MEMBER_PRESERVING_WRAPPERS } from "./type-aliases.js";
import { typeParameterNamesOf } from "../shared/type-parameter-bounds.js";
import { aliasTypeNames, functionTypeNames } from "./type-binders.js";
import { declaredField } from "./name-binding.js";
import { anonymousHolder } from "./anonymous-scopes.js";
import { iifeLocal } from "./iife-locals.js";
import { SKIP, walkNodesWith } from "../../shared/tree-walk.js";

/** A node whose functions are still to be read. */
interface FunctionPlace {
  node: Node;
  isExported: boolean;
  /** It stands in the module itself, or in an `export` there: the only place where an object of functions is a namespace rather than a value that some function builds and passes around. */
  moduleLevel: boolean;
}

/** Puts nodes on the list of those still to be read, the first one in front. */
type PutPlaces = (nodes: readonly Node[], isExported: boolean, moduleLevel: boolean) => void;

const VARIABLE_DECLARATIONS: ReadonlySet<string> = new Set(["lexical_declaration", "variable_declaration"]);

/** Whether what stands directly in `node` stands in the module itself. */
function isModuleLevel(node: Node): boolean {
  return node.type === "program" || (node.type === "export_statement" && node.parent?.type === "program");
}

/** A local variable whose type the body states (see `FunctionInfo.localTypes`). */
type LocalType = NonNullable<FunctionInfo["localTypes"]>[number];

/** Per-file facts the body scan reads (set by the extractor when a file starts). */
interface ScanContext {
  /** Whether the file has JSDoc type tags worth looking for (a cheap substring gate). */
  jsdoc: boolean;
  /** Same-file `InjectionToken<T>` constants (see `collectInjectionTokenTypes`). */
  tokenTypes: ReadonlyMap<string, string>;
  /** Props `connect(…, mapDispatchToProps)` binds to action creators (see `dispatchPropsOf`). */
  dispatchProps: ReadonlyMap<string, string>;
  /** Names `connect(…, x)` is handed as its dispatch mapper (see `dispatchMappersOf`). */
  dispatchMappers: ReadonlySet<string>;
  /** Top-level `const x = 'literal'` of the file (see `moduleStringConstants`). */
  moduleStrings: ReadonlyMap<string, string>;
  /** Top-level `const x = [{ k: "a" }, …]` of the file: the element each literal writes (see `moduleLiteralCollections`). */
  moduleCollections?: ReadonlyMap<string, { element: string; map: boolean }>;
  /** Names the file declares at top level with a type of their own (see `moduleTypedNames`): a function rebinding one reads its own. */
  moduleTyped?: ReadonlySet<string>;
  /** Classes function bodies declare, by name: whether the class is reported (see `localClassesOf`). */
  localClasses: ReadonlyMap<string, boolean>;
  /** Members of the file's own object types, for a destructured parameter annotated with one (see `destructuredParamTypes`). */
  objectTypes?: ObjectTypes;
}

/**
 * The classes function bodies declare, by name, each with whether it is reported as a class of its own. Two of a name
 * in separate functions are two classes, which core tells apart by the line span each holds (`first.Club.run`,
 * `second.Club.run`). None of a name that has several is reported where the spans cannot tell them apart: two start on
 * one line, or one starts on the line its function starts on (a minified bundle; a class states no column); one sits
 * in a block no function holds (the arms of a module-level `if`), which names no scope; or another is declared in a place
 * that is neither a block nor the top of the file (a `switch` arm). One at the top of the file is what the name means
 * outside those functions.
 */
function localClassesOf(root: Node): Map<string, boolean> {
  const count = new Map<string, number>();
  const rows = new Map<string, Set<number>>();
  const crowded = new Set<string>();
  for (const n of root.descendantsOfType(["class_declaration", "abstract_class_declaration"])) {
    const name = n?.childForFieldName("name")?.text;
    if (!n || !name) continue;
    // Only the function-local declarations count: a top-level namesake is another scope's class.
    if (n.parent?.type !== "statement_block") {
      if (n.parent?.type !== "program" && n.parent?.type !== "export_statement") crowded.add(name);
      continue;
    }
    count.set(name, (count.get(name) ?? 0) + 1);
    const at = rows.get(name) ?? rows.set(name, new Set()).get(name)!;
    if (at.size === at.add(n.startPosition.row).size) crowded.add(name);
    let holder = n.parent.parent;
    while (holder && !LOCAL_CLASS_HOLDERS.has(holder.type)) holder = holder.parent;
    if (!holder || holder.startPosition.row === n.startPosition.row) crowded.add(name);
  }
  return new Map([...count].map(([name, n]) => [name, n === 1 || !crowded.has(name)]));
}

/** The callables a function-local class is held by. */
const LOCAL_CLASS_HOLDERS: ReadonlySet<string> = new Set(["function_declaration", "generator_function_declaration", "function_expression", "generator_function", "arrow_function", "method_definition"]);

/**
 * The file's top-level string constants (`const endpoint = 'users'`), which a
 * class field set from one (`this.resourceName = endpoint`) holds.
 */
function moduleStringConstants(root: Node): Map<string, string> {
  const out = new Map<string, string>();
  for (const stmt of root.namedChildren) {
    const decl = stmt.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (decl?.type !== "lexical_declaration" || !decl.text.startsWith("const")) continue;
    for (const d of decl.namedChildren) {
      const name = d.type === "variable_declarator" ? d.childForFieldName("name") : null;
      const value = d.childForFieldName("value");
      if (name?.type === "identifier" && value?.type === "string" && value.text.length <= 202) out.set(name.text, stripQuotes(value.text));
    }
  }
  return out;
}

/**
 * Top-level `const kinds = [{ kind: "league" }, …]` of the file, by name: the element type each literal writes
 * (see `literalElementType`), which a loop in any function of the file ranges over.
 */
function moduleLiteralCollections(root: Node, sourceText: string): Map<string, { element: string; map: boolean }> {
  const out = new Map<string, { element: string; map: boolean }>();
  for (const stmt of root.namedChildren) {
    const decl = stmt.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (decl?.type !== "lexical_declaration" || decl.children[0]?.type !== "const") continue;
    for (const d of decl.namedChildren) {
      const name = d.type === "variable_declarator" ? d.childForFieldName("name") : null;
      const value = d.childForFieldName("value");
      const element = name?.type === "identifier" && value && !d.children.some((c) => c.type === "type_annotation") ? literalElementType(value) : null;
      if (name && element && !mutatesCollection(sourceText, name.text)) out.set(name.text, { element, map: false });
    }
  }
  return out;
}

/** Names the file declares at top level with a type of their own (an annotation, `new X()`) or as a literal collection. */
function moduleTypedNames(root: Node): Set<string> {
  const out = new Set<string>();
  for (const stmt of root.namedChildren) {
    const decl = stmt.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (decl?.type !== "lexical_declaration" && decl?.type !== "variable_declaration") continue;
    for (const d of decl.namedChildren) {
      const name = d.type === "variable_declarator" ? d.childForFieldName("name") : null;
      const value = d.childForFieldName("value");
      if (name?.type === "identifier" && (value?.type === "new_expression" || value?.type === "array" || d.children.some((c) => c.type === "type_annotation"))) out.add(name.text);
    }
  }
  return out;
}

/** The locals whose type the body states (`FunctionInfo.localTypes` entries with a `type`). */
function typedLocalNames(localTypes: readonly LocalType[] | undefined): string[] {
  return (localTypes ?? []).filter((l) => l.type).map((l) => l.name);
}

/**
 * The body's calls, finished: `calls` with the dynamic-import and handed-over
 * function pseudo-calls appended IN PLACE — the array `extractCalls` returned carries the calls it
 * held back as noise (restored later by the per-file pipeline), keyed by its
 * identity — plus the local variables whose type the body states.
 */
function finishBody(
  calls: CallInfo[],
  body: Node | null,
  paramNames: ReadonlySet<string>,
  ctx: ScanContext,
  params: readonly ParamInfo[] = [],
  skip?: (node: Node) => boolean,
): { calls: CallInfo[]; localTypes?: LocalType[]; returnedSpreads?: string[]; returnedMembers?: NonNullable<FunctionInfo["returnedMembers"]>; returnedListed?: NonNullable<FunctionInfo["returnedListed"]>; returnedFrom?: string[]; valueFlow?: ValueFlowFact[] } {
  const scan = scanBody(body, paramNames, ctx, params, skip);
  // `({ table }: { table: Table })`: the parameter's annotation types the names it binds.
  for (const local of destructuredParamTypes(params, ctx.objectTypes, body)) {
    if (!scan.localTypes.some((l) => l.name === local.name)) scan.localTypes.push(local);
  }
  for (const local of inlineParamMembers(params, body)) {
    if (!scan.localTypes.some((l) => l.name === local.name)) scan.localTypes.push(local);
  }
  const returned = returnedObjectOf(body);
  const returnedMembers = returned && !returned.open ? returned.members : undefined;
  const returnedListed = returned?.open && returned.members.length > 0 ? returned.members : undefined;
  // A concise arrow returns its body.
  const returnedFrom = body && body.type !== "statement_block" ? resultChains(body, []) : scan.returnedFrom;
  calls.push(...scan.extraCalls);
  const flow = valueFlowOf(body, params, skip);
  if (flow) calls.push(...flow.extraCalls);
  // An object literal handed to `useState<Substitution>(…)` is a value of that type: its one-use cell carries it.
  for (const t of flow?.typedTemps ?? []) if (!scan.localTypes.some((l) => l.name === t.name)) scan.localTypes.push({ name: t.name, type: t.type });
  return {
    calls,
    ...(flow?.facts.length ? { valueFlow: flow.facts } : {}),
    ...(scan.localTypes.length > 0 ? { localTypes: scan.localTypes } : {}),
    ...(scan.returnedSpreads.length > 0 ? { returnedSpreads: scan.returnedSpreads } : {}),
    ...(returnedMembers ? { returnedMembers } : {}),
    ...(returnedListed ? { returnedListed } : {}),
    ...(returnedFrom?.length ? { returnedFrom } : {}),
  };
}

/**
 * The returned locals of a composable whose value derives from a parameter (`FunctionInfo.derivedLocals`):
 * only refs and computeds (`kind: "value"` members) of a function with parameters.
 */
/**
 * A Vue Options API component's `data()` members as its other members read them: `data() { return { club: new
 * Club() } }` makes `this.club` in a method, computed, watcher or hook the value of that initializer. Stated on each
 * member function as a `localTypes` entry named `this.club` with the initializer as `from`, which core types like
 * any local's initializer; a member `data()` writes as a literal, `null` or a reference states nothing.
 *
 * A `data()` member written as a call or construction (`settings: new Settings(…)`, its `returnedMembers` `value`
 * entry with `from`) is stated on each other member of the component as a `localTypes` entry `this.settings`, so
 * `this.settings.save()` links to `Settings.save` (core's `chainPoint` types a `this.x` head through such an entry
 * wherever no class is the receiver). A literal, `null` or a bare reference states nothing; a function outside a
 * component's options gets no entry.
 */
function typeDataMembers(members: FunctionInfo[]): void {
  const data = members.find((f) => f.name === "data");
  const typed = (data?.returnedMembers ?? []).filter((m) => m.kind === "value" && m.from);
  if (typed.length === 0) return;
  for (const fn of members) {
    if (fn === data) continue;
    const own = new Set((fn.localTypes ?? []).map((l) => l.name));
    const added = typed.filter((m) => !own.has(`this.${m.key}`)).map((m) => ({ name: `this.${m.key}`, type: "", from: m.from! }));
    if (added.length > 0) fn.localTypes = [...(fn.localTypes ?? []), ...added];
  }
}

function composableLocals(fn: Node, members: FunctionInfo["returnedMembers"]): FunctionInfo["derivedLocals"] {
  const locals = members?.filter((m) => m.kind === "value" && m.local).map((m) => m.local!) ?? [];
  if (locals.length === 0 || !/\b(?:computed|ref|shallowRef)\s*\(/.test(fn.childForFieldName("body")?.text ?? "")) return undefined;
  return derivedLocalsOf(fn, locals);
}

/** `get size() {…}` → "get", `set size(v) {…}` → "set": the keyword a class or object method is declared with. */
function accessorOf(member: Node): "get" | "set" | undefined {
  if (member.type !== "method_definition") return undefined;
  const kw = member.children.find((c) => c.type === "get" || c.type === "set")?.type;
  return kw === "get" || kw === "set" ? kw : undefined;
}

/** Vue reactivity primitives that only build a cell; a function making no other call outside its getters derives values. */
const REACTIVITY_PRIMITIVES: ReadonlySet<string> = new Set(["computed", "ref", "shallowRef", "reactive", "shallowReactive", "readonly", "shallowReadonly", "toRef", "toRefs", "toValue", "unref", "markRaw"]);

/**
 * `"computed"` for a named function (a composable) whose work is deriving values: it holds a Composition `computed(…)`
 * and, outside the getters handed to `computed`, makes no call but reactivity primitives — so a prop it runs is run by
 * the framework when the value is read, never by a person (`FunctionInfo.reactiveGetter`). A function that also runs
 * anything else of its own keeps no mark: the same prop call there may be a handler's.
 *
 * Vue Options API `computed` members (their `get`, not a writable `set`) and `watch` callbacks are marked
 * `FunctionInfo.reactiveGetter` (`computed` / `watch`): the framework runs them on a state change or read, never on a
 * click. A Composition `computed(() => props.f())` is a call of `<setup>`; inside a named composable it marks that
 * function `computed` when, outside the getters handed to `computed`, it makes no call but reactivity primitives
 * (`ref`, `reactive`, `toRef`, …). A Composition `watch(…)` callback (the held `<watch@N>`) is marked `watch`. The
 * mark stays on the function (per-file JSON), so a consumer joins a prop-callback link's `sourceFile` +
 * `sourceSymbol` to it; a function that is both has one link of each.
 */
function composableGetterOf(body: Node | null | undefined): "computed" | undefined {
  if (!body || !body.text.includes("computed")) return undefined;
  const getters: Array<[number, number]> = [];
  const calls = body.descendantsOfType("call_expression").filter((c): c is Node => !!c);
  for (const call of calls) {
    if (call.childForFieldName("function")?.text !== "computed") continue;
    const arg = call.childForFieldName("arguments")?.namedChildren.find((a) => a && a.type !== "comment");
    if (arg) getters.push([arg.startIndex, arg.endIndex]);
  }
  if (getters.length === 0) return undefined;
  for (const call of calls) {
    if (getters.some(([from, to]) => call.startIndex >= from && call.endIndex <= to)) continue;
    const callee = call.childForFieldName("function")?.text ?? "";
    if (!REACTIVITY_PRIMITIVES.has(callee)) return undefined;
  }
  return "computed";
}

/** A call chain off a name: `useClubApi()`, `api.clubs.list()`, `usePublicClubApi(slug).clubs`. */
const RESULT_CHAIN = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\([^()]*\))*$/;

/** Wrappers that leave the value as it is: parentheses, `as T`, `satisfies T`, `x!`. */
const VALUE_WRAPPERS: ReadonlySet<string> = new Set(["parenthesized_expression", "as_expression", "satisfies_expression", "non_null_expression"]);

/** The value under its wrappers: `{ … } as const` is the object. */
function unwrapValue(value: Node | null | undefined): Node | null {
  while (value && VALUE_WRAPPERS.has(value.type)) value = value.namedChild(0);
  return value ?? null;
}

/**
 * A returned value spelled as the linker reads an initializer (`localTypes[].from`): a call (`useClubApi()`), a
 * construction (`new ClubApi()`), a member read off a call (`usePublicClubApi(slug).clubs`) or, where `names`,
 * a local's name. Null for anything else.
 */
function resultChainText(value: Node | null, names: boolean): string | null {
  while (value && VALUE_WRAPPERS.has(value.type)) value = value.namedChild(0);
  if (!value) return null;
  if (value.type === "call_expression") {
    const chain = callChainText(value, "typescript");
    // A chain off an expression (`(await fetch(…)).json()`) names no receiver the linker can type.
    return chain && RESULT_CHAIN.test(chain) ? chain : null;
  }
  if (value.type === "new_expression") {
    const ctor = value.childForFieldName("constructor");
    return ctor && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(ctor.text) ? `new ${ctor.text}()` : null;
  }
  if (value.type === "member_expression") {
    const object = value.childForFieldName("object");
    const property = value.childForFieldName("property");
    const call = object?.type === "call_expression" ? callChainText(object, "typescript") : null;
    return call && RESULT_CHAIN.test(call) && property?.type === "property_identifier" && !value.children.some((c) => c.type === "?.") ? `${call}.${property.text}` : null;
  }
  return names && value.type === "identifier" && value.text !== "undefined" ? value.text : null;
}

/** `into` with the chain each arm of a returned value is (`FunctionInfo.returnedFrom`); null when one is none. */
function resultChains(written: Node | null, into: string[]): string[] | null {
  for (const open = [written]; open.length > 0; ) {
    let value = open.pop() ?? null;
    // `return await useClubApi()` hands back what the awaited call does (the caller awaits the async function).
    while (value && (VALUE_WRAPPERS.has(value.type) || value.type === "await_expression")) value = value.namedChild(0);
    if (value?.type === "ternary_expression") {
      open.push(value.childForFieldName("alternative"), value.childForFieldName("consequence"));
      continue;
    }
    // A fluent method's `return this` is the receiver itself, stated as the bare name `this`.
    const chain = value?.type === "this" ? "this" : resultChainText(value, true);
    if (!chain) return null;
    if (!into.includes(chain)) into.push(chain);
  }
  return into;
}

/** Whether the function enclosing `decl` returns the object literal bound to `name` as a member of what it hands back. */
function handedBack(decl: Node, name: string): boolean {
  let fn: Node | null = decl.parent;
  while (fn && !FUNCTION_EXPRESSIONS.has(fn.type) && fn.type !== "function_declaration" && fn.type !== "generator_function_declaration" && fn.type !== "method_definition") fn = fn.parent;
  return !!returnedMembersOf(fn?.childForFieldName("body") ?? null)?.some((m) => m.local === name && m.kind === "object");
}

/**
 * What the object a function returns holds, by key (`FunctionInfo.returnedMembers`): read from the body's own
 * statements — the declarations that say what each returned local is, and the one `return { … }` of an object literal.
 *
 * A factory's returned object literal becomes `FunctionInfo.returnedMembers` (kinds `function`, `object`, `value`,
 * `inline`, `outer`, `open`): a call on the factory's result names a stated member or nothing, never the factory. An
 * `open` member (the literal spreads a call or hands on another object's member: `signIn: backend.signIn`) leaves the
 * call to the unstated-factory reading; inside a non-arrow method of a returned local object, `this.x` names its
 * sibling. A `value` member written as a call or construction carries it as `from` (`clubs: useClubApi()`). A
 * function with no declared return type states what each `return` is (`FunctionInfo.returnedFrom`: `new ClubApi()`,
 * `useClubApi()`, a local's name); the linker types both as a local's initializer in the factory's own scope, so
 * `const { clubs } = useLeague(); clubs.getAll()` lands on `ClubApi.getAll`. A library's object types nothing.
 * `return await x()` states what `return x()` does; `return this` states the bare name `this` (typed as the receiver
 * the method was called on, so `new YouthQuery().withLeague(a).limit(5).fetch()` stays on the subclass inheriting the
 * fluent base method); `return this.sub` states nothing.
 */
function returnedMembersOf(body: Node | null): NonNullable<FunctionInfo["returnedMembers"]> | undefined {
  const read = returnedObjectOf(body);
  return read && !read.open ? read.members : undefined;
}

/**
 * The members of the object literal a function returns, and whether the literal also spreads something (`open`: it
 * holds members it does not list). {@link returnedMembersOf} is this for a literal that spreads nothing.
 */
function returnedObjectOf(body: Node | null): { members: NonNullable<FunctionInfo["returnedMembers"]>; open: boolean } | undefined {
  if (!body) return undefined;
  const unwrap = (n: Node | null | undefined): Node | null => {
    while (n && (n.type === "parenthesized_expression" || n.type === "as_expression" || n.type === "satisfies_expression")) n = n.namedChild(0);
    return n ?? null;
  };
  const kinds = new Map<string, "function" | "object" | "value" | "open">();
  let obj: Node | null = null;
  if (body.type === "statement_block") {
    for (const stmt of body.namedChildren) {
      if (stmt.type === "function_declaration" || stmt.type === "generator_function_declaration") {
        const n = stmt.childForFieldName("name")?.text;
        if (n) kinds.set(n, "function");
      } else if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
        for (const d of stmt.namedChildren) {
          const n = d.type === "variable_declarator" ? d.childForFieldName("name") : null;
          const v = unwrap(d.childForFieldName("value"));
          if (n?.type !== "identifier") continue;
          kinds.set(
            n.text,
            v && (FUNCTION_EXPRESSIONS.has(v.type) || wrappedFunction(v)) ? "function"
              : v?.type === "object" ? (v.namedChildren.some((e) => e.type === "spread_element") ? "open" : "object")
              : "value",
          );
        }
      } else if (stmt.type === "return_statement") {
        const r = unwrap(stmt.namedChild(0));
        // `return vm.proxy.$store`: a value another object holds, which states no member of the project's.
        if (r?.type === "member_expression") return { members: [], open: false };
        if (r?.type !== "object") return undefined;
        obj = r;
      }
    }
  } else obj = unwrap(body)?.type === "object" ? unwrap(body) : null;
  if (!obj) return undefined;
  // `{ ...useMenu(), setClub }`: a spread hands back members the literal does not list, so it states no closed set.
  const open = (obj as Node).namedChildren.some((e) => e.type === "spread_element");
  const out: NonNullable<FunctionInfo["returnedMembers"]> = [];
  for (const e of obj.namedChildren) {
    if (e.type === "shorthand_property_identifier") out.push({ key: e.text, local: e.text, kind: kinds.get(e.text) ?? "outer" });
    else if (e.type === "method_definition") {
      const key = objectKeyName(e.childForFieldName("name"));
      if (key) out.push({ key, kind: "inline" });
    } else if (e.type === "pair") {
      const key = objectKeyName(e.childForFieldName("key"));
      const v = unwrap(e.childForFieldName("value"));
      if (!key || !v) continue;
      if (v.type === "identifier") out.push({ key, local: v.text, kind: kinds.get(v.text) ?? "outer" });
      // `signIn: auth.signIn`: another object's member, handed on.
      else if (v.type === "member_expression") out.push({ key, kind: "open" });
      else if (FUNCTION_EXPRESSIONS.has(v.type)) out.push({ key, kind: "inline" });
      else {
        // `clubs: useClubApi()`: the call the member is, for the linker to type it by.
        const from = resultChainText(v, false);
        out.push(from ? { key, kind: "value", from } : { key, kind: "value" });
      }
    }
  }
  return { members: out, open };
}

/** The locals a returned object spreads: `{ ...crud, benchAll }` → `crud`. */
function spreadLocals(value: Node | null | undefined, into: string[]): void {
  while (value && (value.type === "parenthesized_expression" || value.type === "as_expression" || value.type === "satisfies_expression")) value = value.namedChildren[0];
  if (value?.type !== "object") return;
  for (const p of value.namedChildren) {
    const arg = p.type === "spread_element" ? p.namedChildren[0] : undefined;
    if (arg?.type === "identifier" && !into.includes(arg.text)) into.push(arg.text);
  }
}

/**
 * The names `text` passes on: as an argument (`use(name)`), first in an options object written in the call's parentheses
 * (`use({ name })`), later in one (`use({ a, name })`), or under a key (`use({ key: name })`). A bare `{name}` (a JSX child, a
 * block) is no hand-on.
 */
export function namesHandedOn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/([(,{:])\s*([^\s(),{}:]+)\s*(?=[,)}])/g)) {
    if (m[1] === "{" && lastCharBefore(text, m.index) !== "(") continue;
    if (m[1] === ":" && !/[\w$'"\]]/.test(lastCharBefore(text, m.index))) continue;
    out.add(m[2]!);
  }
  return out;
}

/** The names of `[\w$]` alone that `text` reads a member of (`name.save()`, `name?.id`), each not a member itself. */
export function namesRead(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(/(?<![\w$.])([\w$]+)\s*\??\./g), (m) => m[1]!));
}

/** Whether `text` reads a member of `name`. `names` are its `namesRead`; a name with a letter that is no ASCII is none of them. */
function readsMemberOf(text: string, name: string, names: ReadonlySet<string>): boolean {
  return /^[\w$]+$/.test(name) ? names.has(name) : new RegExp(`(?<![\\w$.])${escapeRegex(name)}\\s*\\??\\.`).test(text);
}

/** The last character before `at` that is no white space, or nothing. */
function lastCharBefore(text: string, at: number): string {
  let i = at - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  return text[i] ?? "";
}

/** Nested declarations a body walk never enters: they are symbols of their own. */
const SEPARATE_SCOPES: ReadonlySet<string> = new Set([
  "function_declaration", "generator_function_declaration", "class_declaration", "class",
]);

/**
 * Option keys whose value is a function the library runs for the caller
 * (TanStack Query's `queryFn` / `mutationFn`, any `…Fn` option).
 */
const FUNCTION_OPTION_KEY = /^["']?\w*Fn["']?$/;

/**
 * One walk over a function body for what `extractCalls` does not collect:
 *
 * - Dynamic `import("./x.vue")` calls, surfaced as cross-file call edges so
 *   lazy-loaded modules — route targets and components launched via
 *   `useDialog().open({ component: import("./dlg.vue") })` — stay reachable
 *   in the call/trace graph instead of dead-ending at the loader. Launchers
 *   usually wrap the import in a callback (`new Promise((res) => …)`), which
 *   `extractCalls` skips as a nested scope, so this descends through every
 *   function expression but stops at nested function DECLARATIONS and classes
 *   (those are linked as their own units). The target resolves to the
 *   imported module's default export — for a `.vue` that's the component.
 * - A function handed to a library option it runs (`mutationFn:
 *   service.update`): a call of that function from this body, as the arrow
 *   form `mutationFn: (x) => service.update(x)` already is.
 * - The locals the function's own returned object spreads (`return { ...crud }`),
 *   never a callback's.
 * - Locals whose type the body states, so `x.method()` resolves through `x`'s
 *   type: `const x: T = …`, `/** @type {T} *\/ const x = …`, `const x = new
 *   T()`, a container lookup (`inject(T)`, `moduleRef.get(T)`,
 *   `container.get<T>(TOKEN)`, `await app.resolve(T)`), a cast (`… as T`). An
 *   annotation wins over the initializer. Scoped like `extractCalls`: through
 *   anonymous function expressions (their calls are attributed here), never
 *   into a named nested function. A name is reported only when every binding
 *   of it in that scope agrees — a second declaration of another type, an
 *   untyped one (`catch (x)`, `for (const x of …)`, a callback parameter `x`),
 *   a function parameter `x`, or a reassignment of an initializer-typed `x`
 *   leaves it out (unique-or-nothing, like the linker).
 */
function scanBody(
  body: Node | null,
  paramNames: ReadonlySet<string>,
  ctx: ScanContext,
  params: readonly ParamInfo[] = [],
  skip?: (node: Node) => boolean,
): { extraCalls: CallInfo[]; localTypes: LocalType[]; returnedSpreads: string[]; returnedFrom: string[] | null } {
  const extraCalls: CallInfo[] = [];
  const returnedSpreads: string[] = [];
  // What each of the body's own `return`s hands back (`FunctionInfo.returnedFrom`); null once one is no chain.
  let returnedFrom: string[] | null = [];
  if (!body) return { extraCalls, localTypes: [], returnedSpreads, returnedFrom: null };
  // A concise arrow returns its body: `() => ({ ...crud })`.
  spreadLocals(body, returnedSpreads);
  const seenImports = new Set<string>();
  // name → every binding seen (null = a binding whose type is not stated).
  const bindings = new Map<string, Array<{ local: LocalType; annotated: boolean } | null>>();
  const reassigned = new Set<string>();
  // Assignment nodes `assignedArms` stated as bindings.
  const armAssignments = new Set<number>();
  // Flow order, for an alias of a name bound more than once: each declaration or `=` of a name, at what offset (source order), whether
  // (`nested`: inside a block of its own) and the type it states (null when it states none).
  const timeline = new Map<string, Array<{ at: number; nested: boolean; type: string | null; declared: boolean }>>();
  // An alias declarator's offset, and whether a loop encloses it.
  const aliasSites = new Map<string, { at: number; inLoop: boolean }>();
  const noteEvent = (name: string, at: number, nested: boolean, type: string | null, declared = false): void => {
    const list = timeline.get(name);
    const event = { at, nested, type, declared };
    if (list) list.push(event);
    else timeline.set(name, [event]);
  };
  /** Class names this body declares that are not reported: a local typed by one states no class we know. */
  const hiddenTypes = new Set<string>();
  const bindUntyped = (name: string): void => {
    const list = bindings.get(name);
    if (list) list.push(null);
    else bindings.set(name, [null]);
  };
  const bindPattern = (pattern: Node | null, skip?: ReadonlySet<string>): void => {
    if (!pattern) return;
    if (pattern.type === "identifier" || pattern.type === "shorthand_property_identifier_pattern") {
      if (!skip?.has(pattern.text)) bindUntyped(pattern.text);
      return;
    }
    for (const child of pattern.namedChildren) bindPattern(child, skip);
  };

  /**
   * `const { itemActions } = useClubData()`: each member the pattern names, as a local that came from that call
   * (`from` = `useClubData().itemActions`), kept only when the body hands the name on (`handedOn`) — what the
   * argument pass needs to find the factory behind a composable's collaborator.
   */
  /**
   * The body passes `local` on: as an argument (`use(name)`), first in an options object written in the call's
   * parentheses (`use({ name })`), later in one (`use({ a, name })`), or under a key (`use({ key: name })`). A bare
   * `{name}` (a JSX child, a block) is no hand-on.
   */
  let handedOnNames: ReadonlySet<string> | undefined;
  const handedOn = (local: string): boolean => (handedOnNames ??= namesHandedOn(body.text)).has(local);
  let receiverNames: ReadonlySet<string> | undefined;
  const bindDestructured = (pattern: Node | null, declarator: readonly Node[]): Set<string> => {
    const bound = new Set<string>();
    if (pattern?.type !== "object_pattern") return bound;
    const eq = declarator.findIndex((c) => c.type === "=");
    let value = eq >= 0 ? declarator[eq + 1] ?? null : null;
    if (value?.type === "await_expression") value = value.namedChild(0);
    const callee = value?.type === "call_expression" ? value.childForFieldName("function") : null;
    if (!value || callee?.type !== "identifier") return bound;
    const call = callChainText(value, "typescript");
    if (!call) return bound;
    for (const p of pattern.namedChildren) {
      const local = p.type === "shorthand_property_identifier_pattern" ? p.text : p.type === "pair_pattern" && p.childForFieldName("value")?.type === "identifier" ? p.childForFieldName("value")!.text : null;
      const member = p.type === "shorthand_property_identifier_pattern" ? p.text : p.childForFieldName("key")?.text;
      if (!local || !member || !/^[\w$]+$/.test(member) || !handedOn(local)) continue;
      const entry = { local: { name: local, type: "", from: `${call}.${member}`, destructured: true as const }, annotated: false };
      const list = bindings.get(local);
      if (list) list.push(entry);
      else bindings.set(local, [entry]);
      bound.add(local);
    }
    return bound;
  };

  /**
   * `const { coach } = club.staff()` / `const { coach } = club`: each member the pattern names, read off a value or a
   * method's result (`from` = `club.staff().coach`, `club.coach`) — typed by the linker through the declaration of
   * that field or return. A bare factory call (`useClubData()`) is `bindDestructured`'s.
   */
  const bindMembers = (pattern: Node | null, declarator: readonly Node[]): Set<string> => {
    const bound = new Set<string>();
    if (pattern?.type !== "object_pattern") return bound;
    const eq = declarator.findIndex((c) => c.type === "=");
    let value = eq >= 0 ? declarator[eq + 1] ?? null : null;
    let awaited = false;
    if (value?.type === "await_expression") {
      awaited = true;
      value = value.namedChild(0);
    }
    if (!value) return bound;
    let source: string | null = null;
    if (value.type === "call_expression") {
      if (value.childForFieldName("function")?.type === "member_expression") source = callChainText(value, "typescript");
    } else if (value.type === "identifier" || value.type === "member_expression") {
      source = /^(?:this\.)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value.text) ? value.text : null;
    }
    if (!source || (awaited && value.type !== "call_expression")) return bound;
    for (const p of pattern.namedChildren) {
      const local = p.type === "shorthand_property_identifier_pattern" ? p.text : p.type === "pair_pattern" && p.childForFieldName("value")?.type === "identifier" ? p.childForFieldName("value")!.text : null;
      const member = p.type === "shorthand_property_identifier_pattern" ? p.text : p.childForFieldName("key")?.text;
      // Kept only where the body calls on the name: a type is of use to a receiver.
      if (!local || !member || !/^[A-Za-z_$][\w$]*$/.test(member) || !readsMemberOf(body.text, local, (receiverNames ??= namesRead(body.text)))) continue;
      const entry = { local: { name: local, type: "", from: `${source}.${member}`, member: true as const, ...(awaited ? { awaited: true as const } : {}) }, annotated: false };
      const list = bindings.get(local);
      if (list) list.push(entry);
      else bindings.set(local, [entry]);
      bound.add(local);
    }
    return bound;
  };

  /**
   * `const { store, actions } = stores[props.kind]`: each member the pattern names, read off a record of call
   * results at a key known only at run time (`from` = `stores[].actions`) — whichever entry the key picks.
   */
  const bindRecordMembers = (pattern: Node | null, declarator: readonly Node[]): Set<string> => {
    const bound = new Set<string>();
    if (pattern?.type !== "object_pattern") return bound;
    const eq = declarator.findIndex((c) => c.type === "=");
    const value = eq >= 0 ? declarator[eq + 1] ?? null : null;
    const chain = value?.type === "subscript_expression" || value?.type === "member_expression" ? recordMemberChain(value) : null;
    if (!chain) return bound;
    const indexOrigin = value ? recordIndexOrigin(value) : null;
    for (const p of pattern.namedChildren) {
      const local = p.type === "shorthand_property_identifier_pattern" ? p.text : p.type === "pair_pattern" && p.childForFieldName("value")?.type === "identifier" ? p.childForFieldName("value")!.text : null;
      const member = p.type === "shorthand_property_identifier_pattern" ? p.text : p.childForFieldName("key")?.text;
      if (!local || !member || !/^[\w$]+$/.test(member)) continue;
      const entry = { local: { name: local, type: "", from: `${chain}.${member}`, ...(indexOrigin ? { indexOrigin } : {}) }, annotated: false };
      const list = bindings.get(local);
      if (list) list.push(entry);
      else bindings.set(local, [entry]);
      bound.add(local);
    }
    return bound;
  };

  // Collections whose element type the source states (a parameter or an annotated local), by name; the
  // variables a `for … of` over one and the callbacks it hands its elements to bind are typed as the element.
  const collections = new Map<string, { element: string; map: boolean }>();
  for (const [name, c] of ctx.moduleCollections ?? []) collections.set(name, c);
  // A module-level name this body declares itself (a declaration, destructuring, loop variable, `catch`) is its own
  // there: the module's collection is dropped and the name is stated untyped. An assignment writes the outer one.
  const rebound: string[] = [];
  if (ctx.moduleTyped?.size) {
    const own = ownBindings(body);
    for (const name of ctx.moduleTyped) {
      if (!own.has(name) || paramNames.has(name)) continue;
      rebound.push(name);
      collections.delete(name);
    }
  }
  for (const p of params) {
    // A parameter of the name hides the module's collection.
    collections.delete(p.name);
    const c = collectionElement(p.type);
    if (c) collections.set(p.name, c);
  }
  /** The parameters of a callback a collection hands its elements to, by function node id. */
  const callbackElements = new Map<number, { element?: string; from?: string; both: boolean }>();
  /**
   * The collection `node` reads: a name, or a chain off one that keeps its elements — or, where the source states
   * no type for it, the field or call it reads (`this.clubs`, `repo.all()`), whose DECLARED type the linker reads.
   */
  const collectionOf = (node: Node | null): { element: string; map: boolean } | { from: string } | null => {
    for (let hop = 0; node && hop < 6; hop++) {
      if (node.type === "identifier") return collections.get(node.text) ?? null;
      if (node.type === "parenthesized_expression" || node.type === "non_null_expression") {
        node = node.namedChild(0);
        continue;
      }
      if (node.type === "member_expression") {
        const from = memberChainText(node);
        return from ? { from } : null;
      }
      if (node.type !== "call_expression") return null;
      const fn = node.childForFieldName("function");
      const prop = fn?.type === "member_expression" ? fn.childForFieldName("property")?.text : undefined;
      if (!prop || !KEEPS_ELEMENTS.has(prop)) {
        const from = callChainText(node, "typescript");
        return from ? { from } : null;
      }
      node = fn!.childForFieldName("object");
    }
    return null;
  };
  const noteCallback = (call: Node): void => {
    const fn = call.childForFieldName("function");
    if (fn?.type !== "member_expression") return;
    const prop = fn.childForFieldName("property")?.text;
    if (!prop || !ELEMENT_CALLBACKS.has(prop)) return;
    const source = collectionOf(fn.childForFieldName("object"));
    // A `Map`'s `forEach` hands the value first; its other callbacks do not exist.
    if (!source || ("map" in source && source.map && prop !== "forEach")) return;
    // A source read by its declaration has no map flag: a map-typed one yields no element, so nothing is typed.
    if ("from" in source && prop !== "forEach" && prop !== "map" && !ELEMENT_CALLBACKS.has(prop)) return;
    const first = call.childForFieldName("arguments")?.namedChildren[0];
    if (first && FUNCTION_EXPRESSIONS.has(first.type)) callbackElements.set(first.id, { ..."from" in source ? { from: source.from } : { element: source.element }, both: prop === "sort" || prop === "toSorted" });
  };
  /** The element a `for (… of <iterable>)` yields, with where it lands: the whole binding, or the value of an entry. */
  const loopElement = (right: Node | null): { element: string; entry: boolean } | { from: string; awaited: boolean } | null => {
    let node = right;
    while (node?.type === "parenthesized_expression") node = node.namedChild(0);
    const awaited = node?.type === "await_expression";
    if (awaited) node = node!.namedChild(0);
    if (node?.type === "identifier") {
      const c = collections.get(node.text);
      return c ? { element: c.element, entry: c.map } : null;
    }
    if (node?.type === "call_expression") {
      const fn = node.childForFieldName("function");
      const method = fn?.type === "member_expression" ? fn.childForFieldName("property")?.text : undefined;
      const object = fn?.type === "member_expression" ? fn.childForFieldName("object") : null;
      if (object?.type === "identifier" && collections.get(object.text)?.map) {
        const c = collections.get(object.text)!;
        if (method === "values") return { element: c.element, entry: false };
        if (method === "entries") return { element: c.element, entry: true };
        return null;
      }
      const kept = collectionOf(node);
      if (kept && "from" in kept) return { from: kept.from, awaited };
      return kept && !kept.map ? { element: kept.element, entry: false } : null;
    }
    if (node?.type === "member_expression" && !awaited) {
      const from = memberChainText(node);
      return from ? { from, awaited: false } : null;
    }
    return null;
  };
  const bindFrom = (name: string, from: string, awaited = false): void => {
    const entry = { local: { name, type: "", from, element: true as const, ...(awaited ? { awaited: true as const } : {}) }, annotated: false };
    const list = bindings.get(name);
    if (list) list.push(entry);
    else bindings.set(name, [entry]);
  };
  /**
   * `const [club, player] = load()` / `await load()`: each identifier at its position is a local of the call's result
   * at that index (`fromIndex`), typed by the linker through the declared tuple the call returns. Any other element
   * (a rest, a default, a nested pattern, a hole) states nothing.
   */
  const bindTuple = (pattern: Node, declarator: readonly Node[]): void => {
    const eq = declarator.findIndex((c) => c.type === "=");
    let value = eq >= 0 ? declarator[eq + 1] ?? null : null;
    let awaited = false;
    if (value?.type === "await_expression") {
      awaited = true;
      value = value.namedChild(0);
    }
    const from = value?.type === "call_expression" ? callChainText(value, "typescript") : null;
    let index = 0;
    for (const part of pattern.children) {
      if (part.type === "[" || part.type === "]") continue;
      if (part.type === ",") {
        index++;
        continue;
      }
      if (part.type === "comment") continue;
      if (part.type === "identifier" && from) {
        const entry = { local: { name: part.text, type: "", from, fromIndex: index, ...(awaited ? { awaited: true as const } : {}) }, annotated: false };
        const list = bindings.get(part.text);
        if (list) list.push(entry);
        else bindings.set(part.text, [entry]);
      } else bindPattern(part);
    }
  };
  const bindTyped = (name: string, element: string): void => {
    const entry = { local: { name, type: element }, annotated: true };
    const list = bindings.get(name);
    if (list) list.push(entry);
    else bindings.set(name, [entry]);
  };

  // The parent's type is passed down rather than asked for.
  // `ownBody`: outside every function expression, where a `return` is the function's own.
  walkNodesWith<{ inScope: boolean; parentType: string; ownBody: boolean }>(body, { inScope: true, parentType: "", ownBody: true }, (node, { inScope, parentType, ownBody }) => {
    const isRoot = node === body;
    // A childless node (a token, an identifier, a literal) is none of the types read here.
    if (!isRoot && node.childCount === 0) return SKIP;
    const type = node.type;
    if (!isRoot && skip?.(node)) return SKIP;
    if (!isRoot && SEPARATE_SCOPES.has(type)) {
      // A class this body declares is its own: an instance's type is that class, never a namesake elsewhere.
      if (type === "class_declaration" && inScope) {
        const declared = node.childForFieldName("name")?.text;
        if (declared && ctx.localClasses.get(declared) === false) hiddenTypes.add(declared);
      }
      return SKIP;
    }
    const children = node.children;
    if (ownBody && type === "return_statement") {
      spreadLocals(node.namedChildren[0], returnedSpreads);
      if (returnedFrom) returnedFrom = resultChains(node.namedChildren.find((c) => c.type !== "comment") ?? null, returnedFrom);
    }

    // `useMutation({ mutationFn: service.update })`: the library calls the
    // function it is handed, on this body's behalf — a call of it here.
    if (type === "pair" && children[0] && FUNCTION_OPTION_KEY.test(children[0].text)) {
      const value = children[children.length - 1];
      if (value && (value.type === "identifier" || value.type === "member_expression") && !value.text.includes("(")) {
        extraCalls.push({ name: value.text.replace(/\s+/g, ""), kind: "internal", target: null, line: value.startPosition.row + 1, ...declaredField(value, value.text) });
      }
    }

    if (inScope && type === "call_expression") noteCallback(node);

    // A module loaded for its default export: a lazy loader (`() => import("./ClubPage.vue")`, a route's
    // component) or `(await import("./auth")).default`. Other uses (`const { f } = await import()`, `.then`, a
    // member call) are import facts or the member call below.
    if (type === "call_expression" && children[0]?.type === "import") {
      const source = loadedDefaultSource(node);
      if (source && /^[./@~]/.test(source) && !seenImports.has(source) && !isMemberLoaderBody(node)) {
        seenImports.add(source);
        extraCalls.push({ name: "default", kind: "cross-file", target: source, line: node.startPosition.row + 1, confidence: "EXTRACTED" });
      }
    }

    // `(await import("./rules")).promote()` / `require("./rules").promote()`: a call of the module's member, at its
    // path. (The import itself binds nothing here; `const { f } = await import()` is an import fact.)
    if (type === "call_expression" || type === "new_expression") {
      const loaded = loadedMemberCall(node);
      if (loaded && /^[./@~]/.test(loaded.source) && !seenImports.has(`${loaded.source}\0${loaded.name}`)) {
        seenImports.add(`${loaded.source}\0${loaded.name}`);
        extraCalls.push({ name: loaded.name, kind: "cross-file", target: loaded.source, line: node.startPosition.row + 1, column: node.startPosition.column, confidence: "EXTRACTED" });
      }
    }

    let childScope = inScope;
    if (inScope && !isRoot) {
      if (FUNCTION_EXPRESSIONS.has(type)) {
        if (parentType === "variable_declarator") {
          // A named function expression is its own symbol: its locals are not ours.
          childScope = false;
        } else {
          // An inline callback's parameters shadow our locals inside it — typed, when a collection hands it its elements.
          const handed = callbackElements.get(node.id);
          const list = node.childForFieldName("parameters") ?? node.childForFieldName("parameter");
          const names = handed && list ? (list.type === "identifier" ? [list] : list.namedChildren.map((p) => p.childForFieldName("pattern") ?? p)) : [];
          names.forEach((p, i) => {
            if (handed && p.type === "identifier" && (i === 0 || (i === 1 && handed.both))) {
              if (handed.from) bindFrom(p.text, handed.from);
              else bindTyped(p.text, handed.element!);
            } else bindPattern(p);
          });
          if (!handed || !list) bindPattern(list);
        }
      } else if (type === "method_definition") {
        bindPattern(node.childForFieldName("parameters"));
      } else if (type === "variable_declarator") {
        const name = children[0];
        if (name?.type === "identifier") {
          const annotation = children.find((c) => c.type === "type_annotation");
          const stated = annotation ? collectionElement(annotation.text.replace(/^:\s*/, "")) : null;
          const written = !annotation && !stated ? declaratorValue(children) : null;
          // Asked of the body's text last: few values are such a literal, and a bundle's wrapper is megabytes long.
          const elements = written && node.parent?.children[0]?.type === "const" ? literalElementType(written) : null;
          const literal = elements && !mutatesCollection(body.text, name.text) ? elements : null;
          // A local of the name hides the module's collection; a literal one is typed by what it writes.
          if (stated) collections.set(name.text, stated);
          else if (literal) collections.set(name.text, { element: literal, map: false });
          else if (ctx.moduleCollections?.has(name.text)) collections.delete(name.text);
          // A conditional initializer binds the name once per arm (`slug ? publicApi() : userApi()`).
          // A store picked by an IIFE `switch` on a prop: the local reads the record its cases state (`store[]`, one entry per case).
          const picked = switchRecordEntries(node);
          const armed = picked ? null : assignedArms(node, children, body);
          if (armed) for (const a of armed.assignments) armAssignments.add(a.id);
          const locals = picked
            ? [{ local: { name: name.text, type: "", from: `${name.text}[]`, indexOrigin: picked.indexOrigin }, annotated: false }]
            : armed?.locals ?? conditionalLocals(node, children, name.text, node.startIndex) ?? [declaredLocal(node, children, name.text, ctx)];
          const list = bindings.get(name.text);
          if (list) list.push(...locals);
          else bindings.set(name.text, locals);
          {
            const line = node.startIndex;
            const only = locals.length === 1 ? locals[0] : null;
            noteEvent(name.text, line, node.parent?.parent?.id !== body.id, only && only.local.type && !only.local.qualifier && !only.local.aliasOf ? only.local.type : null, true);
            if (only?.local.aliasOf !== undefined && !aliasSites.has(name.text)) {
              let up: Node | null = node.parent;
              let inLoop = false;
              while (up && up.id !== body.id) {
                // A loop, or a closure that may run after a later reassignment, makes the order unknowable.
                if (LOOP_STATEMENTS.has(up.type) || FUNCTION_EXPRESSIONS.has(up.type)) inLoop = true;
                up = up.parent;
              }
              aliasSites.set(name.text, { at: line, inLoop });
            }
          }
          // A record of call results (`const stores = { [Kind.Club]: useClubStore(), … }`): under `stores[]`, each call.
          const record = picked ?? recordEntries(node);
          for (const [i, call] of (record?.calls ?? []).entries()) {
            const from = callChainText(call, "typescript");
            if (!from) continue;
            const key = record?.keys[i];
            const entry = { local: { name: `${name.text}[]`, type: "", from, ...(key ? { key } : {}) }, annotated: false };
            const held = bindings.get(entry.local.name);
            if (held) held.push(entry);
            else bindings.set(entry.local.name, [entry]);
          }
        } else if (name?.type === "array_pattern") {
          bindTuple(name, children);
        } else {
          const fromRecord = bindRecordMembers(name ?? null, children);
          bindPattern(name ?? null, new Set([...bindDestructured(name ?? null, children), ...fromRecord, ...bindMembers(name ?? null, children)]));
        }
      } else if (type === "catch_clause") {
        bindPattern(node.childForFieldName("parameter"));
      } else if (type === "for_in_statement") {
        const left = node.childForFieldName("left");
        const over = node.childForFieldName("operator")?.text === "of" ? loopElement(node.childForFieldName("right")) : null;
        if (over && "from" in over) {
          if (left?.type === "identifier") bindFrom(left.text, over.from, over.awaited);
          else bindPattern(left);
        } else if (over && left?.type === "identifier" && !over.entry) bindTyped(left.text, over.element);
        // `for (const [id, club] of clubsById)`: the value is the element, the key states nothing.
        else if (over?.entry && left?.type === "array_pattern") {
          left.namedChildren.forEach((p, i) => {
            if (i === 1 && p.type === "identifier") bindTyped(p.text, over.element);
            else bindPattern(p);
          });
        } else bindPattern(left);
      } else if (type === "assignment_expression" || type === "augmented_assignment_expression") {
        const left = children[0];
        if (left && (left.type === "array_pattern" || left.type === "object_pattern")) {
          // `[p] = pair`, `({ p } = pair)`: a write the timeline cannot type.
          const stack: Node[] = [left];
          while (stack.length > 0) {
            const n = stack.pop()!;
            if (n.type === "identifier" || n.type === "shorthand_property_identifier_pattern") {
              reassigned.add(n.text);
              noteEvent(n.text, node.startIndex, true, null);
            } else stack.push(...n.namedChildren);
          }
        }
        if (left?.type === "identifier") {
          // The arms of the if/else a declaration is followed by are its typed bindings, not a reassignment (`assignedArms`).
          if (!armAssignments.has(node.id)) reassigned.add(left.text);
          const right = node.childForFieldName("right");
          let stated: string | null = null;
          if (type === "assignment_expression" && right) {
            const init = initializerType(right, ctx.tokenTypes);
            if (init?.type && !init.qualifier && namesReceiverType(init.type)) stated = init.type;
          }
          noteEvent(left.text, node.startIndex, node.parent?.parent?.id !== body.id, stated);
        }
      } else if (type === "update_expression") {
        const operand = node.childForFieldName("argument");
        if (operand?.type === "identifier") {
          reassigned.add(operand.text);
          noteEvent(operand.text, node.startIndex, true, null);
        }
      }
    }

    return { inScope: childScope, parentType: type, ownBody: ownBody && (isRoot || !FUNCTION_EXPRESSIONS.has(type)) };
  });

  const localTypes: LocalType[] = [];
  for (const [name, list] of bindings) {
    if (paramNames.has(name)) continue;
    const first = list[0];
    if (!first || list.some((b) => !b)) continue;
    if (reassigned.has(name) && !list.every((b) => b!.annotated)) continue;
    // `q = p` where `p` is bound or assigned more than once: `p` as it stands at the alias's line.
    const site = list.length === 1 && first.local.aliasOf !== undefined ? aliasSites.get(name) : undefined;
    const head = site ? timeline.get(first.local.aliasOf!) : undefined;
    if (site && head && (head.length >= 2 || paramNames.has(first.local.aliasOf!))) {
      // A loop around the alias, or a binding of the head the timeline does not see (a loop variable, a `catch`).
      if (site.inLoop || (bindings.get(first.local.aliasOf!)?.length ?? 0) !== head.filter((e) => e.declared).length) continue;
      const before = head.filter((e) => e.at < site.at);
      if (before.length === 0) {
        if (!paramNames.has(first.local.aliasOf!)) continue;
      } else {
        const last = before[before.length - 1]!;
        if (before.some((e) => e.nested) || !last.type || hiddenTypes.has(last.type)) continue;
        localTypes.push({ name, type: last.type });
        continue;
      }
    }
    // Initialized by calls that state no type: one entry per distinct call, so
    // the linker can require them to agree. A stated type alongside decides nothing.
    if (list.some((b) => b!.local.from)) {
      if (!list.every((b) => b!.local.from)) continue;
      const seen = new Set<string>();
      for (const b of list) {
        const id = `${b!.local.from}|${b!.local.awaited}|${b!.local.element}|${b!.local.key ?? ""}`;
        if (!seen.has(id)) (seen.add(id), localTypes.push(b!.local));
      }
      continue;
    }
    if (list.some((b) => b!.local.type !== first.local.type || b!.local.qualifier !== first.local.qualifier || b!.local.aliasOf !== first.local.aliasOf)) continue;
    if (hiddenTypes.has(first.local.type)) continue;
    localTypes.push(first.local);
  }
  // A module-level name the body rebinds without a type of its own (an arrow's parameter, a destructuring): untyped here.
  for (const name of rebound) if (!localTypes.some((l) => l.name === name)) localTypes.push({ name, type: "" });
  return { extraCalls, localTypes, returnedSpreads, returnedFrom };
}

/** Statements that run their body more than once. */
const LOOP_STATEMENTS: ReadonlySet<string> = new Set(["for_statement", "for_in_statement", "while_statement", "do_statement"]);

/** `this.repo`, `this.deps.repo`, `ports.repo`: plain names joined by dots, no call, index or optional hop. */
const PLAIN_MEMBER_CHAIN = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;

const PARAM_HOLDERS: ReadonlySet<string> = new Set([
  "function_declaration", "function_expression", "function", "arrow_function", "method_definition",
  "generator_function_declaration", "generator_function",
]);

/** Is `head` `this`, or a parameter of a function around `node` (the nearest that declares one of that name)? */
function headIsThisOrParam(node: Node, head: string): boolean {
  if (head === "this") return true;
  for (let n = node.parent; n; n = n.parent) {
    if (!PARAM_HOLDERS.has(n.type)) continue;
    const params = n.childForFieldName("parameters") ?? n.childForFieldName("parameter");
    if (params?.type === "identifier") {
      if (params.text === head) return true;
      continue;
    }
    for (const p of params?.namedChildren ?? []) {
      const id = p.type === "identifier" ? p : p.childForFieldName("pattern");
      if (id?.type === "identifier" && id.text === head) return true;
    }
  }
  return false;
}

/**
 * `const r = this.repo`, `this.repo!`, `this.deps.repo?.inner`: a local copied in one step from a member chain whose head is
 * `this` or a parameter. A `!` or `?.` hop reads the same property (the declared type of a nullable one names the class), so
 * the chain is kept without them; a call, index or global head is no copy.
 */
function memberCopyLocal(value: Node, name: string, declarator: Node): { local: LocalType; annotated: boolean } | null {
  let node: Node | null = value;
  while (node && (node.type === "non_null_expression" || node.type === "parenthesized_expression")) node = node.namedChild(0);
  if (node?.type !== "member_expression") return null;
  const chain = node.text.replace(/\?\./g, ".").replace(/!(?=\.)/g, "");
  if (!PLAIN_MEMBER_CHAIN.test(chain) || !headIsThisOrParam(declarator, chain.slice(0, chain.indexOf(".")))) return null;
  return { local: { name, type: "", from: chain, member: true }, annotated: false };
}

/**
 * The type one `variable_declarator` states for its name: the TypeScript
 * annotation, else a JSDoc `@type` on the declaration, else what the
 * initializer constructs / looks up / casts to — with the token a lookup
 * named either way (`const m: IMailer = container.get(TYPES.Mailer)`).
 */
/** Identifiers that are values of no type of ours: assigning one is no alias. */
const NOT_AN_ALIAS: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity", "arguments"]);

function declaredLocal(
  declarator: Node,
  children: readonly Node[],
  name: string,
  ctx: ScanContext,
): { local: LocalType; annotated: boolean } | null {
  // `name [: type] [= value]` — read off the children already in hand.
  let annotation: string | null = null;
  let value: Node | null = null;
  for (let i = 1; i < children.length; i++) {
    const c = children[i]!;
    if (c.type === "type_annotation") annotation = typeParameterBound(declarator, c.text.replace(/^:\s*/, ""));
    else if (c.type === "=") value = children[i + 1] ?? null;
  }
  if (!annotation && ctx.jsdoc && declarator.parent) {
    const doc = precedingJsDoc(declarator.parent);
    annotation = doc ? jsDocTypeTag(doc) : null;
  }
  const init = value ? initializerType(value, ctx.tokenTypes) : null;
  let type = annotation ?? init?.type ?? "";
  const qualifier = init?.qualifier && !(annotation && restatesType(init.qualifier, annotation)) ? init.qualifier : undefined;
  // `const seen = new Set()`, `const out: Order[] = []` say nothing about a
  // receiver's members — not reported (a lookup's token still is).
  if (type && !namesReceiverType(type)) type = "";
  if (!type && !qualifier) {
    // `const api = useUserApi()`, `const u = await repo.find(id)`: the call is
    // kept, and the linker types the local by what that call is declared to return.
    if (annotation || !value) return null;
    // `const q = p`: the name another name was assigned from; the linker types it as that name.
    if (value.type === "identifier" && value.text !== name && !NOT_AN_ALIAS.has(value.text)) return { local: { name, type: "", aliasOf: value.text }, annotated: false };
    // `const r = this.repo`, `this.deps.repo`, `ports.repo`: a plain member chain, copied in one step. The linker types the
    // local by the declared type of the last property, as it does a member a pattern reads off the same chain.
    // Only off `this` or a parameter, whose type the function states: a chain off a global (`var Dom = Lib.util.Dom`)
    // types nothing, and as a typed-looking local it would only hand the call to the name guesses.
    return memberCopyLocal(value, name, declarator) ?? initializerLocal(value, name);
  }
  return { local: qualifier ? { name, type, qualifier } : { name, type }, annotated: annotation !== null };
}

/** The identifiers `text` writes to as collections, read in one pass; the last text asked is kept (callers ask one text many times). */
let mutatedIn: { text: string; names: Set<string> } | null = null;
const MUTATING_WRITE = String.raw`(?:\.\s*(?:push|unshift|splice|fill|copyWithin|sort|reverse|pop|shift)\b|\[[^\]]*\]\s*=(?!=))`;

/** Whether the code writes to the collection `name` (`name.push(…)`, `name[i] = …`), which opens it past what its literal states. */
function mutatesCollection(text: string, name: string): boolean {
  // A plain identifier is looked up in the set of every written name (one scan of the text, not one per name);
  // the lookahead leaves the write itself unconsumed, so a write inside another's brackets is still found.
  if (/^[\w$]+$/.test(name)) {
    if (mutatedIn?.text !== text) {
      const names = new Set<string>();
      const all = new RegExp(String.raw`(?<![\w$.])([\w$]+)(?=\s*${MUTATING_WRITE})`, "g");
      for (let m = all.exec(text); m; m = all.exec(text)) names.add(m[1]!);
      mutatedIn = { text, names };
    }
    return mutatedIn.names.has(name);
  }
  const n = escapeRegex(name);
  return new RegExp(`(?<![\\w$.])${n}\\s*${MUTATING_WRITE}`).test(text);
}

/**
 * The names a function body declares in its own scope — a `const`/`let`/`var` declarator (also destructured, or a
 * loop variable), a `catch` variable, the name of a nested function or class declaration and the parameters of an
 * inline callback — never a declaration inside a nested function, and never a plain assignment, which writes the
 * outer binding and keeps its declared type.
 */
function ownBindings(body: Node): Set<string> {
  const out = new Set<string>();
  const names = (pattern: Node | null): void => {
    if (!pattern) return;
    if (pattern.type === "identifier" || pattern.type === "shorthand_property_identifier_pattern") out.add(pattern.text);
    else if (pattern.type === "assignment_pattern" || pattern.type === "object_assignment_pattern") names(pattern.childForFieldName("left") ?? pattern.namedChild(0));
    else for (const c of pattern.namedChildren) names(c.type === "pair_pattern" ? c.childForFieldName("value") : c.childForFieldName("pattern") ?? c);
  };
  const visit = (node: Node): void => {
    for (const c of node.namedChildren) {
      if (FUNCTION_EXPRESSIONS.has(c.type)) {
        // An inline callback's parameters are its own, but the body's calls are read as one scope, so the name is
        // untyped for the whole body; its declarations stay the callback's.
        const list = c.childForFieldName("parameters") ?? c.childForFieldName("parameter");
        if (list?.type === "identifier") out.add(list.text);
        else for (const p of list?.namedChildren ?? []) names(p.childForFieldName("pattern") ?? p);
        // Callbacks nested in it: their parameters only.
        const inner = (n: Node): void => {
          for (const k of n.namedChildren) {
            if (FUNCTION_EXPRESSIONS.has(k.type)) {
              const l = k.childForFieldName("parameters") ?? k.childForFieldName("parameter");
              if (l?.type === "identifier") out.add(l.text);
              else for (const p of l?.namedChildren ?? []) names(p.childForFieldName("pattern") ?? p);
            }
            inner(k);
          }
        };
        inner(c);
        continue;
      }
      if (SEPARATE_SCOPES.has(c.type) || c.type === "method_definition") {
        // A nested `function repo() {}` / `class repo {}` declares its own name here; its body is its own.
        const declared = c.childForFieldName("name");
        if (declared?.type === "identifier" || declared?.type === "type_identifier") out.add(declared.text);
        else if (c.type === "method_definition") for (const p of c.childForFieldName("parameters")?.namedChildren ?? []) names(p.childForFieldName("pattern") ?? p);
        continue;
      }
      if (c.type === "variable_declarator") names(c.childForFieldName("name"));
      else if (c.type === "catch_clause") names(c.childForFieldName("parameter"));
      // `for (const kinds of groups)`: the loop variable sits in the statement's `left`, beside a `const`/`let`/`var` token.
      else if (c.type === "for_in_statement" && c.children.some((k) => k.type === "const" || k.type === "let" || k.type === "var")) names(c.childForFieldName("left"));
      visit(c);
    }
  };
  visit(body);
  return out;
}

/** The value a declarator's children assign, when there is one. */
function declaratorValue(children: readonly Node[]): Node | null {
  const eq = children.findIndex((c) => c.type === "=");
  return eq >= 0 ? children[eq + 1] ?? null : null;
}

/**
 * The element type an array literal of object literals writes for itself: `[{ kind: "league" }, { kind: "cup" }]`
 * holds `{ kind: "league" | "cup" }` — each key every element states as a plain string, its values the union. Null for
 * anything else (an element that is not an object literal, a spread, a computed key, no shared string key).
 */
function literalElementType(value: Node): string | null {
  let array: Node | null = value;
  while (array && (array.type === "as_expression" || array.type === "satisfies_expression" || array.type === "parenthesized_expression")) array = array.namedChild(0);
  if (array?.type !== "array") return null;
  const elements = array.namedChildren.filter((c) => c.type !== "comment");
  if (elements.length === 0 || elements.length > 16 || !elements.every((e) => e.type === "object")) return null;
  const perElement = elements.map((obj) => {
    const keys = new Map<string, string>();
    const unsure = new Set<string>();
    for (const pair of obj.namedChildren) {
      // A spread can state any key, so no key of this object is known.
      if (pair.type === "spread_element") return new Map<string, string>();
      if (pair.type !== "pair") continue;
      const key = pair.childForFieldName("key");
      const v = pair.childForFieldName("value");
      if (key?.type !== "property_identifier") continue;
      const text = v?.type === "string" ? v.text.slice(1, -1) : "";
      // A key written twice is read by its last writer; a value that is no plain string leaves the key open.
      if (keys.has(key.text) || unsure.has(key.text) || text === "" || /["'`\\\n$]/.test(text)) {
        keys.delete(key.text);
        unsure.add(key.text);
      } else keys.set(key.text, text);
    }
    return keys;
  });
  const shared = [...perElement[0]!.keys()].filter((k) => perElement.every((m) => m.has(k)));
  if (shared.length === 0) return null;
  const members = shared.map((k) => `${k}: ${[...new Set(perElement.map((m) => `"${m.get(k)}"`))].join(" | ")}`);
  return `{ ${members.join("; ")} }`;
}

/**
 * `this.clubs`, `this.repo.clubs`, `repo.clubs`: a member read off `this` or a name, spelled as the linker's receiver
 * chains are. Null for anything with a call, an index or an optional step in it.
 */
export function memberChainText(node: Node): string | null {
  const parts: string[] = [];
  let cur: Node | null = node;
  while (cur?.type === "member_expression") {
    const property = cur.childForFieldName("property");
    if (property?.type !== "property_identifier" || cur.children.some((c) => c.type === "?.")) return null;
    parts.unshift(property.text);
    cur = cur.childForFieldName("object");
  }
  if (cur?.type !== "this" && cur?.type !== "identifier") return null;
  parts.unshift(cur.text);
  return parts.length >= 2 ? parts.join(".") : null;
}

/** Calls that hand back what their one inner call returns: Svelte runes and React's `useMemo`. */
const RETURN_WRAPPERS = new Set(["$derived", "$state", "useMemo"]);

/**
 * The call a wrapper returns the result of: `$derived(f())`, `$state(f())`, `useMemo(() => f())` (a dependency array
 * may follow). Null for any other argument shape (a second argument that is no array, a callback that is not one
 * call, a spread) or when the file declares a function or variable of the wrapper's name itself.
 */
function wrappedCall(value: Node): Node | null {
  if (value.type !== "call_expression") return null;
  const fn = value.childForFieldName("function");
  const args = value.childForFieldName("arguments");
  if (fn?.type !== "identifier" || !RETURN_WRAPPERS.has(fn.text) || args?.type !== "arguments") return null;
  const list = args.namedChildren.filter((c) => c.type !== "comment");
  const first = list[0];
  if (!first || list.length > (fn.text === "useMemo" ? 2 : 1) || (list.length === 2 && list[1]!.type !== "array")) return null;
  let target: Node | null = first;
  if (fn.text === "useMemo") {
    if (first.type !== "arrow_function" || first.childForFieldName("parameters")?.namedChildCount) return null;
    target = first.childForFieldName("body");
  }
  while (target?.type === "parenthesized_expression") target = target.namedChild(0);
  if (target?.type !== "call_expression") return null;
  return declaredNames(value.tree).has(fn.text) ? null : target;
}

/** Names the file declares as a function or a variable, read once per tree (a per-initializer whole-file walk was quadratic). */
const declaredNamesMemo = new WeakMap<Tree, Set<string>>();
function declaredNames(tree: Tree): Set<string> {
  let names = declaredNamesMemo.get(tree);
  if (!names) {
    names = new Set();
    for (const d of tree.rootNode.descendantsOfType(["function_declaration", "variable_declarator"])) {
      const n = d?.childForFieldName("name")?.text;
      if (n !== undefined) names.add(n);
    }
    declaredNamesMemo.set(tree, names);
  }
  return names;
}

/**
 * A local initialized by a call that states no type, kept as that call for the
 * linker to type by what it is declared to return: `useUserApi()`, `await
 * repo.find(id)`, or a member read off a call's result
 * (`usePublicApi(slug).explore`).
 */
function initializerLocal(value: Node, name: string): { local: LocalType; annotated: boolean } | null {
  // `$derived(getLayout())`, `useMemo(() => getLayout(), [deps])`: the wrapper returns what the one call inside returns.
  const inner = wrappedCall(value);
  if (inner) return initializerLocal(inner, name);
  // `await http.get<Player>(url)` mis-nests the await inside the call (call(function: await_expression)): awaited too.
  const awaited = value.type === "await_expression" || (value.type === "call_expression" && value.childForFieldName("function")?.type === "await_expression");
  const expr = value.type === "await_expression" ? value.namedChild(0) : value;
  let from: string | null = null;
  if (expr?.type === "call_expression") from = callChainText(expr, "typescript");
  // `stores[props.kind].actions` off a record of call results: `stores[].actions`, whichever entry the key picks.
  else if ((expr?.type === "subscript_expression" || (expr?.type === "member_expression" && expr.text.includes("["))) && !awaited && recordMemberChain(expr)) {
    from = recordMemberChain(expr);
    const indexOrigin = expr ? recordIndexOrigin(expr) : null;
    if (indexOrigin) return { local: { name, type: "", from: from!, indexOrigin }, annotated: false };
  }
  else if (expr?.type === "member_expression" && !awaited) {
    const object = expr.childForFieldName("object");
    const property = expr.childForFieldName("property");
    const call = object?.type === "call_expression" ? callChainText(object, "typescript") : null;
    if (call && property?.type === "property_identifier") from = `${call}.${property.text}`;
  }
  if (!from) return null;
  return { local: awaited ? { name, type: "", from, awaited } : { name, type: "", from }, annotated: false };
}

/**
 * `let api; if (x) { api = useClubApi() } else { api = useLeagueApi() }`: the declaration without an initializer, followed
 * directly by an if / else-if / else chain (or a `switch` with a `default`) whose every arm is ONE plain assignment of the
 * name — one local per arm, sharing a `choice`. Null for anything else: an arm assigning twice or nested deeper, a chain
 * without its final else, a name read or written between the declaration and the end of the statement (a call there
 * would be typed by an arm that has not run) or assigned anywhere else in the body (the later `=` rebinds it, which the
 * caller's `reassigned` check refuses).
 */
function assignedArms(declarator: Node, children: readonly Node[], body: Node): { locals: Array<{ local: LocalType; annotated: boolean } | null>; assignments: Node[] } | null {
  const name = children[0]?.text;
  const decl = declarator.parent;
  if (!name || children.length !== 1 || !decl || (decl.type !== "lexical_declaration" && decl.type !== "variable_declaration") || decl.namedChildren.length !== 1) return null;
  let next = decl.nextNamedSibling;
  while (next?.type === "comment") next = next.nextNamedSibling;
  if (!next) return null;
  const armsOf = (stmt: Node): Node[][] | null => {
    const stmts = (n: Node | null): Node[] => (!n ? [] : n.type === "statement_block" ? n.namedChildren.filter((c) => c.type !== "comment") : [n]);
    if (stmt.type === "if_statement") {
      const out: Node[][] = [];
      let cur: Node | null = stmt;
      while (cur) {
        out.push(stmts(cur.childForFieldName("consequence")));
        const alt: Node | null = cur.childForFieldName("alternative");
        const inner: Node | null = alt ? (alt.namedChildren.find((c) => c.type !== "comment") ?? null) : null;
        if (!inner) return null;
        if (inner.type === "if_statement") cur = inner;
        else {
          out.push(stmts(inner));
          cur = null;
        }
      }
      return out;
    }
    if (stmt.type === "switch_statement") {
      const cases = stmt.childForFieldName("body")?.namedChildren.filter((c) => c.type === "switch_case" || c.type === "switch_default") ?? [];
      if (!cases.some((c) => c.type === "switch_default")) return null;
      const out: Node[][] = [];
      for (const c of cases) {
        const all = c.namedChildren.filter((x, i) => x.type !== "comment" && !(c.type === "switch_case" && i === 0));
        const own = all.filter((x) => x.type !== "break_statement");
        if (own.length === 0 && c.type === "switch_case") continue;
        // A case that runs on into the next one is no arm of its own: its assignment is overwritten.
        if (c.type === "switch_case" && !["break_statement", "return_statement", "throw_statement", "continue_statement"].includes(all[all.length - 1]!.type)) return null;
        out.push(own);
      }
      return out;
    }
    return null;
  };
  const arms = armsOf(next);
  if (!arms || arms.length < 2) return null;
  const assignments: Node[] = [];
  const locals: Array<{ local: LocalType; annotated: boolean } | null> = [];
  for (const arm of arms) {
    const own = arm.filter((s) => {
      const e = s.type === "expression_statement" ? s.namedChild(0) : null;
      return e?.type === "assignment_expression" && e.childForFieldName("left")?.text === name && e.children.some((c) => c.type === "=");
    });
    if (own.length !== 1) return null;
    const assignment = own[0]!.namedChild(0)!;
    let right = assignment.childForFieldName("right");
    while (right?.type === "parenthesized_expression") right = right.namedChild(0);
    const typed = right ? initializerLocal(right, name) : null;
    if (!typed?.local.from) return null;
    typed.local.choice = declarator.startIndex;
    assignments.push(assignment);
    locals.push(typed);
  }
  // Every other mention of the name starts after the statement; the arms' own assignments are the exception.
  const own = new Set(assignments.map((a) => a.childForFieldName("left")!.id));
  for (const id of body.descendantsOfType(["identifier", "shorthand_property_identifier"])) {
    if (!id || id.text !== name || id.id === children[0]!.id || own.has(id.id)) continue;
    if (id.startIndex < next.endIndex) return null;
  }
  return { locals, assignments };
}

/**
 * `const api = slug ? usePublicApi(slug).explore : useUserApi()`: one local per
 * arm, each the call it is initialized from — the linker types the name only
 * when the arms agree. Null for any other initializer (or an annotated one).
 */
function conditionalLocals(declarator: Node, children: readonly Node[], name: string, choice: number): Array<{ local: LocalType; annotated: boolean } | null> | null {
  let value: Node | null = null;
  for (let i = 1; i < children.length; i++) {
    if (children[i]!.type === "type_annotation") return null;
    if (children[i]!.type === "=") value = children[i + 1] ?? null;
  }
  while (value?.type === "parenthesized_expression") value = value.namedChild(0);
  if (value?.type !== "ternary_expression") return null;
  const arms = [value.childForFieldName("consequence"), value.childForFieldName("alternative")];
  return arms.map((arm) => {
    let a = arm;
    while (a?.type === "parenthesized_expression") a = a.namedChild(0);
    const typed = a ? (memberCopyLocal(a, name, declarator) ?? initializerLocal(a, name)) : null;
    // The arms are one choice: a caller may link each (see `LocalType.choice`).
    if (typed?.local.from) typed.local.choice = choice;
    return typed;
  });
}

/**
 * Module-scope locals (`const api = useUserApi()` at the top of a module or a
 * Vue `<script setup>`), for the file's `<setup>` — what every function in the
 * file sees when its own scope does not bind the name.
 */
/** Where a function nested in a statement block (`if`, `for`, a bare block) types `blockScope`: the block's lines for a `let`/`const`, never a hoisted `var`. */
function blockScopeOf(declaration: Node): { line: number; endLine: number } | null {
  if (declaration.type !== "lexical_declaration") return null;
  const block = declaration.parent;
  if (block?.type !== "statement_block" || !block.parent || BLOCK_OWNERS.has(block.parent.type)) return null;
  return { line: block.startPosition.row + 1, endLine: block.endPosition.row + 1 };
}

export function topLevelLocalTypes(tree: Tree, sourceText: string): LocalType[] {
  const ctx: ScanContext = { jsdoc: JSDOC_TAG_RE.test(sourceText), tokenTypes: collectInjectionTokenTypes(tree.rootNode, sourceText), dispatchProps: new Map(), dispatchMappers: new Set(), moduleStrings: new Map(), localClasses: new Map() };
  const locals = scanBody(tree.rootNode, new Set(), ctx).localTypes;
  return sourceText.includes("new ") ? [...locals, ...objectPathTypes(tree.rootNode)] : locals;
}

/**
 * The instances a module-level object holds, by their path — an API client
 * grouped by area and returned by a factory in the same module:
 *
 *   function createLeagueClient(http) {
 *     return { content: { clubs: new ClubsApi(undefined, base, http) } };
 *   }
 *   const leagueClient = createLeagueClient(axios);   // leagueClient.content.clubs: ClubsApi
 *
 * (also a plain `const leagueClient = { … }`), so a call on
 * `leagueClient.content.clubs` states its receiver's type.
 */
function objectPathTypes(root: Node): LocalType[] {
  const declOf = (st: Node): Node => (st.type === "export_statement" ? st.namedChildren.find((c) => c.type !== "comment") ?? st : st);
  const objectOf = (n: Node | null): Node | null => {
    if (!n) return null;
    if (n.type === "object") return n;
    if (n.type === "parenthesized_expression") return objectOf(n.namedChild(0));
    if (n.type === "statement_block") {
      const ret = n.namedChildren.filter((c) => c.type === "return_statement");
      return ret.length === 1 ? objectOf(ret[0]!.namedChild(0)) : null;
    }
    return null;
  };
  const factories = new Map<string, Node>();
  const values: Array<{ name: string; value: Node }> = [];
  for (const st of root.namedChildren) {
    const decl = declOf(st);
    if (decl.type === "function_declaration") {
      const name = decl.childForFieldName("name")?.text;
      const obj = objectOf(decl.childForFieldName("body"));
      if (name && obj) factories.set(name, obj);
    } else if (decl.type === "lexical_declaration" || decl.type === "variable_declaration") {
      for (const d of decl.namedChildren) {
        if (d.type !== "variable_declarator") continue;
        const name = d.childForFieldName("name");
        const value = d.childForFieldName("value");
        if (name?.type !== "identifier" || !value) continue;
        if (value.type === "arrow_function" || value.type === "function_expression") {
          const obj = objectOf(value.childForFieldName("body"));
          if (obj) factories.set(name.text, obj);
        } else values.push({ name: name.text, value });
      }
    }
  }
  const out: LocalType[] = [];
  const collect = (prefix: string, obj: Node, depth: number): void => {
    for (const pair of obj.namedChildren) {
      if (pair.type !== "pair") continue;
      const key = pair.childForFieldName("key")?.text.replace(/^['"]|['"]$/g, "");
      const value = pair.childForFieldName("value");
      if (!key || !/^[A-Za-z_$][\w$]*$/.test(key) || !value) continue;
      if (value.type === "new_expression") {
        const type = value.childForFieldName("constructor")?.text;
        if (type && /^[A-Z][\w$]*(?:\.[A-Z][\w$]*)*$/.test(type)) out.push({ name: `${prefix}.${key}`, type });
      } else if (value.type === "object" && depth < 4) collect(`${prefix}.${key}`, value, depth + 1);
    }
  };
  for (const { name, value } of values) {
    const call = value.type === "call_expression" ? value.childForFieldName("function") : null;
    const obj = value.type === "object" ? value : call?.type === "identifier" ? factories.get(call.text) : undefined;
    if (obj) collect(name, obj, 1);
  }
  return out;
}

/**
 * If a function's return value is an app-relative request URL built from string
 * concatenation / a template literal, derive its parameterized template(s):
 * path literals verbatim, each parameter referenced in the URL as `{paramName}`,
 * a base that is not part of the path — an environment read (`import.meta.env
 * .VITE_X` / `process.env.Y`), a runtime config read (`store.state.config
 * .API_URL`) or a literal origin (`http://localhost`) — dropped, and any other
 * runtime reference (a closure/local variable) as `{}`. Empty for non-URL
 * functions (a result must contain a `/`).
 *
 * Real Vue/React data layers funnel every request through such a helper
 * (`requestUri(endpoint, version)`, `adminUri(subPath)`), so without resolving
 * it the api-call carries no joinable URL. A project-level pass substitutes a
 * call site's literal args into these templates.
 *
 * One template per DISTINCT branch, in source order: the helper's `return`
 * statements, including those nested in `if`/`else` (a mock-vs-real switch on
 * an env flag), and both arms of a returned ternary (`isEmployee ? base +
 * "/api/staff/" + p : base + "/api/" + p`). Branches that only differ in
 * a dropped base collapse to one template, so the common mock switch yields a
 * single template while a genuine role switch yields two. A one-hop local
 * (`const x = <url>; return x`) is followed; deeper flow is not.
 */
/** A method named for the URL it gives (`getCollectionResource`, `apiPath`, `endpointUrl`). */
const RESOURCE_METHOD = /(?:Resource|Url|Uri|Path|Endpoint|Route)$/i;

/** A parameter named for the URL or path a helper is handed. */
const URL_PARAM = /^(?:url|uri|path|pathname|route|endpoint|resource)$/i;

/** The path segment a body only returns: `{ return "albums"; }` → `albums`. */
function returnedSegment(body: Node | null): string | null {
  const stmts = body?.type === "statement_block" ? body.namedChildren.filter((c) => c.type !== "comment") : [];
  const value = stmts.length === 1 && stmts[0]!.type === "return_statement" ? stmts[0]!.namedChild(0) : null;
  const text = value?.type === "string" ? value.text.slice(1, -1) : null;
  return text && /^[a-z][\w-]*(?:\/[\w-]+)*$/.test(text) ? text : null;
}

/**
 * The parameter a named base is followed by (`${API_BASE}{path}` → `path`). A constant named in capitals is a base by
 * convention; any other name must be a constant of the module that holds a string — a lowercase `stadiumOrigin` that
 * reads the environment or a store is a runtime value no other file's helper can be told from.
 */
function namedBasePath(tpl: string, body: Node | null): string | undefined {
  return namedBaseHandedPath(tpl, body, false);
}

/** A module constant read from the environment whose fallback is an origin only (`process.env.X ?? "https://api.example"`). */
const ENV_ORIGIN_VALUE = /^(?:import\.meta\.env|process\.env)\b[\w$.\[\]'"]*\s*(?:\?\?|\|\|)\s*(['"`])https?:\/\/[^/'"`\s]+\/?\1$/;

/**
 * `${clubOrigin}{path}` → `path` when `clubOrigin` is a module constant that is an environment read with an origin
 * as its fallback: a base that adds no path, so the path the caller hands in is the URL (the same reading as an
 * awaited runtime origin). With `envOrigin` false only the named-base rule applies.
 */
function namedBaseHandedPath(tpl: string, body: Node | null, envOrigin: boolean): string | undefined {
  const m = /^\$\{([A-Za-z_$][\w$]*)\}\{([A-Za-z_$][\w$]*)\}$/.exec(tpl);
  if (!m) return undefined;
  if (/^[A-Z][A-Z0-9_]*$/.test(m[1]!)) return m[2];
  for (const stmt of body?.tree.rootNode.namedChildren ?? []) {
    const decl = stmt.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (decl?.type !== "lexical_declaration" || !decl.text.startsWith("const")) continue;
    for (const d of decl.namedChildren) {
      const kind = d.childForFieldName("value")?.type;
      if (d.childForFieldName("name")?.text !== m[1]) continue;
      if (!envOrigin && (kind === "string" || kind === "template_string")) return m[2];
      if (envOrigin && ENV_ORIGIN_VALUE.test(d.childForFieldName("value")?.text.replace(/\s+/g, " ") ?? "")) return m[2];
    }
  }
  return undefined;
}

export function extractUrlTemplates(
  body: Node | null,
  paramNames: ReadonlySet<string>,
  /**
   * Receives the leading expression a template starts with (`this.baseUrl()` in `${this.baseUrl()}/x`), when it is one;
   * the key of the request descriptor whose URL the templates are (`property`); and the table an indexing helper
   * hands back an entry of (`entryOf`).
   */
  out?: UrlTemplateFound,
): string[] {
  if (!body) return [];

  const locals: Locals = { values: new Map(), appends: new Map(), reassigns: new Map(), unset: new Set(), assigned: new Map(), rewritten: new Set() };
  let returns: Node[] = [];
  if (body.type === "statement_block") {
    collectReturns(body.namedChildren, locals, returns, 0, null, paramNames);
  } else {
    returns.push(body);
  }
  if (returns.length === 0) return [];
  // `(page) => endPoints[page]`: an entry of a table, chosen by the argument.
  const entry = returns.length === 1 ? tableEntry(returns[0]!, paramNames) : null;
  if (entry) {
    if (out) out.entryOf = entry;
    return [];
  }
  // `(id) => ({ url: `/messages/${id}`, params })`: a request descriptor — its URL is the key a call reads.
  const descriptors = returns.map((r) => descriptorUrl(r));
  if (descriptors.every((d) => d !== null) && new Set(descriptors.map((d) => d!.key)).size === 1) {
    returns = descriptors.map((d) => d!.value);
    if (out) out.property = descriptors[0]!.key;
  }

  const scope = new Map<string, ValueExpr>();
  for (const [name, valueNode] of locals.values) {
    scope.set(name, astToValueExpr(valueNode));
  }
  // Fields (`this.baseUrl`) and module names (`prefix`) stay `${…}` holes: a
  // project pass resolves them where the helper is CALLED — `this` is the
  // caller's instance, so an inherited `getResourceUrl()` builds each
  // subclass's own URL.
  const fold = (expr: ValueExpr, within: ReadonlyMap<string, ValueExpr> = scope) =>
    foldValue(expr, within, {
      params: paramNames,
      envMode: "collapse",
      opaqueCall: "template",
      unknownRef: "template",
      keepHole: resolvableHole,
    }).text;
  const templates: string[] = [];
  // `bareMember`: a variant that is only a field of `this` (`let url = this.apiVersion`
  // with no guard taken) is a URL the field holds, kept beside its siblings.
  const push = (text: string | null, bareMember = false): boolean => {
    if (text == null) return false;
    // A leading-slash marker (`{p?/}`) names a parameter the caller fills; any other name is no helper's.
    if ([...text.matchAll(/\{([A-Za-z_$][\w$]*)\?\/\}/g)].some((m) => !paramNames.has(m[1]!))) return false;
    // `(await garageOrigin()) + path`: a runtime origin before the path the caller hands in — that path
    // is the URL, when the parameter is named for one (a query appended to it changes no path).
    const handed = /^\{\}\{([A-Za-z_$][\w$]*)\}(?:\?.*)?$/.exec(text)?.[1];
    const pathOnly = !!handed && paramNames.has(handed) && URL_PARAM.test(handed);
    const tpl = pathOnly ? `{${handed}}` : stripUrlBase(text);
    // A parameter extended by a path piece (`{apiRoute}series`): the caller's argument completes it.
    // A named base before the path the caller hands in (`${API_BASE}${path}`): the hole stays, the base filled where the project states it.
    const basedPath = namedBasePath(tpl, body);
    // `let url = clubOrigin + path; if (query) url = `${url}?…`` on an environment origin: the path handed in, unless
    // a condition rewrites the path itself (a plain assignment to the local), which no one template states.
    const envHanded = !rewritten && !pathOnly && !basedPath ? namedBaseHandedPath(tpl, body, true) : undefined;
    const envPathOnly = !!envHanded && paramNames.has(envHanded) && URL_PARAM.test(envHanded);
    if (envPathOnly) {
      if (!templates.includes(`{${envHanded}}`)) templates.push(`{${envHanded}}`);
      return templates.length >= MAX_URL_TEMPLATES;
    }
    const ok = tpl.includes("/") || pathOnly || (!!basedPath && paramNames.has(basedPath) && URL_PARAM.test(basedPath)) || (bareMember && /^\$\{this\.[\w$]+\}$/.test(tpl)) || /^\{[A-Za-z_$][\w$]*\}[\w.-]+$/.test(tpl) ||
      // A helper handing back another of its class's URL methods (`${this.getResourceUrl({id}, 'download')}`).
      /^\$\{this\.[\w$]+\([^{}]*(?:\{[\w$]+\}[^{}]*)*\)\}$/.test(tpl);
    if (ok && !templates.includes(tpl)) templates.push(tpl);
    return templates.length >= MAX_URL_TEMPLATES;
  };
  let rewritten = false;
  for (const raw of returns) {
    rewritten = raw.type === "identifier" && locals.rewritten.has(raw.text);
    // `return url.toString()` / `url.href` with `let url = new URL(this.getResourceUrl(id, 'download'))`:
    // the URL object's path argument (query parameters appended to it change no path).
    const urlArg = urlObjectArgument(raw, locals);
    const ret = urlArg ?? raw;
    // The URL object's path is another URL method of the class (`new URL(this.getResourceUrl(id, 'download'))`):
    // that call, the helper's parameters as placeholders, resolved per class where it is called.
    const delegated = urlArg ? thisMethodCall(urlArg, paramNames) : null;
    if (delegated) {
      if (push(delegated)) return templates;
      continue;
    }
    if (out && !out.base) out.base = leadingBaseText(ret.type === "identifier" ? locals.values.get(ret.text) ?? ret : ret);
    // `let url = this.apiVersion; if (enterprise) url = `/enterprise${url}`; if (scoped) url = `${url}/accounts/${id}`; return url`
    // — one template per combination of the guarded reassignments, fewest first.
    const reassigned = ret.type === "identifier" ? locals.reassigns.get(ret.text) : undefined;
    const start = ret.type === "identifier" ? locals.values.get(ret.text) : undefined;
    if (reassigned && start) {
      const guards = [...new Set(reassigned.map((r) => r.guard).filter((g): g is string => g !== null))].slice(0, 3);
      const subsets: Set<string>[] = [];
      for (let mask = 0; mask < 1 << guards.length; mask++) subsets.push(new Set(guards.filter((_, i) => mask & (1 << i))));
      subsets.sort((a, b) => a.size - b.size);
      for (const on of subsets) {
        let cur = astToValueExpr(start);
        for (const r of reassigned) if (r.guard === null || on.has(r.guard)) cur = replaceRef(astToValueExpr(r.expr), ret.text, cur);
        if (push(fold(cur), true)) return templates;
      }
      continue;
    }
    // `let url = base; if (id) url += `${id}/`; return url` — one template per
    // combination of the guarded appends, fewest first.
    const appended = ret.type === "identifier" ? locals.appends.get(ret.text) : undefined;
    const base = ret.type === "identifier" ? locals.values.get(ret.text) : undefined;
    if (appended && base) {
      for (const variant of appendVariants(appended)) {
        const expr: ValueExpr = { kind: "concat", parts: [astToValueExpr(base), ...variant.map((a) => astToValueExpr(a))] };
        if (push(fold(expr))) return templates;
      }
      continue;
    }
    // `let endpoint; if (home) endpoint = `/badges/${id}/home`; else endpoint = …; return `${endpoint}?kit=1``
    // — one template per value the local is given (each arm of a ternary one).
    const branchLocal = locals.assigned.size > 0 ? [...locals.assigned.keys()].find((n) => new RegExp(`(?<![\\w$.])${escapeRegex(n)}(?![\\w$])`).test(ret.text)) : undefined;
    for (const arm of ternaryArms(ret, 0)) {
      const branch = decoratedPath(arm) ?? arm;
      if (!branchLocal) {
        if (push(fold(astToValueExpr(branch)))) return templates;
        continue;
      }
      for (const value of locals.assigned.get(branchLocal)!.flatMap((v) => ternaryArms(v, 0))) {
        const within = new Map(scope);
        within.set(branchLocal, astToValueExpr(value));
        if (push(fold(astToValueExpr(branch), within))) return templates;
      }
    }
  }
  return templates;
}

/** What {@link extractUrlTemplates} found besides the templates themselves. */
export interface UrlTemplateFound {
  base?: string | null;
  property?: string;
  entryOf?: { table: string; param: string };
}

/** The keys a request descriptor states its URL under. */
const DESCRIPTOR_URL_KEY = /^(?:url|uri|path|endpoint)$/;

/** `({ url: `/messages/${id}`, data })`: the descriptor's URL key and value; null for any other expression. */
function descriptorUrl(expr: Node): { key: string; value: Node } | null {
  let n: Node | null = expr;
  while (n?.type === "parenthesized_expression") n = n.namedChild(0);
  if (n?.type !== "object") return null;
  for (const pair of n.namedChildren) {
    if (pair.type !== "pair") continue;
    const key = pair.childForFieldName("key")?.text.replace(/^['"]|['"]$/g, "");
    const value = pair.childForFieldName("value");
    if (key && DESCRIPTOR_URL_KEY.test(key) && value && /^(?:string|template_string|binary_expression)$/.test(value.type)) return { key, value };
  }
  return null;
}

/** `endPoints[page]` with `page` a parameter: the table and that parameter; null for any other expression. */
export function tableEntry(expr: Node, params: ReadonlySet<string>): { table: string; param: string } | null {
  let n: Node | null = expr;
  while (n?.type === "parenthesized_expression") n = n.namedChild(0);
  if (n?.type !== "subscript_expression") return null;
  const table = n.childForFieldName("object");
  const index = n.childForFieldName("index");
  return table?.type === "identifier" && index?.type === "identifier" && params.has(index.text) ? { table: table.text, param: index.text } : null;
}

/** The URL fields of a function record, for what {@link extractUrlTemplates} found. */
function urlTemplateRecord(
  templates: string[],
  found: UrlTemplateFound,
): Pick<FunctionInfo, "urlTemplate" | "urlTemplateAlternatives" | "urlTemplateBase" | "requestDescriptor" | "returnsEntryOf"> {
  if (found.entryOf) return { returnsEntryOf: found.entryOf };
  // A descriptor's URL is not the function's value: kept apart, so only a read of its key takes it.
  if (found.property) return templates.length > 0 ? { requestDescriptor: { key: found.property, urlTemplates: templates } } : {};
  return {
    ...urlTemplateFields(templates),
    ...(templates.length > 0 && found.base ? { urlTemplateBase: found.base } : {}),
  };
}

/** `this.getResourceUrl(id, 'download')` as a template: `${this.getResourceUrl({id}, 'download')}`; null for any other expression. */
function thisMethodCall(node: Node, params: ReadonlySet<string>): string | null {
  if (node.type !== "call_expression") return null;
  const fn = node.childForFieldName("function");
  if (fn?.type !== "member_expression" || fn.childForFieldName("object")?.type !== "this") return null;
  const args = node.childForFieldName("arguments")?.namedChildren ?? [];
  const texts: string[] = [];
  for (const a of args) {
    if (a.type === "identifier" && params.has(a.text)) texts.push(`{${a.text}}`);
    else if (a.type === "string" || a.type === "number" || a.type === "null" || a.type === "true" || a.type === "false") texts.push(a.text);
    else return null;
  }
  return `\${this.${fn.childForFieldName("property")!.text}(${texts.join(", ")})}`;
}

/** The path argument of the `URL` object a return reads: `url.toString()`, `url.href`, `String(url)` with `url = new URL(path)`. */
function urlObjectArgument(ret: Node, locals: Locals): Node | null {
  let name: Node | null = null;
  if (ret.type === "call_expression") {
    const fn = ret.childForFieldName("function");
    if (fn?.type === "member_expression" && fn.childForFieldName("property")?.text === "toString") name = fn.childForFieldName("object");
    else if (fn?.text === "String") name = ret.childForFieldName("arguments")?.namedChildren[0] ?? null;
  } else if (ret.type === "member_expression" && ret.childForFieldName("property")?.text === "href") name = ret.childForFieldName("object");
  if (name?.type !== "identifier") return null;
  const value = locals.values.get(name.text);
  if (value?.type !== "new_expression" || value.childForFieldName("constructor")?.text !== "URL") return null;
  return value.childForFieldName("arguments")?.namedChildren[0] ?? null;
}

/** Calls that make a request rather than decorate a path. */
const REQUEST_CALLEE = /^(?:fetch|request|get|post|put|patch|delete|head|axios|ajax|send|open)$/i;

/**
 * The path a returned call decorates: `createUrl(`/assets/${id}/thumbnail`, params)`
 * (a project helper adding the base and query string) gives that first
 * argument, when it is a `/`-led literal or template; a request call does not.
 */
function decoratedPath(expr: Node): Node | null {
  if (expr.type !== "call_expression") return null;
  const fn = expr.childForFieldName("function");
  if (fn?.type !== "identifier" || REQUEST_CALLEE.test(fn.text)) return null;
  const first = expr.childForFieldName("arguments")?.namedChildren[0];
  if (first?.type !== "string" && first?.type !== "template_string") return null;
  return /^['"`]\//.test(first.text) ? first : null;
}

/** `x` in `ref(x)` replaced by `by` throughout a value expression. */
function replaceRef(expr: ValueExpr, name: string, by: ValueExpr): ValueExpr {
  if (expr.kind === "ref" && expr.name === name) return by;
  if (expr.kind === "concat" || expr.kind === "template" || expr.kind === "coalesce") return { ...expr, parts: expr.parts.map((p) => replaceRef(p, name, by)) };
  return expr;
}

/**
 * The expression a URL starts with when it is a call or member the folding
 * turns into an anonymous base: `this.baseUrl()` in `` `${this.baseUrl()}/${x}` ``
 * or `this.baseUrl() + "/x"`. Recorded so a caller substituting the template
 * whole (a getter read as `this.url`) can put the base back and resolve it.
 */
function leadingBaseText(value: Node): string | null {
  let node = value;
  for (let left: Node | null = node; left; node = left) {
    left = node.type === "binary_expression" && node.childForFieldName("operator")?.text === "+" ? node.childForFieldName("left") : null;
    if (!left) break;
  }
  if (node.type === "template_string") {
    const first = node.namedChildren[0];
    if (first?.type === "template_substitution" && first.startIndex === node.startIndex + 1) {
      const inner = awaitedCall(first.namedChild(0));
      if (inner) return inner.text;
    }
  }
  return node.id === value.id ? null : awaitedCall(node)?.text ?? null;
}

/**
 * A hole a later pass could fill: one field of `this` (`this.baseUrl`), or a
 * name with at most two members that is no browser global (`config.PREFIX`).
 * A call (`useStore().id`), a deeper chain (`store.state.config.API`) or
 * `window.location.origin` cannot be, and stays a `{}`.
 */
function resolvableHole(text: string): boolean {
  const t = text.replace(/\s+/g, "");
  if (/^this\.[A-Za-z_$][\w$]*$/.test(t)) return true;
  // Module values are keyed at most `name.a.b`; a deeper chain is runtime state (`store.state.config.API`).
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){0,2}$/.test(t)) return false;
  return !/^(?:this|window|document|location|globalThis|self|navigator|process|import)\b/.test(t);
}

interface Locals {
  values: Map<string, Node>;
  /** `url += …` appends per local, each with the parameter whose truthiness guards it (`?` = some other condition). */
  appends: Map<string, Array<{ guard: string | null; expr: Node }>>;
  /** `url = `/enterprise${url}`` — reassignments that read the local's previous value, in order, each with its guard. */
  reassigns: Map<string, Array<{ guard: string | null; expr: Node }>>;
  /** Locals declared with no value (`let endpoint: string`). */
  unset: Set<string>;
  /** The values such a local is given (`endpoint = `/x/${id}``), one per assignment, whatever guards it. */
  assigned: Map<string, Node[]>;
  /** Locals with a value that a plain assignment gives another one that does not read the first (`if (legacy) url = "/legacy" + path`). */
  rewritten: Set<string>;
}

/** The guard of a `switch` arm: `switch@<start>#<arm>`; arms of one switch exclude each other. */
const SWITCH_ARM = /^switch@(\d+)#\d+$/;

/**
 * The appended expressions of every combination of guards, unconditional appends always in, fewest guards first.
 * The arms of one `switch` are one choice: at most one of them is on (`switch (kind) { case A: url += 'a'; … }`
 * gives one variant per arm, never two arms appended together).
 */
function appendVariants(appends: ReadonlyArray<{ guard: string | null; expr: Node }>): Node[][] {
  const all = [...new Set(appends.map((a) => a.guard).filter((g): g is string => g !== null))];
  const guards = all.filter((g) => !SWITCH_ARM.test(g)).slice(0, 3);
  const switches = new Map<string, string[]>();
  for (const g of all) {
    const m = SWITCH_ARM.exec(g);
    if (m) (switches.get(m[1]!) ?? switches.set(m[1]!, []).get(m[1]!)!).push(g);
  }
  let subsets: Set<string>[] = [];
  for (let mask = 0; mask < 1 << guards.length; mask++) {
    subsets.push(new Set(guards.filter((_, i) => mask & (1 << i))));
  }
  for (const arms of [...switches.values()].slice(0, 2)) {
    subsets = subsets.flatMap((on) => [on, ...arms.map((arm) => new Set([...on, arm]))]);
  }
  subsets.sort((a, b) => a.size - b.size);
  return subsets.map((on) => appends.filter((a) => a.guard === null || on.has(a.guard)).map((a) => a.expr));
}

/** The parameter a condition tests: `id`, `id !== null`, `id != undefined`, `!!id`; else `?`. */
function guardParam(cond: Node, params: ReadonlySet<string>): string {
  let c: Node | null = cond;
  while (c?.type === "parenthesized_expression") c = c.namedChild(0);
  if (!c) return "?";
  const text = c.text.replace(/\s+/g, "");
  const m = /^(?:!!)?([A-Za-z_$][\w$]*)(?:!==?(?:null|undefined))?$/.exec(text) ?? /^(?:null|undefined)!==?([A-Za-z_$][\w$]*)$/.exec(text);
  return m && params.has(m[1]!) ? m[1]! : "?";
}

/** The first (primary) URL template of a function body; see {@link extractUrlTemplates}. */
export function extractUrlTemplate(
  body: Node | null,
  paramNames: ReadonlySet<string>,
): string | undefined {
  return extractUrlTemplates(body, paramNames)[0];
}

const MAX_URL_TEMPLATES = 6;
const MAX_RETURN_DEPTH = 4;

/**
 * Every `return <expr>` reachable in a statement list through `if`/`else`
 * nesting, in source order, plus the variable bindings seen on the way. Loops,
 * `try` and `switch` are not entered: a URL assembled inside one is not a
 * branch of the helper but a computation this pass does not model.
 */
function collectReturns(
  stmts: readonly Node[],
  locals: Locals,
  out: Node[],
  depth: number,
  guard: string | null,
  params: ReadonlySet<string>,
): void {
  if (depth > MAX_RETURN_DEPTH) return;
  for (const stmt of stmts) {
    if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
      for (const decl of stmt.namedChildren) {
        if (decl.type !== "variable_declarator") continue;
        const nm = decl.childForFieldName("name");
        const val = decl.childForFieldName("value");
        if (nm?.type === "identifier" && val && !locals.values.has(nm.text)) locals.values.set(nm.text, val);
        else if (nm?.type === "identifier" && !val) locals.unset.add(nm.text);
      }
    } else if (stmt.type === "expression_statement") {
      // `url += `${id}/`` — appended under whatever guards this statement.
      const e = stmt.namedChild(0);
      if (e?.type === "assignment_expression") {
        const left = e.childForFieldName("left");
        const right = e.childForFieldName("right");
        // A reassignment that reads the local's own value builds on it (`url = `${url}/accounts/${id}``).
        if (left?.type === "identifier" && right && locals.values.has(left.text) && new RegExp(`\\b${left.text}\\b`).test(right.text)) {
          const list = locals.reassigns.get(left.text) ?? [];
          list.push({ guard, expr: right });
          locals.reassigns.set(left.text, list);
        } else if (left?.type === "identifier" && right && locals.values.has(left.text) && !params.has(left.text)) {
          locals.rewritten.add(left.text);
        } else if (left?.type === "identifier" && right && locals.unset.has(left.text)) {
          const list = locals.assigned.get(left.text) ?? [];
          if (list.length < MAX_URL_TEMPLATES) list.push(right);
          locals.assigned.set(left.text, list);
        }
      }
      if (e?.type === "augmented_assignment_expression" && e.childForFieldName("operator")?.text === "+=") {
        const left = e.childForFieldName("left");
        const right = e.childForFieldName("right");
        // A parameter extended in place (`apiRoute += 'series'`) starts from the value the caller passes.
        if (left?.type === "identifier" && right && params.has(left.text) && !locals.values.has(left.text)) locals.values.set(left.text, left);
        if (left?.type === "identifier" && right && locals.values.has(left.text)) {
          const list = locals.appends.get(left.text) ?? [];
          list.push({ guard, expr: right });
          locals.appends.set(left.text, list);
        }
      }
    } else if (stmt.type === "return_statement") {
      const expr = stmt.namedChild(0);
      if (expr) out.push(expr);
    } else if (stmt.type === "if_statement") {
      const cond = stmt.childForFieldName("condition");
      // A condition on no parameter is still ONE condition: two such `if`s guard
      // independent changes (`if (opts.youth) …; if (opts.leagueScoped) …`).
      const byParam = cond ? guardParam(cond, params) : "?";
      const inner = byParam === "?" && cond ? `?${cond.text.replace(/\s+/g, "")}` : byParam;
      const cons = stmt.childForFieldName("consequence");
      if (cons) collectReturns(branchStatements(cons), locals, out, depth + 1, inner, params);
      const alt = stmt.childForFieldName("alternative")?.namedChild(0); // else_clause → body
      if (alt) collectReturns(branchStatements(alt), locals, out, depth + 1, "?", params);
    } else if (stmt.type === "switch_statement") {
      // Each arm one exclusive guard: `case A: url += 'a'; break;`.
      const arms = stmt.childForFieldName("body")?.namedChildren.filter((c) => c.type === "switch_case" || c.type === "switch_default") ?? [];
      arms.forEach((arm, i) => {
        const body = arm.childrenForFieldName("body").filter((c): c is Node => !!c);
        collectReturns(body, locals, out, depth + 1, `switch@${stmt.startIndex}#${i}`, params);
      });
    }
  }
}

/** A branch body's statements: a `{…}` block's children, or the one bare statement (`else if`, `else return x`). */
function branchStatements(node: Node): readonly Node[] {
  return node.type === "statement_block" ? node.namedChildren : [node];
}

/** The arms of a (possibly nested / parenthesized) ternary, or the expression itself. */
function ternaryArms(expr: Node, depth: number): Node[] {
  if (depth > MAX_RETURN_DEPTH) return [expr];
  if (expr.type === "parenthesized_expression") {
    const inner = expr.namedChild(0);
    return inner ? ternaryArms(inner, depth + 1) : [expr];
  }
  if (expr.type === "ternary_expression") {
    const cons = expr.childForFieldName("consequence");
    const alt = expr.childForFieldName("alternative");
    return [...(cons ? ternaryArms(cons, depth + 1) : []), ...(alt ? ternaryArms(alt, depth + 1) : [])];
  }
  return [expr];
}

/**
 * Make a folded URL app-relative: drop a literal origin (`http://localhost`)
 * and a leading runtime hole standing in for a configured base
 * (`store.state.config.API_URL + "/api/" + p` folds to `{}/api/{p}`). A base
 * concatenated in front of a `/`-led path is a base by construction; keeping
 * it as a `{}` segment would put a wildcard where the route join expects `/api`.
 */
function stripUrlBase(text: string): string {
  return text.replace(/^https?:\/\/[^/]+/i, "").replace(/^\{\}(?=\/)/, "");
}

/** `urlTemplate` (primary) + `urlTemplateAlternatives` (the other branches), or nothing. */
function urlTemplateFields(templates: string[]): Pick<FunctionInfo, "urlTemplate" | "urlTemplateAlternatives"> {
  if (templates.length === 0) return {};
  return {
    urlTemplate: templates[0],
    ...(templates.length > 1 ? { urlTemplateAlternatives: templates.slice(1) } : {}),
  };
}

/**
 * Bare name of a type reference: drops type arguments and trailing whitespace
 * so `Repo<User>` matches the declaration named `Repo`. Keeps dotted names
 * (`React.Component`) intact — that is how the source names the base.
 */
function bareTypeName(text: string): string {
  const cut = text.indexOf("<");
  return (cut === -1 ? text : text.slice(0, cut)).trim();
}

/**
 * Decorators that are CHILDREN of a node (class fields, parameters — unlike
 * methods, whose decorators are class-body siblings): full text with
 * arguments, `@` dropped, whitespace collapsed (`IsString()`, `Expose({ name: 'x' })`).
 */
function childDecorators(node: Node): string[] {
  const out: string[] = [];
  for (const child of node.children) {
    if (child.type === "decorator") out.push(child.text.replace(/^@/, "").replace(/\s+/g, " ").trim());
  }
  return out;
}

/** A `?` token among a node's children — TS optional field, parameter or property signature. */
function hasOptionalMarker(node: Node): boolean {
  return node.children.some((c) => c.type === "?");
}

/** The functions and classes that may declare type parameters. */
const TAKES_TYPE_PARAMETERS: ReadonlySet<string> = new Set([
  "function_declaration", "method_definition", "arrow_function", "function_expression", "generator_function_declaration", "generator_function",
  "class_declaration", "abstract_class_declaration", "class", "method_signature", "abstract_method_signature",
]);

/**
 * A written type that is a type parameter in scope with a bound (`function f<T extends Club>(x: T)`, a
 * class's `<T extends Club>`) is the bound: that is what a member read on the value can name. The
 * innermost declaration wins (a method's `T` shadows its class's); a bound that names another
 * parameter or has no bound at all stays as written.
 */
function typeParameterBound(from: Node, written: string | null): string | null {
  if (!written || !/^[A-Za-z_$][\w$]*$/.test(written)) return written;
  for (let n: Node | null = from; n; n = n.parent) {
    if (!TAKES_TYPE_PARAMETERS.has(n.type)) continue;
    const list = n.childForFieldName("type_parameters") ?? n.namedChildren.find((c) => c.type === "type_parameters");
    if (!list) continue;
    for (const tp of list.namedChildren) {
      if (tp.type !== "type_parameter" || tp.childForFieldName("name")?.text !== written) continue;
      const bound = tp.namedChildren.find((c) => c.type === "constraint")?.namedChild(0)?.text;
      return bound && !bound.includes("|") && !bound.includes("&") ? bound : written;
    }
  }
  return written;
}

/**
 * What a handler-shaped function reads off its request object: only when the
 * first parameter is named like one (`req`, `request`, `ctx`) — that is how
 * Express/Koa/Fastify handlers declared away from the route line (`router.get
 * ('/', getUsers)`) get their bindings, through the project-level join.
 * Absent (not empty) when the function reads nothing.
 */
function requestAccessOf(params: readonly ParamInfo[], body: Node | null): RouteParamInfo[] | undefined {
  const first = params[0]?.name;
  if (!first || !body || !REQUEST_PARAM_NAMES.has(first)) return undefined;
  const access = scanRequestAccess(body.text, first);
  return access.length > 0 ? access : undefined;
}

/** How deep a namespace object nests before its members stop being named (`api.users.admin.get`). */
const MAX_NAMESPACE_DEPTH = 3;

/**
 * Keys only a Vue component's options object carries. Its `methods` are
 * flattened onto `this` (called as `this.save()`, bound as `@click="save"`), so
 * naming them `methods.save` would invent symbols nothing calls — Options API
 * components are their own extraction problem and are left alone here.
 */
const VUE_OPTION_KEYS = new Set([
  "data", "methods", "computed", "watch", "props", "components", "template",
  "render", "setup", "mixins", "emits", "created", "mounted", "beforeMount",
]);

/** Option groups whose members are component methods (`this.x` / `@click="x"`). */
const VUE_FUNCTION_GROUPS = new Set(["methods", "computed", "watch"]);
/** Options that are functions in their own right. */
const VUE_HOOKS = new Set([
  "data", "setup", "render", "beforeCreate", "created", "beforeMount", "mounted", "beforeUpdate", "updated",
  "beforeDestroy", "destroyed", "beforeUnmount", "unmounted", "activated", "deactivated", "errorCaptured",
]);

/**
 * The options object of a Vue component declaration: the object itself, or the
 * first argument of `defineComponent({ … })` / `Vue.extend({ … })`. Null for
 * anything else (a namespace object, a value).
 */
function vueComponentOptions(value: Node): Node | null {
  let obj: Node | null = value;
  if (value.type === "call_expression") {
    const callee = value.childForFieldName("function")?.text ?? "";
    if (!/^(defineComponent|Vue\.extend|defineNuxtComponent)$/.test(callee)) return null;
    obj = value.childForFieldName("arguments")?.namedChildren.find((a) => a.type === "object") ?? null;
  }
  return obj && obj.type === "object" && isVueComponentOptions(obj) ? obj : null;
}

function isVueComponentOptions(obj: Node): boolean {
  return obj.namedChildren.some((m) => {
    const key = m.type === "pair" ? m.childForFieldName("key") : m.type === "method_definition" ? m.childForFieldName("name") : null;
    const name = objectKeyName(key);
    return name !== null && VUE_OPTION_KEYS.has(name);
  });
}

/** An object key usable as a symbol name: an identifier, or a string that reads as one. Computed keys name nothing. */
function objectKeyName(key: Node | null): string | null {
  if (!key) return null;
  if (key.type === "property_identifier" || key.type === "identifier") return key.text;
  if (key.type === "string") {
    const text = key.text.slice(1, -1);
    return /^[A-Za-z_$][\w$]*$/.test(text) ? text : null;
  }
  return null;
}

/**
 * The name an action is declared under: its key, or — for a computed key naming a constant (`[ACTIONS.FETCH_CLUBS]() {…}`,
 * `[LOAD_STAFF]: …`) — the name written in brackets (`[ACTIONS.FETCH_CLUBS]`), which the Vuex pass reads in the module
 * that declares the constant. Null for any other key.
 */
function actionKeyName(key: Node | null): string | null {
  const plain = objectKeyName(key);
  if (plain || key?.type !== "computed_property_name") return plain;
  const inner = key.namedChildren[0];
  return inner && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(inner.text) ? `[${inner.text}]` : null;
}

/**
 * A Pinia store definition bound at module level:
 *
 *   export const useClubStore = defineStore('club', { state, getters, actions })   // option store
 *   export const useClubStore = defineStore({ id: 'club', state, actions })        // the same, id inside
 *   export const useClubStore = defineStore('club', () => { …; return { load } })  // setup store
 *
 * Calling the binding returns the store instance, whose members the caller
 * reaches as `store.load()`. The instance is reported as a class of its own
 * (`ClubStore`, see `storeClassName`) and the binding as a function declared
 * to return it, so the linker types `const store = useClubStore()` like any
 * factory's product and resolves `store.load()` on that class.
 */
export interface PiniaStore {
  binding: string;
  className: string;
  /** The option store's options object. */
  options: Node | null;
  /** The setup store's setup function. */
  setup: Node | null;
}

export function piniaStoreOf(decl: Node): PiniaStore | null {
  const name = decl.childForFieldName("name");
  const value = decl.childForFieldName("value");
  if (name?.type !== "identifier" || value?.type !== "call_expression") return null;
  if (value.childForFieldName("function")?.text !== "defineStore") return null;
  const args = value.childForFieldName("arguments")?.namedChildren ?? [];
  const options = args.find((a) => a.type === "object") ?? null;
  const setup = args.find((a) => FUNCTION_EXPRESSIONS.has(a.type)) ?? null;
  if (!options && !setup) return null;
  return { binding: name.text, className: storeClassName(name.text), options, setup };
}

/** `useClubStore` → `ClubStore`; a binding not named `use…` is capitalized, kept apart from the binding itself. */
function storeClassName(binding: string): string {
  const m = /^use([A-Z][\w$]*)$/.exec(binding);
  if (m) return m[1]!;
  const cap = binding[0]!.toUpperCase() + binding.slice(1);
  return cap === binding ? `${binding}Instance` : cap;
}

/** The object a Pinia `state` option returns: `state: () => ({ … })`, `state() { return { … } }`, `state: { … }`. */
function piniaStateObject(member: Node): Node | null {
  let fn: Node | null = member;
  if (member.type === "pair") fn = member.childForFieldName("value");
  if (!fn) return null;
  if (fn.type === "object") return fn;
  let body = fn.childForFieldName("body");
  while (body?.type === "parenthesized_expression") body = body.namedChild(0);
  if (body?.type === "object") return body;
  if (body?.type !== "statement_block") return null;
  for (const stmt of body.namedChildren) {
    if (stmt.type !== "return_statement") continue;
    let ret = stmt.namedChild(0);
    while (ret?.type === "parenthesized_expression") ret = ret.namedChild(0);
    return ret?.type === "object" ? ret : null;
  }
  return null;
}

/** Any JSDoc tag this extractor reads — the per-file gate before looking at comments at all. */
const JSDOC_TAG_RE = /@(?:param|arg|argument|returns?|type|implements|interface|throws|exception)\b/;

/** A constructor function read as a class (see `JavaScriptExtractor.prototypeClasses`). */
interface PrototypeClass {
  cls: ClassInfo;
  /** Lines of the functions assigned to the prototype: the `Owner.member` functions they were read as. */
  prototypeLines: ReadonlySet<number>;
  /** Spans of the methods the constructor assigns to `this`, whose calls were the constructor's. */
  ownSpans: ReadonlyArray<readonly [number, number]>;
}

/** The file's functions without the prototype members its prototype classes now hold. */
function withoutPrototypeMembers(functions: FunctionInfo[], classes: readonly PrototypeClass[]): FunctionInfo[] {
  const byOwner = new Map(classes.map((p) => [p.cls.name, p]));
  return functions.flatMap((fn) => {
    const dot = fn.name.indexOf(".");
    const owner = dot > 0 ? byOwner.get(fn.name.slice(0, dot)) : undefined;
    if (owner?.prototypeLines.has(fn.line)) return [];
    const ctor = byOwner.get(fn.name);
    if (ctor && ctor.cls.line === fn.line && ctor.ownSpans.length > 0) {
      const inMember = (line: number) => ctor.ownSpans.some(([from, to]) => line >= from && line <= to);
      return [{ ...fn, calls: fn.calls.filter((c) => !inMember(c.line)) }];
    }
    return [fn];
  });
}

/** What a function binds: each name with its type, or with null where nothing says it, and how many with one a function written in it sees. */
interface EnclosingTypes { types: ReadonlyMap<string, LocalType | null>; seen?: number }
/** Per file (its scan context), by function node: dropped with the context. */
const ENCLOSING_TYPES = new WeakMap<ScanContext, Map<number, EnclosingTypes>>();

/**
 * More names than these around a function written in place are not all its own to carry: the answer for a component that
 * opens some thousand dialogs would hold each name once per dialog.
 */
const MANY_AROUND = 1_000;
/** How many initializers in a row are followed from a name (`const a = b.kit(); const b = useClub();`). */
const AROUND_STEPS = 4;

const wordsOf = (text: string): string[] => text.split(/[^\w$\u0080-\uffff]+/);

/** How many names the functions `around`, innermost first, bind with a type, each by its nearest binding. */
function typedNames(around: readonly EnclosingTypes[]): number {
  const names = new Set<string>();
  let typed = 0;
  for (const { types } of around) {
    for (const [name, local] of types) {
      if (local && !names.has(name)) typed++;
      names.add(name);
    }
  }
  return typed;
}

/** The typed bindings of `around`, innermost first, that `text` names, and those that say what these are. `own` are bound nearer. */
function namedAround(text: string, own: Set<string>, around: readonly EnclosingTypes[]): LocalType[] {
  const out: LocalType[] = [];
  let names = wordsOf(text);
  for (let step = 0; step <= AROUND_STEPS; step++) {
    const further: string[] = [];
    for (const name of names) {
      if (own.has(name)) continue;
      own.add(name);
      const local = around.find(({ types }) => types.has(name))?.types.get(name);
      if (!local) continue;
      out.push({ ...local });
      for (const said of [local.from, local.aliasOf, local.qualifier, local.key]) if (said) further.push(...wordsOf(said));
    }
    names = further;
  }
  return out;
}

/** The function type a property signature is typed by (`kick: (p: string) => void`, parentheses allowed). */
function functionTypeOf(member: Node): Node | null {
  let t = member.childForFieldName("type")?.namedChild(0) ?? null;
  while (t?.type === "parenthesized_type") t = t.namedChild(0);
  return t?.type === "function_type" ? t : null;
}

/**
 * An interface-like ClassInfo. An interface has no runtime base: the first `extends` keeps the shape other
 * consumers expect, and the rest ride along in `implements` so the impl map can match on either.
 */
function interfaceInfo(name: string, bases: string[], methods: FunctionInfo[], properties: PropertyInfo[], isExported: boolean, node: Node): ClassInfo {
  const typeParameterNames = node.type === "type_alias_declaration" ? aliasTypeNames(node) : typeParameterNamesOf(node);
  return {
    name,
    extends: bases[0] ?? null,
    implements: bases.slice(1),
    decorators: [],
    methods,
    properties,
    isExported,
    line: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    kind: "interface",
    ...(typeParameterNames ? { typeParameterNames } : {}),
  };
}

function localToOf(localTo: FunctionInfo["localTo"]): { localTo?: NonNullable<FunctionInfo["localTo"]> } {
  return localTo ? { localTo } : {};
}

/** Where a callable's span starts on its first line and ends on its last (`FunctionInfo.column`/`endColumn`). */
function spanColumns(node: Node): { column: number; endColumn: number } {
  return { column: node.startPosition.column, endColumn: node.endPosition.column };
}

/** A statement block that is a namespace's or an ambient module's body: its classes are read with their owner, not as function-local ones. */
const NAMESPACE_BLOCKS: ReadonlySet<string> = new Set(["internal_module", "module"]);

export class JavaScriptExtractor extends FunctionClassExtractor {
  readonly languages: Language[] = ["typescript", "javascript"];

  /**
   * Per-file facts, set when a file starts (`extractFunctions` /
   * `extractClasses` are each called once per file, synchronously — the one
   * instance is shared by the typescript and javascript metas).
   */
  private ctx: ScanContext = { jsdoc: false, tokenTypes: new Map(), dispatchProps: new Map(), dispatchMappers: new Set(), moduleStrings: new Map(), localClasses: new Map() };
  private ctxTree: Tree | null = null;
  /** Whether the file defines a Pinia store (a substring gate, see `piniaStoreOf`). */
  private pinia = false;
  private convex = false;
  /** The file registers Alpine.js components (`Alpine.data(…)`): a factory's returned methods are the template's handlers. */
  private alpine = false;
  /** The file assigns to a prototype (a substring gate, see `prototypeClasses`). */
  private prototypes = false;

  override extractFunctions(tree: Tree, sourceText: string): FunctionInfo[] {
    this.beginFile(tree, sourceText);
    let functions = super.extractFunctions(tree, sourceText);
    // A constructor function's prototype methods are its class's (see `prototypeClasses`).
    const protoClasses = this.prototypeClasses(tree);
    if (protoClasses.length > 0) functions = withoutPrototypeMembers(functions, protoClasses);
    if (sourceText.includes("]:")) this.extractKeyedRegistry(tree.rootNode, functions);
    if (this.ctx.dispatchProps.size > 0) for (const fn of functions) addDispatchPropCalls(fn, this.ctx.dispatchProps);
    // `describe`/`it`/`beforeEach` callbacks: each test a function of its own, named by its title path.
    functions.push(...testCaseFunctions(tree.rootNode, sourceText, (name, fn, skip) => this.parseJsArrowOrExpr(name, fn, false, skip)));
    // Callbacks handed on to run later (`toast.action = () => …`): each a function of its own (`heldFunction`).
    for (const held of heldFunctionNodes(tree)) {
      // An AngularJS service's or controller's member belongs to the class `angularClasses` builds.
      if (angularMember(held.node)) continue;
      const fn = this.parseJsArrowOrExpr(held.name, held.node, false);
      // A Composition `watch(…)` callback is run by the framework on a change, as an Options watcher is.
      if (held.name.startsWith("<watch@")) fn.reactiveGetter = "watch";
      // It closes over the functions it is written in: their typed parameters and locals type its receivers.
      this.closeOver(fn, held.node);
      functions.push(fn);
    }
    // The handlers a Node RPC server is given in place (`createServer(ClubService, { getClub() {…} })`): each a function of its own.
    for (const o of contractHandlerObjects(tree, sourceText)) {
      for (const m of o.members) {
        // A held object's own function members may already be functions of that name.
        if (o.holder && functions.some((f) => f.name === m.name)) continue;
        if (m.fn) {
          const fn = this.parseJsArrowOrExpr(m.name, m.fn, false);
          // It closes over the functions it is written in, as a held function does.
          this.closeOver(fn, m.fn);
          functions.push(m.line === fn.line ? fn : { ...fn, line: m.line, column: undefined, endColumn: undefined });
        } else if (m.handedName) {
          functions.push({
            name: m.name,
            params: [],
            returnType: null,
            isAsync: false,
            isExported: false,
            decorators: [],
            calls: [{ name: m.handedName, kind: "internal", target: null, line: m.line, column: m.at.startPosition.column, passed: "argument" }],
            line: m.line,
            endLine: m.at.endPosition.row + 1,
          });
        }
      }
    }
    markOnlyCalled(tree.rootNode, functions);
    return functions;
  }

  /** A function written in place closes over the typed bindings of the functions around it. */
  private closeOver(fn: FunctionInfo, node: Node): void {
    const captured = this.capturedTypes(node, new Set([...fn.params.map((p) => p.name), ...(fn.localTypes ?? []).map((l) => l.name)]));
    if (captured.length > 0) fn.localTypes = [...(fn.localTypes ?? []), ...captured];
  }

  /**
   * The typed bindings a function written in place sees from the functions around it, innermost first:
   * each enclosing function's typed parameters and the locals its body types (`warn(club: Club) { …
   * subscribe(() => club.save()) }`). A name the function binds itself, or a nearer scope binds, is left out.
   * Where very many names are bound around it, it has only those it names.
   */
  private capturedTypes(node: Node, own: Set<string>): LocalType[] {
    const around: EnclosingTypes[] = [];
    for (let p = node.parent; p && p.type !== "class_body" && p.type !== "program"; p = p.parent) {
      if (/^(?:method_definition|function_declaration|generator_function_declaration|arrow_function|function_expression|generator_function)$/.test(p.type)) around.push(this.enclosingTypes(p));
    }
    if (around[0] && (around[0].seen ??= typedNames(around)) > MANY_AROUND) return namedAround(node.text, own, around);
    const out: LocalType[] = [];
    for (const { types } of around) {
      for (const [name, local] of types) {
        if (own.has(name)) continue;
        own.add(name);
        if (local) out.push({ ...local });
      }
    }
    return out;
  }

  /** What the enclosing function `fn` types, read once per file: every function written in a bundle's wrapper asks it. */
  private enclosingTypes(fn: Node): EnclosingTypes {
    const read = ENCLOSING_TYPES.get(this.ctx) ?? new Map<number, EnclosingTypes>();
    ENCLOSING_TYPES.set(this.ctx, read);
    const hit = read.get(fn.id);
    if (hit) return hit;
    const params = this.extractJsParams(fn.childForFieldName("parameters") ?? fn.childForFieldName("parameter"));
    const body = fn.childForFieldName("body");
    const locals = body?.type === "statement_block" ? scanBody(body, paramNameSet(params), this.ctx, params).localTypes : [];
    // An AngularJS function the injector calls: its parameters are typed by the names they are injected by.
    const injected = injectedTypes(fn, params.map((x) => x.name));
    const types = new Map<string, LocalType | null>();
    for (const { name, type: written } of params) {
      const type = written ?? injected?.get(name);
      if (!types.has(name)) types.set(name, type && /^[A-Za-z_$]/.test(name) ? { name, type } : null);
    }
    for (const local of locals) if (!types.has(local.name)) types.set(local.name, local);
    const bound: EnclosingTypes = { types };
    read.set(fn.id, bound);
    return bound;
  }

  /**
   * A registry keyed by a constant, and the creators that name it — a real
   * app's thunks, and every Redux codebase built the same way:
   *
   *   export const fetchTrophies = createThunk(FETCH_TROPHIES);
   *   handleThunks({ [FETCH_TROPHIES]: createFetchHandler(section, '/trophy') });
   *   // or a table another file hands on: export default { actionHandlers: { [FETCH_TROPHIES]: … } }
   *
   * `dispatch(fetchTrophies())` runs the handler registered under the constant
   * `fetchTrophies` was made with; the two share nothing but that constant. Each
   * `[KEY]: value` entry of an object handed to a call becomes a function named
   * `[KEY]` (its value's calls; an inline handler's body), and a variable made
   * by a call whose first argument is a constant registered in the same file
   * becomes a function calling `[KEY]` — so the ordinary linker follows the
   * creator to the handler and on to the request it makes.
   */
  private extractKeyedRegistry(root: Node, functions: FunctionInfo[]): void {
    const keys = new Set<string>();
    // The constants a creator is made with (`const saveClub = createThunk(SAVE_CLUB)`): a table a property holds counts
    // only under those keys, never an object written for a value (`headers: { [SessionHeader]: token }`).
    let creatorKeys: Set<string> | null = null;
    const madeByCreator = (key: string): boolean => {
      if (!creatorKeys) {
        creatorKeys = new Set();
        for (const decl of root.descendantsOfType("variable_declarator")) {
          const value = decl?.childForFieldName("value");
          const first = value?.type === "call_expression" ? value.childForFieldName("arguments")?.namedChildren.find((a) => a?.type !== "comment") : null;
          if (first?.type === "identifier") creatorKeys.add(first.text);
        }
      }
      return creatorKeys.has(key);
    };
    for (const pair of root.descendantsOfType("pair")) {
      const key = pair.childForFieldName("key");
      const ident = key?.type === "computed_property_name" ? key.namedChildren[0] : null;
      const value = pair.childForFieldName("value");
      if (ident?.type !== "identifier" || !value) continue;
      // The object is a registration's argument (`handleThunks({ … })`), or a module's table of them that another file
      // registers (`export default { actionHandlers: { [SAVE_GARAGE_SETTINGS]: createSaveHandler(…) } }`).
      const holder = pair.parent?.parent?.type;
      if (pair.parent?.type !== "object" || (holder !== "arguments" && holder !== "pair")) continue;
      if (holder === "pair" && !madeByCreator(ident.text)) continue;
      const name = `[${ident.text}]`;
      if (value.type === "arrow_function" || value.type === "function_expression") {
        const fn = this.parseJsArrowOrExpr(name, value, false);
        fn.line = pair.startPosition.row + 1;
        fn.column = pair.startPosition.column;
        functions.push(fn);
      } else if (value.type === "call_expression" || value.type === "identifier") {
        functions.push({
          name,
          params: [],
          returnType: null,
          isAsync: false,
          isExported: false,
          decorators: [],
          calls: value.type === "identifier"
            ? [{ name: value.text, kind: "internal", target: null, line: value.startPosition.row + 1, column: value.startPosition.column, ...declaredField(value, value.text) }]
            : extractCalls(value, "typescript"),
          line: pair.startPosition.row + 1,
          endLine: pair.endPosition.row + 1,
          ...spanColumns(pair),
        });
      } else continue;
      keys.add(ident.text);
    }
    if (keys.size === 0) return;
    const named = new Set(functions.map((f) => f.name));
    for (const decl of root.descendantsOfType("variable_declarator")) {
      const name = decl.childForFieldName("name");
      const value = decl.childForFieldName("value");
      if (name?.type !== "identifier" || value?.type !== "call_expression" || named.has(name.text)) continue;
      const first = value.childForFieldName("arguments")?.namedChildren[0];
      if (first?.type !== "identifier" || !keys.has(first.text)) continue;
      const exported = decl.parent?.parent?.type === "export_statement";
      functions.push({
        name: name.text,
        params: [],
        returnType: null,
        isAsync: false,
        isExported: exported,
        decorators: [],
        calls: [{ name: `[${first.text}]`, kind: "internal", target: null, line: first.startPosition.row + 1, column: first.startPosition.column }],
        line: decl.startPosition.row + 1,
        endLine: decl.endPosition.row + 1,
        ...spanColumns(decl),
      });
    }
  }

  override extractClasses(tree: Tree, sourceText: string): ClassInfo[] {
    this.beginFile(tree, sourceText);
    const classes = super.extractClasses(tree, sourceText);
    // A class a function body declares (`function a() { class Club {} … new Club() }`) is its own class, found by
    // line span, so a construction there never reaches a top-level namesake. Not where its name's twins cannot be told
    // apart by line (`localClassesOf`): the construction is then bound locally and links nowhere.
    if (this.ctx.localClasses.size > 0) {
      for (const node of tree.rootNode.descendantsOfType(["class_declaration", "abstract_class_declaration"])) {
        const name = node?.childForFieldName("name")?.text;
        if (node && node.parent?.type === "statement_block" && !NAMESPACE_BLOCKS.has(node.parent.parent?.type ?? "") && name && this.ctx.localClasses.get(name)) classes.push(this.parseJsClass(node, false));
      }
    }
    if (this.ctx.dispatchProps.size > 0) for (const c of classes) for (const m of c.methods) addDispatchPropCalls(m, this.ctx.dispatchProps);
    // Named zod schemas, as the request types a route validates with (zod-schemas.ts).
    classes.push(...extractZodSchemas(tree.rootNode, sourceText));
    const declared = new Set(classes.map((c) => c.name));
    for (const p of this.prototypeClasses(tree)) if (!declared.has(p.cls.name)) classes.push(p.cls);
    for (const cls of this.angularClasses(tree)) if (!declared.has(cls.name)) classes.push(cls);
    stateAssignedMembers(tree, classes);
    return classes;
  }

  /**
   * An AngularJS service, factory or controller as a class named for what it is registered as
   * (`angular.module("league").service("ClubService", function ($http) { this.load = function … })`): its members are
   * the methods, so `ClubService.load(1)` and a call through an injected parameter typed `ClubService` find them, and
   * a template's `ng-click="save()"` finds the controller's `save`.
   */
  private angularClasses(tree: Tree): ClassInfo[] {
    const byOwner = new Map<string, { host: Node; methods: FunctionInfo[] }>();
    for (const held of heldFunctionNodes(tree)) {
      const m = angularMember(held.node);
      if (!m) continue;
      const fn = this.parseJsArrowOrExpr(m.member, held.node, true);
      this.closeOver(fn, held.node);
      const entry = byOwner.get(m.owner) ?? byOwner.set(m.owner, { host: m.host, methods: [] }).get(m.owner)!;
      if (!entry.methods.some((x) => x.name === fn.name)) entry.methods.push(fn);
    }
    return [...byOwner].map(([name, { host, methods }]) => ({
      name,
      extends: null,
      implements: [],
      decorators: [],
      methods,
      properties: [],
      isExported: true,
      registered: true,
      line: host.startPosition.row + 1,
      endLine: host.endPosition.row + 1,
    }));
  }

  /** The prototype classes of the file `prototypeClasses` read last, by tree. */
  private protoMemo: { tree: Tree; classes: PrototypeClass[] } | null = null;

  /**
   * ES5 classes: a constructor function the file declares (`function Club(name)
   * { … }`, `var Club = function () { … }`) with methods assigned to its
   * prototype (`Club.prototype.sign = function …`, `Club.prototype = { sign:
   * function … }`, `Club['prototype'] = { … }`, `Object.defineProperty(Club.prototype,
   * "sign", { value: … })`) or to `this` in its body (`this.rename = function …`).
   * Each is a class named for the constructor, spanning the constructor, whose
   * methods are those members: `new Club().sign()` and a `this.wash()` in a
   * prototype method are calls of that class's members. The prototype
   * assignments were read as functions `Club.sign`, and the `this.` ones not
   * at all (their calls were the constructor's).
   */
  private prototypeClasses(tree: Tree): PrototypeClass[] {
    if (this.protoMemo?.tree === tree) return this.protoMemo.classes;
    const classes: PrototypeClass[] = [];
    this.protoMemo = { tree, classes };
    if (!this.prototypes) return classes;
    const root = tree.rootNode;
    const isFn = (n: Node | null | undefined): boolean =>
      !!n && (n.type === "function_expression" || n.type === "arrow_function" || n.type === "function_declaration"
        || n.type === "method_definition");
    // Constructors: function declarations and `var X = function` in the file.
    const ctors = new Map<string, Node>();
    const fnDecls = new Map<string, Node>();
    for (const d of root.descendantsOfType(["function_declaration", "variable_declarator"])) {
      if (!d) continue;
      const name = d.childForFieldName("name");
      const fn = d.type === "function_declaration" ? d : d.childForFieldName("value");
      if (name?.type !== "identifier") continue;
      if (d.type === "function_declaration" && !fnDecls.has(name.text)) fnDecls.set(name.text, d);
      if (!/^[A-Z]/.test(name.text) || (fn?.type !== "function_declaration" && fn?.type !== "function_expression")) continue;
      if (!ctors.has(name.text)) ctors.set(name.text, fn);
    }
    if (ctors.size === 0) return classes;
    const members = new Map<string, Array<{ name: string; node: Node; fromPrototype: boolean }>>();
    const add = (owner: string, name: string, node: Node, fromPrototype: boolean) => {
      const list = members.get(owner) ?? members.set(owner, []).get(owner)!;
      if (!list.some((m) => m.name === name)) list.push({ name, node, fromPrototype });
    };
    /** `X.prototype` or `X['prototype']` / `X["prototype"]` naming a constructor of the file. */
    const prototypeOwner = (node: Node | null | undefined): string | null => {
      if (!node) return null;
      if (node.type === "member_expression") {
        const obj = node.childForFieldName("object");
        const prop = node.childForFieldName("property");
        if (prop?.text === "prototype" && obj?.type === "identifier" && ctors.has(obj.text)) return obj.text;
      } else if (node.type === "subscript_expression") {
        const obj = node.childForFieldName("object");
        const index = node.childForFieldName("index")?.text.replace(/\s+/g, "");
        if (obj?.type === "identifier" && ctors.has(obj.text) && (index === "'prototype'" || index === '"prototype"')) return obj.text;
      }
      return null;
    };
    const addObjectMembers = (owner: string, obj: Node) => {
      for (const member of obj.namedChildren) {
        if (member?.type === "pair") {
          const key = member.childForFieldName("key");
          const value = member.childForFieldName("value");
          if (key && (key.type === "property_identifier" || key.type === "identifier") && isFn(value)) add(owner, key.text, value!, true);
        } else if (member?.type === "method_definition") {
          const key = member.childForFieldName("name");
          if (key) add(owner, key.text, member, true);
        }
      }
    };
    /** A descriptor's `value` / `get` function, or a `get()` / `set()` method — never a non-function. */
    const descriptorMethod = (desc: Node | null | undefined): Node | null => {
      if (desc?.type !== "object") return null;
      let getter: Node | null = null;
      for (const member of desc.namedChildren) {
        if (member?.type === "pair") {
          const key = member.childForFieldName("key")?.text.replace(/['"]/g, "");
          const value = member.childForFieldName("value");
          if (key !== "value" && key !== "get") continue;
          if (isFn(value)) return value;
          if (value?.type === "identifier") {
            const decl = fnDecls.get(value.text);
            if (decl) return decl;
          }
        } else if (member?.type === "method_definition") {
          const key = member.childForFieldName("name")?.text;
          if (key === "get") return member;
          if (key === "set" && !getter) getter = member;
        }
      }
      return getter;
    };
    /** `Object` is a parameter of an enclosing function — not the global constructor. */
    const objectIsShadowed = (call: Node): boolean => {
      for (let p: Node | null = call.parent; p; p = p.parent) {
        if (!/^(?:function_declaration|function_expression|arrow_function|method_definition|generator_function_declaration|generator_function)$/.test(p.type)) continue;
        const params = p.childForFieldName("parameters");
        for (const param of params?.namedChildren ?? []) {
          const id = param.type === "identifier" ? param
            : param.childForFieldName("pattern") ?? param.childForFieldName("name");
          if (id?.type === "identifier" && id.text === "Object") return true;
        }
      }
      return false;
    };
    for (const assign of root.descendantsOfType("assignment_expression")) {
      if (assign?.parent?.type !== "expression_statement") continue;
      const left = assign.childForFieldName("left");
      const right = assign.childForFieldName("right");
      if (!left || !right) continue;
      if (left.type === "member_expression") {
        const path = left.text.replace(/\s+/g, "");
        const single = /^([A-Za-z_$][\w$]*)\.prototype\.([A-Za-z_$][\w$]*)$/.exec(path);
        if (single && ctors.has(single[1]!) && isFn(right)) add(single[1]!, single[2]!, right, true);
        const whole = prototypeOwner(left);
        if (whole && right.type === "object") addObjectMembers(whole, right);
        // `Ctor['prototype'].park = function …`
        const bracketOwner = prototypeOwner(left.childForFieldName("object"));
        const prop = left.childForFieldName("property");
        if (bracketOwner && prop && (prop.type === "property_identifier" || prop.type === "identifier") && isFn(right)
          && left.childForFieldName("object")?.type === "subscript_expression") {
          add(bracketOwner, prop.text, right, true);
        }
      } else if (left.type === "subscript_expression") {
        const whole = prototypeOwner(left);
        if (whole && right.type === "object") addObjectMembers(whole, right);
      }
    }
    for (const call of root.descendantsOfType("call_expression")) {
      if (!call || call.childForFieldName("function")?.text !== "Object.defineProperty" || objectIsShadowed(call)) continue;
      const args = call.childForFieldName("arguments")?.namedChildren ?? [];
      if (args.length < 3) continue;
      const owner = prototypeOwner(args[0]);
      const nameNode = args[1];
      const name = nameNode?.type === "string" || nameNode?.type === "string_fragment"
        ? nameNode.text.replace(/^['"]|['"]$/g, "")
        : null;
      const method = descriptorMethod(args[2]);
      if (owner && name && /^[A-Za-z_$][\w$]*$/.test(name) && method) add(owner, name, method, true);
    }
    // Inheritance: `Child.prototype = Object.create(Base.prototype)`, `= new Base()`, `util.inherits(Child, Base)`,
    // `Object.setPrototypeOf(Child.prototype, Base.prototype)` — the constructor's class extends the base.
    const bases = new Map<string, string>();
    const baseOf = (n: Node | null | undefined): string | null => {
      const text = n?.text.replace(/\s+/g, "") ?? "";
      return /^[A-Za-z_$][\w$.]*$/.test(text.replace(/\.prototype$/, "")) ? text.replace(/\.prototype$/, "") : null;
    };
    for (const stmt of root.descendantsOfType("expression_statement")) {
      const expr = stmt?.namedChild(0);
      if (expr?.type === "assignment_expression") {
        const owner = prototypeOwner(expr.childForFieldName("left"));
        const right = expr.childForFieldName("right");
        if (!owner || !ctors.has(owner) || !right) continue;
        const arg = right.type === "call_expression" && right.childForFieldName("function")?.text === "Object.create" ? right.childForFieldName("arguments")?.namedChildren[0]
          : right.type === "new_expression" ? right.childForFieldName("constructor") : null;
        const base = baseOf(arg);
        if (base && base !== owner && !bases.has(owner)) bases.set(owner, base);
      } else if (expr?.type === "call_expression") {
        const callee = expr.childForFieldName("function")?.text;
        const args = expr.childForFieldName("arguments")?.namedChildren ?? [];
        if ((callee === "util.inherits" || callee === "inherits" || callee === "Object.setPrototypeOf") && args.length >= 2) {
          const owner = args[0]!.text.replace(/\.prototype$/, "").replace(/\[['\"]prototype['"]\]$/, "");
          const base = baseOf(args[1]);
          if (ctors.has(owner) && base && base !== owner && !bases.has(owner)) bases.set(owner, base);
        }
      }
    }
    for (const owner of bases.keys()) if (!members.has(owner)) members.set(owner, []);
    for (const [owner, ctor] of ctors) {
      const body = ctor.childForFieldName("body");
      for (const stmt of body?.namedChildren ?? []) {
        const assign = stmt?.type === "expression_statement" ? stmt.namedChild(0) : null;
        const left = assign?.type === "assignment_expression" ? assign.childForFieldName("left") : null;
        const right = assign?.childForFieldName("right") ?? null;
        const m = left?.type === "member_expression" ? /^this\.([A-Za-z_$][\w$]*)$/.exec(left.text.replace(/\s+/g, "")) : null;
        if (m && isFn(right)) add(owner, m[1]!, right!, false);
      }
    }
    for (const [owner, list] of members) {
      const ctor = ctors.get(owner)!;
      const exported = ctor.parent?.type === "export_statement" || ctor.parent?.parent?.parent?.type === "export_statement";
      list.sort((a, b) => a.node.startIndex - b.node.startIndex);
      const methods = list.map((m) => this.parseJsArrowOrExpr(m.name, m.node, true));
      classes.push({
        cls: {
          name: owner,
          extends: bases.get(owner) ?? null,
          implements: [],
          decorators: [],
          methods,
          properties: [],
          isExported: exported,
          line: ctor.startPosition.row + 1,
          endLine: ctor.endPosition.row + 1,
        },
        prototypeLines: new Set(list.filter((m) => m.fromPrototype).map((m) => m.node.startPosition.row + 1)),
        ownSpans: list.filter((m) => !m.fromPrototype).map((m) => [m.node.startPosition.row + 1, m.node.endPosition.row + 1] as const),
      });
    }
    return classes;
  }

  private beginFile(tree: Tree, sourceText: string): void {
    // Both entry points run for the same file in turn — compute once.
    if (this.ctxTree === tree) return;
    this.ctxTree = tree;
    readAngularFacts(tree, sourceText);
    this.pinia = sourceText.includes("defineStore");
    this.convex = (sourceText.includes("onvex") || sourceText.includes("_generated")) && namesConvex(sourceText);
    this.alpine = sourceText.includes("Alpine.data(");
    this.prototypes = sourceText.includes(".prototype") || sourceText.includes("['prototype']")
      || sourceText.includes('["prototype"]') || sourceText.includes("defineProperty") || sourceText.includes("inherits(");
    this.ctx = {
      jsdoc: JSDOC_TAG_RE.test(sourceText),
      tokenTypes: collectInjectionTokenTypes(tree.rootNode, sourceText),
      dispatchProps: sourceText.includes("connect(") ? dispatchPropsOf(tree.rootNode) : new Map(),
      dispatchMappers: sourceText.includes("connect(") ? dispatchMappersOf(tree.rootNode) : new Set(),
      moduleStrings: sourceText.includes("class ") ? moduleStringConstants(tree.rootNode) : new Map(),
      moduleCollections: /\[\s*\{/.test(sourceText) ? moduleLiteralCollections(tree.rootNode, sourceText) : new Map(),
      moduleTyped: /\bnew\s|\[\s*\{|:\s*[A-Z]/.test(sourceText) ? moduleTypedNames(tree.rootNode) : new Set(),
      localClasses: sourceText.includes("class ") ? localClassesOf(tree.rootNode) : new Map(),
      objectTypes: /\(\s*\{/.test(sourceText) ? objectTypesOf(tree.rootNode) : undefined,
    };
  }

  /** The JSDoc block documenting `node`, when the file has any JSDoc type tags. */
  private jsdocOf(node: Node | null): string | null {
    return this.ctx.jsdoc && node ? precedingJsDoc(node) : null;
  }

  protected collectFunctions(node: Node, functions: FunctionInfo[]): void {
    this.extractJsFunctions(node, functions, false);
  }

  protected collectClasses(node: Node, classes: ClassInfo[]): void {
    this.extractJsClasses(node, classes);
  }

  private extractJsFunctions(
    node: Node,
    functions: FunctionInfo[],
    isExported: boolean,
  ): void {
    const open: FunctionPlace[] = [];
    // A childless node (a token, an identifier, a literal) declares nothing.
    const put: PutPlaces = (nodes, isExported, moduleLevel) => {
      for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i]!.childCount > 0) open.push({ node: nodes[i]!, isExported, moduleLevel });
    };
    put(node.children, isExported, isModuleLevel(node));
    for (let place = open.pop(); place; place = open.pop()) this.readJsFunctions(place, functions, put);
  }

  /** The functions one node declares. What stands below it goes to `put`, to be read before the nodes behind this one. */
  private readJsFunctions({ node: child, isExported, moduleLevel }: FunctionPlace, functions: FunctionInfo[], put: PutPlaces): void {
    if (child.type === "variable_declarator" && VARIABLE_DECLARATIONS.has(child.parent?.type ?? "")) {
      this.readDeclaredFunctions({ node: child, isExported, moduleLevel }, functions, put);
      return;
    }

    if (child.type === "export_statement") {
      // `export default { Articles, setToken: (t) => … }`: the importer calls
      // `agent.setToken(…)`, so each inline member is named by its key alone.
      const value = child.childForFieldName("value");
      const options = moduleLevel && value ? vueComponentOptions(value) : null;
      if (options) this.extractVueOptionsMembers(options, functions);
      else if (moduleLevel && value?.type === "object") this.extractObjectMembers(null, value, functions, true, 0);
      // An Alpine-style component: `export default (id) => ({ open() {…}, close() {…} })` — the
      // template calls each member by its key.
      else if (moduleLevel && value) {
        const built = returnedObject(value);
        if (built) this.extractObjectMembers(null, built, functions, true, 0);
        // `export default memo(function FancyBadge() {…})`, `export default observer(function Garage() {…})`:
        // the module's default is the named function the wrapper is handed.
        const wrapped = value.type === "call_expression" ? wrappedFunction(value) : null;
        const name = wrapped?.type === "function_expression" ? wrapped.childForFieldName("name")?.text : undefined;
        if (wrapped && name) functions.push(this.parseJsArrowOrExpr(name, wrapped, true));
        // No name to give: `export default withAuth(async (req, res) => …)`, `export default async (req, res) => …` —
        // the module's default function, as an importer (and a `pages/api` route) calls it.
        else if (!wrapped) {
          const anonymous = FUNCTION_EXPRESSIONS.has(value.type) && !value.childForFieldName("name") ? value
            : value.type === "call_expression" ? handlerOf(value, true) : null;
          if (anonymous && !functions.some((f) => f.name === "default")) functions.push(this.parseJsArrowOrExpr("default", anonymous, true));
        }
        if (value.type === "call_expression" || value.type === "new_expression") {
          this.extractStoreCallActions(value, functions);
          this.extractCallArgumentMembers(value, "default", functions);
        }
      }
      // `export default function clubForm() { return { save() {…} } }` — a default export, as a module hands its component to the page script —: a component factory (Alpine's `Alpine.data("clubForm", clubForm)`
      // is written in another module) — its methods are the template's handlers, named `clubForm.save`.
      const decl = moduleLevel && child.children.some((c) => c.type === "default") ? child.childForFieldName("declaration") : null;
      const factoryName = decl?.type === "function_declaration" ? decl.childForFieldName("name")?.text : undefined;
      const factory = factoryName && !/^use[A-Z]/.test(factoryName) ? componentFactoryObject(decl!) : null;
      if (factory) this.extractObjectMembers(factoryName!, factory, functions, true, 0);
      put(child.children, true, isModuleLevel(child));
      return;
    }

    // `namespace Pitch { export function mow() {…} }`: its members are `Pitch.mow`, as a caller writes them.
    const namespace = child.type === "expression_statement" && child.namedChild(0)?.type === "internal_module" ? child.namedChild(0)! : child.type === "internal_module" ? child : null;
    if (namespace) {
      this.extractNamespaceFunctions(namespace, "", functions);
      return;
    }

    // `Alpine.data("comboBox", (id) => ({ open() {…} }))`: the same component, registered by name.
    if (moduleLevel && child.type === "expression_statement") {
      const call = child.namedChild(0);
      const fn = call?.type === "call_expression" ? call.childForFieldName("function") : null;
      if (fn?.type === "member_expression" && fn.text === "Alpine.data") {
        const factory = call!.childForFieldName("arguments")?.namedChildren[1];
        const built = factory ? returnedObject(factory) : null;
        if (built) this.extractObjectMembers(null, built, functions, false, 0);
      }
    }

    // CommonJS `module.exports = { … }` — the same namespace object.
    const cjs = moduleLevel && child.type === "expression_statement" ? commonJsExport(child.namedChild(0)) : null;
    if (cjs && cjs.name === null) {
      const options = vueComponentOptions(cjs.value);
      if (options) this.extractVueOptionsMembers(options, functions);
      else if (cjs.value.type === "object") this.extractObjectMembers(null, cjs.value, functions, true, 0);
    }

    // A script that wraps itself in an IIFE (`(function () { … })();`) declares at the top of that body;
    // a function assigned to a namespace or a prototype there (`YAHOO.app.DatePicker = function (…)`,
    // `DatePicker.prototype._onShow = function (…)`) is a function of its own.
    const scriptLevel = moduleLevel || IIFE_BODIES.has(child.parent?.id ?? 0);
    if (scriptLevel && child.type === "expression_statement") {
      const expr = child.namedChild(0);
      const iife = expr?.type === "call_expression" ? expr.childForFieldName("function") : null;
      const fn = iife?.type === "parenthesized_expression" ? iife.namedChild(0) : iife;
      if (moduleLevel && (fn?.type === "function_expression" || fn?.type === "arrow_function")) {
        const body = fn.childForFieldName("body");
        if (body?.type === "statement_block") {
          IIFE_BODIES.add(body.id);
          this.extractJsFunctions(body, functions, false);
          IIFE_BODIES.delete(body.id);
          // The body is read; only the call's arguments and the parameters' defaults are left to the descent.
          const args = expr!.childForFieldName("arguments");
          const params = fn.childForFieldName("parameters");
          if (args) this.extractJsFunctions(args, functions, false);
          if (params) this.extractJsFunctions(params, functions, false);
          return;
        }
      }
      if (expr?.type === "assignment_expression") {
        const left = expr.childForFieldName("left");
        const right = expr.childForFieldName("right");
        const path = left?.type === "member_expression" ? left.text.replace(/\s+/g, "") : "";
        const isFunction = !!right && (right.type === "function_expression" || right.type === "arrow_function");
        // CommonJS exports: `exports.listClubs = async (req, res) => {…}` and
        // `module.exports.createClub = function () {…}` are the module's `listClubs` /
        // `createClub`, which a requirer calls as `ctl.listClubs(…)`; `module.exports =
        // function kickoff() {…}` is the module itself, named by its own name, and
        // `module.exports = async (req, res) => {…}`, without one, its `default`.
        const exported = cjs ? exportedFunction(cjs.value) : null;
        const member = exported && (cjs!.name ?? (exported.id === cjs!.value.id ? exported.childForFieldName("name")?.text : undefined) ?? "default");
        if (exported && member && !(member === "default" && functions.some((f) => f.name === "default"))) {
          functions.push(this.parseJsArrowOrExpr(member, exported, true));
          // Behind a wrapper the call's other arguments are left to the descent.
          if (exported.id === cjs!.value.id && this.extractFunctionValueBody(exported, functions)) return;
        } else if (path && right && isFunction &&
          !/^(?:module\.)?exports\b|^this\./.test(path) && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(path)) {
          const parts = path.split(".");
          const proto = parts.lastIndexOf("prototype");
          const name = proto > 0 ? `${parts[proto - 1]}.${parts.slice(proto + 1).join(".")}` : parts[parts.length - 1]!;
          if (name && !name.endsWith(".")) {
            functions.push(this.parseJsArrowOrExpr(name, right, false));
            if (this.extractFunctionValueBody(right, functions)) return;
          }
        }
      }
    }

    if (
      child.type === "function_declaration" ||
      child.type === "generator_function_declaration"
    ) {
      functions.push(this.parseJsFunction(child, isExported));
      // `export function menuController(store) { return { subscribe: store.subscribe, toggle: (…) => … } }` with
      // `export const menuLeft = menuController(leftStore)`: the module exports the factory's result, so each function
      // member is a function of its own (`menuController.toggle`), as for an arrow factory (once: a default-exported
      // component factory was split above).
      const declared = moduleLevel ? child.childForFieldName("name")?.text : undefined;
      const singleton = declared && exportedFactoryNames(child).has(declared) && !functions.some((f) => f.name.startsWith(`${declared}.`))
        ? functionObjectReturned(child, 1, true) : null;
      if (singleton) this.extractObjectMembers(declared!, singleton, functions, false, 0);
      // Descend into the body: NAMED functions nested inside a function are
      // real symbols — a React component's `const onSubmitHandler = async
      // (e) => {…}` is where the click handling (and its api-calls) actually
      // lives. Skipping them dropped the handler AND its body's calls from
      // the graph, so every React click-trace dead-ended at the component.
      const body = child.childForFieldName("body");
      if (body) put(body.children, false, false);
    } else if (
      child.type === "lexical_declaration" ||
      child.type === "variable_declaration"
    ) {
      put(child.children.filter((c) => c.type === "variable_declarator"), isExported, moduleLevel);
    } else if (
      child.type === "class_declaration" ||
      child.type === "abstract_class_declaration" ||
      child.type === "class_body"
    ) {
      // Class members are the class extractor's territory.
      return;
    } else {
      // Generic descent: statements, blocks, JSX, call arguments — anonymous
      // functions are never extracted, but named bindings inside them are.
      put(child.children, false, false);
    }
  }

  /** The functions one declarator of a `const`, `let` or `var` declares, as `readJsFunctions`. */
  private readDeclaredFunctions({ node: decl, isExported, moduleLevel }: FunctionPlace, functions: FunctionInfo[], put: PutPlaces): void {
    const name = decl.childForFieldName("name")?.text;
    const value = decl.childForFieldName("value");
    if (moduleLevel && (value?.type === "call_expression" || value?.type === "new_expression")) {
      const before = functions.length;
      this.extractStoreCallActions(value, functions);
      // `export const useClubsStore = createStore({ actions: () => ({ get() {…} }) })`: the binding is what a
      // screen calls for the store, whose members are those actions (`store.get()`).
      const actions = functions.slice(before).map((f) => f.name);
      if (actions.length > 0 && name && /^[A-Za-z_$][\w$]*$/.test(name) && decl.parent) {
        functions.push({
          name,
          params: [],
          returnType: null,
          isAsync: false,
          isExported,
          decorators: [],
          calls: [],
          line: decl.startPosition.row + 1,
          endLine: decl.endPosition.row + 1,
          ...spanColumns(decl),
          returnedMembers: actions.map((a) => ({ key: a.slice("actions.".length), local: a, kind: "function" as const })),
        });
      }
      this.extractCallArgumentMembers(value, name && /^[A-Za-z_$][\w$]*$/.test(name) ? name : null, functions);
    }
    // `const actions = { async refresh() {…}, rename: async () => {…} }` inside a factory: the object is
    // what the factory hands back, its members functions of their own (`actions.refresh`).
    if (!moduleLevel && name && /^[A-Za-z_$][\w$]*$/.test(name) && value?.type === "object" && handedBack(decl, name)) this.extractObjectMembers(name, value, functions, false, 1, true);
    const wrapped = value ? wrappedFunction(value) ?? (moduleLevel ? handlerOf(value, isExported) : nestedHandlerOf(value, name)) : null;
    const store = moduleLevel && this.pinia && name ? piniaStoreOf(decl) : null;
    if (store) {
      functions.push(this.piniaStoreFunction(store, decl, isExported));
    } else if (
      name &&
      value &&
      (value.type === "arrow_function" ||
        value.type === "function_expression" ||
        value.type === "generator_function")
    ) {
      const held = this.parseJsArrowOrExpr(name, value, isExported);
      const scope = blockScopeOf(decl.parent!);
      if (scope) held.blockScope = scope;
      functions.push(held);
      // An Alpine component factory, `let show = function () { return { init() {…}, save() {…} } }`
      // registered through `Alpine.data(name, …)`: the template's `@click="save"` calls its members.
      const built = moduleLevel && this.alpine ? factoryObject(value) : null;
      if (built) this.extractObjectMembers(name, built, functions, false, 0);
      // An exported factory returning an object of functions — a generated API client's
      // `XApiAxiosParamCreator = function (configuration) { return { createX: async (…) => {…} } }`:
      // each member is a function of its own (`XApiAxiosParamCreator.createX`), so a request
      // it builds belongs to that operation, not to the factory.
      // A factory the file exports the RESULT of (`export default new Proxy(ClubApi(), …)`) is the same client: its
      // function members too, even beside values (`{ base, listStands() {…} }`).
      const members = !built && moduleLevel ? (exportedFactoryNames(value).has(name) ? functionObjectReturned(value, 1, true) : isExported ? functionObjectReturned(value) : null) : null;
      if (members) this.extractObjectMembers(name, members, functions, false, 0);
      // react-redux's function-form `mapDispatchToProps = dispatch => ({ onSave: … })`: each
      // member is the prop a component calls (`this.props.onSave(club)`), a function of its own.
      const mapped = !built && !members && moduleLevel && this.ctx.dispatchMappers.has(name) ? factoryObject(value) : null;
      if (mapped) this.extractObjectMembers(name, mapped, functions, false, 0);
    } else if (name && wrapped) {
      // `const save = useCallback(async () => {…}, [deps])`,
      // `const Row = memo((props) => …)` — the wrapper returns the
      // function it is given, so the binding names that function.
      functions.push(this.parseJsArrowOrExpr(name, wrapped, isExported));
    } else if (name && value && /^[A-Za-z_$][\w$]*$/.test(name) && wrappedCalleeName(value)) {
      // `const onSearch = useDebounceFn(applySearch, 300)`: the binding runs the function it names.
      functions.push({
        name,
        params: [],
        returnType: null,
        isAsync: false,
        isExported,
        decorators: [],
        calls: [{ name: wrappedCalleeName(value)!, kind: "internal", target: null, line: value.startPosition.row + 1, ...declaredField(value, wrappedCalleeName(value)!) }],
        line: decl.startPosition.row + 1,
        endLine: decl.endPosition.row + 1,
        ...spanColumns(decl),
      });
    } else if (name && unwrapValue(value)?.type === "object" && moduleLevel && decl.childForFieldName("name")?.type === "identifier") {
      // `const Profile = { get: (u) => requests.get(…) }` — an API client
      // or service written as a namespace object. Its members are what
      // callers invoke (`agent.Profile.get`), and the api-calls inside
      // them need an enclosing symbol to belong to. `{ … } as const`
      // (a typed path table) is the same object.
      this.extractObjectMembers(name, unwrapValue(value)!, functions, isExported, 0);
    } else if (name === "actions" && value?.type === "call_expression" && moduleLevel && decl.childForFieldName("name")?.type === "identifier") {
      // `const actions = defineActions({ async load({ commit }) {…} })` — a module's `actions`
      // object handed through a helper: the object passed to the call holds the actions,
      // named as `const actions = {…}` names them.
      for (const arg of value.childForFieldName("arguments")?.namedChildren ?? []) {
        if (arg.type === "object") this.extractObjectMembers(name, arg, functions, isExported, 0);
      }
    }
    // Named bindings can hide anywhere below (an arrow's body, a
    // useEffect callback, a call argument) — keep walking the value.
    if (value) put(value.children, false, false);
  }

  /**
   * The named functions inside a function value a statement stores (`Club.prototype.run = function () { … }`,
   * `exports.run = () => { … }`), read once: the caller then skips the generic descent, which would list them again.
   * False for a concise arrow body, which the generic descent still reads.
   */
  private extractFunctionValueBody(fn: Node, functions: FunctionInfo[]): boolean {
    const body = fn.childForFieldName("body");
    if (body?.type !== "statement_block") return false;
    this.extractJsFunctions(body, functions, false);
    const params = fn.childForFieldName("parameters");
    if (params) this.extractJsFunctions(params, functions, false);
    return true;
  }

  private parseJsFunction(node: Node, isExported: boolean): FunctionInfo {
    const name = node.childForFieldName("name")?.text ?? "anonymous";
    const doc = this.jsdocOf(node);
    const params = this.extractJsParams(node.childForFieldName("parameters"), doc);
    const returnType = node.childForFieldName("return_type")?.text?.replace(/^:\s*/, "") ?? (doc ? jsDocReturnType(doc) : null);
    const isAsync = node.text.startsWith("async ");
    const decorators = this.extractDecorators(node);

    const body = node.childForFieldName("body");
    const paramNames = paramNameSet(params);
    const stripped: UrlTemplateFound = {};
    const templates = extractUrlTemplates(body, paramNames, stripped);
    const requestAccess = requestAccessOf(params, body);
    const responses = responsesOf(params, body);
    const { calls, localTypes, returnedSpreads, returnedMembers, returnedListed, returnedFrom, valueFlow } = finishBody(extractCalls(body, "typescript"), body, paramNames, this.ctx, params);
    const derivedLocals = composableLocals(node, returnedMembers);
    const getter = composableGetterOf(body);
    const effects = withJsDocThrows(memberEffectsOf(body, params, typedLocalNames(localTypes)), doc, node.startPosition.row + 1);
    const accessor = accessorOf(node);
    const typeParameterNames = functionTypeNames(node);
    return {
      name,
      params,
      returnType,
      isAsync,
      isExported,
      decorators,
      calls,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...spanColumns(node),
      ...(iifeLocal(node, name) ? { iifeLocal: true as const } : {}),
      ...localToOf(anonymousHolder(node, name)),
      ...(typeParameterNames ? { typeParameterNames } : {}),
      ...(accessor ? { accessor } : {}),
      ...(localTypes ? { localTypes } : {}),
      ...(valueFlow ? { valueFlow } : {}),
      ...(effects ?? {}),
      ...(returnedSpreads ? { returnedSpreads } : {}),
      ...(returnedMembers ? { returnedMembers } : {}),
      ...(returnedListed ? { returnedListed } : {}),
      ...(derivedLocals ? { derivedLocals } : {}),
      ...(getter ? { reactiveGetter: getter } : {}),
      ...(returnedFrom && !returnType ? { returnedFrom } : {}),
      ...urlTemplateRecord(templates, stripped),
      ...(requestAccess ? { requestAccess } : {}),
      ...(responses ? { responses } : {}),
    };
  }

  private parseJsArrowOrExpr(
    name: string,
    node: Node,
    isExported: boolean,
    /** Subtrees that are functions of their own and are not read as part of this one (a test runner's nested `it`). */
    skip?: (node: Node) => boolean,
  ): FunctionInfo {
    // Handle type assertions wrapping the arrow function: `const f = ((): T => {}) as const`
    let funcNode = node;
    if (
      funcNode.type === "as_expression" ||
      funcNode.type === "satisfies_expression" ||
      funcNode.type === "type_assertion"
    ) {
      const inner = funcNode.child(0);
      if (inner && (inner.type === "arrow_function" || inner.type === "function_expression")) {
        funcNode = inner;
      }
    }

    // Extract decorators from the parent declaration if present
    const declarator = funcNode.parent;
    const declaration = declarator?.parent;
    const decorators =
      declaration ? this.extractDecorators(declaration) : [];
    // JSDoc sits before the statement declaring the binding (`/** … */ const
    // f = (a) => …`) or before an object member (`/** … */ get: (id) => …`).
    const docAnchor = declarator?.type === "variable_declarator" ? declaration ?? null : declarator?.type === "pair" ? declarator : null;

    // `(u) => …` puts its list in `parameters`; a bare `u => …` puts the one
    // identifier in `parameter`, which used to leave the arrow with no params.
    const doc = this.jsdocOf(docAnchor);
    const params = this.extractJsParams(
      funcNode.childForFieldName("parameters") ?? funcNode.childForFieldName("parameter"),
      doc,
    );
    const returnType = funcNode.childForFieldName("return_type")?.text?.replace(/^:\s*/, "") ?? (doc ? jsDocReturnType(doc) : null);
    const isAsync = funcNode.text.startsWith("async ");

    const body = funcNode.childForFieldName("body") ?? funcNode;
    const paramNames = paramNameSet(params);
    const stripped: UrlTemplateFound = {};
    const templates = extractUrlTemplates(body, paramNames, stripped);
    const requestAccess = requestAccessOf(params, body);
    const responses = responsesOf(params, body);
    const { calls, localTypes, returnedSpreads, returnedMembers, returnedListed, returnedFrom, valueFlow } = finishBody(extractCalls(body, "typescript", skip), body, paramNames, this.ctx, params, skip);
    const derivedLocals = composableLocals(funcNode, returnedMembers);
    const getter = skip ? undefined : composableGetterOf(body);
    const effects = withJsDocThrows(memberEffectsOf(body, params, typedLocalNames(localTypes), { skip }), doc, funcNode.startPosition.row + 1);
    const typeParameterNames = functionTypeNames(funcNode);
    return {
      name,
      params,
      returnType,
      isAsync,
      isExported,
      decorators,
      calls,
      line: funcNode.startPosition.row + 1,
      endLine: funcNode.endPosition.row + 1,
      ...spanColumns(funcNode),
      ...(declarator?.type === "variable_declarator" && declarator.childForFieldName("name")?.text === name && iifeLocal(declarator, name) ? { iifeLocal: true as const } : {}),
      ...(declarator?.type === "variable_declarator" && declarator.childForFieldName("name")?.text === name ? localToOf(anonymousHolder(declarator, name)) : {}),
      ...(typeParameterNames ? { typeParameterNames } : {}),
      ...(localTypes ? { localTypes } : {}),
      ...(valueFlow ? { valueFlow } : {}),
      ...(effects ?? {}),
      ...(returnedSpreads ? { returnedSpreads } : {}),
      ...(returnedMembers ? { returnedMembers } : {}),
      ...(returnedListed ? { returnedListed } : {}),
      ...(derivedLocals ? { derivedLocals } : {}),
      ...(getter ? { reactiveGetter: getter } : {}),
      ...(returnedFrom && !returnType ? { returnedFrom } : {}),
      ...urlTemplateRecord(templates, stripped),
      ...(requestAccess ? { requestAccess } : {}),
      ...(responses ? { responses } : {}),
    };
  }

  /**
   * The function members of a namespace object literal, named
   * `prefix.key` (`Profile.get`) — the same shape the symbol index uses for a
   * class method, so a call `agent.Profile.get` reaches it through the linker's
   * suffix match. A nested object extends the prefix (`api.users.get`). With no
   * prefix (a default-exported object) the key alone is the name. Shorthand
   * entries and spreads reference something defined elsewhere and add nothing.
   */
  /**
   * A Vue Options API component (`export default { methods: { save() {} } }`,
   * `defineComponent({ … })`): its `methods`, `computed` and `watch` members
   * are flattened onto `this` — called as `this.save()`, bound as
   * `@click="save"` — so each is a function named by its key alone, and the
   * lifecycle hooks (`created`, `mounted`, …) plus `data` and `setup` are
   * functions of their own name. A `setup()` body is descended for the named
   * inner functions it returns to the template. Before this an Options API
   * component declared NO functions at all, so none of its handlers resolved
   * and no click trace left the component (a real Vue app: 0 of 754 handlers).
   */
  private extractVueOptionsMembers(options: Node, functions: FunctionInfo[]): void {
    const start = functions.length;
    this.collectVueOptionsMembers(options, functions);
    typeDataMembers(functions.slice(start));
  }

  private collectVueOptionsMembers(options: Node, functions: FunctionInfo[]): void {
    for (const member of options.namedChildren) {
      if (member.type === "pair") {
        const key = objectKeyName(member.childForFieldName("key"));
        const value = member.childForFieldName("value");
        if (!key || !value) continue;
        if (key === "watch" && value.type === "object") {
          const from = functions.length;
          this.extractVueWatchers(options, functions);
          for (const fn of functions.slice(from)) fn.reactiveGetter = "watch";
        } else if (VUE_FUNCTION_GROUPS.has(key) && value.type === "object") {
          const from = functions.length;
          this.extractObjectMembers(null, value, functions, false, MAX_NAMESPACE_DEPTH);
          // A computed's body derives a value and a watcher reacts to one: neither is a person's action. A writable
          // computed's `set` is called by an assignment, so only a plain member and a `get` are marked.
          if (key === "computed") for (const fn of functions.slice(from)) if (!fn.name.includes(".") || fn.name.endsWith(".get")) fn.reactiveGetter = "computed";
        } else if (VUE_HOOKS.has(key) && (value.type === "arrow_function" || value.type === "function_expression")) {
          functions.push(this.parseJsArrowOrExpr(key, value, false));
        }
      } else if (member.type === "method_definition") {
        const key = objectKeyName(member.childForFieldName("name"));
        if (!key || !VUE_HOOKS.has(key)) continue;
        const fn = this.parseJsFunction(member, false);
        fn.name = key;
        functions.push(fn);
        // The functions `setup()` declares are found once, by the descent through the whole export that follows this call.
      }
    }
  }

  /**
   * The callbacks of a component's `watch: { … }` group: `page() {}` is a function named `page`; a dotted key
   * (`'filters.league'(n) {}`), a `{ handler() {}, immediate: true }` object and the elements of an array are
   * `<watch@line>` (`reactive-cells.ts` names them, since the same names tie a write to them).
   */
  private extractVueWatchers(options: Node, functions: FunctionInfo[]): void {
    for (const w of optionsWatchers(options)) {
      for (const cb of w.callbacks) {
        if (!cb.node) continue;
        if (cb.node.type === "method_definition") {
          const fn = this.parseJsFunction(cb.node, false);
          fn.name = cb.name;
          functions.push(fn);
        } else {
          functions.push(this.parseJsArrowOrExpr(cb.name, cb.node, false));
        }
      }
    }
  }

  /**
   * The binding of a Pinia store (`useClubStore`), declared to return the
   * store's class. A setup store's binding runs its setup function — its body
   * is this function's; an option store's runs nothing of the caller's.
   */
  private piniaStoreFunction(store: PiniaStore, decl: Node, isExported: boolean): FunctionInfo {
    if (store.setup) {
      const fn = this.parseJsArrowOrExpr(store.binding, store.setup, isExported);
      fn.returnType = store.className;
      return fn;
    }
    return {
      name: store.binding,
      params: [],
      returnType: store.className,
      isAsync: false,
      isExported,
      decorators: [],
      calls: [],
      line: decl.startPosition.row + 1,
      endLine: decl.endPosition.row + 1,
      ...spanColumns(decl),
    };
  }

  /**
   * The instance a Pinia store binding returns, as a class: an option store's
   * `actions` and `getters` are its methods (called as `store.load()`,
   * `this._drop(id)` inside), and the string-shaped values its `state` starts
   * with are its `fieldValues` — what fills `${this.url}` in an action's
   * request. A setup store's members are the functions its setup returns
   * (`return { load }`): each a method that calls the inner function it names.
   * Never exported: no module exports the instance's type by that name.
   */
  private piniaStoreClass(store: PiniaStore, decl: Node): ClassInfo {
    const methods: FunctionInfo[] = [];
    const fieldValues = new Map<string, string | null>();
    if (store.options) {
      for (const member of store.options.namedChildren) {
        const key = objectKeyName(member.type === "pair" ? member.childForFieldName("key") : member.type === "method_definition" ? member.childForFieldName("name") : null);
        if (key === "actions" || key === "getters") {
          const value = member.childForFieldName("value");
          if (value?.type === "object") this.extractObjectMembers(null, value, methods, false, MAX_NAMESPACE_DEPTH);
        } else if (key === "state") {
          for (const entry of piniaStateObject(member)?.namedChildren ?? []) {
            const field = entry.type === "pair" ? objectKeyName(entry.childForFieldName("key")) : null;
            const value = field ? renderUrlExpr(entry.childForFieldName("value")) : null;
            if (field && value !== null && value.length <= 300) fieldValues.set(field, value);
          }
        }
      }
    } else if (store.setup) {
      const body = store.setup.childForFieldName("body");
      const declared = new Set<string>();
      let returned: Node | null = null;
      for (const stmt of body?.type === "statement_block" ? body.namedChildren : []) {
        if (stmt.type === "function_declaration") {
          const n = stmt.childForFieldName("name")?.text;
          if (n) declared.add(n);
        } else if (stmt.type === "lexical_declaration" || stmt.type === "variable_declaration") {
          for (const d of stmt.namedChildren) {
            const v = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
            const n = d.childForFieldName("name");
            if (n?.type === "identifier" && v && (FUNCTION_EXPRESSIONS.has(v.type) || wrappedFunction(v))) declared.add(n.text);
          }
        } else if (stmt.type === "return_statement") {
          returned = stmt.namedChild(0);
          while (returned?.type === "parenthesized_expression") returned = returned.namedChild(0);
        }
      }
      for (const entry of returned?.type === "object" ? returned.namedChildren : []) {
        // `return { load }` / `return { fetchAll: load }`
        const key = entry.type === "shorthand_property_identifier" ? entry.text : entry.type === "pair" ? objectKeyName(entry.childForFieldName("key")) : null;
        const ref = entry.type === "pair" ? entry.childForFieldName("value") : entry;
        if (!key || !ref || (ref.type !== "identifier" && ref.type !== "shorthand_property_identifier") || !declared.has(ref.text)) continue;
        const line = entry.startPosition.row + 1;
        methods.push({
          name: key,
          params: [],
          returnType: null,
          isAsync: false,
          isExported: false,
          decorators: [],
          calls: [{ name: ref.text, kind: "internal", target: null, line, column: ref.startPosition.column, ...declaredField(ref, ref.text) }],
          line,
          endLine: line,
        });
      }
    }
    return {
      name: store.className,
      extends: null,
      implements: [],
      decorators: [],
      methods,
      properties: [],
      isExported: false,
      line: decl.startPosition.row + 1,
      endLine: decl.endPosition.row + 1,
      ...knownFieldValues(fieldValues),
    };
  }

  /**
   * A store built by a call (`createStore({ actions: types => ({ async sync() {…} }) })`,
   * `new Vuex.Store({ actions: { reset() {…} } })`): each action written as a method is a
   * function `actions.<key>` (a mutation `mutations.<key>`), the name a module's own object gives it. A method's
   * body is a scope of its own, so its calls belonged to no function at all; an action
   * written as `k: function () {…}` or an arrow is read the same way.
   */
  private extractStoreCallActions(call: Node, functions: FunctionInfo[]): void {
    // A Pinia store's actions are the methods of the class its binding returns (`piniaStoreFunction`).
    if (/(?:^|\.)defineStore$/.test((call.childForFieldName("function") ?? call.childForFieldName("constructor"))?.text ?? "")) return;
    for (const arg of call.childForFieldName("arguments")?.namedChildren ?? []) {
      if (arg.type !== "object") continue;
      for (const pair of arg.namedChildren) {
        const section = pair.type === "pair" ? objectKeyName(pair.childForFieldName("key")) : null;
        if (section !== "actions" && section !== "mutations") continue;
        const value = pair.childForFieldName("value");
        const actions = value?.type === "object" ? value : value ? returnedObject(value) : null;
        for (const member of actions?.namedChildren ?? []) {
          const key = member.type === "method_definition" ? actionKeyName(member.childForFieldName("name")) : member.type === "pair" ? actionKeyName(member.childForFieldName("key")) : null;
          if (!key) continue;
          // `k: async function k() {…}` / `k: async ({ commit }) => {…}`: a function written as the entry's value.
          const written = member.type === "pair" ? member.childForFieldName("value") : null;
          if (member.type === "pair" && !(written && (written.type === "function_expression" || written.type === "arrow_function"))) continue;
          const fn = written ? this.parseJsArrowOrExpr(`${section}.${key}`, written, false) : this.parseJsFunction(member, false);
          fn.name = `${section}.${key}`;
          functions.push(fn);
        }
      }
    }
  }

  /**
   * The methods of an object literal a module-level call is handed — `createModel()({ effects: (dispatch) => ({ async save() {…} }) })`,
   * `create((set) => ({ async load() {…} }))`, `register({ handlers: { async kick() {…} } })` — each a function named by its
   * binding and its key path within the argument (`clubs.effects.save`, `useClubs.load`; `default.<key path>` for a default
   * export), so two models' `effects.save` in one file are two symbols. The argument is the literal itself or what an arrow
   * argument returns; an arrow or function-valued property is read too (its calls were `<setup>`'s). A hook call (`useX(…)`) is left to the library-callback pass. The `actions`/`mutations`
   * sections are `extractStoreCallActions`'s, a Vue component or Pinia store is read by its own rule, and a literal with no
   * function value yields nothing.
   */
  private extractCallArgumentMembers(call: Node, binding: string | null, functions: FunctionInfo[]): void {
    if (!binding) return; // no name to prefix: a bare key would read as a top-level function
    // Cheap gate first: only an object argument, or an arrow returning one, holds members.
    const literals: Node[] = [];
    for (const arg of call.childForFieldName("arguments")?.namedChildren ?? []) {
      const obj = arg.type === "object" ? arg : returnedObject(arg);
      if (obj) literals.push(obj);
    }
    if (literals.length === 0) return;
    // A Convex function (`export const sign = mutation({ args, handler })`) is a route its module names; its handler's calls are the route's.
    // Kept as a file gate: the Convex reader works on text, not on the literal node, so it has no node to claim.
    if (this.convex) return;
    const callee = (call.childForFieldName("function") ?? call.childForFieldName("constructor"))?.text ?? "";
    if (CALL_ARGUMENT_FRAMEWORK_CALLEE.test(callee) || /^(?:new\s+)?Vue$/.test(callee)) return;
    // A hook's option callbacks (`useMutation({ mutationFn })`, `useVueTable({ onPaginationChange })`) are the library-callback pass's pseudo-functions.
    if (HOOK_NAME.test(callee.slice(callee.lastIndexOf(".") + 1))) return;
    // Framework macros and reactive helpers take options, not a model: `defineProps({ items: { default: () => [] } })`, `computed({ get, set })`.
    if (/^\$/.test(callee)) return; // Svelte runes (`$derived({ … })`, `$state.raw(…)`): component state, not a model
    if (VUE_MACROS.has(callee) || /^define[A-Z]\w*$/.test(callee) || REACTIVE_HELPER.test(callee)) return;
    // A literal another rule already read — an RPC service's handler object (`server.addService(Club.service, { … })`), a Vue component's options — is that rule's.
    const claimed = claimedLiterals(call.tree);
    const walk = (obj: Node, path: string, depth: number): void => {
      if (claimed.has(obj.id) || isVueComponentOptions(obj)) return;
      for (const member of obj.namedChildren) {
        const key = member.type === "pair" ? objectKeyName(member.childForFieldName("key"))
          : member.type === "method_definition" ? objectKeyName(member.childForFieldName("name")) : null;
        if (!key) continue;
        if (depth === 0 && (key === "actions" || key === "mutations")) continue;
        const name = path ? `${path}.${key}` : key;
        if (member.type === "method_definition") {
          if (functions.some((f) => f.name === name)) continue;
          const fn = this.parseJsFunction(member, false);
          fn.name = name;
          functions.push(fn);
          continue;
        }
        const value = unwrapValue(member.childForFieldName("value"));
        if (!value) continue;
        if (value.type === "arrow_function" || value.type === "function_expression") {
          const built = returnedObject(value);
          if (built && depth < MAX_NAMESPACE_DEPTH) walk(built, name, depth + 1);
          else if (!functions.some((f) => f.name === name)) functions.push(this.parseJsArrowOrExpr(name, value, false));
        } else if (value.type === "object" && depth < MAX_NAMESPACE_DEPTH) walk(value, name, depth + 1);
      }
    };
    for (const obj of literals) walk(obj, binding, 0);
  }

  private extractObjectMembers(
    prefix: string | null,
    obj: Node,
    functions: FunctionInfo[],
    isExported: boolean,
    depth: number,
    /** The object is a local the function hands back: in its non-arrow methods `this` is the object itself. */
    thisIsObject = false,
  ): void {
    const siblings = thisIsObject && prefix ? new Set(obj.namedChildren.map((m) => objectKeyName(m.childForFieldName(m.type === "pair" ? "key" : "name"))).filter((k): k is string => !!k)) : null;
    // `async setType(p) { await this.updateOne(p); }`: the sibling method, named as the object's members are.
    const ownThis = (fn: FunctionInfo): FunctionInfo => {
      if (!siblings) return fn;
      for (const c of fn.calls) {
        const m = /^this\.([A-Za-z_$][\w$]*)$/.exec(c.name);
        if (m && siblings.has(m[1]!)) c.name = `${prefix}.${m[1]}`;
      }
      return fn;
    };
    const isActions = prefix !== null && /(?:^|\.)(?:actions|mutations)$/.test(prefix);
    const keyName = isActions ? actionKeyName : objectKeyName;
    for (const member of obj.namedChildren) {
      if (member.type === "pair") {
        const key = keyName(member.childForFieldName("key"));
        const value = unwrapValue(member.childForFieldName("value"));
        if (!key || !value) continue;
        const name = prefix ? `${prefix}.${key}` : key;
        if (value.type === "arrow_function" || value.type === "function_expression") {
          const fn = this.parseJsArrowOrExpr(name, value, isExported);
          functions.push(value.type === "function_expression" ? ownThis(fn) : fn);
        } else if (value.type === "object" && depth < MAX_NAMESPACE_DEPTH) {
          this.extractObjectMembers(name, value, functions, isExported, depth + 1);
        } else if (key === "actions" && depth < MAX_NAMESPACE_DEPTH) {
          // `actions: Object.assign({}, baseActions, { save() {…} })`: the literals it merges are the actions written here.
          for (const arg of objectAssignArgs(value)) if (arg.type === "object") this.extractObjectMembers(name, arg, functions, isExported, depth + 1);
        }
      } else if (member.type === "method_definition") {
        const key = keyName(member.childForFieldName("name"));
        if (!key) continue;
        const fn = this.parseJsFunction(member, isExported);
        fn.name = prefix ? `${prefix}.${key}` : key;
        functions.push(ownThis(fn));
      }
    }
  }

  /**
   * Parameters with their declared type — the TypeScript annotation, else the
   * JSDoc `@param {T} name` of `jsdoc` (the function's doc block) — and the DI
   * token an injection decorator puts on them (`@Inject(USER_REPO)`,
   * `@inject(TYPES.UserRepo) @named('file')`, see `injectionOf`).
   */
  private extractJsParams(paramsNode: Node | null, jsdoc: string | null = null): ParamInfo[] {
    if (!paramsNode) return [];
    const docTypes = jsdoc ? jsDocParamTypes(jsdoc) : null;
    if (paramsNode.type === "identifier") {
      return [{ name: paramsNode.text, type: docTypes?.get(paramsNode.text) ?? null, defaultValue: null }];
    }
    const params: ParamInfo[] = [];

    for (const child of paramsNode.children) {
      if (
        child.type === "required_parameter" ||
        child.type === "optional_parameter" ||
        child.type === "identifier" ||
        child.type === "rest_pattern" ||
        child.type === "assignment_pattern" ||
        child.type === "object_pattern" ||
        child.type === "array_pattern"
      ) {
        // Plain JS `repo = defaultRepo` is an `assignment_pattern` (left/right).
        // A plain-JS destructuring parameter (`function Pager({ table, onSave = noop })`) is named by its pattern as
        // written, as TypeScript's `({ table }: Props)` is.
        const isAssignment = child.type === "assignment_pattern";
        const name =
          (isAssignment ? child.childForFieldName("left")?.text : null) ??
          child.childForFieldName("pattern")?.text ??
          child.childForFieldName("name")?.text ??
          child.text;
        const typeNode = child.childForFieldName("type");
        const defaultNode = child.childForFieldName(isAssignment ? "right" : "value");
        let type = typeNode?.text?.replace(/^:\s*/, "") ?? docTypes?.get(name) ?? null;
        if (typeNode) type = typeParameterBound(child, type);
        // Decorators lead the parameter — one child read rules them out.
        const di = (child.type === "required_parameter" || child.type === "optional_parameter") &&
          child.child(0)?.type === "decorator"
          ? injectionOf(child, type, this.ctx.tokenTypes)
          : {};
        if (!type && di.type) type = di.type;

        params.push({
          name,
          type,
          defaultValue: defaultNode?.text ?? null,
          ...(defaultNode?.type === "arrow_function" && callbackTarget(defaultNode) ? { defaultCallback: callbackTarget(defaultNode) } : {}),
          ...(di.qualifier ? { qualifier: di.qualifier } : {}),
          ...(child.type === "rest_pattern" || name.startsWith("...") ? { variadic: true } : {}),
          ...(child.type === "optional_parameter" && !defaultNode ? { optional: true } : {}),
        });
      }
    }
    return params;
  }

  private extractJsClasses(node: Node, classes: ClassInfo[]): void {
    for (const child of node.children) {
      if (child.type === "export_statement") {
        for (const inner of child.children) {
          this.collectJsClassLike(inner, classes, true);
        }
        continue;
      }
      this.collectJsClassLike(child, classes, false);
    }
  }

  /** The functions a TypeScript namespace declares, named by their path through it (`Pitch.Turf.mow`). */
  private extractNamespaceFunctions(ns: Node, prefix: string, functions: FunctionInfo[]): void {
    const name = ns.childForFieldName("name")?.text;
    const body = ns.childForFieldName("body");
    if (!name || !body) return;
    const path = prefix ? `${prefix}.${name}` : name;
    for (const member of body.namedChildren) {
      const exported = member.type === "export_statement";
      const decl = exported ? member.childForFieldName("declaration") ?? member.namedChildren.find((c) => c.type !== "decorator") ?? null : member;
      if (!decl) continue;
      const inner = decl.type === "expression_statement" && decl.namedChild(0)?.type === "internal_module" ? decl.namedChild(0)! : decl;
      if (inner.type === "internal_module") {
        this.extractNamespaceFunctions(inner, path, functions);
      } else if (decl.type === "function_declaration" || decl.type === "generator_function_declaration") {
        const fn = this.parseJsFunction(decl, exported);
        fn.name = `${path}.${fn.name}`;
        functions.push(fn);
      } else if (decl.type === "lexical_declaration" || decl.type === "variable_declaration") {
        for (const d of decl.namedChildren) {
          const n = d.type === "variable_declarator" ? d.childForFieldName("name") : null;
          const value = d.childForFieldName("value");
          if (n?.type === "identifier" && value && (value.type === "arrow_function" || value.type === "function_expression" || value.type === "generator_function")) {
            functions.push(this.parseJsArrowOrExpr(`${path}.${n.text}`, value, exported));
          }
        }
      }
    }
  }

  /**
   * A class, an abstract class or a TypeScript interface. Abstract classes and
   * interfaces are first-class here because the symbol linker's interface
   * fan-out (`buildInterfaceImplMap`) resolves a call on an interface-typed
   * receiver to every implementation — machinery that stays dead for TS/JS
   * unless interfaces reach `analysis.classes` with `kind: "interface"`.
   */
  private collectJsClassLike(node: Node, classes: ClassInfo[], isExported: boolean): void {
    // `namespace Billing { export class Invoice {} }` (a statement on its own
    // or exported) holds classes like a module does.
    if (node.type === "ambient_declaration") {
      // `declare namespace Kit { … }` / `declare module Kit { … }`: the block is read as the one without `declare`.
      // `declare module "league" { interface Club {…} }` augments another module's declarations (they merge into
      // the ones it names), so it declares no class of this file.
      for (const inner of node.namedChildren) {
        if ((inner.type === "internal_module" || inner.type === "module") && inner.childForFieldName("name")?.type !== "string") this.collectJsClassLike(inner, classes, isExported);
      }
      return;
    }
    const ns = node.type === "expression_statement" && node.namedChild(0)?.type === "internal_module" ? node.namedChild(0)! : node;
    if (ns.type === "internal_module" || ns.type === "module") {
      const body = ns.childForFieldName("body");
      if (body) {
        const first = classes.length;
        this.extractJsClasses(body, classes);
        // The namespace owns what it declares (`Left.Builder`); an inner namespace already stated its own part.
        // A legacy `module Kit { }` is a namespace; `module "league" { }` (a string name) is an ambient module, no owner.
        const nameNode = ns.childForFieldName("name");
        const name = nameNode && nameNode.type !== "string" ? nameNode.text : undefined;
        if (name) for (const c of classes.slice(first)) c.owner = c.owner ? `${name}.${c.owner}` : name;
      }
      return;
    }
    if (node.type === "class_declaration" || node.type === "abstract_class_declaration") {
      classes.push(this.parseJsClass(node, isExported));
    } else if (node.type === "interface_declaration") {
      classes.push(this.parseTsInterface(node, isExported));
    } else if (node.type === "type_alias_declaration") {
      const alias = this.parseTsTypeAlias(node, isExported);
      if (alias) classes.push(alias);
    } else if (node.type === "enum_declaration") {
      classes.push(parseTsEnum(node, isExported));
    } else if (node.type === "lexical_declaration" || node.type === "variable_declaration") {
      for (const decl of node.namedChildren) {
        if (decl.type !== "variable_declarator") continue;
        const store = this.pinia ? piniaStoreOf(decl) : null;
        if (store) {
          classes.push(this.piniaStoreClass(store, decl));
          continue;
        }
        // `const Coupe = class extends models.Car { drive() {…} }`: a class, named by its binding.
        const name = decl.childForFieldName("name");
        let value = decl.childForFieldName("value");
        while (value?.type === "parenthesized_expression") value = value.namedChildren[0] ?? null;
        if (name?.type === "identifier" && value?.type === "class") classes.push(this.parseJsClass(value, isExported, name.text));
      }
    }
  }

  /**
   * A TypeScript interface as a ClassInfo: method signatures become methods
   * with no body (so `calls` is empty), property signatures become properties.
   */
  private parseTsInterface(node: Node, isExported: boolean): ClassInfo {
    const name = node.childForFieldName("name")?.text ?? "anonymous";
    const extendsList: string[] = [];
    // `interface A extends B, C` is an `extends_type_clause` CHILD holding one
    // `type` field entry per base — unlike a class, which can only have one.
    for (const child of node.children) {
      if (child.type !== "extends_type_clause") continue;
      for (const t of child.namedChildren) {
        const bare = bareTypeName(t.text);
        if (bare) extendsList.push(bare);
      }
    }

    const { methods, properties } = this.tsSignatureMembers(node.childForFieldName("body"), false);

    return interfaceInfo(name, extendsList, methods, properties, isExported, node);
  }

  /** A bodiless function, as an interface or an object type alias states one. */
  private signatureFn(name: string, params: Node | null, returnType: string | null, at: Node): FunctionInfo {
    const typeParameterNames = functionTypeNames(at);
    return {
      ...(typeParameterNames ? { typeParameterNames } : {}),
      name,
      params: this.extractJsParams(params),
      returnType,
      isAsync: false,
      isExported: false,
      decorators: [],
      calls: [],
      line: at.startPosition.row + 1,
      endLine: at.endPosition.row + 1,
      ...spanColumns(at),
    };
  }

  /**
   * The members an object type states (an interface body or the `{ … }` of a type alias): a method signature is a
   * method; with `fnProperties` (a type alias) a property typed by a function type (`kick: (p: string) => void`) is
   * a method and a property both. An interface keeps it a property only: stating it a method linked an untyped
   * `ctx.onPurge` by name to an interface's callback property, and a React props interface's callbacks
   * (`onClick: () => void`) would all become bodiless method targets.
   */
  private tsSignatureMembers(body: Node | null, fnProperties: boolean): { methods: FunctionInfo[]; properties: PropertyInfo[] } {
    const methods: FunctionInfo[] = [];
    const properties: PropertyInfo[] = [];
    for (const member of body?.namedChildren ?? []) {
      if (member.type === "method_signature") {
        methods.push(this.signatureFn(
          member.childForFieldName("name")?.text ?? "anonymous",
          member.childForFieldName("parameters"),
          member.childForFieldName("return_type")?.text?.replace(/^:\s*/, "") ?? null,
          member,
        ));
      } else if (member.type === "property_signature") {
        const name = member.childForFieldName("name")?.text ?? "unknown";
        properties.push({
          name,
          type: member.childForFieldName("type")?.text?.replace(/^:\s*/, "") ?? null,
          visibility: null,
          isStatic: false,
          isReadonly: member.text.includes("readonly "),
          isRequired: !hasOptionalMarker(member),
        });
        const fn = fnProperties ? functionTypeOf(member) : null;
        if (fn) methods.push(this.signatureFn(name, fn.childForFieldName("parameters"), fn.childForFieldName("return_type")?.text?.replace(/^=>\s*/, "") ?? null, member));
      }
    }
    return { methods, properties };
  }

  /**
   * `type ClubApi = { sign(p: string): void }` and a data-only `type Ticket = { id: string }` as a structural
   * interface-like ClassInfo, so a call or field read on a value of the alias reaches its member as it does for
   * an interface. The members come from the object type, through a `Readonly`/`Partial`/`Required` wrapper, and
   * from each object part of an intersection; a named part (`A & { … }`) is a base, as an interface `extends`.
   * Anything else (a union, a function type, a bare name) is no object. The wrapper is the library's unless this
   * FILE declares a type of that name or the alias has a type parameter of it (a declaration in another file is
   * not seen). Unique-name does not cross language families, so a data-only TS `Event` is not a steal of an
   * Elixir module of the same name. The shape is checked before any row is built.
   */
  private parseTsTypeAlias(node: Node, isExported: boolean): ClassInfo | null {
    const name = node.childForFieldName("name")?.text;
    const value = node.childForFieldName("value");
    if (!name || !value) return null;
    let shadowed: Set<string> | undefined;
    const isShadowed = (wrapper: string): boolean => {
      if (!shadowed) {
        shadowed = new Set<string>();
        for (const tp of node.childForFieldName("type_parameters")?.namedChildren ?? []) {
          const n = tp.childForFieldName("name")?.text;
          if (n) shadowed.add(n);
        }
        const scope = node.parent?.type === "export_statement" ? node.parent.parent : node.parent;
        for (const sib of scope?.namedChildren ?? []) {
          const d = sib.type === "export_statement" ? sib.childForFieldName("declaration") : sib;
          if (d && (d.type === "type_alias_declaration" || d.type === "interface_declaration")) {
            const n = d.childForFieldName("name")?.text;
            if (n) shadowed.add(n);
          }
        }
      }
      return shadowed.has(wrapper);
    };
    const unwrap = (t: Node): Node => {
      while (t.type === "parenthesized_type") t = t.namedChild(0) ?? t;
      if (t.type !== "generic_type") return t;
      const wrapper = t.childForFieldName("name")?.text;
      const arg = t.childForFieldName("type_arguments")?.namedChildren[0];
      return wrapper && MEMBER_PRESERVING_WRAPPERS.has(wrapper) && arg && !isShadowed(wrapper) ? unwrap(arg) : t;
    };
    const top = unwrap(value);
    if (top.type !== "object_type" && top.type !== "intersection_type") return null;
    const parts: Node[] = [];
    const bases: string[] = [];
    const collect = (t: Node): boolean => {
      t = unwrap(t);
      if (t.type === "object_type") parts.push(t);
      else if (t.type === "intersection_type") return t.namedChildren.every(collect);
      else if (t.type === "type_identifier" || t.type === "generic_type") {
        const bare = bareTypeName(t.text);
        if (!bare) return false;
        bases.push(bare);
      } else return false;
      return true;
    };
    if (!collect(top) || parts.length === 0) return null;
    const methods: FunctionInfo[] = [];
    const properties: PropertyInfo[] = [];
    for (const part of parts) {
      const m = this.tsSignatureMembers(part, true);
      methods.push(...m.methods);
      properties.push(...m.properties);
    }
    return { ...interfaceInfo(name, bases, methods, properties, isExported, node), structural: true };
  }

  private parseJsClass(node: Node, isExported: boolean, boundName?: string): ClassInfo {
    const name = boundName ?? node.childForFieldName("name")?.text ?? "anonymous";
    let extendsName: string | null = null;
    const implementsList: string[] = [];

    // Heritage is a `class_heritage` CHILD, not a field — reading it as a field
    // (`childForFieldName("heritage")`) silently returned null for every class
    // in every TS and JS file, so inheritance was never recorded for the most
    // common language in the corpus. TS spells the inside as
    // `extends_clause` / `implements_clause`; plain JS has a bare expression.
    for (const child of node.children) {
      if (child.type !== "class_heritage") continue;
      for (const clause of child.namedChildren) {
        if (clause.type === "extends_clause") {
          // `value` excludes `type_arguments`, so `extends Base<T>` -> `Base`.
          extendsName = bareTypeName(clause.childForFieldName("value")?.text ?? "") || null;
        } else if (clause.type === "implements_clause") {
          for (const impl of clause.namedChildren) {
            const bare = bareTypeName(impl.text);
            if (bare) implementsList.push(bare);
          }
        } else {
          // JavaScript: `class_heritage` holds the extends expression directly.
          extendsName ??= bareTypeName(clause.text) || null;
        }
      }
    }

    // Plain JS declares what TS writes as heritage in the class's JSDoc.
    const classDoc = this.jsdocOf(node);
    if (classDoc) {
      for (const iface of jsDocImplements(classDoc)) if (!implementsList.includes(iface)) implementsList.push(iface);
    }

    const decorators = this.extractDecorators(node);
    const body = node.childForFieldName("body");
    const methods: FunctionInfo[] = [];
    const properties: PropertyInfo[] = [];
    // String-shaped field values (`baseUrl = environment.apiUrl`, `this.resourceName = 'tags'`);
    // null marks a field given two different values.
    const fieldValues = new Map<string, string | null>();
    const setValue = (field: string, raw: string | null) => {
      // A same-file string constant is its value (`this.resourceName = endpoint`).
      const value = raw === null || this.ctx.moduleStrings.size === 0 ? raw : raw.replace(/\$\{([\w$]+)\}/g, (hole, n: string) => this.ctx.moduleStrings.get(n) ?? hole);
      if (value === null || value.length > 300) return;
      fieldValues.set(field, fieldValues.has(field) && fieldValues.get(field) !== value ? null : value);
    };
    let concreteMembers = 0;
    let abstractMembers = 0;
    let ctor: { params: ParamInfo[]; body: Node } | null = null;
    const instanceBodies: Node[] = [];

    if (body) {
      for (const member of body.children) {
        if (member.type === "method_definition") {
          concreteMembers++;
          const methodName =
            member.childForFieldName("name")?.text ?? "anonymous";
          const paramsNode = member.childForFieldName("parameters");
          const memberDoc = this.jsdocOf(member);
          const params = this.extractJsParams(paramsNode, memberDoc);
          const returnType = member.childForFieldName("return_type")?.text?.replace(/^:\s*/, "") ?? (memberDoc ? jsDocReturnType(memberDoc) : null);
          const isAsync = member.text.startsWith("async ");
          const methodBody = member.childForFieldName("body");
          const requestAccess = requestAccessOf(params, methodBody);
          const responses = responsesOf(params, methodBody);
          const paramNames = paramNameSet(params);
          // A URL-builder helper is as often a service-class method
          // (`configService.APIUrl(sub)`) as a free function.
          const stripped: UrlTemplateFound = {};
          const templates = extractUrlTemplates(methodBody, paramNames, stripped);
          // `static getCollectionResource() { return "albums"; }`: a resource method naming its path segment.
          const segment = templates.length === 0 && params.length === 0 && RESOURCE_METHOD.test(methodName) ? returnedSegment(methodBody) : null;
          if (segment) templates.push(segment);
          const { calls, localTypes, returnedSpreads, returnedFrom, valueFlow } = finishBody(extractCalls(methodBody, "typescript"), methodBody, paramNames, this.ctx, params);
          const effects = withJsDocThrows(memberEffectsOf(methodBody, params, typedLocalNames(localTypes), { initializer: methodName === "constructor" }), memberDoc, member.startPosition.row + 1);
          const typeParameterNames = functionTypeNames(member);
          methods.push({
            name: methodName,
            params,
            returnType,
            isAsync,
            isExported: false,
            decorators: this.extractDecorators(member),
            calls,
            line: member.startPosition.row + 1,
            endLine: member.endPosition.row + 1,
            ...spanColumns(member),
            ...(typeParameterNames ? { typeParameterNames } : {}),
            ...(member.children.some((c) => c.type === "static") ? { isStatic: true as const, seesOuterTypeParameters: false as const } : {}),
            // `get size() {…}` / `set size(v) {…}` is one property, never two overloads (`FunctionInfo.accessor`).
            ...(accessorOf(member) ? { accessor: accessorOf(member)! } : {}),
            ...(localTypes ? { localTypes } : {}),
            ...(valueFlow ? { valueFlow } : {}),
            ...(effects ?? {}),
            ...(returnedSpreads ? { returnedSpreads } : {}),
            ...(returnedFrom && !returnType ? { returnedFrom } : {}),
            ...urlTemplateRecord(templates, stripped),
            ...(requestAccess ? { requestAccess } : {}),
            ...(responses ? { responses } : {}),
          });
          // `constructor(public readonly id: number)` declares a property.
          if (methodName === "constructor") {
            properties.push(...this.parameterProperties(paramsNode, params));
            if (methodBody) ctor = { params, body: methodBody };
          } else if (methodBody && !member.children.some((c) => c.type === "static")) {
            instanceBodies.push(methodBody);
          }
        } else if (member.type === "abstract_method_signature") {
          // `abstract fetchValue(key: string): string;` — a member every
          // subclass implements. Kept (without calls) so a call through an
          // abstract-class-typed dependency has a declaration to land on.
          abstractMembers++;
          const abstractTypeParameters = functionTypeNames(member);
          methods.push({
            name: member.childForFieldName("name")?.text ?? "anonymous",
            params: this.extractJsParams(member.childForFieldName("parameters")),
            returnType: member.childForFieldName("return_type")?.text?.replace(/^:\s*/, "") ?? null,
            isAsync: false,
            isExported: false,
            decorators: [],
            calls: [],
            line: member.startPosition.row + 1,
            endLine: member.endPosition.row + 1,
            ...spanColumns(member),
            abstract: true,
            ...(abstractTypeParameters ? { typeParameterNames: abstractTypeParameters } : {}),
          });
        } else if (member.type === "public_field_definition" || member.type === "field_definition") {
          if (member.children.some((c) => c.type === "abstract")) abstractMembers++;
          else concreteMembers++;
          const field = this.parseField(member);
          properties.push(field);
          setValue(field.name, renderUrlExpr(member.childForFieldName("value")));
          // `onSave = (e) => { … }` — a React class component's handler, bound as
          // `onPress={this.onSave}`: a method in all but syntax.
          const fieldValue = member.childForFieldName("value");
          if (fieldValue && (fieldValue.type === "arrow_function" || fieldValue.type === "function_expression")) {
            const fn = this.parseJsArrowOrExpr(field.name, fieldValue, false);
            fn.line = member.startPosition.row + 1;
            fn.column = member.startPosition.column;
            methods.push(fn);
          } else if (fieldValue?.type === "call_expression" && handedOnOnly(node, field.name)) {
            // `changeCountry = trackField('country')`: a handler a factory builds, bound as `onChange={this.changeCountry}`.
            methods.push(factoryHandler(field.name, fieldValue, null, member.startPosition.row + 1));
          }
        } else if (member.type === "class_static_block") {
          concreteMembers++;
        }
      }
    }
    // `get form() { return this.formRef; }`: read as `this.form`, a property of the type the getter states
    // (`get form(): ClubForm`) or the typed field it returns.
    if (body) {
      for (const member of body.children) {
        if (member.type !== "method_definition" || !member.children.some((c) => c.type === "get")) continue;
        const name = member.childForFieldName("name")?.text;
        if (!name || properties.some((p) => p.name === name)) continue;
        let type = member.childForFieldName("return_type")?.text?.replace(/^:\s*/, "") ?? null;
        if (!type) {
          const stmts = member.childForFieldName("body")?.namedChildren.filter((c) => c?.type !== "comment") ?? [];
          const ret = stmts.length === 1 && stmts[0]?.type === "return_statement" ? stmts[0].namedChild(0) : null;
          const target = ret?.type === "as_expression" || ret?.type === "non_null_expression" ? ret.namedChild(0) : ret;
          const field = target?.type === "member_expression" && target.childForFieldName("object")?.type === "this" ? target.childForFieldName("property")?.text : null;
          type = field ? properties.find((p) => p.name === field)?.type ?? null : null;
        }
        if (type) properties.push({ name, type, visibility: this.getVisibility(member), isStatic: false, isReadonly: true });
      }
    }
    if (ctor) this.constructorAssignments(ctor.body, ctor.params, properties, setValue);
    // `this.onSave = (e) => { … }` in the constructor: a React class component's handler bound
    // as `onSubmit={this.onSave}`, a method in all but syntax — its calls are its own, not the constructor's.
    if (ctor) {
      const own = new Set(methods.map((m) => m.name));
      const spans: Array<[number, number]> = [];
      for (const stmt of ctor.body.namedChildren) {
        const assign = stmt.type === "expression_statement" ? stmt.namedChild(0) : null;
        if (assign?.type !== "assignment_expression") continue;
        const left = assign.childForFieldName("left");
        const value = assign.childForFieldName("right");
        if (left?.type !== "member_expression" || left.childForFieldName("object")?.type !== "this") continue;
        const field = left.childForFieldName("property")?.text;
        // `this.changeCrest = fieldUpdater('crest')`: a handler a factory builds, handed on and never called on.
        if (field && !own.has(field) && value?.type === "call_expression" && handedOnOnly(node, field)) {
          own.add(field);
          methods.push(factoryHandler(field, value, ctor.body, stmt.startPosition.row + 1));
          continue;
        }
        if (!value || (value.type !== "arrow_function" && value.type !== "function_expression")) continue;
        if (!field || own.has(field)) continue;
        own.add(field);
        const fn = this.parseJsArrowOrExpr(field, value, false);
        fn.line = stmt.startPosition.row + 1;
        fn.column = stmt.startPosition.column;
        methods.push(fn);
        spans.push([value.startPosition.row + 1, value.endPosition.row + 1]);
      }
      const ctorFn = spans.length ? methods.find((m) => m.name === "constructor") : undefined;
      if (ctorFn) ctorFn.calls = ctorFn.calls.filter((c) => !spans.some(([from, to]) => c.line >= from && c.line <= to));
    }
    methodAssignedTypes(instanceBodies, ctor?.body ?? null, properties, this.ctx.tokenTypes);
    let superArgs: string[] | undefined;
    for (const stmt of ctor?.body.namedChildren ?? []) {
      const call = stmt.type === "expression_statement" ? stmt.namedChild(0) : null;
      if (call?.type !== "call_expression" || call.childForFieldName("function")?.type !== "super") continue;
      superArgs = (call.childForFieldName("arguments")?.namedChildren ?? []).filter((a) => a.type !== "comment").map((a) => renderUrlExpr(a) ?? `\${${a.text}}`);
      break;
    }

    this.classValueFlow(body, methods, properties, extendsName);

    // An abstract class with nothing BUT abstract members is an interface in
    // all but name (the Angular/NestJS DI-token idiom `abstract class Logger
    // { abstract write(m): void }`): no behaviour of its own, implemented by
    // whatever extends it — exactly what `kind: "interface"` tells the linker
    // (single-implementation redirect, fan-out). One concrete member, field
    // or constructor makes it a class: core treats an interface as code-free
    // (persistence boundary, request schemas, risk), which would misreport
    // that member. JSDoc `@interface` is plain JS's way of saying the same.
    const isInterface =
      (classDoc !== null && jsDocIsInterface(classDoc)) ||
      (node.type === "abstract_class_declaration" && abstractMembers > 0 && concreteMembers === 0);

    const typeParameterNames = typeParameterNamesOf(node);
    return {
      name,
      extends: extendsName,
      implements: implementsList,
      decorators,
      methods,
      properties,
      isExported,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...(typeParameterNames ? { typeParameterNames } : {}),
      ...(isInterface ? { kind: "interface" as const } : node.type === "abstract_class_declaration" ? { abstract: true as const } : {}),
      ...knownFieldValues(fieldValues),
      ...(superArgs && superArgs.length > 0 ? { superArgs } : {}),
    };
  }

  /**
   * Value flow across a class's members: a field initializer holding a function (`onSave = this.save.bind(this)`,
   * `handlers = [save]`) is stated on the constructor (else the first method), and a call `this.x()` of a field the
   * class stores a value in, that is no method of its own, runs what the field holds.
   */
  private classValueFlow(body: Node | null, methods: FunctionInfo[], properties: readonly PropertyInfo[], extendsName: string | null | undefined): void {
    if (!body || methods.length === 0) return;
    const holder = methods.find((m) => m.name === "constructor") ?? methods[0]!;
    for (const member of body.children) {
      if (member.type !== "public_field_definition" && member.type !== "field_definition") continue;
      if (member.children.some((c) => c.type === "static")) continue;
      const name = member.childForFieldName(member.type === "field_definition" ? "property" : "name")?.text;
      const facts = name ? fieldValueFlow(name, member.childForFieldName("value")) : [];
      if (facts.length > 0) holder.valueFlow = [...(holder.valueFlow ?? []), ...facts];
    }
    const stored = new Set<string>();
    for (const m of methods) {
      for (const f of m.valueFlow ?? []) {
        if ((f.kind === "seed" || f.kind === "copy" || f.kind === "result") && f.to.name === "this" && f.to.member !== undefined) stored.add(f.to.member);
      }
    }
    if (stored.size === 0) return;
    const own = new Set(methods.map((m) => m.name));
    for (const m of methods) {
      for (const c of m.calls) {
        if (!c.name.startsWith("this.") || c.passed || c.read) continue;
        const member = c.name.slice(5);
        if (!stored.has(member) || (own.has(member) && !member.includes("."))) continue;
        // A subclass may be calling a method its base declares: only a field the class itself declares is the class's.
        if (extendsName && !properties.some((p) => p.name === member.split(".")[0])) continue;
        (m.valueFlow ??= []).push({ kind: "invoke", cell: { name: "this", member }, call: c.name, line: c.line });
      }
    }
  }

  /**
   * A class field: TS `public_field_definition` (`name`) or JS
   * `field_definition` (`property`). Its type is the annotation, else a JSDoc
   * `@type`, else what an injection decorator or the initializer states —
   * `inject(UserService)`, `inject<Notifier>(NOTIFIER)`, `new GadgetService()`,
   * `x as T`; the DI token comes from `@Inject(TOKEN)`/`@inject(id)`/
   * `@named(n)` or from the lookup the initializer makes.
   */
  private parseField(member: Node): PropertyInfo {
    const isJsField = member.type === "field_definition";
    const isStatic = isJsField ? member.children.some((c) => c.type === "static") : member.text.includes("static ");
    const nameNode = member.childForFieldName(isJsField ? "property" : "name");
    const propName = nameNode?.text ?? "unknown";
    let declared = typeParameterBound(member, member.childForFieldName("type")?.text?.replace(/^:\s*/, "") ?? null);
    if (!declared) {
      const doc = this.jsdocOf(member);
      declared = doc ? jsDocTypeTag(doc) : null;
    }
    const decorators = childDecorators(member);
    const di = decorators.length > 0 ? injectionOf(member, declared, this.ctx.tokenTypes) : {};
    const value = member.childForFieldName("value");
    const init = value ? initializerType(value, this.ctx.tokenTypes) : null;
    const type = declared ?? di.type ?? (init?.type || null);
    const qualifier = di.qualifier ?? (init?.qualifier && !(type && restatesType(init.qualifier, type)) ? init.qualifier : undefined);
    return {
      name: propName,
      type,
      visibility: nameNode?.type === "private_property_identifier" ? "private" : this.getVisibility(member),
      isStatic,
      ...(isStatic ? { seesOuterTypeParameters: false as const } : {}),
      isReadonly: member.text.includes("readonly "),
      // Field decorators are children of the field (unlike a method's,
      // which sit beside it in the class body) — class-validator and
      // class-transformer markers live here.
      decorators,
      // `name?: string` or `age = 0` is not something a caller must send.
      isRequired: !hasOptionalMarker(member) && !value,
      ...(qualifier ? { qualifier } : {}),
    };
  }

  /**
   * Fields a constructor assigns at its top level: `this.repo = repo` (the
   * parameter's type and DI token — JSDoc `@param` in plain JS), `this.x =
   * new T()`, `this.x = inject(T)`, `/** @type {T} *\/ this.x = …`. A field
   * the class already declares gets the missing type/token filled in (a TS
   * `private audit: IAuditLog` assigned from an `@Inject(AUDIT_LOG)`
   * parameter now carries AUDIT_LOG); an undeclared one (plain JS) is added
   * when its type or token is known. Two top-level assignments of one field
   * that disagree state nothing.
   */
  private constructorAssignments(
    body: Node,
    params: readonly ParamInfo[],
    properties: PropertyInfo[],
    setValue: (field: string, value: string | null) => void,
  ): void {
    const assigned = new Map<string, InjectedType | null>();
    for (const stmt of body.namedChildren) {
      if (stmt.type !== "expression_statement") continue;
      const assign = stmt.namedChild(0);
      if (assign?.type !== "assignment_expression") continue;
      const left = assign.childForFieldName("left");
      if (left?.type !== "member_expression" || left.childForFieldName("object")?.type !== "this") continue;
      const field = left.childForFieldName("property")?.text;
      const right = assign.childForFieldName("right");
      if (!field || !right) continue;
      setValue(field, renderUrlExpr(right));

      const doc = this.jsdocOf(stmt);
      const docType = doc ? jsDocTypeTag(doc) : null;
      let found: InjectedType | null = null;
      if (right.type === "identifier") {
        const param = params.find((p) => p.name === right.text);
        if (param && (param.type || param.qualifier)) {
          found = { type: param.type ?? "", ...(param.qualifier ? { qualifier: param.qualifier } : {}) };
        }
      } else {
        found = initializerType(right, this.ctx.tokenTypes);
      }
      if (docType) found = { ...found, type: docType };

      if (!assigned.has(field)) {
        assigned.set(field, found);
      } else {
        const prev = assigned.get(field);
        if (!prev || !found || prev.type !== found.type || prev.qualifier !== found.qualifier) assigned.set(field, null);
      }
    }

    for (const [field, found] of assigned) {
      if (!found || (!found.type && !found.qualifier)) continue;
      const existing = properties.find((p) => p.name === field);
      if (existing) {
        if (!existing.type && found.type) existing.type = found.type;
        if (!existing.qualifier && found.qualifier) existing.qualifier = found.qualifier;
        continue;
      }
      properties.push({
        name: field,
        type: found.type || null,
        visibility: field.startsWith("#") ? "private" : null,
        isStatic: false,
        isReadonly: false,
        ...(found.qualifier ? { qualifier: found.qualifier } : {}),
      });
    }
  }

  /**
   * TypeScript parameter properties: a constructor parameter carrying an
   * accessibility modifier or `readonly` declares a same-named property —
   * with the parameter's type and DI token (`@Inject(USER_REPO) private
   * readonly users: IUserRepository` is a `users` field injected by USER_REPO).
   */
  private parameterProperties(paramsNode: Node | null, params: readonly ParamInfo[]): PropertyInfo[] {
    if (!paramsNode) return [];
    const out: PropertyInfo[] = [];
    for (const param of paramsNode.namedChildren) {
      if (param.type !== "required_parameter" && param.type !== "optional_parameter") continue;
      const modifier = param.children.find((c) => c.type === "accessibility_modifier")?.text ?? null;
      const isReadonly = param.children.some((c) => c.type === "readonly");
      if (!modifier && !isReadonly) continue;
      const name = param.childForFieldName("pattern")?.text;
      if (!name || !/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      const info = params.find((p) => p.name === name);
      out.push({
        name,
        type: info?.type ?? typeParameterBound(param, param.childForFieldName("type")?.text?.replace(/^:\s*/, "") ?? null),
        visibility: (modifier as "public" | "private" | "protected" | null) ?? "public",
        isStatic: false,
        isReadonly,
        decorators: childDecorators(param),
        isRequired: !hasOptionalMarker(param) && !param.childForFieldName("value"),
        ...(info?.qualifier ? { qualifier: info.qualifier } : {}),
      });
    }
    return out;
  }

  private extractDecorators(node: Node): string[] {
    return extractJsDecorators(node);
  }

  private getVisibility(
    node: Node,
  ): "public" | "private" | "protected" | null {
    return getVisibility(node);
  }
}

/**
 * A TypeScript `enum`: its members are the properties, and a member a string
 * or number initializes is a `fieldValues` entry (`Asset = 'assets'`) — what a
 * project pass reads to resolve `@Controller(RouteKey.Asset)`.
 */
function parseTsEnum(node: Node, isExported: boolean): ClassInfo {
  const properties: PropertyInfo[] = [];
  const values: Record<string, string> = {};
  for (const m of node.childForFieldName("body")?.namedChildren ?? []) {
    const name = m.type === "enum_assignment" ? (m.childForFieldName("name") ?? m.namedChildren[0])?.text : m.type === "property_identifier" || m.type === "string" ? m.text : null;
    if (!name) continue;
    const key = stripQuotes(name);
    properties.push({ name: key, type: null, visibility: "public", isStatic: true, isReadonly: true });
    const value = m.type === "enum_assignment" ? (m.childForFieldName("value") ?? m.namedChildren[1] ?? null) : null;
    if (value?.type === "string") values[key] = stripQuotes(value.text);
    else if (value?.type === "number") values[key] = value.text;
  }
  return {
    name: node.childForFieldName("name")?.text ?? "anonymous",
    extends: null,
    implements: [],
    decorators: [],
    methods: [],
    properties,
    ...(Object.keys(values).length > 0 ? { fieldValues: values } : {}),
    isExported,
    kind: "enum",
    line: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

/** The field values that were stated once, for `ClassInfo.fieldValues`; nothing when there are none. */
/** Nodes whose `this` is not the instance's: a nested function or class. */
const OWN_THIS_SCOPES = new Set(["function_expression", "function_declaration", "generator_function", "generator_function_declaration", "class", "class_declaration"]);

/** The bodies of the module-level IIFEs being read: their statements are the script's own. */
const IIFE_BODIES = new Set<number>();

/**
 * Fields a method other than the constructor creates: `init() { this.repo =
 * new UserRepo(); }`, a lazy `if (!this.db) this.db = new Db()`. A field that
 * neither its declaration nor the constructor typed takes the type every such
 * construction agrees on; two that disagree state nothing, and neither does
 * one the constructor sets from a value of unknown type. A method's reset to
 * `null`, or its assignment from an untyped value, says nothing either way.
 */
function methodAssignedTypes(bodies: readonly Node[], ctorBody: Node | null, properties: PropertyInfo[], tokenTypes: ReadonlyMap<string, string>): void {
  const assigned = new Map<string, InjectedType | null>();
  const visit = (body: Node, inCtor: boolean): void => {
    for (const open = [body]; open.length > 0; ) {
      const n = open.pop()!;
      for (let i = n.namedChildCount - 1; i >= 0; i--) if (!OWN_THIS_SCOPES.has(n.namedChildren[i]!.type)) open.push(n.namedChildren[i]!);
      if (n.type === "assignment_expression") readAssignment(n, inCtor);
    }
  };
  const readAssignment = (n: Node, inCtor: boolean): void => {
    const left = n.childForFieldName("left");
    const right = n.childForFieldName("right");
    const field = left?.type === "member_expression" && left.childForFieldName("object")?.type === "this"
      ? left.childForFieldName("property")?.text
      : undefined;
    const found = field && right ? initializerType(right, tokenTypes) : null;
    if (field && found && (found.type || found.qualifier)) {
      const prev = assigned.get(field);
      if (prev === undefined) assigned.set(field, found);
      else if (prev && (prev.type !== found.type || prev.qualifier !== found.qualifier)) assigned.set(field, null);
    } else if (field && inCtor && right && right.type !== "null" && right.type !== "undefined") {
      assigned.set(field, null);
    }
  };
  if (ctorBody) visit(ctorBody, true);
  for (const body of bodies) visit(body, false);

  for (const [field, found] of assigned) {
    if (!found) continue;
    const existing = properties.find((p) => p.name === field);
    if (existing) {
      if (!existing.type && !existing.qualifier) {
        if (found.type) existing.type = found.type;
        if (found.qualifier) existing.qualifier = found.qualifier;
      }
      continue;
    }
    properties.push({
      name: field,
      type: found.type || null,
      visibility: field.startsWith("#") ? "private" : null,
      isStatic: false,
      isReadonly: false,
      ...(found.qualifier ? { qualifier: found.qualifier } : {}),
    });
  }
}

function knownFieldValues(values: ReadonlyMap<string, string | null>): { fieldValues?: Record<string, string> } {
  const known = [...values].filter((e): e is [string, string] => e[1] !== null).slice(0, 50);
  return known.length > 0 ? { fieldValues: Object.fromEntries(known) } : {};
}

/**
 * react-redux `connect(mapStateToProps, mapDispatchToProps)`: an object of
 * action creators, as a variable or inline — `{ lookupTrophy, dispatchFetchX: fetchX }`
 * → `lookupTrophy → lookupTrophy`, `dispatchFetchX → fetchX`. The component calls
 * them as `this.props.lookupTrophy()`, a name nothing defines. The function form,
 * `const mapDispatchToProps = dispatch => ({ onSave: club => dispatch(…) })`,
 * binds each member of the object it returns: `onSave → mapDispatchToProps.onSave`,
 * the function its member is extracted as (`dispatchMappersOf`).
 */
function dispatchPropsOf(root: Node): Map<string, string> {
  const out = new Map<string, string>();
  const objects = new Map<string, Node>();
  const mappers = new Map<string, Node>();
  for (const decl of root.descendantsOfType("variable_declarator")) {
    const name = decl.childForFieldName("name");
    const value = decl.childForFieldName("value");
    if (name?.type === "identifier" && value?.type === "object") objects.set(name.text, value);
    if (name?.type === "identifier" && (value?.type === "arrow_function" || value?.type === "function_expression")) mappers.set(name.text, value);
  }
  for (const call of root.descendantsOfType("call_expression")) {
    if (call.childForFieldName("function")?.text !== "connect") continue;
    const arg = call.childForFieldName("arguments")?.namedChildren[1];
    const mapper = arg?.type === "identifier" ? mappers.get(arg.text) : undefined;
    const built = mapper ? factoryObject(mapper) : null;
    for (const member of built?.namedChildren ?? []) {
      const key = objectKeyName(member.type === "method_definition" ? member.childForFieldName("name") : member.childForFieldName("key"));
      const isFn = member.type === "method_definition" || /^(?:arrow_function|function_expression)$/.test(member.childForFieldName("value")?.type ?? "");
      if (key && isFn) out.set(key, `${arg!.text}.${key}`);
    }
    const obj = arg?.type === "object" ? arg : arg?.type === "identifier" ? objects.get(arg.text) : undefined;
    for (const entry of obj?.namedChildren ?? []) {
      if (entry.type === "shorthand_property_identifier") out.set(entry.text, entry.text);
      else if (entry.type === "pair") {
        const key = objectKeyName(entry.childForFieldName("key"));
        const value = entry.childForFieldName("value");
        if (key && value?.type === "identifier") out.set(key, value.text);
      }
    }
  }
  return out;
}

/** The function-form dispatch mappers `connect(…)` is handed: their returned members are functions of their own. */
function dispatchMappersOf(root: Node): Set<string> {
  const out = new Set<string>();
  for (const call of root.descendantsOfType("call_expression")) {
    if (call.childForFieldName("function")?.text !== "connect") continue;
    const arg = call.childForFieldName("arguments")?.namedChildren[1];
    if (arg?.type === "identifier") out.add(arg.text);
  }
  return out;
}

/** `this.props.lookupTrophy(…)` also calls the creator `connect` bound to it. */
function addDispatchPropCalls(fn: FunctionInfo, props: ReadonlyMap<string, string>): void {
  const extra: CallInfo[] = [];
  for (const call of fn.calls) {
    const m = /^(?:this\.)?props\.(\w+)$/.exec(call.name);
    const creator = m ? props.get(m[1]!) : undefined;
    if (creator && !fn.calls.some((c) => c.name === creator) && !extra.some((c) => c.name === creator)) {
      extra.push({ name: creator, kind: "internal", target: null, line: call.line, ...(call.column !== undefined ? { column: call.column } : {}) });
    }
  }
  fn.calls.push(...extra);
}

/**
 * The object a factory returns when every member (`least` or more, two by default) is a function, else null. `mixed`:
 * the literal may hold values beside its functions (`{ base, retries: 3, listStands() {…} }`) — `least` functions are
 * enough, and only they become functions of their own; for a factory whose result the module exports, the singleton.
 */
function functionObjectReturned(fn: Node, least = 2, mixed = false): Node | null {
  const obj = factoryObject(fn);
  if (!obj) return null;
  const members = obj.namedChildren.filter((m) => m.type !== "comment");
  const isFn = (m: Node) => m.type === "method_definition" || (m.type === "pair" && /^(?:arrow_function|function_expression)$/.test(m.childForFieldName("value")?.type ?? ""));
  if (mixed) return members.filter(isFn).length >= least ? obj : null;
  if (members.length < least) return null;
  return members.every(isFn) ? obj : null;
}

/** The object literal a function builds and returns: `(id) => ({ … })`, or a body ending `return { … }`. */
function factoryObject(fn: Node): Node | null {
  const expr = returnedObject(fn);
  if (expr) return expr;
  const body = fn.childForFieldName("body");
  if (body?.type !== "statement_block") return null;
  const last = body.namedChildren.filter((n) => n.type !== "comment").pop();
  const ret = typeOnlyUnwrapped(last?.type === "return_statement" ? last.namedChild(0) : null);
  return ret?.type === "object" ? ret : null;
}

/**
 * The object a function declaration builds and returns as a component: its last statement returns a literal that holds at
 * least one method, with no spread and no shorthand member — a hook's `return { data, save }` is no component factory.
 */
function componentFactoryObject(fn: Node): Node | null {
  const obj = factoryObject(fn);
  if (!obj) return null;
  const members = obj.namedChildren.filter((m) => m.type !== "comment");
  if (members.some((m) => m.type !== "pair" && m.type !== "method_definition")) return null;
  const isFn = (m: Node) => m.type === "method_definition" || /^(?:arrow_function|function_expression)$/.test(m.childForFieldName("value")?.type ?? "");
  return members.some(isFn) ? obj : null;
}

/** The object literal an arrow function returns as its expression body (`(id) => ({ … })`), or null. */
/** The arguments of an `Object.assign(target, …sources)` call, or none for any other expression. */
export function objectAssignArgs(node: Node | null | undefined): Node[] {
  let n = node ?? null;
  while (n?.type === "parenthesized_expression") n = n.namedChildren[0] ?? null;
  if (n?.type !== "call_expression" || n.childForFieldName("function")?.text !== "Object.assign") return [];
  return n.childForFieldName("arguments")?.namedChildren.filter((a): a is Node => !!a && a.type !== "comment") ?? [];
}

/** Callees whose object argument is a framework declaration, not a model: `defineStore`, `defineComponent`, `Vue.extend`, … */
const CALL_ARGUMENT_FRAMEWORK_CALLEE = /(?:^|\.)(?:defineStore|defineComponent|extend|defineNuxtComponent)$/;

/** Reactive helpers (`computed({ get, set })`, `watch…`, `provide`, `inject`) take options, not a model. */
const REACTIVE_HELPER = /^(?:withDefaults|computed|ref|shallowRef|reactive|toRef|customRef|watch\w*|provide|inject)$/;

/** The object literals a route or pseudo-function rule reads as functions of its own, by node id: today the RPC handler objects. */
function claimedLiterals(tree: Tree): Set<number> {
  return new Set(contractHandlerObjects(tree).map((o) => o.object.id));
}

function returnedObject(fn: Node): Node | null {
  if (fn.type !== "arrow_function") return null;
  const body = typeOnlyUnwrapped(fn.childForFieldName("body"));
  return body?.type === "object" ? body : null;
}

/** An expression without the parentheses and TypeScript-only wrappers around it: `({ … }) as const`, `{ … } satisfies T` are the literal. */
function typeOnlyUnwrapped(n: Node | null): Node | null {
  while (n && (n.type === "parenthesized_expression" || n.type === "as_expression" || n.type === "satisfies_expression")) n = n.namedChild(0);
  return n;
}

/**
 * Whether a class binds `this.<field>` as an event handler in its markup — `onChange={this.changeCrest}` —
 * and never calls it or reads a member of it: what a handler a factory builds looks like from the class's side,
 * and what a field holding an injected service, a signal or a store (`takeUntilDestroyed(this.destroyRef)`) does not.
 */
function handedOnOnly(cls: Node, field: string): boolean {
  const text = cls.text;
  const name = escapeRegex(field);
  if (new RegExp(`\\bthis\\.${name}\\s*(?:[.(\\[]|\\?\\.)`).test(text)) return false;
  return new RegExp(`\\bon[A-Z]\\w*=\\{\\s*this\\.${name}\\s*\\}`).test(text);
}

/**
 * The handler a factory call builds (`fieldUpdater('crest')`), as a method of its own: its calls are the
 * factory's — the body of a factory the constructor declares itself (`const fieldUpdater = key => ev => …`),
 * which no other symbol holds, else the factory call, which the linker follows to the factory.
 */
function factoryHandler(name: string, call: Node, ctorBody: Node | null, line: number): FunctionInfo {
  const callee = call.childForFieldName("function");
  let body: Node = call;
  if (callee?.type === "identifier" && ctorBody) {
    for (const stmt of ctorBody.namedChildren) {
      if (stmt.type !== "lexical_declaration" && stmt.type !== "variable_declaration") continue;
      for (const d of stmt.namedChildren) {
        const value = d.type === "variable_declarator" && d.childForFieldName("name")?.text === callee.text ? d.childForFieldName("value") : null;
        if (value && (value.type === "arrow_function" || value.type === "function_expression")) body = value.childForFieldName("body") ?? value;
      }
    }
  }
  return {
    name,
    params: [],
    returnType: null,
    isAsync: false,
    isExported: false,
    decorators: [],
    calls: extractCalls(body, "typescript"),
    line,
    endLine: call.endPosition.row + 1,
  };
}
