import type { Node } from "web-tree-sitter";
import type { CallInfo, HeldCallSite, ParamInfo, ValueCell, ValueFlowFact } from "../../../types/analysis.js";
import { csharpCallHooks } from "./call-hooks.js";
import { argumentsOf, unwrapExpression } from "./local-types.js";
import { heldCallSite } from "../../shared/call-graph.js";
import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";
import { markStores } from "../shared/value-flow-live.js";

/**
 * Value-flow facts of a C# member (`FunctionInfo.valueFlow`): how a function value — a method group, a delegate
 * held in a local, a parameter, a field or a property, an event's subscribers, an element of a list or a
 * dictionary — travels to the call that runs it (`x()`, `x.Invoke()`, `x?.Invoke()`, `Saved?.Invoke(this, e)`).
 * Only what the source states: core joins the steps and resolves every name (see `core/value-flow.ts`).
 *
 * A lambda or anonymous method has no function of its own here (its calls are its enclosing member's), but one that
 * lands in a cell (a local, field, property, event, collection, argument, return or field initializer) stands for the
 * project functions its body calls — `Save()`, `this.Save()`, `club.Save()`, `Club.Save()` — and the held delegates it
 * runs (`onDone()`, `onDone.Invoke()`): the cell is seeded with each name, or copies the delegate's cell. More than
 * four names, a call on one of the lambda's own parameters, a chain or the platform's own call state nothing.
 */

/** What the enclosing class declares, as far as one file can say. */
export interface ClassValueContext {
  /** Field, property and event names → their declared type as written. */
  members: ReadonlyMap<string, string | null>;
  /** Names of the class's own methods (a bare name among them is a method group). */
  methods: ReadonlySet<string>;
  /** Delegate types the file declares (`delegate void Notify(string who);`). */
  delegates: ReadonlySet<string>;
  /**
   * Members whose declared type is a plain name (`ClubAction`) that the class itself calls (`_onSigned(c)`,
   * `Signed?.Invoke(c)`): a delegate when some other file declares that name as one (`invoke.ifFnType`).
   */
  calledNamed?: ReadonlySet<string>;
  /** Cache of the member-level gate (see `mayStateFlow`). */
  signal?: RegExp | null;
}

/** BCL delegate types; a class named so is not one (no suffix guessing: `OrderEventHandler` is usually a class). */
const DELEGATE_TYPES: ReadonlySet<string> = new Set([
  "Action", "Func", "Predicate", "EventHandler", "Comparison", "Converter", "Delegate", "MulticastDelegate", "AsyncCallback",
  "ThreadStart", "ParameterizedThreadStart", "TimerCallback", "WaitCallback", "SendOrPostCallback",
  "PropertyChangedEventHandler", "NotifyCollectionChangedEventHandler", "CancelEventHandler", "ElapsedEventHandler",
  "UnhandledExceptionEventHandler", "AssemblyLoadEventHandler", "ConsoleCancelEventHandler", "FileSystemEventHandler",
  "RenamedEventHandler", "ErrorEventHandler", "DataReceivedEventHandler", "RoutedEventHandler",
]);
const SEQUENCES: ReadonlySet<string> = new Set([
  "List", "IList", "IEnumerable", "ICollection", "IReadOnlyList", "IReadOnlyCollection", "HashSet", "ISet", "Queue", "Stack",
  "ConcurrentBag", "ConcurrentQueue", "ConcurrentStack", "Collection", "ObservableCollection", "LinkedList", "ImmutableList",
  "ImmutableArray", "SortedSet", "BlockingCollection",
]);
const MAPS: ReadonlySet<string> = new Set([
  "Dictionary", "IDictionary", "IReadOnlyDictionary", "ConcurrentDictionary", "SortedDictionary", "ImmutableDictionary", "SortedList",
]);
const STORE_METHODS: ReadonlySet<string> = new Set(["Add", "Push", "Enqueue", "TryAdd", "Insert", "AddLast", "AddFirst", "Append"]);
const ELEMENT_VIEWS: ReadonlySet<string> = new Set(["Values", "Keys"]);

/** A name's shape: a delegate itself, a collection whose elements are delegates, an unknown (`var`), or neither. */
type Shape = "delegate" | "collection" | "unknown" | "named" | null;

function splitTop(text: string): string[] {
  return splitTopLevelWith(text, { brackets: "<>()[]", quotes: "", tail: "empty" });
}

function shapeOfType(type: string | null | undefined, delegates: ReadonlySet<string>): Shape {
  if (!type) return null;
  let t = type.replace(/\s+/g, "").replace(/\?$/, "");
  if (t === "var") return "unknown";
  if (t.endsWith("[]")) return shapeOfType(t.slice(0, -2), delegates) ? "collection" : null;
  t = t.replace(/^global::/, "");
  const lt = t.indexOf("<");
  const head = (lt >= 0 ? t.slice(0, lt) : t).split(".").pop()!;
  if (DELEGATE_TYPES.has(head) || delegates.has(head)) return "delegate";
  if (lt < 0 || !t.endsWith(">")) return null;
  const args = splitTop(t.slice(lt + 1, -1));
  if (SEQUENCES.has(head) && args.length === 1) return shapeOfType(args[0], delegates) ? "collection" : null;
  if (MAPS.has(head) && args.length === 2) return shapeOfType(args[1], delegates) ? "collection" : null;
  return null;
}

/**
 * The head of a type written as a plain name (`ClubAction`, `League.ClubAction<T>`), the kind another file may declare
 * with `delegate`; null for a keyword type, a collection or a lower-case name. Only a name the class or member also
 * CALLS (`x(…)`, `x.Invoke(…)`, which only a delegate allows) is ever read as one, and core asks whether any file declares it so.
 */
function plainTypeName(type: string | null | undefined): string | null {
  if (!type) return null;
  const t = type.replace(/\s+/g, "").replace(/\?$/, "").replace(/^global::/, "");
  const lt = t.indexOf("<");
  const head = (lt >= 0 ? t.slice(0, lt) : t).split(".").pop()!;
  return /^[A-Z]\w*$/.test(head) && !SEQUENCES.has(head) && !MAPS.has(head) && !DELEGATE_TYPES.has(head) ? head : null;
}

/** Names a text calls as a function value: `x(…)` with no receiver, `this.x(…)`, `x.Invoke(…)`, `x?.Invoke(…)`. */
const CALLED_RE = /(?<![\w.])(?:this\.)?([A-Za-z_]\w*)\s*\(|(?<![\w])([A-Za-z_]\w*)\s*\??\.Invoke\s*\(/g;
function calledNames(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(CALLED_RE)) {
    // `Match Match(int id)` / `new Club(` / `void Handle(`: a name after a type or `new` is a declaration or a construction, no call of a value.
    if (m[1] !== undefined) {
      const before = /([\w>\]?]+)\s*$/.exec(text.slice(Math.max(0, m.index - 64), m.index));
      if (before && !/^(?:return|await|else|case|throw|yield|in|is|and|or|not)$/.test(before[1]!)) continue;
    }
    out.add((m[1] ?? m[2])!);
  }
  return out;
}

/** `Task<Func<int>>` → `Func<int>` (an async factory's result). */
function unwrapTask(type: string | null): string | null {
  const m = type ? /^(?:System\.Threading\.Tasks\.)?(?:Task|ValueTask)<(.*)>$/.exec(type.replace(/\s+/g, "")) : null;
  return m ? m[1]! : type;
}

/** Delegate types per tree: the four readers of one file share one walk, and nothing outlives its tree. */
const DELEGATE_NAMES = new WeakMap<object, ReadonlySet<string>>();

/** Delegate types a file declares (read-only: the set is shared by the file's readers). */
export function fileDelegateNames(root: Node): ReadonlySet<string> {
  const known = DELEGATE_NAMES.get(root.tree);
  if (known) return known;
  const out = new Set<string>();
  for (const d of root.descendantsOfType("delegate_declaration")) {
    const name = d.childForFieldName("name")?.text;
    if (name) out.add(name);
  }
  DELEGATE_NAMES.set(root.tree, out);
  return out;
}

const LAMBDAS: ReadonlySet<string> = new Set(["lambda_expression", "anonymous_method_expression"]);

/** Methods the BCL owns on nearly every value: a lambda calling one states no project function. */
const LIBRARY_CALLS: ReadonlySet<string> = new Set([
  "ToString", "Equals", "GetHashCode", "GetType", "Add", "AddRange", "Remove", "Contains", "ContainsKey", "TryGetValue", "Clear", "Count",
  "ToList", "ToArray", "Select", "Where", "First", "FirstOrDefault", "Any", "All", "OrderBy", "Sum", "WriteLine", "Write", "Format", "Join",
  "Dispose", "Close", "Wait", "Run", "Delay", "FromResult", "CompletedTask", "Invoke", "Log", "LogInformation", "LogError", "LogWarning", "LogDebug",
]);
/** Receivers that are the platform's own (`Console.WriteLine`, `_logger.Log…`). */
const LIBRARY_HEADS: ReadonlySet<string> = new Set([
  "Console", "Math", "string", "String", "Convert", "Task", "Enumerable", "File", "Path", "Directory", "Environment", "Debug", "Trace",
  "Guid", "DateTime", "DateTimeOffset", "TimeSpan", "Thread", "Interlocked", "Array", "Activator", "Encoding", "Regex", "GC",
  "log", "_log", "logger", "_logger", "Log", "Logger",
]);

type LambdaSource = { kind: "seed"; fn: string; line: number; lambda?: string; calls?: HeldCallSite[] } | { kind: "copy"; from: ValueCell; lambda?: string };

/** Bound on the names one lambda states, to keep output small; core's cap of four project functions is what counts. */
const LAMBDA_NAMES_BOUND = 16;

/** What a lambda's body is read against: which names hold a delegate, and which are local functions. */
interface LambdaEnv {
  /** The cell an expression names when it is a delegate holder (a local, parameter, field, property or event). */
  holder(expr: Node): ValueCell | null;
  isLocalFunction(name: string): boolean;
  /** The calls of the member the lambda is written in; absent for a field's initializer, whose calls no list holds. */
  calls?: readonly CallInfo[];
}

/** A lambda's own parameter names (`x =>`, `(a, b) =>`, `(int a) =>`, `delegate (int a) { … }`). */
function lambdaParamNames(lambda: Node): Set<string> {
  const out = new Set<string>();
  const p = lambda.childForFieldName("parameters")
    ?? (lambda.type === "lambda_expression" ? lambda.namedChildren.find((c) => c.type === "identifier" || c.type === "parameter_list" || c.type === "implicit_parameter_list") : undefined)
    ?? lambda.namedChildren.find((c) => c.type === "parameter_list");
  if (!p) return out;
  if (p.type === "identifier") { out.add(p.text); return out; }
  for (const c of p.namedChildren) {
    if (c.type === "identifier" || c.type === "implicit_parameter") out.add(c.text);
    else if (c.type === "parameter") { const n = c.childForFieldName("name")?.text; if (n) out.add(n); }
  }
  return out;
}

/**
 * A lambda or anonymous method held in a value stands for the project functions its body calls (`Save()`,
 * `this.Save()`, `club.Save()`, `Club.Save()`) and for the held delegates it runs (`onDone()`, `onDone.Invoke()`).
 * Every seed and copy carries the lambda's `line:col` as `lambda`; core resolves them and drops the group above four
 * project functions, so a library name this file cannot tell apart never uses up the cap. The plugin only bounds its
 * output (16 names); a body whose calls are all on its own parameters, chains or the platform's states nothing.
 *
 * Held in a local, field, property, event `+=`, collection, argument, return or field initializer, it has no
 * function of its own. A BCL call in its body is filtered by name where it can be.
 */
function lambdaSourcesOf(lambda: Node, env: LambdaEnv): LambdaSource[] {
  const seeds = new Map<string, HeldCallSite[]>();
  const copies = new Map<string, ValueCell>();
  let over = false;
  const line = lambda.startPosition.row + 1;
  const id = `${line}:${lambda.startPosition.column + 1}`;
  const callOf = (n: Node, hidden: ReadonlySet<string>): void => {
    const f0 = n.childForFieldName("function");
    if (!f0) return;
    const f = unwrapExpression(f0);
    let head: Node | null = null;
    let name: string | null = null;
    if (f.type === "identifier") name = f.text;
    else if (f.type === "member_access_expression") { head = f.childForFieldName("expression"); name = f.childForFieldName("name")?.text ?? null; }
    else if (f.type === "conditional_access_expression") {
      head = f.childForFieldName("condition");
      const last = f.namedChildren[f.namedChildren.length - 1];
      name = last?.type === "member_binding_expression" ? last.childForFieldName("name")?.text ?? null : null;
    } else return;
    if (!name || name === "nameof") return;
    const headName = head?.type === "identifier" ? head.text : null;
    if (headName !== null && hidden.has(headName)) return;
    // A held delegate run: `onDone()`, `onDone.Invoke()`, `onDone?.Invoke()`.
    const runs = head === null ? f : name === "Invoke" ? head : head.type === "this" ? f : null;
    if (runs && !(runs.type === "identifier" && hidden.has(runs.text))) {
      const cell = env.holder(runs);
      if (cell) { copies.set(JSON.stringify(cell), cell); return; }
    }
    const seed = (fn: string): void => {
      const sites = seeds.get(fn) ?? seeds.set(fn, []).get(fn)!;
      if (env.calls) sites.push(heldCallSite(env.calls, n.startPosition.row + 1, n.startPosition.column));
    };
    // A bare or `this.` call is the class's own member, whatever its name; the platform's names are those on a receiver.
    if (head === null) { if (!hidden.has(name) && !env.isLocalFunction(name)) seed(name); }
    else if (head.type === "this") seed(`this.${name}`);
    else if (headName !== null && !LIBRARY_HEADS.has(headName) && !LIBRARY_CALLS.has(name)) seed(`${headName}.${name}`);
  };
  const walk = (n: Node, hidden: ReadonlySet<string>): void => {
    if (over || n.type === "local_function_statement") return;
    let scope = hidden;
    if (n.id !== lambda.id && LAMBDAS.has(n.type)) scope = new Set([...hidden, ...lambdaParamNames(n)]);
    if (n.type === "invocation_expression") {
      callOf(n, scope);
      if (seeds.size + copies.size > LAMBDA_NAMES_BOUND) over = true;
    }
    for (const c of n.namedChildren) walk(c, scope);
  };
  const params = lambdaParamNames(lambda);
  for (const c of lambda.namedChildren) walk(c, params);
  if (over) return [];
  return [
    ...[...seeds].map(([fn, calls]): LambdaSource => ({ kind: "seed", fn, line, lambda: id, ...(calls.length > 0 ? { calls } : {}) })),
    ...[...copies.values()].map((from): LambdaSource => ({ kind: "copy", from, lambda: id })),
  ];
}

const DELEGATE_WORDS_RE = /\b(?:Action|Func|Predicate|EventHandler|Comparison|Converter|Delegate|Invoke|AsyncCallback|ThreadStart|TimerCallback|WaitCallback)\b|\+=/;
const NO_NAMES: ReadonlySet<string> = new Set();
const escapeRe =(s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isWordCode = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95 || (c >= 97 && c <= 122);
const isSpaceCode = (c: number): boolean => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 0xfeff || c === 0x2028 || c === 0x2029 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x202f || c === 0x205f || c === 0x3000;

/** `\bname\s*\(` found in `text`, without compiling a pattern per member (the name is any parameter's, so a regex per call). */
function calledAsName(text: string, name: string): boolean {
  const startsWord = isWordCode(name.charCodeAt(0));
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if ((at > 0 && isWordCode(text.charCodeAt(at - 1))) === startsWord) continue;
    let i = at + name.length;
    while (i < text.length && isSpaceCode(text.charCodeAt(i))) i++;
    if (text.charCodeAt(i) === 40) return true;
  }
  return false;
}

/** `[(,]\s*name\s*[,)]` found in `text`: the name written as a whole argument. */
function handedOnAsArgument(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    let i = at + name.length;
    while (i < text.length && isSpaceCode(text.charCodeAt(i))) i++;
    const after = text.charCodeAt(i);
    if (after !== 44 && after !== 41) continue;
    let j = at - 1;
    while (j >= 0 && isSpaceCode(text.charCodeAt(j))) j--;
    const before = j >= 0 ? text.charCodeAt(j) : -1;
    if (before === 40 || before === 44) return true;
  }
  return false;
}

/**
 * Whether a member's text can state a function value flow at all: a delegate type or `Invoke`, an event
 * subscription, a delegate the class or file declares, a method of the class named without a call (a method
 * group), a parameter called like a function, or a `var` that is later called. The cheap gate before any
 * tree walk — most members mention none.
 */
function mayStateFlow(text: string, params: readonly ParamInfo[], ctx: ClassValueContext | null, returnType: string | null): boolean {
  if (DELEGATE_WORDS_RE.test(text)) return true;
  // A member declared to return a delegate hands on what it returns (`return () => Close();`).
  if (shapeOfType(unwrapTask(returnType), ctx?.delegates ?? NO_NAMES) === "delegate") return true;
  if (text.length < 40000 && /\bvar\s+(\w+)\s*=[^;]*;[\s\S]*?\b\1\s*\(/.test(text)) return true;
  // A delegate parameter is a value to hand on, whatever the body says of it.
  if (params.some((p) => shapeOfType(p.type, ctx?.delegates ?? NO_NAMES))) return true;
  if (params.some((p) => p.name && calledAsName(text, p.name))) return true;
  // A parameter of a plain type name (a delegate another file may declare) handed on as an argument: `_board.Add(handler)`.
  if (params.some((p) => p.name && plainTypeName(p.type) && handedOnAsArgument(text, p.name))) return true;
  if (!ctx) return false;
  if (ctx.signal === undefined) {
    const parts: string[] = [];
    for (const d of ctx.delegates) parts.push(`\\b${escapeRe(d)}\\b`);
    for (const [name, type] of ctx.members) if (shapeOfType(type, ctx.delegates) || ctx.calledNamed?.has(name)) parts.push(`\\b${escapeRe(name)}\\b`);
    // A method of the class named without a call or type arguments: a method group.
    if (ctx.methods.size > 0) parts.push(`\\b(?:${[...ctx.methods].map(escapeRe).join("|")})\\b(?!\\s*[(<])`);
    ctx.signal = parts.length > 0 ? new RegExp(parts.join("|")) : null;
  }
  return ctx.signal !== null && ctx.signal.test(text);
}

interface LocalInfo { shape: Shape; type: string | null }

/**
 * The facts of one member. `fn` is the declaration, `body` its block or expression body, `params` its parameters.
 *
 * States `ValueFlowFact`s per member. A method group (`Action a = Save`, `new Action(this.Load)`, `Run(Save)`,
 * `club.Count` where the destination is a delegate), a delegate in a local, parameter, field or property, `x()` /
 * `x.Invoke()` / `x?.Invoke()`, a delegate returned by a factory (`Task<…>` unwrapped), and collections of
 * handlers (a literal key is its own cell and `[]` too; a field collection is one cell). An element call with no
 * call row (`handlers[key]()`) is the invoke's `handlers[]`.
 *
 * A name is a delegate holder by its declared type (BCL delegates and the file's own `delegate` declarations;
 * `x()` on a declared local, parameter or own field is always a delegate call). A field, parameter or local typed
 * by a plain name it calls (`_onSigned(c)`, `Signed?.Invoke(c)`) is an `invoke` with `ifFnType`; `delegate`
 * declarations are `FileAnalysis.functionTypeAliases` (the `ast.functionTypeAliases` hook). Core keeps the invoke
 * only when the nearest scope declaring that name — file, imports, own sub-project, imported sub-projects, then
 * the projects its build references (`SubProject.references`, no import line needed) — declares a function-type
 * alias and no class of it; a plain-typed parameter only handed on as an argument keeps its flow (it is the cell
 * the callee's formal joins).
 *
 * A named argument (`Schedule(callback: F)`) is an `arg` with `name`, never mapped by position; C# keeps its
 * argument loop (a type has no namespace in the call, so a library receiver cannot be told from a project one).
 */
export function csharpValueFlow(
  body: Node | null,
  params: readonly ParamInfo[],
  returnType: string | null,
  ctx: ClassValueContext | null,
  chain?: { node: Node; call: string } | null,
  /** The body's calls as `extractCalls` listed them. */
  calls?: readonly CallInfo[],
): ValueFlowFact[] {
  if (!body) return [];
  // `: this(a, 1)` / `: base(a)` runs another constructor: its arguments are those of the call row `chain.call` names.
  const references = new Set((body.parent?.childForFieldName("parameters")?.namedChildren ?? []).flatMap((p) => {
    const name = p.children.some((c) => c.text === "ref" || c.text === "out") ? p.childForFieldName("name")?.text : undefined;
    return name ? [name] : [];
  }));
  const facts = statementsFlow(chain ? [body, chain.node] : [body], chain ? `${chain.node.text} ${body.text}` : body.text, params, returnType, ctx, chain?.call, calls);
  return markStores(facts, references, "into");
}

/**
 * The facts of a file's top-level statements (`Program.cs`: `app.Run(Handle)`, a local function handed to a
 * registrar), which core joins to the file's `<setup>`. The file's local functions are the methods a bare name may
 * be; classes and namespaces are no part of it.
 *
 * Top-level statements (`Program.cs`) are `moduleValueFlow` on `<setup>`, a bare name there being a method group
 * only for a top-level local function.
 */
export function csharpTopLevelValueFlow(root: Node): ValueFlowFact[] {
  const statements = root.namedChildren.filter((c) => c.type === "global_statement");
  if (statements.length === 0) return [];
  const methods = new Set<string>();
  for (const s of statements) for (const n of s.namedChildren) if (n.type === "local_function_statement") { const name = n.childForFieldName("name")?.text; if (name) methods.add(name); }
  const ctx: ClassValueContext = { members: new Map(), methods, delegates: fileDelegateNames(root) };
  return statementsFlow(statements, statements.map((n) => n.text).join("\n"), [], null, ctx);
}

/** The nodes that open a scope for the locals declared inside (a sibling block may declare the same name again). */
const SCOPE_NODES: ReadonlySet<string> = new Set(["block", "for_statement", "foreach_statement", "using_statement", "switch_section", "catch_clause", "fixed_statement", "lock_statement"]);

/**
 * Two sibling scopes of one member declaring the same local (`{ Action h = Corner; h(); } { Action h = Foul; h(); }`,
 * most often the blocks of a top-level `Program.cs`) are two cells: a fact whose line lies in one scope's lines takes
 * the name `h@<first line of the scope>`. A line two same-sized scopes share (both blocks written on it) keeps the
 * plain name, as before. Names declared in one scope only are left alone.
 */
function splitSiblingLocals(roots: readonly Node[], facts: ValueFlowFact[]): ValueFlowFact[] {
  if (facts.length === 0) return facts;
  const scopes = new Map<string, Map<number, { from: number; to: number }>>();
  const declare = (name: string | undefined, at: Node, own?: Node): void => {
    if (!name) return;
    let scope: Node | null = own ?? at.parent;
    while (scope && !SCOPE_NODES.has(scope.type)) scope = scope.parent;
    const from = scope ? scope.startPosition.row + 1 : -1;
    const to = scope ? scope.endPosition.row + 1 : Number.MAX_SAFE_INTEGER;
    let held = scopes.get(name);
    if (!held) scopes.set(name, (held = new Map()));
    held.set(scope ? scope.id : -1, { from, to });
  };
  const walk = (node: Node): void => {
    if (node.type === "local_function_statement") return;
    if (node.type === "variable_declarator") declare(node.childForFieldName("name")?.text, node);
    else if (node.type === "foreach_statement") { const l = node.childForFieldName("left"); if (l?.type === "identifier") declare(l.text, node, node); }
    else if (node.type === "declaration_expression") declare(node.childForFieldName("name")?.text, node);
    for (const c of node.namedChildren) walk(c);
  };
  for (const r of roots) walk(r);
  const split = new Map([...scopes].filter(([, held]) => held.size > 1));
  if (split.size === 0) return facts;
  const rename = (cell: ValueCell, line: number): ValueCell => {
    const held = split.get(cell.name);
    if (!held) return cell;
    const inside = [...held.values()].filter((r) => r.from <= line && line <= r.to).sort((x, y) => (x.to - x.from) - (y.to - y.from));
    if (inside.length === 0 || (inside.length > 1 && inside[0]!.to - inside[0]!.from === inside[1]!.to - inside[1]!.from)) return cell;
    return { ...cell, name: `${cell.name}@${inside[0]!.from}` };
  };
  return facts.map((f): ValueFlowFact => {
    switch (f.kind) {
      case "seed": return { ...f, to: rename(f.to, f.line) };
      case "copy": return { ...f, from: rename(f.from, f.line), to: rename(f.to, f.line) };
      case "arg": return { ...f, from: rename(f.from, f.line) };
      case "result": return { ...f, to: rename(f.to, f.line) };
      case "return": return { ...f, from: rename(f.from, f.line) };
      case "invoke": return { ...f, cell: rename(f.cell, f.line) };
    }
  });
}

function statementsFlow(
  roots: readonly Node[],
  text: string,
  params: readonly ParamInfo[],
  returnType: string | null,
  ctx: ClassValueContext | null,
  chained?: string,
  calls?: readonly CallInfo[],
): ValueFlowFact[] {
  return splitSiblingLocals(roots, flowOfStatements(roots, text, params, returnType, ctx, chained, calls));
}

function flowOfStatements(
  roots: readonly Node[],
  text: string,
  params: readonly ParamInfo[],
  returnType: string | null,
  ctx: ClassValueContext | null,
  chained?: string,
  calls?: readonly CallInfo[],
): ValueFlowFact[] {
  if (!mayStateFlow(text, params, ctx, returnType)) return [];
  const body = roots[0]!;
  const delegates = ctx?.delegates ?? new Set<string>();
  const members = ctx?.members ?? new Map<string, string | null>();
  const methods = ctx?.methods ?? new Set<string>();
  const facts: ValueFlowFact[] = [];
  const seen = new Set<string>();
  const emit = (f: ValueFlowFact): void => {
    const key = JSON.stringify(f);
    if (!seen.has(key)) { seen.add(key); facts.push(f); }
  };

  // ── Names the member binds ────────────────────────────────────────────────
  const locals = new Map<string, LocalInfo>();
  const localFunctions = new Set<string>();
  for (const p of params) locals.set(p.name, { shape: shapeOfType(p.type, delegates), type: p.type });
  const parameterNames = new Set(params.map((p) => p.name));
  const declare = (name: string, type: string | null, init: Node | null): void => {
    let shape = shapeOfType(type, delegates);
    if (shape === "unknown" && init) {
      const made = unwrapExpression(init);
      // `var v = () => Save();` (a natural-typed lambda) holds a delegate.
      if (LAMBDAS.has(made.type)) shape = "delegate";
      else if (made.type === "object_creation_expression") {
        const t = made.childForFieldName("type")?.text ?? null;
        const s = shapeOfType(t, delegates);
        if (s) { shape = s; type = t; }
      }
    }
    locals.set(name, { shape, type });
  };
  const scan = (node: Node): void => {
    switch (node.type) {
      case "local_function_statement": {
        const n = node.childForFieldName("name")?.text;
        if (n) localFunctions.add(n);
        return; // its own scope
      }
      case "variable_declarator": {
        const name = node.childForFieldName("name")?.text;
        const decl = node.parent?.type === "variable_declaration" ? node.parent : null;
        const type = decl?.childForFieldName("type")?.text ?? null;
        const init = node.namedChildren.find((c) => c.id !== node.childForFieldName("name")?.id) ?? null;
        if (name) declare(name, type, init);
        break;
      }
      case "foreach_statement": {
        const left = node.childForFieldName("left");
        if (left?.type === "identifier") locals.set(left.text, { shape: shapeOfType(node.childForFieldName("type")?.text ?? null, delegates) ?? "unknown", type: null });
        break;
      }
      case "declaration_expression": {
        const name = node.childForFieldName("name")?.text;
        if (name) locals.set(name, { shape: shapeOfType(node.childForFieldName("type")?.text ?? null, delegates), type: node.childForFieldName("type")?.text ?? null });
        break;
      }
      case "declaration_pattern": {
        const name = node.childForFieldName("name")?.text;
        if (name) locals.set(name, { shape: null, type: null });
        break;
      }
      case "parameter": {
        // A lambda's parameter hides a member of the same name for the whole body (coarse, never wrong the other way).
        const name = node.childForFieldName("name")?.text;
        if (name && !locals.has(name)) locals.set(name, { shape: shapeOfType(node.childForFieldName("type")?.text ?? null, delegates), type: null });
        break;
      }
    }
    for (const c of node.namedChildren) scan(c);
  };
  for (const r of roots) scan(r);
  if (roots.length === 1 && LAMBDAS.has(body.type)) return [];

  // `x => …` binds an untyped identifier parameter.
  const bindLambdaParams = (node: Node): void => {
    if (LAMBDAS.has(node.type)) {
      const p = node.childForFieldName("parameters") ?? node.namedChildren.find((c) => c.type === "identifier");
      if (p?.type === "identifier" && !locals.has(p.text)) locals.set(p.text, { shape: null, type: null });
    }
    for (const c of node.namedChildren) bindLambdaParams(c);
  };
  for (const r of roots) bindLambdaParams(r);

  // ── Which unknown (`var`) names are read as values: only those are worth facts ──
  const valueUses = new Set<string>();
  /** Names the member calls as function values; with a plain type name they may hold a delegate another file declares. */
  const called = calledNames(text);
  const noteUse = (n: Node | null | undefined): void => {
    const e = n ? unwrapExpression(n) : null;
    if (e?.type === "identifier") valueUses.add(e.text);
  };
  const collectUses = (node: Node): void => {
    switch (node.type) {
      case "invocation_expression": {
        const f = node.childForFieldName("function");
        if (f?.type === "identifier") valueUses.add(f.text);
        else if (f?.type === "member_access_expression" && f.childForFieldName("name")?.text === "Invoke") noteUse(f.childForFieldName("expression"));
        else if (f?.type === "conditional_access_expression") noteUse(f.childForFieldName("condition"));
        for (const a of argumentsOf(node)) noteUse(a.expr);
        break;
      }
      case "object_creation_expression":
      case "implicit_object_creation_expression":
        for (const a of argumentsOf(node)) noteUse(a.expr);
        break;
      case "return_statement": noteUse(node.namedChildren[0]); break;
      case "assignment_expression": noteUse(node.childForFieldName("right")); break;
      case "variable_declarator": {
        const nm = node.childForFieldName("name");
        noteUse(node.namedChildren.find((c) => c.id !== nm?.id));
        break;
      }
    }
    for (const c of node.namedChildren) collectUses(c);
  };
  for (const r of roots) collectUses(r);

  // ── Cells ──────────────────────────────────────────────────────────────────
  /** The member `name` (of this class) if the class declares it as a field, property or event. */
  const isMember = (name: string): boolean => members.has(name);
  const shapeOfName = (name: string): Shape => {
    const l = locals.get(name);
    // A parameter of a plain type name only handed on is a value that may be a delegate another file declares: its
    // flow is stated, and the invoke that finally runs it asks core (`ifFnType`).
    if (l) return l.shape === "unknown" ? (valueUses.has(name) ? "unknown" : null) : l.shape ?? ((called.has(name) || (parameterNames.has(name) && valueUses.has(name))) && plainTypeName(l.type) ? "named" : null);
    if (members.has(name)) return shapeOfType(members.get(name), delegates) ?? (ctx?.calledNamed?.has(name) && plainTypeName(members.get(name)) ? "named" : null);
    return null;
  };
  /** The declared type of a local, parameter or member name. */
  const typeOfName = (name: string): string | null => (locals.has(name) ? locals.get(name)!.type : members.get(name) ?? null);
  const isLocal = (name: string): boolean => locals.has(name) && !localFunctions.has(name);

  interface Holder { cell: ValueCell; shape: Shape; /** the collection is a member: its elements share its cell */ collapsed: boolean; local: boolean; /** the declared type of a `named` holder */ type?: string | null }
  /** The cell an expression names, with what it is declared to hold. */
  const holderOf = (expr: Node): Holder | null => {
    const e = unwrapExpression(expr);
    if (e.type === "identifier") {
      if (isLocal(e.text)) return { cell: { name: e.text }, shape: shapeOfName(e.text), collapsed: false, local: true, type: typeOfName(e.text) };
      if (isMember(e.text)) return { cell: { name: "this", member: e.text }, shape: shapeOfName(e.text), collapsed: true, local: false, type: typeOfName(e.text) };
      return null;
    }
    if (e.type === "member_access_expression") {
      const target = e.childForFieldName("expression");
      const name = e.childForFieldName("name")?.text;
      if (!target || !name) return null;
      if (target.type === "this") return { cell: { name: "this", member: name }, shape: members.has(name) ? shapeOfName(name) : "unknown", collapsed: true, local: false, type: members.get(name) ?? null };
      if (target.type === "identifier" && isLocal(target.text)) {
        if (ELEMENT_VIEWS.has(name)) { const inner = holderOf(target); return inner?.shape === "collection" ? inner : null; }
        return { cell: { name: target.text, member: name }, shape: "unknown", collapsed: false, local: false };
      }
      if (ELEMENT_VIEWS.has(name) && target.type === "member_access_expression") {
        const inner = holderOf(target);
        return inner?.shape === "collection" ? inner : null;
      }
    }
    return null;
  };

  const literalKey = (arg: Node): string | null => {
    const a = unwrapExpression(arg);
    return a.type === "string_literal" ? a.text.slice(1, -1) : null;
  };

  /** The cell an element access / collection holds elements in; `keys` = every cell a store must reach, `read` the one a read uses. */
  const elementCells = (access: Node): { writes: ValueCell[]; read: ValueCell } | null => {
    const target = access.childForFieldName("expression");
    if (!target) return null;
    const h = holderOf(target);
    if (!h || h.shape !== "collection") return null;
    if (h.collapsed || h.cell.member !== undefined) return { writes: [h.cell], read: h.cell };
    const arg = access.childForFieldName("subscript")?.namedChildren.find((c) => c.type === "argument")?.namedChildren[0] ?? null;
    const key = arg ? literalKey(arg) : null;
    const all: ValueCell = { name: h.cell.name, member: "[]" };
    return key ? { writes: [{ name: h.cell.name, member: key }, all], read: { name: h.cell.name, member: key } } : { writes: [all], read: all };
  };
  const wholeCollection = (h: Holder): ValueCell => (h.collapsed || h.cell.member !== undefined ? h.cell : { name: h.cell.name, member: "[]" });

  // ── Sources: what an expression hands over ─────────────────────────────────
  type Source = LambdaSource | { kind: "result"; call: string; line: number };
  const lambdaEnv: LambdaEnv = {
    holder: (expr) => {
      const h = holderOf(expr);
      return h && (h.shape === "delegate" || (h.shape === "unknown" && h.local)) ? h.cell : null;
    },
    isLocalFunction: (name) => localFunctions.has(name),
    ...(calls ? { calls } : {}),
  };
  /**
   * `broad`: the destination is known to hold a delegate, so any PascalCase name that is not a local or a field
   * is taken as a method group; otherwise only a method the class declares, `this.X` and `new Delegate(…)`.
   */
  const sourcesOf = (expr: Node, broad: boolean, depth = 0): Source[] => {
    if (depth > 4) return [];
    const e = unwrapExpression(expr);
    const line = e.startPosition.row + 1;
    switch (e.type) {
      case "identifier": {
        const name = e.text;
        if (isLocal(name)) return shapeOfName(name) ? [{ kind: "copy", from: { name } }] : [];
        if (isMember(name)) {
          const s = shapeOfName(name);
          return s === "delegate" || s === "unknown" ? [{ kind: "copy", from: { name: "this", member: name } }] : [];
        }
        if (methods.has(name)) return [{ kind: "seed", fn: name, line }];
        if (broad && /^[A-Z]\w*$/.test(name) && !localFunctions.has(name)) return [{ kind: "seed", fn: name, line }];
        return [];
      }
      case "member_access_expression": {
        const target = e.childForFieldName("expression");
        const name = e.childForFieldName("name")?.text;
        if (!target || !name) return [];
        if (target.type === "this") {
          if (methods.has(name)) return [{ kind: "seed", fn: `this.${name}`, line }];
          if (isMember(name)) {
            const s = shapeOfName(name);
            return s === "delegate" || s === "unknown" ? [{ kind: "copy", from: { name: "this", member: name } }] : [];
          }
          return broad && /^[A-Z]\w*$/.test(name) ? [{ kind: "seed", fn: `this.${name}`, line }] : [];
        }
        if (!broad || !/^[A-Z]\w*$/.test(name)) return [];
        // `club.Count` (an instance's method) or `Util.Save` (a static one): core resolves it on the receiver's type.
        if (target.type === "identifier" && /^[\w]+$/.test(target.text)) {
          const out: Source[] = [{ kind: "seed", fn: `${target.text}.${name}`, line }];
          if (isLocal(target.text)) out.push({ kind: "copy", from: { name: target.text, member: name } });
          return out;
        }
        return [];
      }
      case "lambda_expression":
      case "anonymous_method_expression":
        return lambdaSourcesOf(e, lambdaEnv);
      case "object_creation_expression": {
        const type = e.childForFieldName("type")?.text ?? null;
        if (shapeOfType(type, delegates) !== "delegate") return [];
        const arg = argumentsOf(e)[0];
        return arg && argumentsOf(e).length === 1 ? sourcesOf(arg.expr, true, depth + 1) : [];
      }
      case "conditional_expression": {
        const out: Source[] = [];
        for (const f of ["consequence", "alternative"]) { const c = e.childForFieldName(f); if (c) out.push(...sourcesOf(c, broad, depth + 1)); }
        return out;
      }
      case "binary_expression": {
        if (e.childForFieldName("operator")?.text !== "??" && !e.children.some((c) => c.type === "??")) return [];
        const out: Source[] = [];
        for (const f of ["left", "right"]) { const c = e.childForFieldName(f); if (c) out.push(...sourcesOf(c, broad, depth + 1)); }
        return out;
      }
      case "cast_expression": {
        const v = e.childForFieldName("value");
        return v ? sourcesOf(v, broad, depth + 1) : [];
      }
      case "as_expression": {
        const v = e.childForFieldName("left");
        return v ? sourcesOf(v, broad, depth + 1) : [];
      }
      case "await_expression": {
        const inner = e.namedChildren[0];
        return inner ? sourcesOf(inner, broad, depth + 1) : [];
      }
      case "invocation_expression": {
        // A call's result: what a factory returns, known to core through the callee's `return` facts.
        const f = e.childForFieldName("function");
        if (f?.type === "member_access_expression" && f.childForFieldName("name")?.text === "Invoke") return [];
        const name = csharpCallHooks.resolveCallName?.(e);
        return name && name !== "nameof" ? [{ kind: "result", call: name, line }] : [];
      }
    }
    return [];
  };

  const bindAt = (to: ValueCell, sources: readonly Source[], line: number): void => {
    for (const s of sources) {
      if (s.kind === "seed") emit({ ...s, to });
      else if (s.kind === "copy") emit({ kind: "copy", from: s.from, to, line, ...(s.lambda ? { lambda: s.lambda } : {}) });
      else emit({ kind: "result", call: s.call, line: s.line, to });
    }
  };
  const tempCounter = new Map<string, number>();
  /** A cell holding `sources`: the one cell of a lone copy, else a temporary. */
  const cellFor = (sources: readonly Source[], tag: string, line: number): ValueCell | null => {
    if (sources.length === 0) return null;
    if (sources.length === 1 && sources[0]!.kind === "copy") return sources[0]!.from;
    const n = (tempCounter.get(tag) ?? 0) + 1;
    tempCounter.set(tag, n);
    const to: ValueCell = { name: `$${tag}${n}` };
    bindAt(to, sources, line);
    return to;
  };

  // ── Statements ──────────────────────────────────────────────────────────────
  const delegateReturn = shapeOfType(unwrapTask(returnType), delegates);
  const handledCalls = new Set<number>();

  const assign = (leftNode: Node, right: Node, line: number): void => {
    const left = unwrapExpression(leftNode);
    if (left.type === "element_access_expression") {
      const cells = elementCells(left);
      if (!cells) return;
      const sources = sourcesOf(right, true);
      for (const to of cells.writes) bindAt(to, sources, line);
      return;
    }
    const h = holderOf(left);
    if (!h) return;
    // A destination whose type is stated holds delegates; an unknown one (`other.Saved`, a `var`) only what is surely a method group.
    const known = h.shape === "delegate" || h.shape === "collection" || h.shape === "named";
    if (h.shape === "named") {
      // A name the class calls, of a type another file may declare as a delegate: it takes what is surely a function
      // value, and the value of a variable declared with that same type (`_onSigned = cb`).
      const r = unwrapExpression(right);
      const sources = sourcesOf(right, true);
      const from = r.type === "identifier" && isLocal(r.text) && plainTypeName(typeOfName(r.text)) === plainTypeName(h.type) ? { name: r.text } : null;
      bindAt(h.cell, from ? [...sources, { kind: "copy", from }] : sources, line);
      return;
    }
    if (h.shape === "collection") {
      // `handlers = new() { … }` / `new List<Action> { … }`: the initializer's elements.
      bindAt(wholeCollection(h), collectionElements(right), line);
      return;
    }
    const sources = sourcesOf(right, known);
    if (sources.length === 0) return;
    // A member of an untyped receiver only takes method groups (`club.Handler = Save`), never plain value copies of unknown shape.
    bindAt(h.cell, sources, line);
  };

  /** The delegate elements a collection initializer (`new List<Action> { Save, Load }`, `{ ["a"] = Save }`) lists. */
  const collectionElements = (expr: Node): Source[] => {
    const e = unwrapExpression(expr);
    if (e.type !== "object_creation_expression" && e.type !== "implicit_object_creation_expression") return [];
    const init = e.childForFieldName("initializer") ?? e.namedChildren.find((c) => c.type === "initializer_expression") ?? null;
    if (!init) return [];
    const out: Source[] = [];
    for (const item of init.namedChildren) {
      if (item.type === "assignment_expression") { const r = item.childForFieldName("right"); if (r) out.push(...sourcesOf(r, true)); }
      else if (item.type === "initializer_expression") { const last = item.namedChildren[item.namedChildren.length - 1]; if (last) out.push(...sourcesOf(last, true)); }
      else out.push(...sourcesOf(item, true));
    }
    return out;
  };

  const declareInit = (declarator: Node): void => {
    const nameNode = declarator.childForFieldName("name");
    const init = declarator.namedChildren.find((c) => c.id !== nameNode?.id && c.type !== "bracketed_argument_list") ?? null;
    if (!nameNode || !init) return;
    const name = nameNode.text;
    const info = locals.get(name);
    if (!info) return;
    const line = init.startPosition.row + 1;
    if (info.shape === "collection") {
      bindAt({ name, member: "[]" }, collectionElements(init), line);
      // A collection handed over whole (`var copy = handlers`) shares its elements.
      const from = holderOf(init);
      if (from?.shape === "collection") emit({ kind: "copy", from: wholeCollection(from), to: { name, member: "[]" }, line });
      return;
    }
    if (info.shape === null) return;
    if (info.shape === "unknown" && !valueUses.has(name)) return;
    const sources = sourcesOf(init, info.shape === "delegate");
    // An `unknown` local takes only what is surely a function value: a copy, a method group of the class, a result.
    bindAt({ name }, sources, line);
  };

  const visitCall = (call: Node): void => {
    const line = call.startPosition.row + 1;
    const fnNode = call.type === "invocation_expression" ? call.childForFieldName("function") : null;
    const callName = call.type === "constructor_initializer" ? chained ?? null : csharpCallHooks.resolveCallName?.(call) ?? null;

    if (fnNode) {
      // ── invoke ──
      const f = unwrapExpression(fnNode);
      let invoked: ValueCell | null = null;
      let ifFnType: string | undefined;
      if (f.type === "identifier") {
        const h = holderOf(f);
        if (h && h.shape !== "collection") { invoked = h.cell; if (h.shape === "named") ifFnType = plainTypeName(h.type) ?? undefined; }
      } else if (f.type === "member_access_expression") {
        const nm = f.childForFieldName("name")?.text;
        const target = f.childForFieldName("expression");
        if (target?.type === "this" && nm && isMember(nm) && shapeOfName(nm) !== "collection") {
          invoked = { name: "this", member: nm };
          if (shapeOfName(nm) === "named") ifFnType = plainTypeName(members.get(nm)) ?? undefined;
        } else if (nm === "Invoke" && target) {
          const h = holderOf(target);
          if (h && (h.shape === "delegate" || h.shape === "named")) { invoked = h.cell; if (h.shape === "named") ifFnType = plainTypeName(h.type) ?? undefined; }
        }
      } else if (f.type === "conditional_access_expression") {
        const cond = f.childForFieldName("condition");
        const last = f.namedChildren[f.namedChildren.length - 1];
        if (cond && last?.type === "member_binding_expression" && last.childForFieldName("name")?.text === "Invoke") {
          const h = holderOf(cond);
          if (h && (h.shape === "delegate" || h.shape === "named")) { invoked = h.cell; if (h.shape === "named") ifFnType = plainTypeName(h.type) ?? undefined; }
        }
      } else if (f.type === "element_access_expression") {
        const cells = elementCells(f);
        if (cells) invoked = cells.read;
      }
      // An element's call (`handlers[key]()`) is no call row of the extractor: it is named `handlers[]`.
      const invokeName = f.type === "element_access_expression" ? `${f.childForFieldName("expression")?.text ?? ""}[]` : callName;
      if (invoked && invokeName) emit({ kind: "invoke", cell: invoked, call: invokeName, line, ...(ifFnType ? { ifFnType } : {}) });

      // ── a store into a collection: `handlers.Add(Save)`, `handlers.Add("a", Save)`, `queue.Enqueue(f)` ──
      if (f.type === "member_access_expression") {
        const nm = f.childForFieldName("name")?.text ?? "";
        const target = f.childForFieldName("expression");
        const args = argumentsOf(call);
        const h = target ? holderOf(target) : null;
        if (h?.shape === "collection" && STORE_METHODS.has(nm) && args.length > 0) {
          const value = args[args.length - 1]!.expr;
          const sources = sourcesOf(value, true);
          const key = args.length === 2 ? literalKey(args[0]!.expr) : null;
          const all = wholeCollection(h);
          bindAt(all, sources, line);
          if (key && !h.collapsed && h.cell.member === undefined) bindAt({ name: h.cell.name, member: key }, sources, line);
          handledCalls.add(call.id);
        } else if (h?.shape === "collection" && nm === "TryGetValue" && args.length === 2) {
          // `handlers.TryGetValue(key, out var h)`: h holds what the dictionary holds under that key.
          const out = unwrapExpression(args[1]!.expr);
          const outName = out.type === "declaration_expression" ? out.childForFieldName("name")?.text : out.type === "identifier" ? out.text : undefined;
          if (outName && isLocal(outName)) {
            const key = !h.collapsed && h.cell.member === undefined ? literalKey(args[0]!.expr) : null;
            const from = key ? { name: h.cell.name, member: key } : wholeCollection(h);
            emit({ kind: "copy", from, to: { name: outName }, line });
          }
          handledCalls.add(call.id);
        }
      }
    }

    // ── arguments: `Run(Save, handler)` ──
    if (handledCalls.has(call.id) || !callName || callName === "nameof") return;
    const args = argumentsOf(call);
    args.forEach((a, index) => {
      const sources = sourcesOf(a.expr, false);
      const from = cellFor(sources, `a${line}_${call.startPosition.column}_${index}_`, line);
      // A named argument (`Schedule(callback: OnFullTime)`) binds the formal of that name, never one by position.
      if (!from) return;
      // This grammar states the label as the argument's `name` field; `argumentsOf` reads only a `name_colon` child, so `a.name` stays null.
      const label = a.name ?? a.expr.parent?.childForFieldName("name")?.text ?? null;
      if (label !== null) emit({ kind: "arg", call: callName, line, index: -1, name: label, from });
      else emit({ kind: "arg", call: callName, line, index, from });
    });
  };

  let lambdaDepth = 0;
  const walk = (node: Node): void => {
    switch (node.type) {
      case "local_function_statement": return;
      case "variable_declarator": declareInit(node); break;
      case "assignment_expression": {
        const op = node.children.find((c) => !c.isNamed && /^[+\-*/]?=$/.test(c.type))?.type ?? node.childForFieldName("operator")?.text;
        const left = node.childForFieldName("left");
        const right = node.childForFieldName("right");
        // `+=` subscribes (an event); `-=` and the arithmetic forms say nothing.
        if (left && right && (op === "=" || op === "+=")) assign(left, right, node.startPosition.row + 1);
        break;
      }
      case "invocation_expression":
      case "object_creation_expression":
      case "implicit_object_creation_expression":
      case "constructor_initializer":
        visitCall(node);
        break;
      case "foreach_statement": {
        const left = node.childForFieldName("left");
        const right = node.childForFieldName("right");
        if (left?.type === "identifier" && right) {
          const h = holderOf(right);
          if (h?.shape === "collection") emit({ kind: "copy", from: wholeCollection(h), to: { name: left.text }, line: node.startPosition.row + 1 });
        }
        break;
      }
      case "return_statement": {
        if (lambdaDepth > 0) break; // a lambda's own return, not this member's
        const value = node.namedChildren[0];
        if (value && delegateReturn) {
          const from = cellFor(sourcesOf(value, true), `r${node.startPosition.row + 1}_`, node.startPosition.row + 1);
          if (from) emit({ kind: "return", from, line: node.startPosition.row + 1 });
        }
        break;
      }
    }
    const isLambda = LAMBDAS.has(node.type);
    if (isLambda) lambdaDepth++;
    for (const c of node.namedChildren) walk(c);
    if (isLambda) lambdaDepth--;
  };

  if (roots.length === 1 && body.type === "arrow_expression_clause") {
    const value = body.namedChildren[0];
    if (value && delegateReturn) {
      const line = value.startPosition.row + 1;
      const from = cellFor(sourcesOf(value, true), `r${line}_`, line);
      if (from) emit({ kind: "return", from, line });
    }
    walk(body);
  } else {
    for (const r of roots) walk(r);
  }
  return facts;
}

/**
 * The delegate-valued initializers of a class's fields (`private Action _onClose = Close;`, a handler table
 * `{ ["a"] = Save }`): they run in a constructor, so they are stated as that constructor's facts.
 *
 * A field's delegate initializer is stated on the class's first constructor.
 */
export function csharpFieldInitFacts(classBody: Node, ctx: ClassValueContext): ValueFlowFact[] {
  const facts: ValueFlowFact[] = [];
  const hold = (name: string, type: string | null, init: Node | null): void => {
    const shape = shapeOfType(type, ctx.delegates);
    if (!name || !init || (shape !== "delegate" && shape !== "collection")) return;
    const to: ValueCell = { name: "this", member: name };
    const direct = (x: Node, depth = 0): void => {
      const v = unwrapExpression(x);
      const line = v.startPosition.row + 1;
      if (depth > 3) return;
      const own = v.type === "member_access_expression" && v.childForFieldName("expression")?.type === "this" ? v.childForFieldName("name")?.text : undefined;
      if (v.type === "lambda_expression" || v.type === "anonymous_method_expression") {
        const env: LambdaEnv = {
          holder: (expr) => {
            const own = expr.type === "identifier" ? expr.text : expr.type === "member_access_expression" && expr.childForFieldName("expression")?.type === "this" ? expr.childForFieldName("name")?.text : undefined;
            return own !== undefined && shapeOfType(ctx.members.get(own), ctx.delegates) === "delegate" ? { name: "this", member: own } : null;
          },
          isLocalFunction: () => false,
        };
        for (const s of lambdaSourcesOf(v, env)) facts.push(s.kind === "seed" ? { kind: "seed", to, fn: s.fn, line: s.line, ...(s.lambda ? { lambda: s.lambda } : {}) } : { kind: "copy", from: s.from, to, line, ...(s.lambda ? { lambda: s.lambda } : {}) });
      } else if (v.type === "identifier" && ctx.methods.has(v.text)) facts.push({ kind: "seed", to, fn: v.text, line });
      else if (own && ctx.methods.has(own)) facts.push({ kind: "seed", to, fn: `this.${own}`, line });
      else if (v.type === "object_creation_expression" && shapeOfType(v.childForFieldName("type")?.text, ctx.delegates) === "delegate") {
        const a = argumentsOf(v);
        if (a.length === 1) direct(a[0]!.expr, depth + 1);
      } else if (v.type === "conditional_expression") {
        for (const f of ["consequence", "alternative"]) { const c = v.childForFieldName(f); if (c) direct(c, depth + 1); }
      }
    };
    if (shape === "delegate") { direct(init); return; }
    const made = unwrapExpression(init);
    if (made.type !== "object_creation_expression" && made.type !== "implicit_object_creation_expression") return;
    const list = made.childForFieldName("initializer") ?? made.namedChildren.find((c) => c.type === "initializer_expression") ?? null;
    for (const item of list?.namedChildren ?? []) {
      if (item.type === "assignment_expression") { const r = item.childForFieldName("right"); if (r) direct(r); }
      else if (item.type === "initializer_expression") { const last = item.namedChildren[item.namedChildren.length - 1]; if (last) direct(last); }
      else direct(item);
    }
  };
  for (const member of classBody.namedChildren) {
    if (member.type === "field_declaration") {
      const decl = member.namedChildren.find((c) => c.type === "variable_declaration");
      const type = decl?.childForFieldName("type")?.text ?? null;
      for (const d of decl?.namedChildren ?? []) {
        if (d.type !== "variable_declarator") continue;
        const nm = d.childForFieldName("name");
        hold(nm?.text ?? "", type, d.namedChildren.find((c) => c.id !== nm?.id && c.type !== "bracketed_argument_list") ?? null);
      }
    } else if (member.type === "property_declaration") {
      hold(member.childForFieldName("name")?.text ?? "", member.childForFieldName("type")?.text ?? null, member.childForFieldName("value") ?? null);
    }
  }
  return facts;
}

/** What a class declares, for `csharpValueFlow`. */
/**
 * Events: `r.Saved += OnSaved` stores into the declaring class's cell and the raise inside it invokes it; the
 * plugin lists a class's events in `ClassInfo.events` (they are no properties), so a subscription through a
 * derived type lands in the base class's cell, and one through an interface that declares the event too reaches
 * the implementer's raise (`fieldCell` copies the interface's cell into the declarer's, one way, never between two
 * implementers).
 */
export function classValueContext(classBody: Node, delegates: ReadonlySet<string>): ClassValueContext {
  const members = new Map<string, string | null>();
  const methods = new Set<string>();
  for (const m of classBody.namedChildren) {
    switch (m.type) {
      case "method_declaration": {
        const n = m.childForFieldName("name")?.text;
        if (n) methods.add(n);
        break;
      }
      case "property_declaration":
      case "event_declaration": {
        const n = m.childForFieldName("name")?.text;
        if (n) members.set(n, m.childForFieldName("type")?.text ?? null);
        break;
      }
      case "field_declaration":
      case "event_field_declaration": {
        const decl = m.namedChildren.find((c) => c.type === "variable_declaration");
        const type = decl?.childForFieldName("type")?.text ?? null;
        for (const d of decl?.namedChildren ?? []) {
          const n = d.type === "variable_declarator" ? d.childForFieldName("name")?.text : undefined;
          if (n) members.set(n, type);
        }
        break;
      }
    }
  }
  // Members of a plain type name that the class calls like a function: only a delegate allows it.
  let calledNamed: Set<string> | undefined;
  if ([...members.values()].some((t) => plainTypeName(t))) {
    const called = calledNames(classBody.text);
    for (const [n, t] of members) if (called.has(n) && plainTypeName(t) && !shapeOfType(t, delegates)) (calledNamed ??= new Set()).add(n);
  }
  return { members, methods, delegates, ...(calledNamed ? { calledNamed } : {}) };
}
