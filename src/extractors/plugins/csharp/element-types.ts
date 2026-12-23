import type { Node } from "web-tree-sitter";
import type { CallInfo, FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import {
  type ChainRules,
  type ElementState,
  callbackElement,
  chainState,
  genericParts,
  indexerAsCall,
  loopElement,
  splitCallName,
  stateOfType,
  valueOfChain,
} from "../shared/element-chain.js";
import { repeatedReferencesOf, stateHanded } from "../../shared/call-graph.js";
import { codeText } from "../../shared/node-helpers.js";
import { CSHARP_BUILTINS } from "./builtins.js";
import { bareTypeName, iterationSource } from "./local-types.js";

type LocalType = NonNullable<FunctionInfo["localTypes"]>[number];

const set = (...names: string[]): ReadonlySet<string> => new Set(names);

const COLLECTIONS = set(
  "List", "IList", "IEnumerable", "ICollection", "IReadOnlyList", "IReadOnlyCollection", "HashSet", "ISet", "IReadOnlySet", "Queue",
  "Stack", "Collection", "ObservableCollection", "IQueryable", "IOrderedEnumerable", "IOrderedQueryable", "ImmutableList",
  "ImmutableArray", "ImmutableHashSet", "SortedSet", "LinkedList", "IAsyncEnumerable", "ReadOnlyCollection", "ConcurrentBag",
  "ConcurrentQueue", "ConcurrentStack", "Span", "ReadOnlySpan", "Memory", "ReadOnlyMemory",
);
const MAPS = set("Dictionary", "IDictionary", "IReadOnlyDictionary", "SortedDictionary", "ConcurrentDictionary", "ImmutableDictionary", "SortedList");

function classOf(text: string): string | null {
  const t = text.trim().replace(/\?$/, "");
  const bare = bareTypeName(t);
  if (!bare || !/^[A-Z]\w+$/.test(bare) || CSHARP_BUILTINS.has(bare)) return null;
  return t;
}

const RULES: ChainRules = {
  parseType(text) {
    const g = genericParts(text);
    if (!g) return null;
    if (g.name === "[]") return { kind: "coll", elem: g.args[0]! };
    if (COLLECTIONS.has(g.name) && g.args.length === 1) return { kind: "coll", elem: g.args[0]! };
    if (MAPS.has(g.name) && g.args.length === 2) return { kind: "map", elem: g.args[1]! };
    return null;
  },
  classOf,
  elementOf: set(
    "First", "FirstOrDefault", "Last", "LastOrDefault", "Single", "SingleOrDefault", "ElementAt", "ElementAtOrDefault", "Dequeue",
    "Peek", "Pop", "MinBy", "MaxBy", "Find", "FindLast",
  ),
  mapValueOf: set("GetValueOrDefault"),
  keeps: set(
    "Where", "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending", "Distinct", "DistinctBy", "Take", "Skip", "TakeWhile",
    "SkipWhile", "Reverse", "ToList", "ToArray", "AsEnumerable", "AsQueryable", "ToHashSet", "Concat", "Union", "Except", "Intersect",
    "AsReadOnly", "ToImmutableList", "FindAll", "TakeLast", "SkipLast",
  ),
  toOptional: set(),
  optionalValue: set(),
  values: set("Values"),
  filterByType: set("OfType", "Cast"),
  indexer: true,
  callbacks: new Map<string, readonly number[]>([
    ["Where", [0]], ["Select", [0]], ["SelectMany", [0]], ["Any", [0]], ["All", [0]], ["Count", [0]], ["First", [0]],
    ["FirstOrDefault", [0]], ["Last", [0]], ["LastOrDefault", [0]], ["Single", [0]], ["SingleOrDefault", [0]], ["TakeWhile", [0]],
    ["SkipWhile", [0]], ["OrderBy", [0]], ["OrderByDescending", [0]], ["ThenBy", [0]], ["ThenByDescending", [0]], ["GroupBy", [0]],
    ["ToDictionary", [0]], ["Sum", [0]], ["Max", [0]], ["Min", [0]], ["Average", [0]], ["ForEach", [0]], ["Find", [0]],
    ["FindAll", [0]], ["Exists", [0]], ["FindIndex", [0]], ["RemoveAll", [0]], ["MaxBy", [0]], ["MinBy", [0]], ["DistinctBy", [0]],
    ["TrueForAll", [0]], ["ConvertAll", [0]],
  ]),
  mapCallbacks: new Map(),
  optionalCallbacks: set(),
  valueCallbacks: set(),
};

/** What a C# library type's operators (`Select`, `ForEach`) hand their function, as written (`calls.handedArguments`): `IEnumerable<Club>` → `Club`; null for any other type. */
export function csharpHandedArguments(type: string): string[] | null {
  const parsed = RULES.parseType(type);
  return parsed?.kind === "coll" && parsed.elem ? [parsed.elem] : null;
}

/** LINQ operators that also take a function of the element and its index (`clubs.Select((club, i) => …)`). */
const INDEXED = set("Select", "SelectMany", "Where", "TakeWhile", "SkipWhile");

/** The root name of a chain text. */
function parseRoot(text: string): string | null {
  return /^(?:this\s*\.\s*)?([A-Za-z_]\w*)/.exec(text.trim())?.[1] ?? null;
}

/** The declared type text of each field and property of the type a method sits in (and its primary constructor's parameters). */
function memberTypes(method: Node): Map<string, string> {
  const out = new Map<string, string>();
  let cls: Node | null = method.parent;
  while (cls && !/^(?:class|struct|record|interface|record_struct)_declaration$/.test(cls.type)) cls = cls.parent;
  if (!cls) return out;
  for (const p of cls.children.find((c) => c.type === "parameter_list")?.namedChildren ?? []) {
    const name = p.childForFieldName("name")?.text;
    const type = p.childForFieldName("type")?.text;
    if (name && type) out.set(name, type);
  }
  const body = cls.childForFieldName("body");
  for (const m of body?.namedChildren ?? []) {
    if (m.type === "field_declaration") {
      const decl = m.namedChildren.find((c) => c.type === "variable_declaration");
      const type = decl?.childForFieldName("type")?.text;
      if (!decl || !type) continue;
      for (const d of decl.namedChildren) if (d.type === "variable_declarator") {
        const name = d.childForFieldName("name")?.text;
        if (name) out.set(name, type);
      }
    } else if (m.type === "property_declaration") {
      const name = m.childForFieldName("name")?.text;
      const type = m.childForFieldName("type")?.text;
      if (name && type) out.set(name, type);
    }
  }
  return out;
}

export interface CsharpElementFacts {
  locals: LocalType[];
  /** Type a call's receiver where the call states it: an element access, a local function's result, an indexer. */
  typeReceiver(call: CallInfo): void;
  /** What the call a method group is an argument of hands it (`CallInfo.handed`); null for a call that is no method group. */
  handedOf(call: CallInfo): NonNullable<CallInfo["handed"]> | null;
}

/** State what the method groups in a property's body are handed; the other element facts are a method's. */
export function stateMethodGroups(property: Node, body: Node, nodesOf: (body: Node) => readonly Node[], calls: CallInfo[]): void {
  if (!calls.some(isMethodGroup)) return;
  const facts = csharpElementFacts(property, body, [], nodesOf(body), calls);
  if (facts) stateHanded(calls, facts.handedOf);
}

/** A method group handed to a call (`clubs.Select(ToDto)`): a name passed on, with no arguments of its own. */
const isMethodGroup = (call: CallInfo): boolean => call.passed === "argument" && call.argCount === undefined && call.column !== undefined;

/**
 * The bindings a C# member body makes whose type a loop, a LINQ / `ForEach` callback, a `catch` or an element
 * access states. A name bound twice to different types, or once to a type and once to something unknown, is left
 * out — a call cannot say which binding it used.
 *
 * Each binding is a `localTypes` entry whose `from` names what it is drawn from; JVM and .NET share the chain
 * reader in `shared/element-chain.ts`, and `collectionElementOf` reads the element of a declared collection for a
 * loop variable.
 */
export function csharpElementFacts(method: Node, body: Node, params: readonly ParamInfo[], nodes: readonly Node[], calls: CallInfo[] = []): CsharpElementFacts | null {
  const table = new Map<string, ElementState>();
  const setState = (name: string | undefined | null, type: string | null | undefined): void => {
    const s = name ? stateOfType(type, RULES) : null;
    if (name && s) table.set(name, s);
    else if (name) table.delete(name);
  };
  for (const [name, type] of memberTypes(method)) setState(name, type);
  for (const p of params) if (!p.isReceiver) setState(p.name, p.type);
  const rootState = (name: string): ElementState | undefined => table.get(name);

  // Local functions, by name, with the class they return (a name declared twice says nothing).
  const localFunctions = new Map<string, string | null>();
  for (const node of nodes) {
    if (node.type !== "local_function_statement") continue;
    const name = node.childForFieldName("name")?.text;
    const type = node.childForFieldName("type")?.text ?? node.childForFieldName("returns")?.text;
    const cls = type && !RULES.parseType(type) ? classOf(type) : null;
    if (name) localFunctions.set(name, localFunctions.has(name) ? null : cls);
  }
  /** The class a `Make()` call of a local function returns. */
  const localCallType = (text: string): string | null => {
    const m = /^([A-Za-z_]\w*)\s*\(/.exec(text.trim());
    if (!m || !localFunctions.get(m[1]!)) return null;
    const t = text.trim();
    const open = t.indexOf("(");
    let depth = 0;
    for (let i = open; i < t.length; i++) {
      if (t[i] === "(") depth++;
      else if (t[i] === ")" && --depth === 0) return i === t.length - 1 ? localFunctions.get(m[1]!)! : null;
    }
    return null;
  };
  const fromLocals: LocalType[] = [];
  const fromElements: LocalType[] = [];

  const binders = new Map<string, Set<string | null>>();
  const bind = (name: string | null | undefined, type: string | null): void => {
    if (!name) return;
    const s = binders.get(name) ?? new Set<string | null>();
    s.add(type);
    binders.set(name, s);
  };

  /** The method a lone argument is handed to and the receiver it is called on; null for any other argument. */
  const calleeOf = (argument: Node | null): { method: string; receiver: Node } | null => {
    const args = argument?.parent;
    const call = args?.parent;
    if (argument?.type !== "argument" || args?.type !== "argument_list" || call?.type !== "invocation_expression" || args.namedChildren.length !== 1) return null;
    const fn = call.childForFieldName("function");
    if (fn?.type !== "member_access_expression") return null;
    const nameNode = fn.childForFieldName("name");
    const method = nameNode?.type === "generic_name" ? nameNode.namedChildren.find((c) => c.type === "identifier")?.text : nameNode?.text;
    const receiver = fn.childForFieldName("expression");
    return method && receiver ? { method, receiver } : null;
  };
  /** The collection a LINQ chain draws its elements from: the calls that keep the element (`Where`, `OrderBy`) peeled off. */
  const keptSource = (expr: Node): Node => {
    let at = expr;
    for (let guard = 0; guard < 16; guard++) {
      const fn: Node | null = at.type === "invocation_expression" ? at.childForFieldName("function") : null;
      const inner = fn?.type === "member_access_expression" && RULES.keeps.has(fn.childForFieldName("name")?.text ?? "") ? fn.childForFieldName("expression") : null;
      if (!inner) return at;
      at = inner;
    }
    return at;
  };
  /** `CallInfo.handed` of each method group, by its position. */
  const groups = new Map<string, NonNullable<CallInfo["handed"]>>();
  const handedTo = (argument: Node): NonNullable<CallInfo["handed"]> => {
    const callee = calleeOf(argument);
    const positions = callee ? RULES.callbacks.get(callee.method) : undefined;
    if (!callee || !positions) return {};
    const { method: by, receiver } = callee;
    const known = { by, count: positions.length, ...(INDEXED.has(by) ? { more: "int" } : {}) };
    const root = parseRoot(codeText(receiver));
    if (root && lambdaNames().has(root)) return known;
    // An extension's own receiver (`this IEnumerable<Kit> kits`) is a parameter like the others here.
    const state = chainState(codeText(receiver), (name) => rootState(name) ?? stateOfType(params.find((p) => p.isReceiver && p.name === name)?.type, RULES) ?? undefined, RULES);
    if (state?.kind === "coll") return state.elem ? { ...known, type: state.elem } : known;
    if (state) return {};
    const source = keptSource(receiver);
    const from = source.type === "identifier" ? { from: source.text } : iterationSource(source);
    return from ? { ...known, from: from.from, element: true, ...("awaited" in from && from.awaited ? { awaited: true as const } : {}) } : known;
  };
  /** Every name a lambda of the body binds. */
  let boundByLambdas: Set<string> | null = null;
  const lambdaNames = (): Set<string> => {
    if (boundByLambdas) return boundByLambdas;
    const out = (boundByLambdas = new Set<string>());
    for (const node of nodes) {
      if (node.type !== "lambda_expression") continue;
      for (const c of node.namedChildren) {
        if (c.type === "implicit_parameter") out.add(c.text);
        else if (c.type === "parameter_list") for (const p of c.namedChildren) out.add(p.childForFieldName("name")?.text ?? p.text);
      }
    }
    return out;
  };

  // The method groups in document order: each is read once the declarations before it are.
  const handedOn = new Set([...calls.filter(isMethodGroup), ...repeatedReferencesOf(calls)].map((c) => `${c.line}:${c.column}`));
  const passed = handedOn.size === 0 ? [] : body.descendantsOfType("argument").flatMap((argument) => {
    const value = argument.namedChildren.length === 1 ? argument.namedChildren[0]! : null;
    const key = value ? `${value.startPosition.row + 1}:${value.startPosition.column}` : "";
    return handedOn.has(key) ? [{ key, argument }] : [];
  });
  let read = 0;
  const readGroupsBefore = (index: number): void => {
    for (; read < passed.length && passed[read]!.argument.startIndex < index; read++) groups.set(passed[read]!.key, handedTo(passed[read]!.argument));
  };

  for (const node of nodes) {
    readGroupsBefore(node.startIndex);
    // Nested local functions are scopes of their own.
    switch (node.type) {
      case "variable_declaration": {
        const typeNode = node.childForFieldName("type");
        const implicit = typeNode?.type === "implicit_type";
        for (const decl of node.namedChildren) {
          if (decl.type !== "variable_declarator") continue;
          const nameNode = decl.childForFieldName("name");
          const name = nameNode?.text;
          if (!name) continue;
          if (!implicit) {
            setState(name, typeNode?.text);
            continue;
          }
          const init = decl.namedChildren.find((c) => c.id !== nameNode!.id && c.type !== "bracketed_argument_list");
          const state = init ? chainState(codeText(init), rootState, RULES) : null;
          if (state) table.set(name, state);
          else table.delete(name);
          if (state?.kind === "value") bind(name, state.type);
          else if (!state && init) {
            const made = localCallType(init.text);
            // `var p = Make()` (a local function) is that function's declared type; `var p = squad[3]` is what the
            // indexer of `squad`'s class returns, which the linker reads.
            if (made) bind(name, made);
            else {
              const asCall = indexerAsCall(init.text, "Item");
              if (asCall) fromLocals.push({ name, type: "", from: asCall });
            }
          }
        }
        break;
      }
      case "foreach_statement": {
        const typeNode = node.childForFieldName("type");
        const left = node.childForFieldName("left");
        const right = node.childForFieldName("right");
        if (typeNode?.type === "implicit_type" && left?.type === "identifier") {
          const element = right ? loopElement(codeText(right), rootState, RULES) : null;
          // A collection the body does not type (`await repo.AllAsync()`, `repo.All()`, a base's field): the element
          // of the type that call or member declares, read by the linker.
          const source = !element && right ? iterationSource(right) : null;
          if (!source) bind(left.text, element);
          else fromElements.push({ name: left.text, type: "", from: source.from, element: true, ...(source.awaited ? { awaited: true as const } : {}) });
        }
        break;
      }
      case "catch_declaration": {
        const type = node.childForFieldName("type")?.text;
        const name = node.childForFieldName("name")?.text;
        if (type) bind(name, classOf(type));
        break;
      }
      case "lambda_expression": {
        const names: Array<{ name: string; typed: boolean }> = [];
        for (const c of node.namedChildren) {
          if (c.type === "implicit_parameter") names.push({ name: c.text, typed: false });
          else if (c.type === "parameter_list") {
            for (const p of c.namedChildren) {
              if (p.type !== "parameter") continue;
              const typed = !!p.childForFieldName("type");
              names.push({ name: p.childForFieldName("name")?.text ?? p.text, typed });
            }
          }
        }
        const callee = calleeOf(node.parent);
        const found = callee ? callbackElement(codeText(callee.receiver), callee.method, rootState, RULES) : null;
        names.forEach((n, i) => {
          // A typed parameter is the existing reading's (`(IRepo r) => …`).
          if (!n.typed) bind(n.name, found && found.positions.includes(i) ? found.type : null);
        });
        break;
      }
    }
  }

  readGroupsBefore(Infinity);

  const locals: LocalType[] = [];
  for (const [name, types] of binders) {
    if (types.size !== 1) continue;
    const t = [...types][0];
    if (t) locals.push({ name, type: t });
  }
  for (const f of fromElements) if (!binders.has(f.name)) locals.push(f);
  for (const f of fromLocals) if (!binders.has(f.name) && !locals.some((l) => l.name === f.name)) locals.push(f);
  const typeReceiver = (call: CallInfo): void => {
    if (call.receiverType) return;
    const split = splitCallName(call.name);
    if (!split || !/[([]/.test(split.receiver)) return;
    const type = valueOfChain(split.receiver, rootState, RULES) ?? localCallType(split.receiver);
    if (type) {
      call.receiverType = type;
      return;
    }
    // `squad[3].Sign()` on a class that is no collection: the call of its indexer.
    const root = parseRoot(split.receiver);
    if (root && table.get(root)?.kind === "value") {
      const rewritten = indexerAsCall(split.receiver, "Item");
      if (rewritten) call.name = `${rewritten}.${split.method}`;
    }
  };
  const handedOf = (call: CallInfo): NonNullable<CallInfo["handed"]> | null => (isMethodGroup(call) ? groups.get(`${call.line}:${call.column}`) ?? null : null);
  return locals.length > 0 || /[([]/.test(body.text) ? { locals, typeReceiver, handedOf } : null;
}
