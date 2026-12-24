import type { ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import type { TSNode } from "../../../parsers/parser-manager.js";
import { countSyntaxErrors, treeSitterReader } from "../shared/tree-sitter-front-end.js";
import { recordPatternCalls, type PatternCallName } from "../shared/antlr-calls.js";
import type { CallArguments } from "../shared/regex-base.js";
import { heldCallSite } from "../../shared/call-graph.js";
import { namedChildren } from "../shared/ts-nodes.js";
import { callStep, markElementReceiver, nameCall, patternNamedCall, type CalleeStep } from "../shared/callee-names.js";
import { swiftDiCallPatterns } from "./di.js";
import { argKind, bindsSomewhere, closureKind, nameScope, recordBindings, settleArgKinds, splitMetatype, type NameScope } from "./arg-kinds.js";
import { fileScopeOf, functionFacts, moduleFacts, propertyInitFacts, type CallRefs, type TypeScope } from "./value-flow.js";
import type { CallInfo, ValueFlowFact } from "../../../types/analysis.js";
import { idStep } from "../shared/callee-names.js";
import { TYPE_BODIES, boundAround, swiftNearerReceiver } from "./nearer-binding.js";
import { respellSwift } from "./respell.js";

/** Names, in the facts of closures, the row each call is folded into, now that the calls are recorded. */
function settleHeldCalls(facts: readonly ValueFlowFact[], calls: readonly CallInfo[]): void {
  for (const f of facts) if (f.kind === "seed" && f.calls) f.calls = f.calls.map((c) => heldCallSite(calls, c.line, c.column));
}

/**
 * How many calls deep a chain is named. The Swift spec has no chain patterns — the baseline skips a method on a
 * call's result — but the linker types a chain step by step through declared return types, and builder chains
 * (`URLSession.shared.dataTask(with: r).resume()`, SwiftUI modifiers) run long.
 */
const CHAIN_DEPTH = 8;

/** Declarations that are functions as the Swift spec's patterns read them: `func name`, `init`. */
const FUNCTIONS: ReadonlySet<string> = new Set(["function_declaration", "protocol_function_declaration", "init_declaration"]);

/** Type declarations: what their bodies call outside a method is no function's. */
const TYPES: ReadonlySet<string> = new Set(["class_declaration", "protocol_declaration"]);

/** Lower-case words that open a block (`if x {`, `get {`): never a trailing-closure call, as the spec's pattern reads them. */
const NOT_A_CALL: ReadonlySet<string> = new Set(
  "if guard else do catch defer switch repeat while for in get set willSet didSet init deinit subscript func var let return throw try await".split(" "),
);

/**
 * The Swift front end of the `tree-sitter:swift` feature: tree-sitter-swift's reading of a file's functions and
 * calls, loaded on first use (the grammar is the wasm `npm run setup` builds).
 */
export function loadSwiftReader(): Promise<(source: string) => ParsedStructure> {
  return treeSitterReader("swift", readSwiftTree, respellSwift);
}

/**
 * Swift's functions and calls from a tree-sitter-swift tree. A function is a `func` (free, a method, a protocol
 * requirement, nested) or an `init`, spanning its keyword's line to its body's `}`, and owns the calls in its
 * body except those of a function declared inside it; a closure's calls are its owner's. An accessor, `deinit`
 * or a type's member initializer is no function, as the patterns read them. A call is named as the Swift
 * spec's patterns name it: a path is its last two names (`self.repo.find(` is `repo.find`, `obj?.load(` is
 * `obj.load`), a call with only a trailing closure its whole path (`DispatchQueue.main.async {`, never a
 * construction like `VStack {`), and a container lookup what `swiftDiCallPatterns` names. Where the patterns
 * name nothing the parser can still name: a method on a call's result is the chain from its first call
 * (`repo.find(id).first(` is `repo.find().first`), one on a construction is the type's (`Club(id: 1).save(` is
 * `Club.save` on `Club`), a generic type's construction is its name (`Cache<String, Club>(`), and calls inside
 * string interpolation are calls. A subscript (`items[0]`) and a macro's name (`#expect(`) are none.
 */
export function readSwiftTree(root: TSNode, text: string): ParsedStructure {
  const functions: Array<{ span: Omit<ParsedFunctionSpan, "calls">; calls: PatternCallName[]; node: TSNode; cls: TypeScope | null; isInit: boolean; scope: NameScope }> = [];
  const topLevel: PatternCallName[] = [];
  const file = fileScopeOf(root, text);
  const callRefs: CallRefs = new Map();
  const firstLines = new Map<PatternCallName[], Map<string, number>>();
  /** Adds a call to its owner's; returns the line of the owner's first call of that name and binding. */
  const keep = (owner: PatternCallName[], named: PatternCallName): number => {
    owner.push(named);
    let lines = firstLines.get(owner);
    if (!lines) firstLines.set(owner, (lines = new Map()));
    const key = `${named.name}\0${named.nearer ? JSON.stringify(named.nearer) : named.boundLocally ? "local" : named.receiverCut && !named.name.includes(".") ? "cut" : ""}`;
    if (!lines.has(key)) lines.set(key, named.line);
    return lines.get(key)!;
  };
  const typeNodes = new Map<TypeScope, TSNode>();
  const fileNames = nameScope(root, null);
  const stack: Array<{ node: TSNode; calls: PatternCallName[] | null; cls: TypeScope | null; scope: NameScope }> = [{ node: root, calls: topLevel, cls: null, scope: fileNames }];
  while (stack.length > 0) {
    const { node, calls: owner, cls: outer, scope: around } = stack.pop()!;
    let calls = owner;
    let cls = outer;
    let scope = around;
    const type = node.type;
    if (FUNCTIONS.has(type)) {
      const name = functionName(node);
      calls = [];
      scope = nameScope(node, owner === null || owner === topLevel ? null : around);
      if (name) {
        const keyword = keywordRow(node, type === "init_declaration" ? "init" : "func");
        functions.push({ span: { name, line: keyword + 1, endLine: node.endPosition.row + 1 }, calls, node, cls, isInit: type === "init_declaration", scope });
      }
    } else if (type === "property_declaration") {
      // A computed property (`var body: some View { … }`, `get`/`set`) or observed one (`didSet`) runs code on access:
      // one function named for the property, owning the calls of every accessor.
      // So does a stored one built by a closure (`lazy var board: Board = { … }()`, `let board: Board = { … }()`).
      const property = accessorProperty(node) ?? closureProperty(node);
      if (property) {
        calls = [];
        scope = nameScope(node, owner === null || owner === topLevel ? null : around);
        functions.push({ span: { name: property.name, line: property.row + 1, endLine: node.endPosition.row + 1 }, calls, node, cls, isInit: false, scope });
      } else recordBindings(node, scope);
    } else if (TYPES.has(type)) {
      if (owner === topLevel) calls = null;
      cls = file.types.get(node.id) ?? null;
      if (cls) typeNodes.set(cls, node);
      scope = nameScope(node, null);
    } else if (type === "call_expression" && owner) {
      const named = callName(node, text) ?? subscriptCall(node);
      if (named) {
        const callee = calleeOf(node);
        const bound = callee?.type === "simple_identifier" && callee.text === named.name && bindsSomewhere(named.name, scope) ? boundAround(node, named.name) : null;
        // `guard let onGoal = bench.onGoal else { … }; onGoal()` runs the member of its name.
        if (bound?.member && bound.from?.endsWith(`.${named.name}`)) named.name = bound.from;
        else if (bound) named.boundLocally = true;
        const nearer = swiftNearerReceiver(node, named);
        if (nearer) named.nearer = nearer;
        // One call is kept per name and binding in a function, at its first line: a later call of the name states its facts there.
        callRefs.set(node.id, { name: named.name, line: keep(owner, named), at: { line: named.line, column: named.column } });
      }
    } else if (type === "constructor_expression" && owner) {
      const named = constructorName(node);
      if (named) keep(owner, named);
    } else recordBindings(node, scope);
    for (let i = node.namedChildCount - 1; i >= 0; i--) stack.push({ node: node.namedChild(i)!, calls, cls, scope });
  }
  for (const f of functions) settleArgKinds(f.calls, f.scope);
  settleArgKinds(topLevel, fileNames);
  functions.sort((a, b) => a.span.line - b.span.line);
  // A stored property's initializer (`var handlers = ["save": save]`) belongs to no function: its facts go on the
  // type's initializer, else its first member (the solver reads facts regardless of order).
  const initOwner = new Map<TypeScope, (typeof functions)[number]>();
  for (const f of functions) {
    if (!f.cls) continue;
    const held = initOwner.get(f.cls);
    if (!held || (f.isInit && !held.isInit)) initOwner.set(f.cls, f);
  }
  const moduleFlow = moduleFacts(root, file, callRefs);
  const topLevelCalls = recordPatternCalls(topLevel, undefined, true, true);
  settleHeldCalls(moduleFlow, topLevelCalls);
  return {
    functions: functions.map((f) => {
      let initFacts: ValueFlowFact[] | undefined;
      if (f.cls && initOwner.get(f.cls) === f) {
        const typeNode = typeNodes.get(f.cls);
        initFacts = typeNode ? propertyInitFacts(f.cls, typeNode, file, callRefs) : undefined;
      }
      const flow = functionFacts({ node: f.node, cls: f.cls, isInit: f.isInit, ...(initFacts?.length ? { initFacts } : {}) }, file, callRefs);
      const calls = recordPatternCalls(f.calls, undefined, true, true);
      if (flow) settleHeldCalls(flow.facts, calls);
      return { ...f.span, calls, ...(flow ? { valueFlow: flow.facts } : {}) };
    }),
    topLevelCalls,
    ...(moduleFlow.length ? { moduleValueFlow: moduleFlow } : {}),
    ...(file.functionAliases.length ? { functionTypeAliases: file.functionAliases } : {}),
    ...(file.tupleAliases.length ? { tupleTypeAliases: file.tupleAliases } : {}),
    ...(file.otherAliases.length ? { otherTypeAliases: file.otherAliases } : {}),
    syntaxErrors: countSyntaxErrors(root),
  };
}

/** `handlers["save"]?()`, `queue[0]()`: a call of a collection's element, named for the collection. */
function subscriptCall(node: TSNode): PatternCallName | null {
  const callee = node.namedChild(0);
  const suffix = node.namedChild(1);
  if (callee?.type !== "call_expression" || suffix?.type !== "call_suffix") return null;
  const inner = suffixOf(callee);
  const head = callee.namedChild(0);
  if (!inner?.subscript || head?.type !== "simple_identifier") return null;
  return call(`${head.text}[]`, `${head.text}[]`, head);
}

/** A property's name and the row its keyword stands on; null for a pattern that is no one name. A name in backticks (a `default`) is the word inside. */
function boundName(node: TSNode): { name: string; row: number } | null {
  const children = namedChildren(node);
  const binding = children.find((c) => c.type === "value_binding_pattern");
  const name = children.find((c) => c.type === "pattern")?.namedChild(0);
  return binding && name?.type === "simple_identifier" ? { name: name.text.replace(/^`(?!init`)(.+)`$/, "$1"), row: binding.startPosition.row } : null;
}

/**
 * The name and keyword row of a property whose accessors have code — a computed body, `get`/`set`, `willSet`/`didSet`
 * — or null for a stored property and a protocol requirement (`{ get set }`, no statements).
 */
function accessorProperty(node: TSNode): { name: string; row: number } | null {
  const hasBody = namedChildren(node).some((c) => (c.type === "computed_property" || c.type === "willset_didset_block") && hasStatements(c));
  return hasBody ? boundName(node) : null;
}

/**
 * The name and keyword row of a type's stored property, `var` or `let`, whose value is a closure, run (`= { … }()`) or
 * held (`= { … }`), as the spec's pattern reads one; null for a local, a file's own variable and any other value.
 */
function closureProperty(node: TSNode): { name: string; row: number } | null {
  if (!TYPE_BODIES.has(node.parent?.type ?? "")) return null;
  const value = node.childForFieldName("value");
  const closure = value?.type === "call_expression" ? value.namedChild(0) : value;
  if (closure?.type !== "lambda_literal" || !hasStatements(closure)) return null;
  return boundName(node);
}

function hasStatements(node: TSNode): boolean {
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i)!;
    if (child.type === "statements" || hasStatements(child)) return true;
  }
  return false;
}

/** `func name`'s name, `init` for an initializer; null for an operator (`func ==`), which no pattern reads. */
function functionName(node: TSNode): string | null {
  if (node.type === "init_declaration") return "init";
  const name = node.childForFieldName("name")?.text ?? "";
  return /^[A-Za-z_]\w*$/.test(name) ? name : null;
}

/** The 0-based row of the declaration's keyword, after any attributes and modifiers above it. */
function keywordRow(node: TSNode, keyword: string): number {
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)!;
    if (child.type === keyword) return child.startPosition.row;
  }
  return (node.childForFieldName("name") ?? node).startPosition.row;
}

const call = (name: string, leafName: string, at: TSNode): PatternCallName => ({
  name,
  leafName,
  line: at.startPosition.row + 1,
  column: at.startPosition.column,
});

/**
 * A call's argument list: `value_arguments` in `(…)` (a `[…]` one is a subscript), whether a closure trails, and which
 * do, with the labels of those after the first (`load(id) { } failed: { }` passes two).
 */
function suffixOf(node: TSNode): { args: TSNode | null; subscript: boolean; trailing: boolean; closures: TSNode[]; closureLabels: string[] } | null {
  const suffix = node.namedChild(1);
  if (!suffix || suffix.type !== "call_suffix") return null;
  let args: TSNode | null = null;
  const closures: TSNode[] = [];
  const closureLabels: string[] = [];
  for (let i = 0; i < suffix.namedChildCount; i++) {
    const part = suffix.namedChild(i)!;
    if (part.type === "value_arguments") args ??= part;
    else if (part.type === "lambda_literal") closures.push(part);
    else if (part.type === "simple_identifier") closureLabels.push(part.text);
  }
  return { args, subscript: args?.child(0)?.type === "[", trailing: closures.length > 0, closures, closureLabels };
}

/**
 * What a callee or its receiver is applied to: the grammar binds `+`, `-`, `*`, `/` and `%` before the call after them, so
 * `total + bay.width()` reads as a call of `total + bay.width`; the call is the last operand's. Null for an implicit member
 * behind an operator (`offset + .init(x: 1)`): its type is stated nowhere here.
 */
function lastOperand(node: TSNode): TSNode | null {
  let at = node;
  while (at.type === "additive_expression" || at.type === "multiplicative_expression") {
    const operand = at.childForFieldName("rhs");
    if (!operand) break;
    at = operand;
  }
  return at !== node && isImplicitMember(at) ? null : at;
}

/** What a call calls ({@link lastOperand}). */
function calleeOf(call: TSNode): TSNode | null {
  const written = call.namedChild(0);
  return written && lastOperand(written);
}

/** `.init`, `.large`: a member of the type the context expects. */
const isImplicitMember = (node: TSNode): boolean => node.type === "prefix_expression" && node.namedChildCount === 1 && node.namedChild(0)!.type === "simple_identifier" && node.text.startsWith(".");

/** A callee as steps; `"s".f(` and a tuple field `x.0.f(` are receivers the patterns read the bare method on. */
function stepsOf(node: TSNode): CalleeStep[] {
  switch (node.type) {
    case "simple_identifier":
      // A closure's `$0` or a wrapper's `$name` names no declared receiver: the patterns read the bare method.
      // A positional closure argument (`$0`) is a receiver of its own: typed when a typed collection hands it over.
      if (/^\$\d+$/.test(node.text)) return [idStep(node.text, node)];
      return node.text.startsWith("$") ? [{ kind: "other", bare: true }] : [idStep(node.text, node)];
    case "self_expression":
      return [idStep("self", node)];
    case "super_expression":
      return [idStep("super", node)];
    case "navigation_expression": {
      const target = node.childForFieldName("target");
      const member = node.childForFieldName("suffix")?.childForFieldName("suffix");
      const base = target ? stepsOf(target) : [];
      if (member?.type === "simple_identifier") return [...base, idStep(member.text, member)];
      return [...base, { kind: "other", bare: member?.type === "integer_literal" }];
    }
    case "postfix_expression": {
      // `x!.f(` / `x?.f(` call through `x`.
      const op = node.childForFieldName("operation")?.type;
      const target = node.childForFieldName("target");
      return target && (op === "bang" || op === "?") ? stepsOf(target) : [{ kind: "other", bare: false }];
    }
    case "try_expression":
    case "await_expression": {
      // `(try repo.find(id)).first()` as the grammar groups `try repo.find(id).first()`.
      const inner = node.childForFieldName("expr");
      return inner ? stepsOf(inner) : [{ kind: "other", bare: false }];
    }
    case "prefix_expression": {
      // The grammar binds a prefix operator before the call it applies to: `!isOperator(name:)` calls `isOperator`,
      // and an implicit member `.shared.f(` reads as `shared.f`.
      const target = node.childForFieldName("target");
      return target ? stepsOf(target) : [{ kind: "other", bare: false }];
    }
    case "call_expression": {
      const suffix = suffixOf(node);
      const callee = node.namedChild(0);
      if (!suffix || !callee) return [{ kind: "other", bare: false }];
      if (suffix.subscript) {
        // `cars[0]`, `byName["a"]`: one element read, spelled `cars[]`, which the body's element locals type.
        const held = stepsOf(callee);
        const last = held.at(-1);
        return held.length >= 1 && last?.kind === "id" && /^[a-z_]/.test(last.name) ? [...held.slice(0, -1), { ...last, name: `${last.name}[]`, element: true }] : [{ kind: "other", bare: false }];
      }
      const inner = stepsOf(callee);
      return [...inner, callStep(inner)];
    }
    case "additive_expression":
    case "multiplicative_expression": {
      const operand = lastOperand(node);
      return operand && operand !== node ? stepsOf(operand) : [{ kind: "other", bare: false }];
    }
    default:
      // `Self.registry.remove(` reads the class's own static member, as `self.` reads an instance one.
      if (node.text === "Self") return [idStep("Self", node)];
      return [{ kind: "other", bare: /literal$/.test(node.type) }];
  }
}

function callName(node: TSNode, text: string): PatternCallName | null {
  const implicit = implicitMemberCall(node);
  if (implicit !== undefined) return implicit;
  const named = calleeName(node, text);
  const suffix = named ? suffixOf(node) : null;
  return named && suffix ? { ...named, args: argumentsOf(suffix, node) } : named;
}

/**
 * `.init(power: 3)`, `.failure(error)`: a member of the type the context expects, never the enclosing type's namesake.
 * Named through the type the declaration around it states — `let e: Engine = .init(…)`, `var e: Engine? = .init(…)`, a
 * parameter's default `cfg: Config = .init()`, the declared result of the function or computed property it is returned
 * from (`-> Stadium { .init(…) }`) — as `Engine.init`, and `self = .init(…)` as `self.init`; no call where nothing states
 * it (an argument, a closure's result).
 * Undefined for any other callee (`.shared.load(` stays the path it reads), and where the grammar reads a local named
 * `copy` or `consume` as that operator (`copy.update(preset: p)`): the member is the local's.
 */
function implicitMemberCall(node: TSNode): PatternCallName | null | undefined {
  if (node.parent?.type === "consume_expression") return undefined;
  const callee = node.namedChild(0);
  if (!callee || !isImplicitMember(callee)) return undefined;
  const member = callee.namedChild(0)!;
  const suffix = suffixOf(node);
  if (!suffix || suffix.subscript) return null;
  // `self = .init(…)`, an initializer handing over to another of its type: `self.init(…)`.
  const assigned = node.parent?.type === "assignment" && node.parent.namedChild(0)?.text === "self";
  if (assigned) return member.text === "init" ? { ...call("self.init", "init", callee), args: argumentsOf(suffix, node) } : null;
  const type = contextType(node);
  return type ? { ...call(`${type}.${member.text}`, member.text, callee), args: argumentsOf(suffix, node) } : null;
}

/**
 * The type a value's declaration states: the annotation of the property it initializes, the parameter it defaults, or the
 * result of the function or computed property that returns it.
 */
function contextType(value: TSNode): string | null {
  const parent = value.parent;
  let declared: TSNode | null | undefined;
  if (parent?.type === "property_declaration") declared = annotationOf(parent);
  else if (value.previousNamedSibling?.type === "parameter") declared = namedChildren(value.previousNamedSibling).at(-1);
  else declared = returnedType(value);
  if (declared?.type === "optional_type") declared = declared.namedChild(0);
  if (declared?.type !== "user_type") return null;
  const name = declared.text.replace(/<.*$/s, "");
  return /^[A-Z]\w*(?:\.[A-Z]\w*)*$/.test(name) ? name : null;
}

const annotationOf = (property: TSNode): TSNode | null | undefined => namedChildren(property).find((c) => c.type === "type_annotation")?.namedChild(0);

/**
 * The declared result type of the function or computed property `value` is returned from: by `return`, or as the one
 * statement of the body. Null inside a closure, an initializer, or where no result is written.
 */
function returnedType(value: TSNode): TSNode | null | undefined {
  const parent = value.parent;
  const returned = parent?.type === "control_transfer_statement" && parent.child(0)?.type === "return";
  const sole = parent?.type === "statements" && parent.namedChildCount === 1 && (parent.parent?.type === "function_body" || parent.parent?.type === "computed_property");
  if (!returned && !sole) return null;
  for (let at = parent!.parent; at; at = at.parent) {
    if (at.type === "computed_property") return at.parent?.type === "property_declaration" ? annotationOf(at.parent) : null;
    if (at.type === "function_declaration") {
      for (let i = 0; i + 1 < at.childCount; i++) if (at.child(i)!.type === "->") return at.child(i + 1);
      return null;
    }
    if (at.type === "lambda_literal" || at.type === "init_declaration" || TYPES.has(at.type)) return null;
  }
  return null;
}

/**
 * What the call passes: the count (a trailing closure counts) and the labels written, which tell `init(frame:)` from
 * `init(coder:)`. Approximate: a default value, a variadic or a result-builder closure may make a declaration take more
 * or fewer than the parameters it lists, so the count chooses among overloads and never refuses a call.
 *
 * A function named by its labels (`Referee.award(for:minute:)`, `g(_:)`: one argument of labels and no value) is a
 * reference to it: every parameter's label, `_` included, and as many arguments.
 */
function argumentsOf(suffix: Trailing & { args: TSNode | null }, node: TSNode): CallArguments {
  const labels: string[] = [];
  const kinds: string[] = [];
  // Each trailing closure is an argument: the first fills the parameter past the last label, each later one its own label's.
  const { closures, closureLabels } = suffix.closures.length > 0 ? suffix : trailsAfterEffects(node);
  const trailing = closures.length > 0;
  let count = closures.length;
  const only = suffix.args?.namedChildCount === 1 ? suffix.args.namedChild(0) : null;
  const named = only?.type === "value_argument" && !trailing ? namedChildren(only) : [];
  if (named.length > 0 && named.every((c) => c.type === "value_argument_label")) {
    for (const c of named) labels.push(c.text);
    return { argCount: labels.length, approximate: true, argLabels: labels };
  }
  const passed = (suffix.args ? namedChildren(suffix.args) : []).filter((arg) => arg.type === "value_argument").map((arg) => {
    const parts = namedChildren(arg);
    return { label: parts.find((c) => c.type === "value_argument_label")?.text, value: parts.find((c) => c.type !== "value_argument_label") };
  });
  for (let i = 0; i < passed.length; i++) {
    const { label, value } = passed[i]!;
    count++;
    if (label) labels.push(label);
    const split = splitMetatype(passed, i);
    kinds.push(split ? split.kind : argKind(value));
    if (split) i = split.last;
  }
  kinds.push(...closures.map(closureKind));
  return { argCount: count, approximate: true, ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}), ...(labels.length ? { argLabels: labels } : {}), ...(trailing ? { trailing: true as const } : {}), ...(closureLabels.length ? { trailingLabels: closureLabels } : {}) };
}

/** The closures written after a call's parentheses: each one, and the labels of those after the first. */
interface Trailing { closures: TSNode[]; closureLabels: string[] }

/**
 * `let m = Monitor(center: c) { … }`, `try await wait(of: u) { … }`: the grammar may hang the closure on a call of the
 * call (or of the `try`/`await` expression around it) whose own suffix holds no parentheses; the closures are the call's
 * trailing arguments.
 */
function trailsAfterEffects(node: TSNode): Trailing {
  const none: Trailing = { closures: [], closureLabels: [] };
  let at = node;
  while (at.parent && (at.parent.type === "try_expression" || at.parent.type === "await_expression")) at = at.parent;
  const outer = at.parent;
  if (outer?.type !== "call_expression" || outer.namedChild(0)?.id !== at.id) return none;
  const suffix = suffixOf(outer);
  return suffix && !suffix.args ? suffix : none;
}

function calleeName(node: TSNode, text: string): PatternCallName | null {
  const suffix = suffixOf(node);
  const callee = calleeOf(node);
  if (!suffix || !callee || suffix.subscript) return null;
  // A container lookup a DI pattern names, read off the callee's own text.
  const source = `${text.slice(callee.startIndex, suffix.args?.startIndex ?? callee.endIndex)}(`;
  const container = patternNamedCall(source, swiftDiCallPatterns, callee.startPosition.row + 1, callee.startPosition.column);
  if (container !== undefined) return container;
  const steps = stepsOf(callee);
  const leaf = steps.at(-1);
  if (leaf?.kind !== "id") return null;
  // `withApp { … }`, `DispatchQueue.main.async { … }`: the whole path, as the trailing-closure pattern reads it.
  if (!suffix.args && suffix.trailing && steps.every((s) => s.kind === "id")) {
    const ids = steps as Array<Extract<CalleeStep, { kind: "id" }>>;
    if (NOT_A_CALL.has(ids[0]!.name) || /^[A-Z]/.test(leaf.name)) return null;
    return markElementReceiver({ name: ids.map((s) => s.name).join("."), leafName: leaf.name, line: ids[0]!.line, column: ids[0]!.column }, steps);
  }
  const named = markSelfMember(markElementReceiver(nestedConstruction(steps) ?? fieldPathCall(steps) ?? nameCall(steps, CHAIN_DEPTH, { paths: true }), steps), steps);
  // `"lap".trimmed(`, `$pace.trimmed(`: the bare method, called on a receiver no name spells.
  if (named && steps.at(-2)?.kind === "other") return { ...named, receiverCut: true };
  return named && onConstruction(callee) ? { ...named, constructedReceiver: true } : named;
}

/** `Club(id: 1).save(`, `League.Club().save(`: the member called on the value its path constructs. */
function onConstruction(callee: TSNode): boolean {
  if (callee.type !== "navigation_expression") return false;
  const target = callee.childForFieldName("target");
  const made = target && lastOperand(target);
  if (made?.type === "constructor_expression") return true;
  if (made?.type !== "call_expression" || suffixOf(made)?.subscript) return false;
  const type = calleeOf(made);
  return (type?.type === "simple_identifier" || type?.type === "navigation_expression") && /^(?:[A-Z]\w*\.)*[A-Z]\w*$/.test(type.text);
}

/**
 * `self.webView.loadMedia(`, `self?.coordinator?.show(`: the name drops `self.`, and says its first name is the
 * type's member, so a parameter or local of that name (`func webView(_ webView: …)`) is not what the call reads.
 */
function markSelfMember(call: PatternCallName | null, steps: readonly CalleeStep[]): PatternCallName | null {
  const head = steps[0];
  if (!call || head?.kind !== "id" || head.name !== "self" || steps.length < 3 || call.name.startsWith("self.")) return call;
  return { ...call, selfMember: true };
}

/**
 * `League.Table(…)`, `Vapor.Application(…)`: a construction through the type that nests it (or the module that
 * declares it) keeps its path: the nested class is recorded under its path (`League::Table`, an `extension
 * League.Table` too), and the linker takes the longest tail of the path some class is declared at.
 */
function nestedConstruction(steps: readonly CalleeStep[]): PatternCallName | null {
  if (steps.length < 2 || !steps.every((s) => s.kind === "id")) return null;
  const ids = steps as Array<Extract<CalleeStep, { kind: "id" }>>;
  const leaf = ids.at(-1)!;
  if (!/^[A-Z]/.test(leaf.name) || !/^[A-Z]/.test(ids.at(-2)!.name)) return null;
  return { name: ids.map((s) => s.name).join("."), leafName: leaf.name, line: ids[0]!.line, column: ids[0]!.column };
}

/**
 * A call through a stored property of a lowercase receiver — `car.radio.start(`, `self.car.radio.start(` — keeps
 * its whole path (`car.radio.start`), so the linker types it field by field: `car` by its declaration, `radio` by
 * the property's. `self.repo.find(` stays `repo.find`; a type's static member (`PlayerService.shared.add(`) keeps its
 * path too, through `nameCall`'s `paths`.
 */
function fieldPathCall(steps: readonly CalleeStep[]): PatternCallName | null {
  if (!steps.every((s) => s.kind === "id")) return null;
  const ids = (steps as Array<Extract<CalleeStep, { kind: "id" }>>).slice(steps[0]!.kind === "id" && (steps[0] as { name: string }).name === "self" ? 1 : 0);
  if (ids.length < 3 || !/^[a-z_]/.test(ids[0]!.name) || ids.some((s) => s.name === "self" || s.name === "super")) return null;
  const leaf = ids.at(-1)!;
  return { name: ids.map((s) => s.name).join("."), leafName: leaf.name, line: ids[0]!.line, column: ids[0]!.column };
}

/** `Cache<String, Club>(…)`, `League.Table<Club>(…)`: the generic type constructed, by its own name. */
function constructorName(node: TSNode): PatternCallName | null {
  const type = node.childForFieldName("constructed_type");
  if (type?.type !== "user_type") return null;
  const names: TSNode[] = [];
  for (let i = 0; i < type.namedChildCount; i++) {
    const part = type.namedChild(i)!;
    if (part.type === "type_identifier") names.push(part);
  }
  const leaf = names.at(-1);
  if (!leaf) return null;
  return call(leaf.text, leaf.text, leaf);
}
