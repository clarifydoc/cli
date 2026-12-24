import type { Node } from "web-tree-sitter";
import { callChainText } from "../../shared/call-graph.js";
import { codeText } from "../../shared/node-helpers.js";
import { receiverHead } from "../../shared/nearer-binder.js";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import { ELEMENT_HOP } from "../../shared/collection-element.js";
import { classLiteralArgTypes } from "./di-expressions.js";
import { declaratorDimensions } from "./declarator-dimensions.js";
import type { CallInfo, FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import {
  type ChainRules,
  type ElementState,
  callbackElement,
  chainState,
  elementState,
  genericParts,
  loopElement,
  splitCallName,
  stateOfType,
  valueOfChain,
} from "../shared/element-chain.js";

type LocalType = NonNullable<FunctionInfo["localTypes"]>[number];
type JkLang = "java" | "kotlin";
/** What a lambda parameter is handed, spelled as `localTypes[].from` (see `CallInfo.receiverFrom`). */
interface LambdaSource {
  from: string;
  element: boolean;
  /** The class literals handed to the call `from` starts with (`CallInfo.receiverFrom.argTypes`). */
  argTypes?: Array<string | null>;
}

/**
 * What an argument that names a lambda's parameter is: the type the body or the lambda states, as written, or what the
 * lambda is handed (`CallInfo.argFrom`; `type` is then that of the name `from` starts with); empty where nothing says.
 */
export type LambdaArgument = { type?: string } & Partial<Omit<NonNullable<CallInfo["argFrom"]>[number], "at">>;

const set = (...names: string[]): ReadonlySet<string> => new Set(names);

/** Types that say nothing about a receiver's own members. */
const NOT_CLASSES = set(
  "String", "Integer", "Long", "Double", "Float", "Boolean", "Short", "Byte", "Character", "Object", "Number", "Void",
  "Any", "Int", "Unit", "Nothing", "CharSequence", "Char", "Comparable", "Class", "Date", "UUID", "BigDecimal", "BigInteger",
);

export function classOf(text: string): string | null {
  const g = genericParts(text);
  if (!g || g.name === "[]") return null;
  if (!/^[A-Z]\w+$/.test(g.name) || NOT_CLASSES.has(g.name)) return null;
  return text.trim().replace(/\?$/, "").replace(/^(?:final|out|in)\s+/, "").replace(/^\?\s*(?:extends|super)\s+/, "");
}

const JAVA_COLLECTIONS = set(
  "List", "ArrayList", "LinkedList", "Collection", "Set", "HashSet", "LinkedHashSet", "TreeSet", "SortedSet", "NavigableSet",
  "Iterable", "Iterator", "ListIterator", "Deque", "ArrayDeque", "Queue", "Stack", "Vector", "Stream", "Flux",
  "CopyOnWriteArrayList", "PriorityQueue", "BlockingQueue",
);
const KOTLIN_COLLECTIONS = set(
  "List", "MutableList", "ArrayList", "LinkedList", "Collection", "MutableCollection", "Set", "MutableSet", "HashSet",
  "LinkedHashSet", "TreeSet", "SortedSet", "Iterable", "MutableIterable", "Iterator", "Sequence", "Array", "ArrayDeque",
  "Deque", "Stack", "Flow", "Stream", "Queue",
);
const MAPS = set(
  "Map", "HashMap", "TreeMap", "LinkedHashMap", "SortedMap", "NavigableMap", "ConcurrentMap", "ConcurrentHashMap", "MutableMap",
);
const JAVA_OPTIONALS = set("Optional", "Mono", "CompletableFuture", "CompletionStage");
const KOTLIN_OPTIONALS = set("Optional", "Mono", "Deferred");

function parseType(language: JkLang): ChainRules["parseType"] {
  const collections = language === "java" ? JAVA_COLLECTIONS : KOTLIN_COLLECTIONS;
  return (text) => {
    const g = genericParts(text);
    if (!g) return null;
    if (g.name === "[]") return { kind: "coll", elem: g.args[0]! };
    if (collections.has(g.name) && g.args.length === 1) return { kind: "coll", elem: g.args[0]! };
    if (MAPS.has(g.name) && g.args.length === 2) return { kind: "map", elem: g.args[1]!, key: g.args[0]! };
    // Only `Map.Entry` as written: a bare `Entry<K, V>` may be a project class.
    if (g.name === "Entry" && g.args.length === 2 && /(?:^|\.)(?:Mutable)?Map\.(?:Mutable)?Entry\s*</.test(text.trim())) return { kind: "entry", elem: g.args[1]!, key: g.args[0]! };
    if ((language === "java" ? JAVA_OPTIONALS : KOTLIN_OPTIONALS).has(g.name) && g.args.length === 1) return { kind: "optional", elem: g.args[0]! };
    return null;
  };
}

const JAVA_RULES: ChainRules = {
  parseType: parseType("java"),
  classOf,
  elementOf: set("get", "getFirst", "getLast", "removeFirst", "removeLast", "peek", "poll", "pop", "first", "last", "element", "next", "peekFirst", "peekLast", "pollFirst", "pollLast"),
  mapValueOf: set("get", "getOrDefault", "computeIfAbsent"),
  keeps: set("stream", "parallelStream", "filter", "sorted", "distinct", "limit", "skip", "peek", "toList", "reversed", "subList", "takeWhile", "dropWhile", "iterator", "listIterator", "doOnNext", "doOnSuccess"),
  toOptional: set("findFirst", "findAny", "min", "max"),
  optionalValue: set("get", "orElseThrow", "orElse", "orElseGet", "block"),
  values: set("values"),
  keys: set("keySet", "navigableKeySet"),
  entries: set("entrySet"),
  entryValue: set("getValue"),
  entryKey: set("getKey"),
  filterByType: set(),
  indexer: true,
  callbacks: new Map<string, readonly number[]>([
    ["forEach", [0]], ["filter", [0]], ["map", [0]], ["flatMap", [0]], ["anyMatch", [0]], ["allMatch", [0]], ["noneMatch", [0]],
    ["peek", [0]], ["removeIf", [0]], ["takeWhile", [0]], ["dropWhile", [0]], ["mapToInt", [0]], ["mapToLong", [0]],
    ["mapToDouble", [0]], ["forEachOrdered", [0]], ["sorted", [0, 1]], ["max", [0, 1]], ["min", [0, 1]], ["doOnNext", [0]],
    ["flatMapMany", [0]], ["concatMap", [0]], ["doOnSuccess", [0]], ["subscribe", [0]], ["thenApply", [0]], ["thenAccept", [0]],
    ["thenCompose", [0]], ["ifPresent", [0]], ["ifPresentOrElse", [0]],
    // Reactor: each hands its lambda the element (`handle`'s second parameter is the sink).
    ["mapNotNull", [0]], ["filterWhen", [0]], ["flatMapSequential", [0]], ["flatMapIterable", [0]], ["concatMapIterable", [0]],
    ["switchMap", [0]], ["handle", [0]], ["delayUntil", [0]], ["takeUntil", [0]], ["skipUntil", [0]], ["skipWhile", [0]],
    ["expand", [0]], ["expandDeep", [0]], ["zipWhen", [0]], ["collectMap", [0]], ["collectMultimap", [0]], ["groupBy", [0]],
    ["any", [0]], ["all", [0]],
  ]),
  mapCallbacks: new Map<string, readonly number[]>([["forEach", [1]], ["computeIfPresent", [1]], ["replaceAll", [1]]]),
  optionalCallbacks: set(
    "ifPresent", "ifPresentOrElse", "map", "filter", "flatMap", "flatMapMany", "concatMap", "doOnNext", "doOnSuccess", "subscribe",
    "thenApply", "thenAccept", "thenCompose", "mapNotNull", "filterWhen", "flatMapIterable", "delayUntil", "zipWhen", "handle",
    "expand",
  ),
  valueCallbacks: set(),
};

const KOTLIN_RULES: ChainRules = {
  parseType: parseType("kotlin"),
  classOf,
  elementOf: set(
    "first", "last", "firstOrNull", "lastOrNull", "single", "singleOrNull", "elementAt", "elementAtOrNull", "get", "getOrNull",
    "random", "randomOrNull", "removeFirst", "removeLast", "removeAt", "find", "findLast", "maxByOrNull", "minByOrNull", "maxBy",
    "minBy", "poll", "peek", "pop", "getFirst", "getLast", "next",
  ),
  mapValueOf: set("get", "getValue", "getOrDefault", "getOrElse", "getOrPut", "remove"),
  keeps: set(
    "filter", "filterNot", "filterNotNull", "sorted", "sortedBy", "sortedByDescending", "sortedDescending", "sortedWith", "distinct",
    "distinctBy", "take", "drop", "takeLast", "dropLast", "takeWhile", "dropWhile", "reversed", "asReversed", "toList",
    "toMutableList", "toSet", "toMutableSet", "asSequence", "asIterable", "onEach", "shuffled", "plus", "minus", "subList",
    "filterIndexed", "iterator", "stream", "toTypedArray",
  ),
  toOptional: set(),
  optionalValue: set("get", "orElseThrow", "orElse", "orElseGet", "block"),
  values: set("values"),
  keys: set("keys"),
  entries: set("entries"),
  entryValue: set("value", "getValue"),
  entryKey: set("key", "getKey"),
  filterByType: set("filterIsInstance"),
  indexer: true,
  callbacks: new Map<string, readonly number[]>([
    ["forEach", [0]], ["map", [0]], ["mapNotNull", [0]], ["filter", [0]], ["filterNot", [0]], ["any", [0]], ["all", [0]],
    ["none", [0]], ["count", [0]], ["find", [0]], ["findLast", [0]], ["first", [0]], ["last", [0]], ["firstOrNull", [0]],
    ["lastOrNull", [0]], ["single", [0]], ["singleOrNull", [0]], ["sumOf", [0]], ["sumBy", [0]], ["maxBy", [0]], ["minBy", [0]],
    ["maxByOrNull", [0]], ["minByOrNull", [0]], ["sortedBy", [0]], ["sortedByDescending", [0]], ["groupBy", [0]],
    ["associateBy", [0]], ["associate", [0]], ["flatMap", [0]], ["takeWhile", [0]], ["dropWhile", [0]], ["partition", [0]],
    ["onEach", [0]], ["distinctBy", [0]], ["removeIf", [0]], ["forEachIndexed", [1]], ["mapIndexed", [1]], ["filterIndexed", [1]],
    ["onEachIndexed", [1]], ["sortedWith", [0, 1]], ["collect", [0]],
    // Reactor from Kotlin.
    ["subscribe", [0]], ["doOnNext", [0]], ["doOnSuccess", [0]], ["flatMapMany", [0]], ["concatMap", [0]], ["filterWhen", [0]],
    ["flatMapSequential", [0]], ["flatMapIterable", [0]],
  ]),
  mapCallbacks: new Map<string, readonly number[]>([["forEach", [1]]]),
  optionalCallbacks: set("ifPresent", "map", "filter", "flatMap", "subscribe", "doOnNext", "doOnSuccess", "flatMapMany", "filterWhen"),
  valueCallbacks: set("let", "also", "takeIf", "takeUnless"),
};

/** What a Java library type's operators (`map`, `forEach`, `filter`) hand their function, as written (`calls.handedArguments`): `Page<Club>` → `Club`, `Map<String, Club>` its key and value; null for any other type. */
export function javaHandedArguments(type: string): string[] | null {
  const g = genericParts(type);
  if (!g) return null;
  if (g.args.length === 2) return MAPS.has(g.name) ? g.args : null;
  return g.args.length === 1 && (g.name === "[]" || JAVA_COLLECTIONS.has(g.name) || JAVA_OPTIONALS.has(g.name) || PAGES.has(g.name)) ? g.args : null;
}

export const jvmRules = (language: JkLang): ChainRules => (language === "java" ? JAVA_RULES : KOTLIN_RULES);

/**
 * Reactor and `Optional` operators whose result holds the same element as their receiver (`switchIfEmpty`,
 * `blockOptional`, `onErrorResume`): peeled off the source a lambda's parameter is read from, never a chain step of
 * `ChainRules.keeps` (a project method of one of these names on a typed value keeps its own declared result).
 */
const REACTIVE_KEEPS = set(
  "switchIfEmpty", "defaultIfEmpty", "onErrorResume", "onErrorReturn", "onErrorMap", "onErrorContinue", "doOnError", "doFinally",
  "doOnSubscribe", "doOnTerminate", "doAfterTerminate", "doOnComplete", "doOnCancel", "doOnRequest", "doOnEach", "doOnDiscard",
  "cache", "retry", "retryWhen", "timeout", "delayElement", "delayElements", "delaySubscription", "log", "publishOn",
  "subscribeOn", "share", "hide", "checkpoint", "contextWrite", "metrics", "limitRate", "filterWhen", "sort", "mergeWith",
  "concatWith", "distinctUntilChanged", "onBackpressureBuffer", "onBackpressureDrop", "blockOptional", "toStream", "toIterable",
  "flux", "takeUntil", "takeUntilOther", "skipUntil", "skipWhile", "skipLast", "repeat", "delayUntil", "or", "asFlux",
  "startWith", "onTerminateDetach", "take", "takeLast",
);
/** Java's `Flux` to `Mono` of one of its elements; Kotlin's names of these are element reads, so Java only. */
const JAVA_REACTIVE_PICKS = set("next", "last", "single", "singleOrEmpty", "elementAt");

/**
 * Static factories wrapping their one argument (`Optional.ofNullable(club)`, `Mono.just(club)`) or the elements of
 * it (`Flux.fromIterable(clubs)`): the element of the result is that value, or that collection's element.
 */
const WRAP_VALUE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Optional", set("of", "ofNullable")], ["Mono", set("just", "justOrEmpty")], ["Flux", set("just")], ["Stream", set("of")],
]);
const WRAP_ELEMENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([["Flux", set("fromIterable", "fromStream")]]);
/** Operators handing on the value their lambda returns, and those handing on the elements of it. */
const KOTLIN_NOT_PEELED = set("sort", "or", "take", "takeLast", "repeat");
/** Whether `name` is an operator peeled off a lambda's source in `language` (see {@link REACTIVE_KEEPS}). */
const peeledOperator = (name: string, language: JkLang): boolean =>
  language === "java" ? REACTIVE_KEEPS.has(name) || JAVA_REACTIVE_PICKS.has(name) : REACTIVE_KEEPS.has(name) && !KOTLIN_NOT_PEELED.has(name);
/** Reactor and `CompletableFuture` operators handing their function the error. */
const ERROR_CALLBACKS = set("onErrorResume", "onErrorMap", "doOnError", "exceptionally");
/** The library types declaring {@link ERROR_CALLBACKS}. */
const ERROR_SOURCES = set("Mono", "Flux", "ParallelFlux", "CompletableFuture", "CompletionStage");
/** Methods of the JDK and Reactor running their function with nothing. */
const SUPPLIER_CALLBACKS = set("orElseGet", "orElseThrow", "defer", "fromSupplier", "fromCallable", "fromRunnable", "supplyAsync", "runAsync");
/** Callbacks of `ChainRules.callbacks` handing their function more than its positions say (Reactor `handle((club, sink) -> …)`). */
const UNCOUNTED_CALLBACKS = set("handle");
/** Operators some library type runs with two arguments: `Map.forEach` (key, value), a `WebClient` builder's `filter` (request, next). */
const PAIRED_CALLBACKS = set("forEach", "filter");
/** A receiver read off a stream, whose operators hand one element, and what may end the stream again (`collect(toMap(…))`). */
const STREAMED = /\.\s*(?:stream|parallelStream)\s*\(\s*\)/;
const STREAM_ENDED = /\.\s*(?:collect|reduce|get|orElse\w*)\s*\(/;
/** A method read off a type (`Club::describe`, `League.Club::describe`, `Box<Club>::open`), not off a constant (`MAPPER::toDto`) or a `new`. */
const THROUGH_TYPE = /^(?:\w+\s*\.\s*)*[A-Z][A-Z\d_]*[a-z]\w*\s*(?:<[^:]*>)?\s*::\s*(?!new\b)/;
/** Library types besides the collections whose one type argument an operator hands its function. */
const PAGES = set("Page", "Slice");
const MAP_LIKE = set("map", "mapNotNull");
const FLATMAP_LIKE = set("flatMap", "flatMapSequential", "concatMap", "flatMapMany", "switchMap", "flatMapIterable", "concatMapIterable");

/** The Kotlin library's functions that return only where their first argument is true, by contract: a type test in it holds from there on. */
const CONTRACT_CHECKS = set("require", "check");
/** The Kotlin nodes that hold a run of code of their own: what ran inside one says nothing past it. */
const KOTLIN_RUNS = set("statements", "lambda_literal", "function_body", "control_structure_body", "when_entry");
/** The Kotlin operators whose right side may not run. */
const SHORT_CIRCUITS = set("conjunction_expression", "disjunction_expression", "elvis_expression");

const CLASS_NODES: ReadonlySet<string> = set("class_declaration", "enum_declaration", "object_declaration", "record_declaration", "interface_declaration");

/** The class declarations around a node, innermost first. */
function enclosingClasses(node: Node): Node[] {
  const out: Node[] = [];
  for (let p: Node | null = node.parent; p; p = p.parent) if (CLASS_NODES.has(p.type)) out.push(p);
  return out;
}

/** Kotlin collection builders and the interface type each yields (`mutableListOf<Club>()` is a `MutableList<Club>`). */
const KOTLIN_BUILDERS: ReadonlyMap<string, string> = new Map([
  ["listOf", "List"], ["mutableListOf", "MutableList"], ["arrayListOf", "ArrayList"], ["setOf", "Set"],
  ["mutableSetOf", "MutableSet"], ["hashSetOf", "HashSet"], ["linkedSetOf", "LinkedHashSet"],
  ["mapOf", "Map"], ["mutableMapOf", "MutableMap"], ["hashMapOf", "HashMap"], ["linkedMapOf", "LinkedHashMap"],
  ["emptyList", "List"], ["emptySet", "Set"], ["emptyMap", "Map"],
]);

/**
 * The type a collection initializer states by its written type arguments, for a field, property or local declared
 * without one: Java `new ArrayList<Club>()`, Kotlin `mutableListOf<Club>()` / `ArrayList<Club>()`. Null for a
 * diamond (`new ArrayList<>()`), an initializer without type arguments, or anything that is not a collection or map.
 */
export function collectionInitializerType(init: Node | null | undefined, language: JkLang): string | null {
  if (!init) return null;
  const collections = language === "java" ? JAVA_COLLECTIONS : KOTLIN_COLLECTIONS;
  const built = builtElementsType(init, language);
  if (built) return built;
  if (language === "java") {
    if (init.type !== "object_creation_expression" || init.children.some((c) => c.type === "class_body")) return null;
    const text = init.childForFieldName("type")?.text;
    const g = text ? genericParts(text) : null;
    return text && g && g.args.length > 0 && !text.includes("<>") && (collections.has(g.name) || MAPS.has(g.name)) ? text : null;
  }
  if (init.type !== "call_expression") return null;
  const callee = init.children[0];
  const suffix = init.children.find((c) => c.type === "call_suffix");
  const typeArgs = suffix?.children.find((c) => c.type === "type_arguments");
  if (!callee || !typeArgs || callee.type !== "simple_identifier") return null;
  const name = KOTLIN_BUILDERS.get(callee.text) ?? (collections.has(callee.text) || MAPS.has(callee.text) ? callee.text : undefined);
  return name ? `${name}${typeArgs.text}` : null;
}

/** Java factories of an immutable list or set from their arguments, and the interface each yields. */
const JAVA_BUILDERS: ReadonlyMap<string, string> = new Map([
  ["List.of", "List"], ["Set.of", "Set"], ["Arrays.asList", "List"], ["Stream.of", "Stream"],
]);
const KOTLIN_ELEMENT_BUILDERS = set("listOf", "mutableListOf", "arrayListOf", "setOf", "mutableSetOf", "hashSetOf", "linkedSetOf");

/**
 * A list or set built without type arguments from constructions of one class (Kotlin `listOf(Club(), Club())`, Java
 * `List.of(new Club(), new Club())`): that class's collection. Null when an argument is anything else, when the
 * arguments build different classes, and for a Java anonymous class; a Kotlin call of a capitalized name is read as a
 * construction, as written.
 */
function builtElementsType(init: Node, language: JkLang): string | null {
  let builder: string | undefined;
  let args: Node[] = [];
  if (language === "java") {
    if (init.type !== "method_invocation" || init.childForFieldName("type_arguments")) return null;
    const object = init.childForFieldName("object")?.text;
    builder = object ? JAVA_BUILDERS.get(`${object}.${init.childForFieldName("name")?.text ?? ""}`) : undefined;
    args = init.childForFieldName("arguments")?.namedChildren ?? [];
  } else {
    if (init.type !== "call_expression") return null;
    const callee = init.children[0];
    const suffix = init.children.find((c) => c.type === "call_suffix");
    if (callee?.type !== "simple_identifier" || !KOTLIN_ELEMENT_BUILDERS.has(callee.text) || !suffix || suffix.children.some((c) => c.type === "type_arguments" || c.type === "annotated_lambda")) return null;
    builder = KOTLIN_BUILDERS.get(callee.text);
    args = (suffix.namedChildren.find((c) => c.type === "value_arguments")?.namedChildren ?? []).map((v) => v.namedChildren[v.namedChildren.length - 1]!).filter(Boolean);
  }
  if (!builder || args.length === 0) return null;
  const classes = new Set<string | null>(args.map((a) => {
    if (language === "java") {
      const type = a.type === "object_creation_expression" && !a.children.some((c) => c.type === "class_body") ? a.childForFieldName("type")?.text : undefined;
      return type && /^[A-Z]\w*$/.test(type) ? type : null;
    }
    const head = a.type === "call_expression" ? a.children[0] : null;
    return head?.type === "simple_identifier" && /^[A-Z]\w*$/.test(head.text) ? head.text : null;
  }));
  const cls = classes.size === 1 ? [...classes][0] : null;
  return cls && !NOT_CLASSES.has(cls) ? `${builder}<${cls}>` : null;
}

/** The declared type text of each field / property of one class declaration (and its primary constructor's parameters). */
function classMemberTypes(cls: Node, language: JkLang): Map<string, string> {
  const out = new Map<string, string>();
  if (language === "java") {
    const body = cls.childForFieldName("body");
    for (const m of body?.namedChildren ?? []) {
      if (m.type !== "field_declaration") continue;
      const type = m.childForFieldName("type")?.text;
      if (!type) continue;
      for (const d of m.namedChildren) if (d.type === "variable_declarator") {
        const name = d.childForFieldName("name")?.text;
        // A field built by an anonymous class is that class, not its declared type: the linker types it.
        const value = d.childForFieldName("value");
        if (value?.type === "object_creation_expression" && value.children.some((c) => c.type === "class_body")) continue;
        if (name) out.set(name, type);
      }
    }
    for (const p of cls.childForFieldName("parameters")?.namedChildren ?? []) {
      const name = p.childForFieldName("name")?.text;
      const type = p.childForFieldName("type")?.text;
      if (name && type) out.set(name, type);
    }
    return out;
  }
  for (const c of cls.children) {
    if (c.type === "primary_constructor") {
      for (const p of c.namedChildren) {
        if (p.type !== "class_parameter") continue;
        const name = p.children.find((x) => x.type === "simple_identifier")?.text;
        const type = p.children.find((x) => x.type === "user_type" || x.type === "nullable_type")?.text;
        if (name && type) out.set(name, type);
      }
    } else if (c.type === "class_body") {
      for (const m of c.namedChildren) {
        if (m.type !== "property_declaration") continue;
        const holder = m.children.find((x) => x.type === "variable_declaration");
        const name = holder?.children.find((x) => x.type === "simple_identifier")?.text;
        const written = holder?.children.find((x) => x.type === "user_type" || x.type === "nullable_type")?.text;
        const eq = m.children.findIndex((x) => x.type === "=");
        const type = written ?? (eq >= 0 ? collectionInitializerType(m.children[eq + 1], language) : null);
        if (name && type) out.set(name, type);
      }
    }
  }
  return out;
}

/** The declared type text of each field / property of the class a method sits in. */
function memberTypes(method: Node, language: JkLang): Map<string, string> {
  const cls = enclosingClasses(method)[0];
  return cls ? classMemberTypes(cls, language) : new Map();
}

/**
 * An inner class reads the fields of the class around it (`club.sign()` in `class Inner` of `Garage`, which
 * declares `Club club`): the head of a call's receiver that the method, its parameters and its own class do not
 * declare, but an enclosing class does, is typed as that field.
 */
export function outerFieldLocals(
  method: Node,
  language: JkLang,
  params: readonly ParamInfo[],
  localTypes: readonly LocalType[],
  calls: readonly CallInfo[],
): LocalType[] {
  const classes = enclosingClasses(method);
  if (classes.length < 2) return [];
  const heads = new Set<string>();
  for (const c of calls) {
    const dot = c.name.indexOf(".");
    const head = dot > 0 ? c.name.slice(0, dot).replace(/\(.*$/s, "") : "";
    if (/^[a-z_]\w*$/.test(head) && head === c.name.slice(0, dot)) heads.add(head);
  }
  const own = new Set<string>([...params.map((p) => p.name), ...localTypes.map((l) => l.name), ...classMemberTypes(classes[0]!, language).keys()]);
  const out: LocalType[] = [];
  for (const head of heads) {
    if (own.has(head)) continue;
    for (const outer of classes.slice(1)) {
      const type = classMemberTypes(outer, language).get(head);
      if (!type) continue;
      const cls = classOf(type);
      if (cls && !jvmRules(language).parseType(type)) out.push({ name: head, type: cls });
      break;
    }
  }
  return out;
}

/** One name a lambda binds: its class, its type as `written`, and whether it is a `part` of a destructured parameter. */
interface LambdaName {
  name: string;
  type: string | null;
  written?: string;
  part?: true;
}

export type Place = [row: number, column: number];
const notAfter = (a: Place, b: Place): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);
const startOf = (n: Node): Place => [n.startPosition.row, n.startPosition.column];
const endOf = (n: Node): Place => [n.endPosition.row, n.endPosition.column];

/** Where a binding of a name holds. The extents of one name nest or are apart. */
export interface Extent {
  from: Place;
  to: Place;
  /** The next extent of the name around this one. */
  outer?: Extent;
}

/** Adds an extent of `name`; the extents of a name are added by where they start. */
function addExtent<E extends Extent>(extents: Map<string, E[]>, name: string, extent: E): void {
  const list = extents.get(name) ?? extents.set(name, []).get(name)!;
  let outer: Extent | undefined = list[list.length - 1];
  while (outer && !notAfter(extent.to, outer.to)) outer = outer.outer;
  if (outer) extent.outer = outer;
  list.push(extent);
}

/** The nearest of `extent` and those around it that has not ended at a place it begins before. */
export function openAt<E extends Extent>(extent: E | undefined, at: Place): E | undefined {
  let open: Extent | undefined = extent;
  while (open && !notAfter(at, open.to)) open = open.outer;
  return open as E | undefined;
}

/** The innermost extent of `name` around a place. */
export function extentAt<E extends Extent>(extents: ReadonlyMap<string, E[]>, name: string, at: Place): E | undefined {
  const list = extents.get(name);
  if (!list) return undefined;
  let low = 0;
  for (let high = list.length; low < high; ) {
    const mid = (low + high) >> 1;
    if (notAfter(list[mid]!.from, at)) low = mid + 1;
    else high = mid;
  }
  return openAt(list[low - 1], at);
}

export interface ElementFacts {
  /** Locals the body binds by an element type, a narrowing, a catch or a typed lambda parameter. */
  locals: LocalType[];
  /** Types the receiver of a call stated as an element access names (`cars.get(0).wash()` → `Car`). */
  receiverOf(call: CallInfo): string | null;
  /** What a lambda around the call hands its parameter, when the call's receiver is that parameter and the body does not type it. */
  receiverFromOf?(call: CallInfo): NonNullable<CallInfo["receiverFrom"]> | null;
  /** What the lambda or loop that binds the head of the call's receiver hands it, for a receiver no other fact types (`CallInfo.receiverUntyped`). */
  headOf(call: CallInfo): NearerReceiver | null;
  /** What the call a method reference is an argument of hands it (`CallInfo.handed`); null for a call that is no reference. */
  handedOf?(call: CallInfo): NonNullable<CallInfo["handed"]> | null;
  /** What `name` is as an argument of the call, where a lambda around the call binds it; undefined where none does. */
  argumentOf?(name: string, call: CallInfo): LambdaArgument | undefined;
  /** The Kotlin type tests and casts of a name no lambda around them binds, by where they begin; undefined where the body has none. */
  testsOf?(name: string): readonly TypeTest[] | undefined;
  /** The type an `is`/`instanceof` arm around the call gives its receiver name, null outside every arm. */
  narrowedOf?(call: CallInfo): string | null;
}

/** Where a type test or cast of a name holds, and the type it is `written` with: absent where the type is no longer known, `A|B` where it is one of several. */
export type TypeTest = Extent & { readonly written?: string };

/** What a lambda binds a name to, over the lambda. */
interface LambdaScope extends Extent {
  type: string | null;
  source?: LambdaSource;
  handed: LambdaArgument;
}

/** The names a Java declaration's declarators bind, with the type of each as written. */
export const javaVariables = (declaration: Node): Array<[name: string | undefined, type: string | undefined]> => {
  const type = declaration.childForFieldName("type")?.text;
  return declaration.namedChildren.filter((c) => c.type === "variable_declarator")
    .map((d) => [d.childForFieldName("name")?.text, type && type !== "var" ? `${type}${declaratorDimensions(d)}` : undefined]);
};

/** The names a Kotlin `val`, `var` or loop binds, with the type each is written with. */
export function kotlinVariables(declaration: Node): Array<[name: string | undefined, type: string | undefined]> {
  const holder = declaration.namedChildren.find((c) => c.type === "variable_declaration" || c.type === "multi_variable_declaration");
  const variables = holder?.type === "multi_variable_declaration" ? holder.namedChildren : holder ? [holder] : [];
  return variables.map((v) => [v.namedChildren.find((c) => c.type === "simple_identifier")?.text, v.namedChildren.find((c) => c.type !== "simple_identifier")?.text]);
}

/**
 * The bindings a method body makes whose type a loop, a callback, a narrowing, a `catch` or an element access
 * states — see `extractLocalTypes`. A name bound twice to different types (or once to a type and once to
 * something unknown) is dropped: a call cannot say which binding it used.
 */
export function jvmElementFacts(
  method: Node,
  body: Node,
  language: JkLang,
  params: readonly ParamInfo[],
): ElementFacts | null {
  const rules = jvmRules(language);
  const table = new Map<string, ElementState>();
  const setState = (name: string | undefined | null, type: string | null | undefined): void => {
    const s = name ? stateOfType(type, rules) : null;
    if (name && s) table.set(name, s);
    else if (name) table.delete(name);
  };
  for (const [name, type] of memberTypes(method, language)) setState(name, type);
  // `this.kit` is the member, whatever parameter or local has its name.
  const members = new Map(table);
  const memberState = (name: string): ElementState | undefined => members.get(name) ?? table.get(name);
  for (const p of params) if (!p.isReceiver) setState(p.name, p.type);
  const rootState = (name: string): ElementState | undefined => table.get(name);
  /** Names a loop binds to a map entry, with each distinct state: a name another binding also takes keeps none. */
  const entryBinds = new Map<string, Set<string>>();

  const binders = new Map<string, Set<string | null>>();
  const bind = (name: string | null | undefined, type: string | null): void => {
    if (!name) return;
    const set = binders.get(name) ?? new Set<string | null>();
    set.add(type);
    binders.set(name, set);
  };
  /** Names a loop or callback binds from a collection the body does not type, with what it reads (`localTypes[].from`). */
  const fromElements: LocalType[] = [];
  const elementSource = (node: Node | null | undefined): string | null => {
    if (!node) return null;
    const text = codeText(node).trim();
    // `this.clubs`, `repo.clubs`: a field read off `this` or a name; the call forms through the language's call spelling.
    if (/^(?:this\.)?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(text)) return text;
    return callChainText(node, language);
  };
  /** Binds `name` to the element of what `source` reads, unless the body already types the collection. */
  const bindFrom = (name: string | null | undefined, source: Node | null | undefined, element: string | null): void => {
    if (!name) return;
    const from = element ? null : elementSource(source);
    if (from) fromElements.push({ name, type: "", from, element: true });
    else bind(name, element);
  };
  const bindSource = (name: string | null | undefined, src: LambdaSource): void => {
    if (name) fromElements.push({ name, type: "", from: src.from, ...(src.element ? { element: true as const } : {}), ...(src.argTypes ? { argTypes: src.argTypes } : {}) });
  };
  /** Binds `name` to a map entry the loop's collection states (`for (var en : m.entrySet())`), when it does. */
  const bindEntry = (name: string | null | undefined, iterable: Node | null | undefined, written?: string | null): boolean => {
    if (!name) return false;
    let state: ElementState | null = null;
    if (written) state = stateOfType(written, rules);
    else {
      const loop = iterable ? chainState(codeText(iterable), rootState, rules) : null;
      // Kotlin loops a map directly: each step is its entry.
      state = loop?.kind === "coll" ? elementState(loop, rules)
        : loop?.kind === "map" && language === "kotlin" && loop.key ? { kind: "entry", elem: loop.elem, key: loop.key } : null;
    }
    if (state?.kind !== "entry") return false;
    const seen = entryBinds.get(name) ?? new Set<string>();
    seen.add(`${state.key ?? ""}\0${state.elem}`);
    entryBinds.set(name, seen);
    table.set(name, state);
    bind(name, null);
    return true;
  };
  const bindChain = (name: string | null | undefined, init: Node | null | undefined): void => {
    if (!name) return;
    const state = init ? chainState(codeText(init), rootState, rules) : null;
    if (state) table.set(name, state);
    else table.delete(name);
    if (state?.kind === "value") bind(name, state.type);
  };

  // Kotlin `is` narrowing: the name keeps its declared type outside the regions that test it, so it is typed only
  // when every receiver use of it sits inside such regions, all of one type.
  const narrowed = new Map<string, Array<{ type: string; region: { startIndex: number; endIndex: number }; from: [number, number]; to: [number, number] }>>();

  /**
   * By name a lambda binds, where a type test or cast of it holds and the type it is `written` with: the branch, arm or rest
   * of the block a test guards. A test that guards nothing (`val keeps = x is Club`, `println(x is Club)`) says nothing.
   */
  const typeTests = new Map<string, TypeTest[]>();
  /** The same of a name no lambda binds there: which declaration it means is for the reader to say. */
  const ownTests = new Map<string, TypeTest[]>();
  const tested = (subject: Node | null | undefined, written: string, from: Place, to: Place): void => {
    // `when (val p = pick())`: the arms test what it declares.
    const name = (subject?.type === "variable_declaration" ? subject.namedChildren.find((c) => c.type === "simple_identifier") : subject?.type === "simple_identifier" ? subject : null)?.text;
    if (!name || !notAfter(from, to)) return;
    const scope = extentAt(lambdaScopes, name, from);
    const tests = scope ? typeTests : ownTests;
    // One of several types is no type a lambda's name can be given.
    const known = scope && written.includes("|") ? undefined : written;
    (tests.get(name) ?? tests.set(name, []).get(name)!).push({ from, to: scope && !notAfter(to, scope.to) ? scope.to : to, ...(known ? { written: known } : {}) });
  };
  /**
   * Says where a condition is known to be true (`holds`) or false: the rest of an `&&` or `||` it decides, the branch, loop body
   * or arm it opens, what follows where the other branch leaves the block, and what follows a `require` or `check` of it.
   */
  const guarded = (condition: Node, holds: boolean, say: (from: Place, to: Place) => void): void => {
    for (let at = condition, parent = at.parent; parent; at = parent, parent = at.parent) {
      switch (parent.type) {
        case "parenthesized_expression":
          break;
        case "prefix_expression":
          if (parent.child(0)?.type !== "!") return;
          holds = !holds;
          break;
        case "conjunction_expression":
        case "disjunction_expression":
          // A true `a && b` has a true `a`, a false `a || b` a false one; the other two say nothing of either.
          if ((parent.type === "conjunction_expression") !== holds) return;
          say(endOf(at), endOf(parent));
          break;
        case "if_expression": {
          const branches = parent.namedChildren.filter((c) => c.type === "control_structure_body");
          const [taken, other] = holds ? branches : [branches[1], branches[0]];
          if (taken) say(startOf(taken), endOf(taken));
          if (other && endsInJump(other)) say(endOf(parent), endOfRest(parent));
          return;
        }
        case "while_statement": {
          const loop = parent.namedChildren.find((c) => c.type === "control_structure_body");
          if (holds && loop) say(startOf(loop), endOf(loop));
          return;
        }
        case "when_condition":
          return guardedArms(parent.parent, holds, say);
        case "value_argument": {
          const call = parent.parent?.parent?.parent;
          if (holds && call?.type === "call_expression" && CONTRACT_CHECKS.has(call.child(0)?.text ?? "") && parent.parent!.namedChildren[0]?.id === parent.id) say(endOf(call), endOfRest(call));
          return;
        }
        default:
          return;
      }
    }
  };
  /** The same of one condition of a `when` arm: true in the arm it alone opens, false in the arms after and, where the arm leaves the block, past the `when`. */
  const guardedArms = (entry: Node | null, holds: boolean, say: (from: Place, to: Place) => void): void => {
    const arm = entry?.namedChildren.find((c) => c.type === "control_structure_body");
    const when = entry?.parent;
    if (!arm || !when) return;
    if (holds) {
      if (entry.namedChildren.filter((c) => c.type === "when_condition").length === 1) say(startOf(arm), endOf(arm));
      return;
    }
    say(endOf(entry), endOf(when));
    if (endsInJump(arm)) say(endOf(when), endOfRest(when));
  };
  /** The `x is Club || x is League` a test begins, all of it tests of one name, and the types it leaves (`Club|League`); null for any other. */
  const alternatives = (first: Node): { whole: Node; written: string } | null => {
    let whole = first;
    const types = [first.namedChildren[1]?.text];
    while (whole.parent?.type === "disjunction_expression") {
      const other = whole.parent.namedChildren.at(-1)!;
      if (other.startIndex === whole.startIndex || other.type !== "check_expression" || !other.children.some((c) => c.type === "is") || other.namedChildren[0]?.text !== first.namedChildren[0]?.text) return null;
      types.push(other.namedChildren[1]?.text);
      whole = whole.parent;
    }
    return whole === first ? null : { whole, written: types.join("|") };
  };
  /** Reads a Kotlin `x is Club`, `x !is Club` or `x as Club`. */
  const readTypeTest = (n: Node): void => {
    if (language !== "kotlin") return;
    const [subject, type] = n.namedChildren;
    if (!type) return;
    if (n.type === "as_expression") {
      // `x as Club` threw where `x` is none.
      if (!n.children.some((c) => c.type === "as?")) tested(subject, type.text, endOf(n), endOfRest(n));
      return;
    }
    const negated = n.children.some((c) => c.type === "!is");
    if (!negated && !n.children.some((c) => c.type === "is")) return;
    const either = negated ? null : alternatives(n);
    guarded(either?.whole ?? n, !negated, (from, to) => tested(subject, either?.written ?? type.text, from, to));
  };
  /** Reads the type tests of one arm of a Kotlin `when` that are no expression: those of its subject, and several of one name. */
  const readArmTests = (entry: Node): void => {
    const conditions = entry.namedChildren.filter((c) => c.type === "when_condition");
    const subject = entry.parent?.namedChildren.find((c) => c.type === "when_subject")?.namedChildren[0];
    const arm = entry.namedChildren.find((c) => c.type === "control_structure_body");
    // An `else` tests nothing.
    if (!arm || conditions.length < (subject ? 1 : 2)) return;
    const tests = conditions.map((c) => c.namedChildren.find((t) => t.type === (subject ? "type_test" : "check_expression")));
    const name = subject ?? tests[0]?.namedChildren[0];
    // `is Club ->`, or `is Club, is League ->`: one of them.
    if (tests.every((t) => t?.children.some((c) => c.type === "is") && (subject || t.namedChildren[0]?.text === name?.text))) {
      tested(name, tests.map((t) => t!.namedChildren[subject ? 0 : 1]?.text ?? "").join("|"), startOf(arm), endOf(arm));
    }
    if (!subject) return;
    for (const test of tests) {
      const type = test?.children.some((c) => c.type === "!is") ? test.namedChildren[0]?.text : undefined;
      if (type) guardedArms(entry, false, (from, to) => tested(name, type, from, to));
    }
  };

  const lambdaNames = (lambda: Node): LambdaName[] => {
    const out: LambdaName[] = [];
    if (language === "java") {
      const ps = lambda.childForFieldName("parameters");
      if (!ps) return out;
      if (ps.type === "identifier") out.push({ name: ps.text, type: null });
      else for (const p of ps.namedChildren) {
        if (p.type === "identifier") out.push({ name: p.text, type: null });
        else if (p.type === "formal_parameter") {
          const t = p.childForFieldName("type")?.text;
          out.push({ name: p.childForFieldName("name")?.text ?? "", type: t && t !== "var" ? classOf(t) : null, ...(t && t !== "var" ? { written: t } : {}) });
        }
      }
      return out;
    }
    const ps = lambda.namedChildren.find((c) => c.type === "lambda_parameters");
    if (!ps) return [{ name: "it", type: null }];
    for (const p of ps.namedChildren) {
      if (p.type === "variable_declaration") {
        const t = p.children.find((x) => x.type === "user_type" || x.type === "nullable_type")?.text;
        out.push({ name: p.children.find((x) => x.type === "simple_identifier")?.text ?? "", type: t ? classOf(t) : null, ...(t ? { written: t } : {}) });
      } else if (p.type === "multi_variable_declaration") {
        for (const v of p.namedChildren) out.push({ name: v.children.find((x) => x.type === "simple_identifier")?.text ?? "", type: null, part: true });
      }
    }
    return out;
  };

  /** The receiver text and method a lambda is handed to, null when it is not a plain argument. */
  const lambdaCallee = (lambda: Node): { receiver: string; method: string; node: Node } | null => {
    if (language === "java") {
      const args = lambda.parent;
      const call = args?.parent;
      if (args?.type !== "argument_list" || call?.type !== "method_invocation" || args.namedChildren.length !== 1) return null;
      const object = call.childForFieldName("object");
      const name = call.childForFieldName("name")?.text;
      return object && name ? { receiver: codeText(object), method: name, node: object } : null;
    }
    const call = lambda.parent?.type === "annotated_lambda" ? lambda.parent.parent?.parent : null;
    if (call?.type !== "call_expression") return null;
    const callee = call.child(0);
    if (callee?.type !== "navigation_expression") return null;
    const last = callee.namedChildren[callee.namedChildCount - 1];
    const method = last?.type === "navigation_suffix" ? last.namedChildren.find((c) => c.type === "simple_identifier")?.text : undefined;
    const receiver = callee.child(0);
    return receiver && method ? { receiver: codeText(receiver), method, node: receiver } : null;
  };

  // The names a lambda binds, over the lambda's own extent: a call inside it reads the lambda's binding of a name
  // (typed or not) — never the one another lambda gave `it`, and never the method-wide table's.
  const lambdaScopes = new Map<string, LambdaScope[]>();
  const bindLambda = (lambda: Node): void => {
    const names = lambdaNames(lambda);
    const callee = lambdaCallee(lambda);
    const found = callee ? callbackElement(callee.receiver, callee.method, rootState, rules) : null;
    // A callback of a collection the body does not type: the elements of what its receiver reads — past the steps
    // that keep the element (`repo.findAll().filter(…).doOnNext(c -> …)` reads `repo.findAll()`).
    const open = !found && callee && (rules.callbacks.get(callee.method)?.length ?? 0) > 0 && !(rules.mapCallbacks.has(callee.method) && callee.method !== "forEach");
    // Kotlin `let`/`also` on a call's result: `it` is the receiver's own type, not an element.
    const scoped = !found && !open && callee && language === "kotlin" && (callee.method === "let" || callee.method === "also");
    names.forEach((n, i) => {
      let openHere = !n.type && !!open && !!callee && rules.callbacks.get(callee.method)!.includes(i);
      let type = n.type ?? (found && found.positions.includes(i) ? found.type : null);
      let source: LambdaSource | null = null;
      let resolved = false;
      if (!n.type && callee && (openHere || (scoped && i === 0))) {
        source = openHere ? elementSourceOf(callee.node) : valueSourceOf(callee.node);
        // A name the method declares (`Optional.ofNullable(club)`, `Flux.fromIterable(clubs)`): its declared type.
        const bare = source && /^[A-Za-z_$][\w$]*$/.test(source.from) ? table.get(source.from) : undefined;
        if (source && bare) {
          const held = !source.element ? bare : bare.kind === "coll" ? elementState(bare, rules) : null;
          type = held?.kind === "value" && (source.element || bare.kind === "value") ? held.type : null;
          source = null;
          openHere = false;
          resolved = true;
          bind(n.name, type);
        } else if (source) bindSource(n.name, source);
        else if (openHere) bindFrom(n.name, keptSource(callee.node), null);
        else bind(n.name, null);
      } else if (openHere) bindFrom(n.name, keptSource(callee!.node), null);
      else bind(n.name, type);
      if (n.name) {
        addExtent(lambdaScopes, n.name, {
          type: (openHere || scoped) && !resolved ? null : type,
          ...(source ? { source } : {}),
          handed: lambdaHanded(lambda, names, i),
          from: startOf(lambda),
          to: endOf(lambda),
        });
      }
    });
  };
  /** What a declaration inside a lambda makes of the lambda's own name: a method, field or local of a class body written there. */
  const redeclared = new Map<string, Array<Extent & { handed: LambdaArgument }>>();
  const redeclare = (name: string | null | undefined, type: string | null | undefined, from: Place, within: Node | null | undefined): void => {
    if (!name || !within || !extentAt(lambdaScopes, name, from)) return;
    addExtent(redeclared, name, { handed: type && type !== "var" ? { type } : {}, from, to: endOf(within) });
  };
  /** Reads the names `n` declares over a region of its own; a Kotlin `val`, which counts from its end, is read by `redeclareProperty`. */
  const readRedeclared = (n: Node): void => {
    if (lambdaScopes.size === 0) return;
    const java = language === "java";
    switch (n.type) {
      case "class_body":
        for (const m of n.namedChildren) {
          if (m.type === "property_declaration") for (const [name, type] of kotlinVariables(m)) redeclare(name, type, startOf(n), n);
          else if (m.type === "field_declaration") for (const [name, type] of javaVariables(m)) redeclare(name, type, startOf(n), n);
        }
        break;
      case "local_variable_declaration":
        for (const [name, type] of javaVariables(n)) redeclare(name, type, startOf(n), n.parent);
        break;
      case "formal_parameter":
      case "spread_parameter": {
        const owner = n.parent?.parent;
        if (!java || owner?.type === "lambda_expression") break;
        const spread = n.type === "spread_parameter" ? n.namedChildren.find((c) => c.type === "variable_declarator") : null;
        const type = spread ? null : n.childForFieldName("type")?.text;
        redeclare((spread ?? n).childForFieldName("name")?.text, type ? `${type}${declaratorDimensions(n)}` : null, owner ? startOf(owner) : startOf(n), owner);
        break;
      }
      case "parameter":
        if (n.parent?.type === "function_value_parameters" && n.parent.parent) {
          const type = n.namedChildren.find((c) => c.type !== "simple_identifier")?.text;
          redeclare(n.namedChildren.find((c) => c.type === "simple_identifier")?.text, type, startOf(n.parent.parent), n.parent.parent);
        }
        break;
      case "enhanced_for_statement":
        redeclare(n.childForFieldName("name")?.text, n.childForFieldName("type")?.text, startOf(n), n);
        break;
      case "for_statement":
        if (!java) for (const [name, type] of kotlinVariables(n)) redeclare(name, type, startOf(n), n);
        break;
      case "catch_formal_parameter":
        redeclare(n.childForFieldName("name")?.text, n.namedChildren.find((c) => c.type === "catch_type")?.text, startOf(n), n.parent);
        break;
      case "resource":
        redeclare(n.childForFieldName("name")?.text, n.childForFieldName("type")?.text, startOf(n), n.parent?.parent);
        break;
    }
  };
  const redeclareProperty = (n: Node): void => {
    if (lambdaScopes.size > 0 && n.type === "property_declaration" && n.parent?.type !== "class_body") for (const [name, type] of kotlinVariables(n)) redeclare(name, type, endOf(n), n.parent);
  };
  /** Whether a receiver's error operator hands its function the error: a class of another name may declare one that hands on anything. */
  const handsError = (receiver: ElementState | null): boolean => receiver?.kind !== "value" || ERROR_SOURCES.has(genericParts(receiver.type)?.name ?? receiver.type);
  /** Fields written `this.name` where some lambda binds the name. */
  const passedFields = new Set<string>();
  /** `CallInfo.handed` of each Java method reference, by its position. */
  const references = new Map<string, NonNullable<CallInfo["handed"]>>();
  /**
   * What a method reference is handed, read as a lambda's parameter in its place is (`bindLambda`): the element of a
   * collection the body types, else what the receiver's own chain reads. `{}` where the reference is no lone argument
   * of an operator the rules know. A receiver headed by a name some lambda binds states the count alone.
   */
  const handedTo = (ref: Node): NonNullable<CallInfo["handed"]> => {
    const callee = lambdaCallee(ref);
    if (!callee) return {};
    const { method: by, receiver, node } = callee;
    if (ERROR_CALLBACKS.has(by)) return { by, count: 1, ...(handsError(chainState(receiver, rootState, rules)) ? { type: "Throwable" } : {}) };
    if (SUPPLIER_CALLBACKS.has(by)) return { by, count: 0 };
    const positions = UNCOUNTED_CALLBACKS.has(by) ? undefined : rules.callbacks.get(by);
    if (!positions) return {};
    const count = positions.length;
    const head = /^(?:this\s*\.\s*)?([A-Za-z_$][\w$]*)/.exec(receiver.trim())?.[1];
    // A receiver nothing types may be of a library type that hands on two.
    let unread: { more?: string } = PAIRED_CALLBACKS.has(by) && (!STREAMED.test(receiver) || STREAM_ENDED.test(receiver)) ? { more: "?" } : {};
    if (!head || lambdaBound().has(head)) return { by, count, ...unread };
    const state = chainState(receiver, rootState, rules) ?? chainState(codeText(keptSource(node)), rootState, rules);
    if (state?.kind === "map") return rules.mapCallbacks.has(by) ? { by, count: 2 } : {};
    if (state?.kind === "coll" || state?.kind === "optional") return { by, count, ...(state.elem ? { type: state.elem } : {}) };
    // A local's type arguments are read here alone (`Page<Club> clubs`): its fact names the head only.
    const written = state?.kind === "value" ? javaHandedArguments(state.type) : null;
    if (written?.length === 1) return { by, count, type: written[0]! };
    // Of a type with several type arguments (`KStream<String, Club>`) nothing says which the operator hands on.
    if (state?.kind === "value" && (genericParts(state.type)?.args.length ?? 0) > 1) unread = { more: "?" };
    const source = elementSourceOf(node);
    // `Optional.of(clubs)` holds the collection itself, which a lambda's parameter is not typed as.
    const kept = callParts(keptSource(node));
    const held = kept && !source && WRAP_VALUE.get(codeText(kept.object))?.has(kept.method) ? keptSource(node).childForFieldName("arguments")?.namedChildren : undefined;
    if (held?.length === 1 && isName(held[0]!) && !lambdaBound().has(held[0]!.text)) return { by, count, from: held[0]!.text };
    if (source) return { by, count, ...unread, from: source.from, ...(source.element ? { element: true as const } : {}), ...(source.argTypes ? { argTypes: source.argTypes } : {}) };
    const from = elementSource(keptSource(node)) ?? (isName(keptSource(node)) ? keptSource(node).text : null);
    return { by, count, ...unread, ...(from ? { from, element: true as const } : {}) };
  };
  /**
   * What the parameter `names[i]` of a lambda is, as an argument its body passes on: the type it is written with, else
   * what a method reference in the lambda's place is handed (`handedTo`). A receiver headed by a parameter of a lambda
   * around this one (`groups.forEach(g -> g.forEach(e -> toRow(e)))`) is read through what that parameter is.
   */
  const lambdaHanded = (lambda: Node, names: readonly LambdaName[], i: number): LambdaArgument => {
    const { written, part } = names[i]!;
    if (written) return { type: written };
    const callee = lambdaCallee(lambda);
    if (part || !callee) return {};
    const { method: by, receiver, node } = callee;
    const at = { line: lambda.startPosition.row + 1, column: lambda.startPosition.column };
    const outerOf = (name: string): LambdaArgument | undefined => argumentAt(name, at);
    const stateOf = (name: string): ElementState | undefined => {
      const outer = outerOf(name);
      return outer ? (outer.from ? undefined : stateOfType(outer.type, rules) ?? undefined) : rootState(name);
    };
    const scoped = rules.valueCallbacks.has(by);
    const state = chainState(receiver, stateOf, rules) ?? (scoped ? null : chainState(codeText(keptSource(node)), stateOf, rules));
    const positions = scoped ? [0] : UNCOUNTED_CALLBACKS.has(by) ? undefined : rules.callbacks.get(by);
    if (state?.kind === "map" && !scoped) return names.length === 2 && rules.mapCallbacks.has(by) ? stated(i === 0 ? state.key : state.elem) : {};
    if (ERROR_CALLBACKS.has(by)) return i === 0 && handsError(state) ? { type: "Throwable" } : {};
    if (!positions?.includes(i)) return names.length === 2 && i < 2 && PAIRED_CALLBACKS.has(by) ? pairHanded(node, i) : {};
    if (scoped) {
      if (state) return state.kind === "value" ? stated(state.type) : {};
      const path = elementSource(node);
      const source = valueSourceOf(node) ?? (path ? { from: path, element: false } : null);
      return source ? throughOuter(source, outerOf) : {};
    }
    if (names.length === 2 && PAIRED_CALLBACKS.has(by) && state?.kind !== "coll") return pairHanded(node, i);
    if (state?.kind === "coll" || state?.kind === "optional") return stated(state.elemState ? undefined : state.elem);
    const page = state?.kind === "value" ? javaHandedArguments(state.type) : null;
    if (page?.length === 1) return stated(page[0]);
    const kept = keptSource(node);
    const head = isName(kept) ? kept.text : null;
    // The elements of what the outer lambda is handed, or of what a call on it returns.
    if (head && outerOf(head)) return throughOuter({ from: head, element: true }, outerOf);
    const root = /^[A-Za-z_$][\w$]*/.exec(receiver.trim())?.[0];
    if (!head && root && outerOf(root)) {
      const from = elementSource(kept);
      const source = elementSourceOf(node) ?? (from ? { from, element: true } : null);
      return source ? throughOuter(source, outerOf) : {};
    }
    const { type, from, element, argTypes } = handedTo(lambda);
    if (type) return stated(type);
    return from ? throughOuter({ from, element: !!element, ...(argTypes ? { argTypes } : {}) }, outerOf) : {};
  };
  const stated = (type: string | undefined): LambdaArgument => (type ? { type } : {});
  /** One of the two arguments an operator of a type the body does not state hands on (`league.byName().forEach((name, club) -> …)`): a map's key or value. */
  const pairHanded = (node: Node, nth: number): LambdaArgument => {
    const from = elementSource(node) ?? (isName(node) ? node.text : null);
    const head = from ? /^(?:this\.)?([A-Za-z_$][\w$]*)/.exec(from)?.[1] : undefined;
    return from && head && !lambdaBound().has(head) ? { from, element: true, nth } : {};
  };
  /** A source headed by a name an outer lambda binds, spelled on what that lambda is handed; nothing where that is not known. */
  const throughOuter = (source: LambdaSource, outerOf: (name: string) => LambdaArgument | undefined): LambdaArgument => {
    const { from, element, argTypes } = source;
    const facts = { ...(element ? { element: true as const } : {}), ...(argTypes ? { argTypes } : {}) };
    const head = /^[A-Za-z_$][\w$]*/.exec(from)?.[0];
    const outer = head ? outerOf(head) : undefined;
    if (!head || !outer) return head && lambdaBound().has(head) ? {} : { from, ...facts };
    if (outer.nth !== undefined || argTypes) return {};
    if (!outer.from) return outer.type ? { type: outer.type, from, ...facts } : {};
    const base = outer.element ? `${outer.from}.${ELEMENT_HOP}()` : outer.from;
    return { ...(outer.type ? { type: outer.type } : {}), from: `${base}${from.slice(head.length)}`, ...facts, ...(outer.argTypes ? { argTypes: outer.argTypes } : {}) };
  };
  /** The innermost lambda scope around a call that binds `name`; undefined when no lambda binds it there. */
  const scopeAt = (name: string, call: Pick<CallInfo, "line" | "column">): LambdaScope | undefined =>
    call.column === undefined ? undefined : extentAt(lambdaScopes, name, [call.line - 1, call.column]);
  /** What `name` is at a call where a lambda around it binds the name: what a nearer declaration or type test makes of it, else what the lambda is handed. */
  const argumentAt = (name: string, call: Pick<CallInfo, "line" | "column">): LambdaArgument | undefined => {
    const scope = scopeAt(name, call);
    if (!scope) return undefined;
    const at: Place = [call.line - 1, call.column!];
    const nearer = extentAt(redeclared, name, at);
    const bound = nearer && notAfter(scope.from, nearer.from) ? nearer : scope;
    let test: TypeTest | undefined;
    for (const t of typeTests.get(name) ?? []) {
      if (notAfter(bound.from, t.from) && notAfter(t.from, at) && notAfter(at, t.to) && (!test || notAfter(test.from, t.from))) test = t;
    }
    return test ? (test.written ? { type: test.written } : {}) : bound.handed;
  };
  /** The type the innermost lambda around a call gives `name`; undefined when no lambda binds it there. */
  const scopedType = (name: string, call: CallInfo): string | null | undefined => {
    const best = scopeAt(name, call);
    return best ? best.type : undefined;
  };

  // The operators whose lambda parameter is an element a chain declares, and the ones that hand on a value of the
  // lambda's own body: `repo.findAll().map(c -> c.league()).forEach(l -> l.relegate())` — `l` is what
  // `Club.league()` declares, read through the element hop `repo.findAll().@element().league()`.
  /** A Kotlin `x!!` is `x`. */
  const unbang = (node: Node): Node => (language === "kotlin" && node.type === "postfix_expression" && node.text.endsWith("!!") ? node.child(0) ?? node : node);
  const callParts = (node: Node): { object: Node; method: string; lambda: Node | null } | null => {
    if (language === "java") {
      if (node.type !== "method_invocation") return null;
      const object = node.childForFieldName("object");
      const method = node.childForFieldName("name")?.text;
      const args = node.childForFieldName("arguments")?.namedChildren ?? [];
      const arg = args.length === 1 ? args[0]! : null;
      return object && method ? { object, method, lambda: arg && (arg.type === "lambda_expression" || arg.type === "method_reference") ? arg : null } : null;
    }
    if (node.type !== "call_expression") return null;
    const callee = node.child(0);
    if (callee?.type !== "navigation_expression") return null;
    const last = callee.namedChildren[callee.namedChildCount - 1];
    const method = last?.type === "navigation_suffix" ? last.namedChildren.find((c) => c.type === "simple_identifier")?.text : undefined;
    const object = callee.child(0) ? unbang(callee.child(0)!) : null;
    const suffix = node.children.find((c) => c.type === "call_suffix");
    const lambda = suffix?.namedChildren.find((c) => c.type === "annotated_lambda")?.namedChildren.find((c) => c.type === "lambda_literal") ?? null;
    return object && method ? { object, method, lambda } : null;
  };
  /**
   * The expression a lambda hands on: a Java expression body, a Kotlin lambda's one statement, or — for a Java block
   * body — what every `return` of the block (the lambda's own, not a nested lambda's or class's) writes, when each
   * writes the same call chain.
   */
  const lambdaResult = (lambda: Node): Node | null => {
    if (language !== "java") {
      const statements = lambda.namedChildren.find((c) => c.type === "statements");
      return statements?.namedChildren.length === 1 ? statements.namedChildren[0]! : null;
    }
    const body = lambda.childForFieldName("body");
    if (body?.type !== "block") return body;
    const returned: Node[] = [];
    let unread = false;
    const walk = (n: Node): void => {
      for (const c of n.namedChildren) {
        if (c.type === "lambda_expression" || c.type === "class_body") continue;
        if (c.type !== "return_statement") walk(c);
        else if (c.namedChildren[0]) returned.push(c.namedChildren[0]);
        else unread = true;
      }
    };
    walk(body);
    const texts = new Set(returned.map((r) => callChainText(r, language) ?? ""));
    return !unread && returned.length > 0 && texts.size === 1 && !texts.has("") ? returned[0]! : null;
  };
  /** What a lambda or method reference hands on: the call chain its body is on its parameter, and the class a reference names. */
  const lambdaTail = (lambda: Node): { tail: string; named?: string } | null => {
    if (lambda.type === "method_reference") {
      const parts = lambda.namedChildren;
      const target = parts[0]?.text.replace(/\s+/g, "");
      const member = parts.length === 2 ? parts[1]!.text : null;
      return target && member && /^[A-Z]\w*$/.test(target) && /^[A-Za-z_]\w*$/.test(member) ? { tail: `${member}()`, named: target } : null;
    }
    const names = lambdaNames(lambda);
    if (names.length !== 1 || !names[0]!.name) return null;
    const body = lambdaResult(lambda);
    const text = body ? callChainText(body, language) : null;
    const head = `${names[0]!.name}.`;
    return text && text.startsWith(head) && text.length > head.length ? { tail: text.slice(head.length) } : null;
  };
  /** The parameter a lambda handed an element of `node`'s result gets: peeled of the steps that keep the element, then the chain's own source. */
  const elementSourceOf = (node: Node | null | undefined, depth = 0): LambdaSource | null => {
    if (!node || depth > 6) return null;
    const n = keptSource(unbang(node));
    const step = callParts(n);
    if (step?.lambda && (MAP_LIKE.has(step.method) || FLATMAP_LIKE.has(step.method))) {
      const element = FLATMAP_LIKE.has(step.method);
      const lt = lambdaTail(step.lambda);
      // `ids.flatMap(id -> repo.findById(id))`: a body that is a call on no parameter hands on that call's result.
      if (!lt) {
        const body = bodyCallSource(step.lambda);
        return body ? { ...body, element } : null;
      }
      const base = elementSourceOf(step.object, depth + 1);
      if (!base || (lt.named && !base.element)) return null;
      const value = base.element ? `${base.from}.${ELEMENT_HOP}(${lt.named ?? ""})` : base.from;
      return { from: `${value}.${lt.tail}`, element, ...(base.argTypes ? { argTypes: base.argTypes } : {}) };
    }
    const wrapped = wrappedSourceOf(n, depth);
    if (wrapped !== undefined) return wrapped;
    // A collection the method declares (`clubs.stream()`, peeled to `clubs`): its elements.
    if (isName(n)) {
      if (table.get(n.text)?.kind === "coll" && !lambdaBound().has(n.text)) return { from: n.text, element: true };
      // A Kotlin extension's bare name the body binds nowhere is a member of its receiver (`fun Tab.model() = items.map { … }`).
      return extensionReceiver && !table.has(n.text) && !lambdaBound().has(n.text) && !bodyDeclared().has(n.text) ? { from: `this.${n.text}`, element: true } : null;
    }
    const from = elementSource(n);
    return from ? { from, element: true, ...headArgTypes(n) } : null;
  };
  const isName = (n: Node): boolean => n.type === "identifier" || n.type === "simple_identifier";
  /**
   * The source of `Optional.ofNullable(club)` / `Mono.just(club.league())` (the value handed in) and of
   * `Flux.fromIterable(clubs)` (its elements); undefined for any other node, null when the argument cannot be read.
   */
  const wrappedSourceOf = (n: Node, depth: number): LambdaSource | null | undefined => {
    const step = callParts(n);
    const owner = step ? codeText(step.object) : undefined;
    if (!step || !owner || step.lambda) return undefined;
    const value = WRAP_VALUE.get(owner)?.has(step.method);
    if (!value && !WRAP_ELEMENTS.get(owner)?.has(step.method)) return undefined;
    const args = language === "java"
      ? n.childForFieldName("arguments")?.namedChildren ?? []
      : n.children.find((c) => c.type === "call_suffix")?.namedChildren.find((c) => c.type === "value_arguments")?.namedChildren ?? [];
    if (args.length !== 1) return null;
    const arg = unbang(language === "kotlin" ? args[0]!.namedChildren[0] ?? args[0]! : args[0]!);
    if (!value) return elementSourceOf(arg, depth + 1);
    if (isName(arg)) return table.get(arg.text)?.kind === "value" && !lambdaBound().has(arg.text) ? { from: arg.text, element: false } : null;
    const from = callChainText(arg, language);
    return from ? { from, element: false, ...headArgTypes(arg) } : null;
  };
  /**
   * The call a lambda's one-expression body is, as `localTypes[].from` spells it, when its head is no name a lambda of
   * the method binds (that name is typed only inside its own lambda): a bare call, `this.x()`, a class's static call, or
   * a call on a parameter, field or local of the method.
   */
  const bodyCallSource = (lambda: Node): { from: string; argTypes?: Array<string | null> } | null => {
    if (lambda.type === "method_reference") return null;
    const body = lambdaResult(lambda);
    const call = body ? unbang(body) : null;
    const text = call ? callChainText(call, language) : null;
    const head = text ? /^[A-Za-z_$][\w$]*/.exec(text)?.[0] : undefined;
    if (!call || !text || !head || lambdaBound().has(head)) return null;
    return { from: text, ...headArgTypes(call) };
  };
  /** The class literals handed to the first call of the chain `node` is (`client.fetch(Club.class, id).next()` → `["Club", null]`). */
  const headArgTypes = (node: Node): { argTypes?: Array<string | null> } => {
    let cur = node;
    for (let guard = 0; guard < 32; guard++) {
      let inner: Node | null | undefined = null;
      if (language === "java" && cur.type === "method_invocation") inner = cur.childForFieldName("object");
      else if (language === "kotlin" && cur.type === "call_expression") {
        const callee = cur.child(0);
        inner = callee?.type === "navigation_expression" ? callee.child(0) : null;
      }
      inner = inner ? unbang(inner) : null;
      if (!inner || (inner.type !== "method_invocation" && inner.type !== "call_expression")) break;
      cur = inner;
    }
    const argTypes = classLiteralArgTypes(cur);
    return argTypes ? { argTypes } : {};
  };
  /** A Kotlin extension function: its receiver is the implicit `this` of its body. */
  const extensionReceiver = language === "kotlin" && params.some((p) => p.isReceiver);
  /** The names the body declares (`val`/`var`, a `for` variable, a destructuring), read once. */
  let declaredInBody: Set<string> | null = null;
  const bodyDeclared = (): Set<string> => {
    if (declaredInBody) return declaredInBody;
    const out = new Set<string>(params.map((p) => p.name));
    const walk = (n: Node): void => {
      if (n.type === "variable_declaration" || n.type === "multi_variable_declaration") {
        for (const c of n.namedChildren) if (c.type === "simple_identifier") out.add(c.text);
      }
      for (const c of n.namedChildren) walk(c);
    };
    walk(body);
    return (declaredInBody = out);
  };
  /** Every name a lambda of the method binds (`it` included), read once. */
  let boundByLambdas: Set<string> | null = null;
  const lambdaBound = (): Set<string> => {
    if (boundByLambdas) return boundByLambdas;
    const out = new Set<string>(["it"]);
    const walk = (n: Node): void => {
      if (n.type === "lambda_expression" || n.type === "lambda_literal") for (const p of lambdaNames(n)) if (p.name) out.add(p.name);
      for (const c of n.namedChildren) walk(c);
    };
    walk(body);
    return (boundByLambdas = out);
  };
  /** The parameter a Kotlin `let`/`also` lambda gets: the value of the call its receiver is, through earlier `let`s. */
  const valueSourceOf = (node: Node | null | undefined, depth = 0): LambdaSource | null => {
    if (!node || depth > 6) return null;
    node = unbang(node);
    const step = callParts(node);
    if (step?.lambda && (step.method === "let" || step.method === "also")) {
      const base = valueSourceOf(step.object, depth + 1);
      if (!base || step.method === "also") return base;
      const lt = lambdaTail(step.lambda);
      return lt && !lt.named ? { from: `${base.from}.${lt.tail}`, element: false, ...(base.argTypes ? { argTypes: base.argTypes } : {}) } : null;
    }
    const from = callChainText(node, language);
    return from ? { from, element: false, ...headArgTypes(node) } : null;
  };

  /** The call a chain's element comes from: trailing element-keeping operators (`filter`, `stream`, `doOnNext`) peeled off. */
  const keptSource = (node: Node): Node => {
    let cur = node;
    for (let guard = 0; guard < 16; guard++) {
      let inner: Node | null = null;
      let name: string | undefined;
      if (language === "java" && cur.type === "method_invocation") {
        inner = cur.childForFieldName("object");
        name = cur.childForFieldName("name")?.text;
      } else if (language === "kotlin" && cur.type === "call_expression") {
        const callee = cur.child(0);
        const last = callee?.type === "navigation_expression" ? callee.namedChildren[callee.namedChildCount - 1] : undefined;
        name = last?.type === "navigation_suffix" ? last.namedChildren.find((c) => c.type === "simple_identifier")?.text : undefined;
        inner = callee?.type === "navigation_expression" ? callee.child(0) : null;
      }
      if (!inner || !name || !(rules.keeps.has(name) || peeledOperator(name, language))) return cur;
      // `clubs.iterator().next()` is an element, not the Flux-to-Mono step of that name.
      if (JAVA_REACTIVE_PICKS.has(name) && /\b(?:list)?[iI]terator\s*\(\s*\)$/.test(codeText(inner))) return cur;
      cur = inner;
    }
    return cur;
  };

  const regionOf = (check: Node): Node | null => {
    // `if (o is Car) { … }` / `if (a && o is Car) { … }`: the consequence.
    let cond: Node = check;
    while (cond.parent && cond.parent.type === "conjunction_expression") cond = cond.parent;
    const parent = cond.parent;
    if (parent?.type === "if_expression") {
      const body = parent.namedChildren.find((c) => c.type === "control_structure_body");
      return body && body.startIndex > cond.startIndex ? body : null;
    }
    return null;
  };

  const visit = (n: Node): void => {
    readRedeclared(n);
    switch (n.type) {
      case "local_variable_declaration": {
        const type = n.childForFieldName("type")?.text;
        for (const d of n.namedChildren) {
          if (d.type !== "variable_declarator") continue;
          const name = d.childForFieldName("name")?.text;
          const value = d.childForFieldName("value");
          const built = type === "var" ? collectionInitializerType(value, language) : null;
          if (type && type !== "var") setState(name, type);
          else if (built) setState(name, built);
          else bindChain(name, value);
        }
        break;
      }
      case "enhanced_for_statement": {
        const type = n.childForFieldName("type")?.text;
        const name = n.childForFieldName("name")?.text;
        const iterable = n.childForFieldName("value");
        if (type === "var") {
          if (!bindEntry(name, iterable)) bindFrom(name, iterable, iterable ? loopElement(codeText(iterable), rootState, rules) : null);
        } else if (type) bindEntry(name, null, type);
        break;
      }
      case "lambda_expression":
      case "lambda_literal":
        bindLambda(n);
        break;
      case "method_reference":
        references.set(`${n.startPosition.row + 1}:${n.startPosition.column}`, { ...handedTo(n), ...(THROUGH_TYPE.test(codeText(n)) ? { throughType: true as const } : {}) });
        break;
      case "field_access": {
        // `this.grade` handed on states its name alone (`javaArgKind`), which a lambda's `grade` around it is not.
        const field = n.childForFieldName("object")?.type === "this" ? n.childForFieldName("field")?.text : undefined;
        if (field && lambdaScopes.has(field)) passedFields.add(field);
        break;
      }
      case "instanceof_expression": {
        const named = n.namedChildren;
        if (named.length === 3) bind(named[2]!.text, classOf(named[1]!.text));
        break;
      }
      case "type_pattern": {
        const named = n.namedChildren;
        if (named.length === 2) bind(named[1]!.text, classOf(named[0]!.text));
        break;
      }
      case "catch_formal_parameter": {
        const types = n.namedChildren.find((c) => c.type === "catch_type")?.namedChildren ?? [];
        bind(n.childForFieldName("name")?.text, types.length === 1 ? classOf(types[0]!.text) : null);
        break;
      }
      case "resource": {
        const type = n.childForFieldName("type")?.text;
        const name = n.childForFieldName("name")?.text;
        if (name && type && type !== "var") bind(name, classOf(type));
        break;
      }
      // Kotlin.
      case "property_declaration": {
        if (language !== "kotlin") break;
        const holder = n.children.find((c) => c.type === "variable_declaration");
        const name = holder?.children.find((c) => c.type === "simple_identifier")?.text;
        const type = holder?.children.find((c) => c.type === "user_type" || c.type === "nullable_type")?.text;
        const eq = n.children.findIndex((c) => c.type === "=");
        const init = eq >= 0 ? n.children[eq + 1] : n.namedChildren[n.namedChildren.length - 1]?.type === "variable_declaration" ? null : n.namedChildren[n.namedChildren.length - 1];
        if (type) setState(name, type);
        else if (init && init !== holder) {
          const built = collectionInitializerType(init, language);
          if (built) setState(name, built);
          else bindChain(name, init);
        }
        break;
      }
      case "for_statement": {
        if (language !== "kotlin") break;
        const decl = n.namedChildren.find((c) => c.type === "variable_declaration" || c.type === "multi_variable_declaration");
        const iterable = decl ? n.namedChildren[n.namedChildren.indexOf(decl) + 1] : null;
        if (!decl) break;
        const nameOf = (v: Node): string | undefined => v.children.find((x) => x.type === "simple_identifier")?.text;
        if (decl.type === "variable_declaration") {
          const t = decl.children.find((x) => x.type === "user_type" || x.type === "nullable_type")?.text;
          if (!(t ? bindEntry(nameOf(decl), null, t) : bindEntry(nameOf(decl), iterable))) {
            bindFrom(nameOf(decl), iterable, t ? classOf(t) : iterable ? loopElement(codeText(iterable), rootState, rules) : null);
          }
        } else {
          // `for ((club, player) in roster)`, `roster.entries`, `clubs.withIndex()`: a pair per step — a map's key and
          // value, an index and its element.
          const vars = decl.namedChildren;
          const text = iterable ? codeText(iterable).trim() : "";
          const indexed = /^([\s\S]+?)\.withIndex\(\)$/.exec(text);
          const entries = /^([\s\S]+?)\.entries$/.exec(text);
          const state = text ? chainState(indexed?.[1] ?? entries?.[1] ?? text, rootState, rules) : null;
          const classOfElem = (t: string | undefined): string | null => (t ? rules.classOf(t) : null);
          vars.forEach((v, i) => {
            let type: string | null = null;
            if (vars.length === 2 && state?.kind === "map" && !indexed) type = classOfElem(i === 0 ? state.key : state.elem);
            else if (vars.length === 2 && state?.kind === "coll" && indexed && i === 1) type = classOfElem(state.elem);
            bind(nameOf(v), type);
          });
        }
        break;
      }
      case "catch_block": {
        if (language !== "kotlin") break;
        const name = n.children.find((c) => c.type === "simple_identifier")?.text;
        const type = n.children.find((c) => c.type === "user_type")?.text;
        bind(name, type ? classOf(type) : null);
        break;
      }
      case "as_expression":
        readTypeTest(n);
        break;
      case "check_expression": {
        readTypeTest(n);
        if (language !== "kotlin" || n.children.some((c) => c.type === "!is")) break;
        const subject = n.namedChildren[0];
        const type = n.namedChildren.find((c) => c.type === "user_type")?.text;
        const cls = type ? classOf(type) : null;
        const region = regionOf(n);
        if (subject?.type === "simple_identifier" && cls && region) {
          const list = narrowed.get(subject.text) ?? [];
          list.push({ type: cls, region, from: startOf(region), to: endOf(region) });
          narrowed.set(subject.text, list);
        }
        break;
      }
      case "if_expression": {
        // `if (x !is Club) return` — and `if (x !is Club || stale) throw …` — leaves `x` a `Club` for the rest of the block.
        if (language !== "kotlin" || n.children.some((c) => c.type === "else")) break;
        const parent = n.parent;
        const bodyNode = n.namedChildren.find((c) => c.type === "control_structure_body");
        const cond = n.namedChildren[0];
        if (!parent || !bodyNode || !cond || cond === bodyNode || !endsInJump(bodyNode)) break;
        const arms: Node[] = [];
        const flatten = (c: Node): void => {
          if (c.type === "disjunction_expression") for (const k of c.namedChildren) flatten(k);
          else arms.push(c);
        };
        flatten(cond);
        for (const arm of arms) {
          if (arm.type !== "check_expression" || !arm.children.some((c) => c.type === "!is")) continue;
          const subject = arm.namedChildren[0];
          const type = arm.namedChildren.find((c) => c.type === "user_type")?.text;
          const cls = type ? classOf(type) : null;
          if (subject?.type !== "simple_identifier" || !cls) continue;
          const list = narrowed.get(subject.text) ?? [];
          list.push({
            type: cls,
            region: { startIndex: n.endIndex, endIndex: parent.endIndex },
            from: endOf(n),
            to: endOf(parent),
          });
          narrowed.set(subject.text, list);
        }
        break;
      }
      case "when_entry": {
        if (language !== "kotlin") break;
        readArmTests(n);
        const condition = n.namedChildren.find((c) => c.type === "when_condition");
        const whenSubject = n.parent?.namedChildren.find((c) => c.type === "when_subject")?.namedChildren[0];
        // A subject-less `when { x is Club -> … }`: the entry's own condition is the test and names the subject.
        const single = n.namedChildren.filter((c) => c.type === "when_condition").length === 1;
        const own = whenSubject || !single ? undefined : condition?.namedChildren.find((c) => c.type === "check_expression");
        const test = own ?? condition?.namedChildren.find((c) => c.type === "type_test");
        const subject = whenSubject ?? own?.namedChildren[0];
        const type = test?.namedChildren.find((c) => c.type === "user_type")?.text;
        const cls = type ? classOf(type) : null;
        const region = n.namedChildren.find((c) => c.type === "control_structure_body");
        if (test && !test.children.some((c) => c.type === "!is") && subject?.type === "simple_identifier" && cls && region) {
          const list = narrowed.get(subject.text) ?? [];
          list.push({ type: cls, region, from: startOf(region), to: endOf(region) });
          narrowed.set(subject.text, list);
        }
        break;
      }
    }
    for (const c of n.children) visit(c);
    redeclareProperty(n);
  };
  visit(body);
  // A name bound to different entry types, or to anything else too, is no entry at a call that cannot say which.
  for (const [name, states] of entryBinds) if (states.size > 1 || (binders.get(name)?.size ?? 0) > 1) table.delete(name);

  // A name narrowed by `is`: typed when no receiver use of it lies outside the narrowing regions.
  for (const [name, regions] of narrowed) {
    const types = new Set(regions.map((r) => r.type));
    if (types.size !== 1 || binders.has(name)) continue;
    let leaks = false;
    const scan = (n: Node): void => {
      if (leaks) return;
      if (n.type === "navigation_expression" && n.child(0)?.type === "simple_identifier" && n.child(0)!.text === name) {
        const at = n.startIndex;
        if (!regions.some((r) => at >= r.region.startIndex && at < r.region.endIndex)) leaks = true;
      }
      for (const c of n.children) scan(c);
    };
    scan(body);
    if (!leaks) bind(name, [...types][0]!);
  }

  // A name one lambda types and another binds from a collection the body does not type gets no method-wide type:
  // each lambda's own scope still types its calls.
  const seenFrom = new Set<string>();
  const fromOnly = fromElements.filter((f) => {
    const key = `${f.name}\0${f.from}\0${f.element ? 1 : 0}`;
    if (binders.has(f.name) || seenFrom.has(key)) return false;
    seenFrom.add(key);
    return true;
  });
  for (const f of fromElements) binders.get(f.name)?.add(null);
  const locals: LocalType[] = [];
  for (const [name, types] of binders) {
    if (types.size === 1) {
      const t = [...types][0];
      if (t) locals.push({ name, type: t });
    }
  }
  locals.push(...fromOnly);
  /** The type of the innermost `is` region around the call that narrows `name`, when several arms or a use outside keep no method-wide type. */
  const narrowedAt = (name: string, call: CallInfo): string | null => {
    const regions = narrowed.get(name);
    if (!regions || binders.has(name) || call.column === undefined) return null;
    const at: Place = [call.line - 1, call.column];
    let best: (typeof regions)[number] | undefined;
    for (const r of regions) {
      if (!notAfter(r.from, at) || !notAfter(at, r.to)) continue;
      if (!best || (notAfter(best.from, r.from) && notAfter(r.to, best.to))) best = r;
    }
    return best?.type ?? null;
  };
  const receiverOf = (call: CallInfo): string | null => {
    if (call.receiverType) return null;
    const split = splitCallName(call.name);
    if (!split) return null;
    if (/^[A-Za-z_$][\w$]*$/.test(split.receiver)) return scopedType(split.receiver, call) ?? narrowedAt(split.receiver, call);
    // `en.value.reload()`: a property read off a map entry has no brackets; only a root the body states a type for goes on.
    if (!/[([]/.test(split.receiver) && !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(split.receiver)) return null;
    return valueOfChain(split.receiver, split.receiver.startsWith("this.") ? memberState : rootState, rules);
  };
  const sourceFact = ({ from, element, argTypes }: LambdaSource): NonNullable<CallInfo["receiverFrom"]> => ({ from, ...(element ? { element: true as const } : {}), ...(argTypes ? { argTypes } : {}) });
  const receiverFromOf = (call: CallInfo): NonNullable<CallInfo["receiverFrom"]> | null => {
    if (call.receiverType) return null;
    const split = splitCallName(call.name);
    if (!split || !/^[A-Za-z_$][\w$]*$/.test(split.receiver)) return null;
    const source = scopeAt(split.receiver, call)?.source;
    return source ? sourceFact(source) : null;
  };
  const headOf = (call: CallInfo): NearerReceiver | null => {
    const head = receiverHead(call.name);
    if (!head) return null;
    const scope = scopeAt(head, call);
    if (scope?.type) return { type: scope.type };
    if (scope) return scope.source ? sourceFact(scope.source) : null;
    const held = locals.filter((l) => l.name === head);
    if (held.length !== 1) return null;
    const { type, from, element, argTypes } = held[0]!;
    return type ? { type } : from ? { from, ...(element ? { element } : {}), ...(argTypes ? { argTypes } : {}) } : null;
  };
  const narrowedOf = (call: CallInfo): string | null => {
    if (call.receiverType) return null;
    const split = splitCallName(call.name);
    if (!split || !/^[A-Za-z_$][\w$]*$/.test(split.receiver) || scopedType(split.receiver, call) !== undefined) return null;
    return narrowedAt(split.receiver, call);
  };
  const argumentOf = (name: string, call: CallInfo): LambdaArgument | undefined => {
    const handed = argumentAt(name, call);
    return handed && passedFields.has(name) ? {} : handed;
  };
  for (const tests of ownTests.values()) tests.sort((a, b) => a.from[0] - b.from[0] || a.from[1] - b.from[1]);
  const testsOf = (name: string): readonly TypeTest[] | undefined => ownTests.get(name);
  const handedOf = (call: CallInfo): NonNullable<CallInfo["handed"]> | null => (call.argCount === undefined ? references.get(`${call.line}:${call.column}`) ?? null : null);
  return locals.length > 0 || references.size > 0 || /[([]/.test(body.text) ? { locals, receiverOf, receiverFromOf, headOf, ...(lambdaScopes.size > 0 ? { argumentOf } : {}), ...(ownTests.size > 0 ? { testsOf } : {}), ...(references.size > 0 ? { handedOf } : {}), ...(narrowed.size > 0 ? { narrowedOf } : {}) } : null;
}

/** The end of what runs only after a Kotlin expression did: the rest of its block, or of the operand, argument or arm that may not run at all. */
function endOfRest(node: Node): Place {
  let at = node;
  for (let parent = at.parent; parent; at = parent, parent = at.parent) {
    if (KOTLIN_RUNS.has(parent.type)) return endOf(parent);
    if (SHORT_CIRCUITS.has(parent.type) && parent.namedChildren[0]?.id !== at.id) return endOf(parent);
    // `x?.sign(p as Club)`: the arguments of a safe call.
    if (at.type === "call_suffix" && parent.child(0)?.type === "navigation_expression" && parent.child(0)!.namedChildren.at(-1)?.children.some((c) => c.type === "?.")) return endOf(parent);
  }
  return endOf(at);
}

/** A Kotlin branch body that always leaves the block: its last statement is a `return`, `throw`, `break` or `continue`. */
function endsInJump(body: Node): boolean {
  let last: Node | undefined = body.namedChildren[body.namedChildren.length - 1];
  if (last?.type === "statements") last = last.namedChildren[last.namedChildren.length - 1];
  return last?.type === "jump_expression";
}

/**
 * `val h = Handler(); h(1)`: calling a value of a class type runs its `operator fun invoke`. A bare call of a name
 * the body, the parameters or the class state to be a class type is also reported as a call of `<name>.invoke` — the
 * linker resolves it on the declared type, and a type with no such member links nothing.
 */
export function kotlinInvokeCalls(
  method: Node,
  params: readonly ParamInfo[],
  localTypes: readonly LocalType[],
  calls: readonly CallInfo[],
): CallInfo[] {
  if (!calls.some((c) => /^[a-z_]\w*$/.test(c.name))) return [];
  const typed = new Map<string, string>();
  for (const [name, type] of memberTypes(method, "kotlin")) if (classOf(type) && !KOTLIN_RULES.parseType(type)) typed.set(name, type);
  for (const p of params) if (p.type && classOf(p.type) && !KOTLIN_RULES.parseType(p.type)) typed.set(p.name, p.type);
  for (const l of localTypes) if (l.type && classOf(l.type) && !KOTLIN_RULES.parseType(l.type)) typed.set(l.name, l.type);
  const out: CallInfo[] = [];
  for (const c of calls) {
    if (c.passed || c.read || !typed.has(c.name)) continue;
    out.push({ ...c, name: `${c.name}.invoke` });
  }
  return out;
}
