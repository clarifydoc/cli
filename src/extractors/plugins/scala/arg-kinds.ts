import type { TSNode } from "../../../parsers/parser-manager.js";
import type { CallArguments } from "../shared/regex-base.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { codeOf } from "../shared/code-lines.js";
import { escapeRegex } from "../shared/path-utils.js";
import { argumentChain, generatorBinding } from "./value-chains.js";

/**
 * What a Scala call passes (`CallInfo.argCount` / `argKinds` / `argLists`) and how a declared type folds to the key the overload
 * chooser compares it with (`calls.overloadTypeKey`). One look at each argument's node type, never a walk into it; what binds
 * a variable is looked for among the nodes around the call.
 */

/** A spread argument (`xs: _*`, Scala 3 `xs*`): the kind only a repeated parameter takes (`SPREAD_KIND` in core's overload-args.ts). */
const SPREAD_KIND = "*";

/** Scala's value types, the top types and `Unit` (which takes a value of any type, discarded) → the chooser's keys. */
const VALUE_KEYS: Readonly<Record<string, string>> = {
  Int: "int", Long: "long", Short: "short", Byte: "byte", Float: "float", Double: "double", Char: "char", Boolean: "boolean",
  String: "string", Any: "object", AnyRef: "object", AnyVal: "object", Object: "object", Unit: "object",
};

/** `A => B` / `(A, B) => C` / `() => Unit` → `->N:value|void`; null for a type that is no function type. */
function functionKey(type: string): string | null {
  let depth = 0;
  let arrow = -1;
  for (let i = 0; i < type.length - 1 && arrow < 0; i++) {
    const ch = type[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === "=" && type[i + 1] === ">" && depth === 0) arrow = i;
  }
  if (arrow <= 0) return null;
  const head = type.slice(0, arrow).trim().replace(/^\((.*)\)$/s, "$1").trim();
  return `->${head === "" ? 0 : splitTopLevel(head, { brackets: "()[]", quotes: "", tail: "keep" }).length}:${type.slice(arrow + 2).trim() === "Unit" ? "void" : "value"}`;
}

/**
 * `String` → `string`, `scala.Int` → `int`, `Either[Throwable, _]` → `Either`, `A => B` → `->1:value`, a by-name `=> T` and a
 * repeated `T*` → `T`'s key. `Unit` is the top type's: a value of any type is discarded where one is expected (`stop { m }`
 * on `body: => Unit`).
 */
export function scalaOverloadTypeKey(type: string): string {
  if (/^->/.test(type)) return type;
  const written = type.trim();
  if (written.startsWith("=>")) return scalaOverloadTypeKey(written.slice(2));
  const fn = functionKey(written);
  if (fn) return fn;
  const name = written.replace(/\*$/, "").replace(/\[.*$/s, "").trim().split(".").pop()!;
  return VALUE_KEYS[name] ?? name;
}

/** The standard library's types no argument list can be handed to: none has an `apply` of its own (a `String` has, `"late"(0)`). */
const NEVER_APPLIED: ReadonlySet<string> = new Set([
  "Unit", "Nothing", "Null", "Int", "Long", "Short", "Byte", "Float", "Double", "Char", "Boolean", "BigInt", "BigDecimal",
  "Option", "Some", "None", "Either", "Left", "Right", "Try", "Success", "Failure", "Future", "Iterator",
]);

/** Whether a declared result takes no argument list (`calls.resultApplication.never`): a value type, an `Option`, a tuple. */
export function scalaResultNeverApplied(type: string): boolean {
  const written = type.trim();
  if (functionKey(written)) return false;
  return written.startsWith("(") || NEVER_APPLIED.has(written.replace(/\[.*$/s, "").trim().split(".").pop()!);
}

/**
 * An argument written as a member access or a call chain (`c.id`, `club.name()`, `league.find(id).club`), as `.` and its text:
 * the linker types it by the field's or the method's declared result. A chain that hands on a block or a lambda, or is too
 * long to keep as written, states its calls with empty lists (`emptiedChain`). Null where the text is no chain from a name
 * (an operator, a chain on a literal).
 */
function chainKind(arg: TSNode): string | null {
  let root: TSNode | null = arg;
  while (root && (root.type === "field_expression" || root.type === "call_expression")) root = root.childForFieldName(root.type === "field_expression" ? "value" : "function");
  if (!root || (root.type !== "identifier" && root.type !== "this")) return null;
  const text = arg.text.replace(/\s+/g, " ");
  return text.length > 160 || /[{}]|=>/.test(text) ? emptiedChain(arg) : `.${text}`;
}

/** The longest argument read as a chain with empty lists (characters). */
const MAX_ARGUMENT_TEXT = 4000;

/** `RClub.find(id).map(c => c.name)` or a for-comprehension as `.RClub.find().map()`, `argumentChain`'s reading; null for anything else. */
function emptiedChain(arg: TSNode): string | null {
  const text = arg.text;
  const chain = text.length > MAX_ARGUMENT_TEXT ? null : argumentChain(text.split("\n").map(codeOf).join("\n"));
  return chain && `.${chain}`;
}

/** The standard collections whose `Name(…)` is a `Name`: the kind is that type's own, so it fits a parameter `keys: List[K]` exactly. */
const COLLECTION_APPLY = new Set(["List", "Vector", "Set", "Seq", "IndexedSeq", "Array", "Map", "Iterable", "LazyList"]);

/** A call written `Name(…)` with a capitalised `Name`: `Some(x)` is an `Option`, `List(x)` a `List`, any other the construction of `Name` (`+Name`, which the linker keeps only for a project class). */
function appliedKind(fn: TSNode): string {
  if (fn.text === "Some") return "Option";
  if (COLLECTION_APPLY.has(fn.text)) return fn.text;
  return /^[A-Z]\w*$/.test(fn.text) ? `+${fn.text}` : "?";
}

/**
 * One argument's key, or `?`: a literal's canonical type (`s"…"` a string's, another interpolator's result is its own), `new Club(…)` its type, `Some(…)`/`None` an `Option`, a variable
 * `@name`, a lambda `->N`, a protobuf `Message.parseFrom(…)` its message, a member access or call chain `.chain` and a
 * construction `+Name` (both typed by the linker).
 */
function argKind(arg: TSNode): string {
  switch (arg.type) {
    case "string": return "string";
    case "interpolated_string_expression": return /^(?:s|f|raw)"/.test(arg.text) ? "string" : "?";
    case "integer_literal": return /[lL]$/.test(arg.text) ? "long" : "int";
    case "floating_point_literal": return /[fF]$/.test(arg.text) ? "float" : "double";
    case "boolean_literal": return "boolean";
    case "character_literal": return "char";
    case "null_literal": return "null";
    case "identifier": return arg.text === "None" ? "Option" : `@${arg.text}`;
    case "field_expression": return chainKind(arg) ?? "?";
    case "for_expression": return emptiedChain(arg) ?? "?";
    case "call_expression": {
      const fn = arg.childForFieldName("function");
      if (!fn) return "?";
      if (fn.type === "identifier") return /^[A-Z]/.test(fn.text) ? appliedKind(fn) : chainKind(arg) ?? "?";
      if (fn.type !== "field_expression") return "?";
      // A generated message's factory hands back its own message: `Proto.Club.parseFrom(bytes)` is a `Club`.
      const receiver = fn.childForFieldName("value")?.text;
      if (fn.childForFieldName("field")?.text === "parseFrom" && receiver && /^[A-Z]\w*(?:\.[A-Z]\w*)*$/.test(receiver)) return scalaOverloadTypeKey(receiver);
      return chainKind(arg) ?? "?";
    }
    case "instance_expression": {
      for (let i = 0; i < arg.namedChildCount; i++) {
        const part = arg.namedChild(i)!;
        const type = part.type === "generic_type" ? part.childForFieldName("type") : part;
        if (type?.type === "type_identifier" || type?.type === "stable_type_identifier") return scalaOverloadTypeKey(type.text);
      }
      return "?";
    }
    case "lambda_expression": {
      const first = arg.namedChild(0);
      if (first?.type === "bindings") return `->${first.namedChildCount}`;
      return first?.type === "identifier" || first?.type === "wildcard" ? "->1" : "->";
    }
    default: return "?";
  }
}

/** What a block may hold alone and hand over as it is: a lambda, a literal, a variable, a for-comprehension. */
const BLOCK_VALUES: ReadonlySet<string> = new Set([
  "lambda_expression", "identifier", "string", "interpolated_string_expression", "integer_literal", "floating_point_literal",
  "boolean_literal", "character_literal", "null_literal", "for_expression",
]);

/**
 * The one argument a block hands over (`f { … }`): `->N` for a lambda (`{ x => … }`), `->` for a `case` block, which may
 * take several parameters (`{ case (a, b) => … }` fills a function of two as well as one of a pair), the kind of the one
 * literal or variable it holds (`{ "late" }`), `?` for a block of statements, whose value the last one gives.
 */
function blockKind(block: TSNode): string {
  if (block.type === "case_block") return "->";
  const only = block.namedChildCount === 1 ? block.namedChild(0)! : null;
  return only && BLOCK_VALUES.has(only.type) ? argKind(only) : "?";
}

/** What an implicit written out is: a name, a member, a call, an instance; never a literal, a lambda or an operator. */
const CONTEXT_VALUES: ReadonlySet<string> = new Set(["identifier", "field_expression", "call_expression", "generic_function", "instance_expression", "this"]);

/** Whether a later argument list may fill an implicit one (`CallInfo.passesContext`). */
function mayBeContext(list: TSNode): boolean {
  if (list.type !== "arguments" || list.namedChildCount === 0) return false;
  for (let i = 0; i < list.namedChildCount; i++) {
    const arg = list.namedChild(i)!;
    if (!CONTEXT_VALUES.has(arg.type) && !/comment$/.test(arg.type)) return false;
  }
  return true;
}

/** How far into an argument list its `using` is looked for. */
const USING_HEAD = 80;

/**
 * What a call passes to its callee's first parameter list: the count and the kinds. A block is one argument (`f { … }`),
 * and of a curried call (`f(a)(b)`, `f(a) { … }`) the first list is the callee's, the one a `def`'s parameters are read
 * from, so the later lists are only counted (`lists`), one written `(using …)` left out: it fills a context list, which a
 * declaration's count leaves out too. A spread (`xs: _*`) is `*`, which only a repeated parameter takes. Undefined
 * for a call of a call's result (the later lists) and a capitalised callee (a construction or `apply`, whose parameters
 * are the class's).
 */
export function scalaCallArguments(call: TSNode): CallArguments | undefined {
  const fn = call.childForFieldName("function");
  const args = call.childForFieldName("arguments");
  if (!fn || !args || fn.type === "call_expression") return undefined;
  const leaf = fn.type === "field_expression" ? fn.childForFieldName("field") : fn.type === "generic_function" ? fn.childForFieldName("function") : fn;
  const written = leaf?.type === "field_expression" ? leaf.childForFieldName("field")?.text : leaf?.text;
  if (!written || !/^[a-z_]/.test(written)) return undefined;
  const kinds: string[] = [];
  if (args.type === "block" || args.type === "case_block") kinds.push(blockKind(args));
  else if (args.type !== "arguments") return undefined;
  else {
    for (let i = 0; i < args.namedChildCount; i++) {
      const arg = args.namedChild(i)!;
      if (arg.type === "comment" || arg.type === "block_comment") continue;
      kinds.push(arg.type === "vararg" ? SPREAD_KIND : argKind(arg));
    }
  }
  let lists = 1;
  let context = false;
  let last: TSNode | null = null;
  for (let at = call.parent, inner = call; at?.type === "call_expression" && at.childForFieldName("function")?.id === inner.id; inner = at, at = at.parent) {
    const list = at.childForFieldName("arguments");
    if (/^\(\s*using\b/.test(list?.text.slice(0, USING_HEAD) ?? "")) context = true;
    else {
      lists++;
      last = list;
    }
  }
  const { rebound, from } = reboundArguments(call, kinds);
  for (const { at } of from) kinds[at] = "?";
  return { argCount: kinds.length, ...(lists > 1 || context ? { lists } : {}), ...(last && mayBeContext(last) ? { passesContext: true as const } : {}), ...(from.length > 0 || kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}), ...(from.length > 0 ? { from } : {}), ...(rebound.length > 0 ? { rebound } : {}), ...scopeOf(call, kinds) };
}

/**
 * The name a variable or chain kind reads its value from: its head, or the head of the chain a lambda in it returns
 * (`rest.traverse(=>RClub.remove())`: what `rest` is does not matter to a library's `traverse`).
 */
function valueNames(kind: string): string[] {
  if (!/^[@.]/.test(kind)) return [];
  const names = [...kind.matchAll(kind.includes("=>") ? /=>([a-z_]\w*)/g : /^[@.]([a-z_]\w*)/g)].map((m) => m[1]!);
  return names.filter((n) => n !== "this");
}

/** How much of a binder's body is looked through for a `val` that binds the name again (characters). */
const MAX_REBOUND_TEXT = 4000;

/**
 * The arguments whose variable something between the call and its `def` binds, other than a `val` or a generator the def's
 * `localTypes` state (`CallInfo.reboundArgs`): a lambda's parameter, a `case` pattern, a generator over a value. The innermost
 * binder decides. A variable passed as it is whose binder says what it is (`boundValue`) is told so instead (`CallInfo.argFrom`).
 */
function reboundArguments(call: TSNode, kinds: readonly string[]): { rebound: number[]; from: ArgumentSource[] } {
  const open = new Set(kinds.flatMap(valueNames));
  if (open.size === 0) return { rebound: [], from: [] };
  const passed = new Set(kinds.filter((k) => k.startsWith("@")).map((k) => k.slice(1)));
  const told = new Map<string, Omit<ArgumentSource, "at">>();
  const rebound = new Set<string>();
  const generated = new Set<string>();
  for (let inner = call, node = call.parent; node && open.size > 0; inner = node, node = node.parent) {
    if (node.type === "function_definition") {
      // A parameter is read before the locals, so it would answer for a generator of its name.
      const params = node.childForFieldName("parameters")?.text ?? "";
      for (const name of generated) if (binds(params, name)) rebound.add(name);
      break;
    }
    if (node.type === "template_body") break;
    if (node.type === "for_expression") {
      // The field also holds the brackets around them.
      const list = node.namedChildren.find((c) => c?.type === "enumerators") ?? null;
      for (let i = (list?.namedChildCount ?? 0) - 1; i >= 0; i--) {
        const one = list!.namedChild(i)!;
        // Those written after the call, and the one it stands in, bind nothing it sees.
        if (one.endIndex > call.startIndex) continue;
        const pattern = one.namedChild(0)?.text ?? "";
        for (const name of open) {
          if (!binds(pattern, name)) continue;
          open.delete(name);
          (statedGenerator(node, list!, i) ? generated : rebound).add(name);
        }
      }
      continue;
    }
    const pattern = node.type === "lambda_expression" ? node.childForFieldName("parameters") : node.type === "case_clause" ? node.childForFieldName("pattern") : null;
    if (!pattern || pattern.id === inner.id) continue;
    for (const name of open) {
      if (!binds(pattern.text, name)) continue;
      open.delete(name);
      const length = call.startIndex - node.startIndex;
      const again = length <= MAX_REBOUND_TEXT && new RegExp(`\\b(?:val|var)\\s+${escapeRegex(name)}\\b`).test(node.text.slice(0, length));
      if (again) continue;
      rebound.add(name);
      const value = passed.has(name) ? boundValue(node, pattern, name) : null;
      if (value) told.set(name, value);
    }
  }
  const from = kinds.flatMap((k, at) => (k.startsWith("@") && told.has(k.slice(1)) ? [{ at, ...told.get(k.slice(1))! }] : []));
  return { rebound: kinds.flatMap((k, i) => (valueNames(k).some((n) => rebound.has(n)) && !from.some((f) => f.at === i) ? [i] : [])), from };
}

type ArgumentSource = NonNullable<CallArguments["from"]>[number];

/** The types a pattern or a parameter may be written with that name one class: `Club`, `league.Club`, `Box[Club]`. */
const NAMED_TYPES: ReadonlySet<string> = new Set(["type_identifier", "stable_type_identifier", "generic_type"]);

/**
 * What the lambda or `case` clause `binder` says of the name it binds: the type written beside it (`case c: Club`,
 * `(c: Club) =>`), or, for the one parameter of a lambda handed to an operator that runs it with each element
 * (`club.captain.foreach(c => …)`), the element of what the operator is called on. Null for any other binding.
 */
function boundValue(binder: TSNode, pattern: TSNode, name: string): Omit<ArgumentSource, "at"> | null {
  const typed = pattern.descendantsOfType(["typed_pattern", "binding"]).find((n) => (n?.childForFieldName("pattern") ?? n?.childForFieldName("name"))?.text === name);
  const type = typed?.childForFieldName("type");
  if (type) return NAMED_TYPES.has(type.type) ? { type: type.text } : null;
  if (binder.type !== "lambda_expression" || pattern.text.replace(/[()\s]/g, "") !== name) return null;
  const list = binder.parent;
  const call = list?.type === "arguments" || list?.type === "block" ? list.parent : null;
  const fn = call?.type === "call_expression" && list!.namedChildCount === 1 ? call.childForFieldName("function") : null;
  const over = fn?.type === "field_expression" && ELEMENT_OPERATORS.has(fn.childForFieldName("field")?.text ?? "") ? fn.childForFieldName("value") : null;
  const text = over && over.text.length <= MAX_ARGUMENT_TEXT ? over.text : null;
  const chain = text ? argumentChain(text.split("\n").map(codeOf).join("\n")) : null;
  // A receiver headed by a name another binder around it gives is typed by none of the function's declarations.
  return chain && reboundArguments(call!, [`.${chain}`]).rebound.length === 0 ? { from: chain, element: true } : null;
}

/** Operators of the library's collections, options and effects that run their function with each element. */
const ELEMENT_OPERATORS: ReadonlySet<string> = new Set([
  "map", "flatMap", "foreach", "filter", "filterNot", "withFilter", "exists", "forall", "find", "partition", "groupBy", "sortBy",
  "takeWhile", "dropWhile", "count", "traverse", "traverse_", "evalMap", "evalTap", "flatTap",
]);

/** The library types whose last type argument is what `ELEMENT_OPERATORS` hand on. */
const ELEMENT_HOLDERS: ReadonlySet<string> = new Set([
  "Option", "Some", "List", "Vector", "Seq", "IndexedSeq", "LazyList", "Set", "Array", "Iterator", "Iterable", "NonEmptyList", "Chain",
  "Either", "Try", "Future", "IO", "Task", "ConnectionIO", "Stream", "OptionT", "EitherT",
]);

/** What a library type's operators hand their function, as written (`calls.handedArguments`): `Option[Club]` → `Club`, `Either[Error, Club]` → `Club`; null for a map or any other type. */
export function scalaHandedArguments(type: string): string[] | null {
  const written = type.trim();
  const open = written.indexOf("[");
  if (open <= 0 || !written.endsWith("]")) return null;
  const name = written.slice(0, open).trim().split(".").pop()!;
  // One letter is an effect passed in (`F[Club]`).
  if (!ELEMENT_HOLDERS.has(name) && !/^[A-Z]$/.test(name)) return null;
  const args = splitTopLevel(written.slice(open + 1, -1), { brackets: "()[]", quotes: "", trim: true });
  return args.length > 0 ? [args[args.length - 1]!] : null;
}

/** Whether a pattern or a parameter list binds `name`: written in it as a name of its own, no member, named type or stable identifier. */
function binds(pattern: string, name: string): boolean {
  return pattern.includes(name) && new RegExp(`(?<![\\w$.\`])${escapeRegex(name)}(?![\\w$.\`(])`).test(pattern);
}

/**
 * Whether `extractScalaLocalTypes` states the local the comprehension's generator `at` binds: first on its line, over one call
 * (`generatorBinding`, here over all of the generator's lines).
 */
function statedGenerator(comprehension: TSNode, list: TSNode, at: number): boolean {
  const one = list.namedChild(at)!;
  const row = one.startPosition.row;
  if (at > 0 && list.namedChild(at - 1)!.endPosition.row === row) return false;
  if (comprehension.startPosition.row === row) {
    let around = comprehension.parent;
    while (around && around.startIndex === comprehension.startIndex) around = around.parent;
    if (around?.startPosition.row === row) return false;
  }
  return generatorBinding(one.text.split("\n").map(codeOf), 0, Infinity) !== null;
}

/** The `case` clause a call with a variable or member-access argument sits in, as a scope: each clause of a handler binds its own `res`. */
function scopeOf(call: TSNode, kinds: readonly string[]): { scope?: string } {
  if (!kinds.some((k) => k.startsWith("@") || k.startsWith("."))) return {};
  for (let node = call.parent; node; node = node.parent) {
    if (node.type === "case_clause") return { scope: `case@${node.startIndex}` };
    if (node.type === "function_definition" || node.type === "class_definition" || node.type === "object_definition") return {};
  }
  return {};
}

/** The standard library's types whose `apply` takes one `Int` index and nothing else (`"late"(0)`, `rows(2)`). */
const INDEXED: ReadonlySet<string> = new Set([
  "String", "Seq", "IndexedSeq", "LinearSeq", "List", "Vector", "Array", "ArraySeq", "ArrayBuffer", "ListBuffer", "LazyList", "Stream", "Range",
]);

/** The one list a declared library result takes (`calls.resultApplication.takes`): a `String` or a sequence takes an `Int` index. */
export function scalaResultTakes(type: string): readonly string[] | undefined {
  const written = type.trim();
  if (functionKey(written)) return undefined;
  return INDEXED.has(written.replace(/\[.*$/s, "").trim().split(".").pop()!) ? ["Int"] : undefined;
}
