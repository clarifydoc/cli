import type { Node } from "web-tree-sitter";
import type { FunctionInfo } from "../../../types/analysis.js";
import { CSHARP_BUILTINS } from "./builtins.js";
import { typeTestNarrowedType } from "./type-tests.js";
import { callChainText } from "../../shared/call-graph.js";

/**
 * What a C# expression or declaration says about the TYPE of a value — the
 * facts the symbol linker needs to send `x.Method()` to the class `x` really
 * is: a local's declared or constructed type, a service-locator lookup
 * (`sp.GetRequiredService<IPricing>()`, Autofac `c.Resolve<T>()`), a cast, and
 * the DI key an injection point or lookup names. Only what the source states;
 * an initializer whose type would need inference (`var x = Make()`) gives
 * nothing.
 */

export interface StaticType {
  /** The type as written (`IRepo<User>`, `Shop.Domain.IAudit`) — core normalizes it. */
  type: string;
  /** The DI key the lookup named (`GetRequiredKeyedService<T>("k")` → `k`). */
  qualifier?: string;
}

type LocalType = NonNullable<FunctionInfo["localTypes"]>[number];

/** Generic container lookups whose type argument is the type they return. */
const LOOKUPS: ReadonlySet<string> = new Set([
  "GetRequiredService", "GetService", // Microsoft.Extensions.DependencyInjection
  "Resolve", "ResolveOptional", // Autofac (Unity/DryIoc spell `Resolve<T>` the same)
  "GetInstance", // Simple Injector
]);

/** The keyed/named lookups: the first argument is the key. */
const KEYED_LOOKUPS: ReadonlySet<string> = new Set([
  "GetRequiredKeyedService", "GetKeyedService", // .NET 8 keyed services
  "ResolveNamed", "ResolveKeyed", "ResolveOptionalNamed", "ResolveOptionalKeyed", // Autofac
]);

/** Declared-type node kinds that can name a project class (not `int`, arrays, tuples, `ref T`). */
const NAMED_TYPE_NODES: ReadonlySet<string> = new Set([
  "identifier", "generic_name", "qualified_name", "nullable_type", "alias_qualified_name",
]);

/**
 * Function-expression scopes: an anonymous one (passed as an argument) runs on
 * behalf of the enclosing member — the call walk descends into it (see
 * call-hooks.ts) — so its typed parameters and locals belong to that member
 * too. One bound to a name is a scope of its own.
 */
const FUNCTION_EXPRESSIONS: ReadonlySet<string> = new Set(["lambda_expression", "anonymous_method_expression"]);

/** The method name and type arguments of a callee's name node (`AddScoped<IFoo, Foo>` / `Add`). */
export function methodNameOf(nameNode: Node | null): { method: string; typeArgs: Node[] } | null {
  if (!nameNode) return null;
  if (nameNode.type === "identifier") return { method: nameNode.text, typeArgs: [] };
  if (nameNode.type !== "generic_name") return null;
  let method = "";
  let typeArgs: Node[] = [];
  for (const child of nameNode.namedChildren) {
    if (child.type === "identifier") method = child.text;
    else if (child.type === "type_argument_list") typeArgs = child.namedChildren;
  }
  return method ? { method, typeArgs } : null;
}

/** Strip what does not change a value's type: `(x)`, the null-forgiving `x!`. */
export function unwrapExpression(node: Node): Node {
  let cur = node;
  for (;;) {
    if (cur.type === "parenthesized_expression") {
      const inner = cur.namedChild(0);
      if (!inner) return cur;
      cur = inner;
    } else if (cur.type === "postfix_unary_expression" && cur.child(cur.childCount - 1)?.type === "!") {
      const inner = cur.namedChild(0);
      if (!inner) return cur;
      cur = inner;
    } else {
      return cur;
    }
  }
}

/** Positional/named argument expressions of a call or construction. */
export function argumentsOf(call: Node): Array<{ name: string | null; expr: Node }> {
  // A constructor initializer (`: this(a, 1)`) states no `arguments` field: its argument list is its one child.
  const list = call.childForFieldName("arguments") ?? (call.type === "constructor_initializer" ? call.namedChildren.find((c) => c.type === "argument_list") : null);
  if (!list) return [];
  const out: Array<{ name: string | null; expr: Node }> = [];
  for (const arg of list.namedChildren) {
    if (arg.type !== "argument") continue;
    let name: string | null = null;
    let expr: Node | null = null;
    for (const part of arg.namedChildren) {
      if (part.type === "name_colon") name = part.namedChild(0)?.text ?? null;
      else expr = part;
    }
    if (expr) out.push({ name, expr });
  }
  return out;
}

/**
 * A DI key as both sides spell it: a string literal's content (`"blob"` →
 * `blob`, `@"blob"` too), `nameof(BlobStorage)` → `BlobStorage` (what it
 * evaluates to), anything else (`Keys.Blob`, a const) as its source text.
 */
export function keyText(expr: Node): string | null {
  const node = unwrapExpression(expr);
  const text = node.text;
  switch (node.type) {
    case "string_literal":
      return text.slice(1, -1);
    case "verbatim_string_literal":
      return text.slice(2, -1);
    case "raw_string_literal":
      return text.replace(/^"{3,}|(?<!")"{3,}$/g, "").trim();
    case "invocation_expression": {
      const fn = node.childForFieldName("function");
      if (fn?.type === "identifier" && fn.text === "nameof") {
        const arg = argumentsOf(node)[0]?.expr;
        return arg ? (arg.text.split(".").pop() ?? null) : null;
      }
      break;
    }
  }
  const collapsed = text.replace(/\s+/g, "");
  return collapsed.length > 0 ? collapsed : null;
}

/**
 * A container lookup's result type: `sp.GetRequiredService<IFoo>()`,
 * `sp.GetService<IFoo>()`, `sp.GetRequiredKeyedService<IFoo>("k")` (key →
 * qualifier), Autofac `c.Resolve<IFoo>()` / `c.ResolveNamed<IFoo>("n")`.
 * Non-generic `GetService(typeof(T))` returns `object` — its type comes from
 * the cast around it (see `staticTypeOf`).
 */
export function containerLookup(invocation: Node): StaticType | null {
  const fn = invocation.childForFieldName("function");
  if (fn?.type !== "member_access_expression") return null;
  const name = fn.childForFieldName("name");
  if (name?.type !== "generic_name") return null;
  const m = methodNameOf(name);
  if (!m || m.typeArgs.length !== 1) return null;
  const keyed = KEYED_LOOKUPS.has(m.method);
  if (!keyed && !LOOKUPS.has(m.method)) return null;
  const out: StaticType = { type: m.typeArgs[0]!.text };
  const first = argumentsOf(invocation)[0]?.expr;
  if (keyed) {
    const key = first ? keyText(first) : null;
    if (!key) return null;
    out.qualifier = key;
  } else if (m.method === "Resolve" && first && isStringLiteral(first)) {
    // Unity's named resolve: `container.Resolve<IFoo>("name")`.
    out.qualifier = keyText(first) ?? undefined;
  }
  return out;
}

function isStringLiteral(node: Node): boolean {
  const t = unwrapExpression(node).type;
  return t === "string_literal" || t === "verbatim_string_literal" || t === "raw_string_literal";
}

/**
 * The type an expression evaluates to, when the expression states it:
 * a construction (`new Foo(..)`), a cast (`(IFoo)x`), `x as IFoo`, a
 * container lookup. Null for anything that would need inference.
 */
export function staticTypeOf(expr: Node): StaticType | null {
  const node = unwrapExpression(expr);
  switch (node.type) {
    case "object_creation_expression":
    case "cast_expression": {
      const type = node.childForFieldName("type");
      return type ? { type: type.text } : null;
    }
    case "as_expression": {
      const type = node.childForFieldName("right");
      return type ? { type: type.text } : null;
    }
    case "invocation_expression":
      return containerLookup(node);
  }
  return null;
}

/** A type as written without the `global::` anchor, which only roots the namespace (`global::League.Scout` is `League.Scout`). */
export function unanchoredType<T extends string | null>(type: T): T {
  return (type?.startsWith("global::") ? type.slice(8) : type) as T;
}

/** `Shop.Domain.IRepo<User>?` → `IRepo`; null when no class name is left. */
export function bareTypeName(text: string): string | null {
  let t = text.replace(/\s+/g, "").replace(/^global::/, "");
  const lt = t.indexOf("<");
  if (lt >= 0) t = t.slice(0, lt);
  t = t.replace(/\?$/, "");
  const colons = t.lastIndexOf("::");
  if (colons >= 0) t = t.slice(colons + 2);
  t = t.slice(t.lastIndexOf(".") + 1);
  return /^[A-Za-z_]\w*$/.test(t) ? t : null;
}

/** A type that can be a project class: not a keyword type, not a known BCL type. */
function isProjectTypeCandidate(text: string): boolean {
  const bare = bareTypeName(text);
  return bare !== null && !CSHARP_BUILTINS.has(bare);
}

/**
 * `meta.calls.receiverTypeOf`: the receiver of `x.M()` is typed by the
 * expression itself — a container lookup chained into the call
 * (`sp.GetRequiredService<IPricing>().Quote(o)`, `c.ResolveNamed<IStore>("n").Find()`),
 * a construction (`new Foo().Run()`) or a cast (`((IFoo)x).Run()`). Called for
 * every call node, so it bails out on the callee's and receiver's node types
 * before reading any text.
 */
export function csharpReceiverTypeOf(node: Node): StaticType | null {
  if (node.type !== "invocation_expression") return null;
  const callee = node.childForFieldName("function");
  if (!callee) return null;
  let receiver: Node | null;
  if (callee.type === "member_access_expression") receiver = callee.childForFieldName("expression");
  else if (callee.type === "conditional_access_expression") receiver = callee.childForFieldName("condition");
  else return null;
  if (!receiver) return null;
  const t = receiver.type;
  if (t === "identifier") {
    const narrowed = typeTestNarrowedType(node, receiver.text);
    return narrowed && isProjectTypeCandidate(narrowed.type) ? narrowed : null;
  }
  if (
    t !== "invocation_expression" && t !== "parenthesized_expression" && t !== "postfix_unary_expression" &&
    t !== "object_creation_expression"
  ) return null;
  const found = staticTypeOf(receiver);
  return found && isProjectTypeCandidate(found.type) ? found : null;
}

/**
 * Attributes that name the DI key an injection point is resolved by:
 * `[FromKeyedServices("k")]` (.NET 8 parameters), Autofac `[KeyFilter("k")]`
 * (constructor parameters), Unity `[Dependency("name")]`, Blazor
 * `[Inject(Key = "k")]` (properties). Attribute name → the argument holding
 * the key (`null` = first positional).
 */
export const PARAM_KEY_ATTRIBUTES: ReadonlyMap<string, string | null> = new Map([
  ["FromKeyedServices", null], ["KeyFilter", null], ["Dependency", null],
]);
export const PROPERTY_KEY_ATTRIBUTES: ReadonlyMap<string, string | null> = new Map([
  ["Inject", "Key"], ["Dependency", null],
]);

/** The DI key the attributes on a parameter/property name, if any. */
export function injectionKey(owner: Node, attributes: ReadonlyMap<string, string | null>): string | undefined {
  for (const list of owner.children) {
    if (list.type !== "attribute_list") continue;
    for (const attr of list.namedChildren) {
      if (attr.type !== "attribute") continue;
      const rawName = attr.childForFieldName("name")?.text ?? "";
      const name = rawName.split(".").pop()!.replace(/Attribute$/, "");
      if (!attributes.has(name)) continue;
      const wanted = attributes.get(name)!;
      const argList = attr.namedChildren.find((c) => c.type === "attribute_argument_list");
      for (const arg of argList?.namedChildren ?? []) {
        if (arg.type !== "attribute_argument") continue;
        // `Key = "k"` (a `name` field, or name_equals) / `key: "k"` / positional.
        const nameField = arg.childForFieldName("name");
        let argName: string | null = nameField?.text ?? null;
        let value: Node | null = null;
        for (const part of arg.namedChildren) {
          if (part.type === "name_equals" || part.type === "name_colon") argName = part.namedChild(0)?.text ?? argName;
          else if (part.id !== nameField?.id) value = part;
        }
        if (!value) continue;
        if (wanted === null ? argName === null : argName === wanted) {
          const key = keyText(value);
          if (key) return key;
        }
      }
    }
  }
  return undefined;
}

/**
 * Typed locals of a file's top-level statements (`Program.cs`:
 * `var pricing = app.Services.GetRequiredService<IPricing>();`) — the scope of
 * core's `<setup>` pseudo-function. Its call walk stops at every lambda, so
 * lambdas are boundaries here too. Core has no hook that hands `<setup>` its
 * locals yet; this is what one would call.
 */
export function extractCsharpTopLevelLocalTypes(root: Node): LocalType[] | undefined {
  const statements = root.namedChildren.filter((c) => c.type === "global_statement");
  if (statements.length === 0) return undefined;
  const found = statements.flatMap((s) => s.descendantsOfType(SCOPE_NODE_TYPES));
  return localTypesFrom(found, new Set(statements.map((s) => s.id)), false);
}

/** The node kinds a body's typed locals (and the reassignments that qualify them) come from. */
const SCOPE_NODE_TYPES = [
  "variable_declaration", "foreach_statement", "declaration_pattern", "declaration_expression",
  "lambda_expression", "assignment_expression", "catch_declaration", "local_function_statement",
];

/**
 * One file's declaration/assignment nodes, queried ONCE and sliced per member
 * body. `descendantsOfType` costs a fixed ~25 µs per call before it walks
 * anything (it maps type names to grammar symbols in JS), which per method
 * body was as much as the call walk itself; one query per file is not.
 */
export class FileScopeNodes {
  private nodes: Node[] | null = null;
  constructor(private readonly root: Node) {}

  /** Nodes of `types` that start inside `scope`, in document order. */
  within(scope: Node, types?: ReadonlySet<string>): Node[] {
    const nodes = (this.nodes ??= this.root.descendantsOfType(SCOPE_NODE_TYPES));
    const start = scope.startIndex;
    const end = scope.endIndex;
    let lo = 0;
    let hi = nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (nodes[mid]!.startIndex < start) lo = mid + 1;
      else hi = mid;
    }
    const out: Node[] = [];
    for (let i = lo; i < nodes.length && nodes[i]!.startIndex < end; i++) {
      const n = nodes[i]!;
      if (n.id !== scope.id && (!types || types.has(n.type))) out.push(n);
    }
    return out;
  }

  /**
   * Typed locals of a member body (`FunctionInfo.localTypes`):
   *   - `var x = <expr>` — the type `<expr>` states (`new Foo()`, a cast, a
   *     container lookup — with its key);
   *   - `T x = new U()` — `U` when `x` is never reassigned in the body (the object
   *     is exactly a `U`), else the declared `T`;
   *   - `T x = …` / `T x;` / `T x = new()` — `T`;
   *   - `foreach (T x in …)`, `o is T x`, `out T x`, and the typed parameters of a
   *     lambda passed as an argument (`(IRepo r) => r.All()`).
   * A name declared with different types in scopes that share no line (two
   * sections of a `switch`, two sibling blocks) is one entry per declaration,
   * each stating the lines it is visible on (`line`/`endLine`). Where the
   * scopes overlap (a lambda's parameter over the local it shadows, two arms on
   * one line) it is left out — the call list cannot tell which one a call used.
   */
  /** Declaration nodes of a member body that are its own code (not a local function's), in document order. */
  ownNodes(body: Node): Node[] {
    const ids = new Set([body.id]);
    return this.within(body).filter((n) => inScope(n, ids, true));
  }

  localTypesOf(body: Node | null): LocalType[] | undefined {
    return body ? localTypesFrom(this.within(body), new Set([body.id]), true) : undefined;
  }
}

/** What one declaration statement states of the names it declares. */
export const declaredLocals = (statement: Node): LocalType[] =>
  localTypesFrom(statement.namedChildren.filter((c) => c.type === "variable_declaration"), new Set([statement.id]), true) ?? [];

function localTypesFrom(found: Node[], scopeIds: ReadonlySet<number>, intoLambdas: boolean): LocalType[] | undefined {
  if (found.length === 0) return undefined;

  const reassigned = new Set<string>();
  const byName = new Map<string, LocalType | null>();
  // Initializer calls by name, one per distinct call: a stated type beats
  // them all, and the linker types the local only when their returns agree.
  const fromCalls = new Map<string, Map<string, LocalType>>();
  // Every declaration with the lines it is visible on: read where a name has several types.
  const declarations = new Map<string, Array<{ entry: LocalType; line: number; endLine: number }>>();
  let declaring: Node | null = null;
  const put = (name: string, entry: LocalType): void => {
    if (declaring) {
      const line = declaring.startPosition.row + 1;
      (declarations.get(name) ?? declarations.set(name, []).get(name)!).push({ entry, line, endLine: scopeEndLine(declaring) });
    }
    if (entry.from) {
      const calls = fromCalls.get(name) ?? new Map<string, LocalType>();
      const key = `${entry.awaited ? "await " : ""}${entry.fromIndex === undefined ? "" : `${entry.fromIndex}:`}${entry.from}`;
      // The same call under another initializer (or none) is no single choice.
      const held = calls.get(key);
      if (held && held.choice !== entry.choice) {
        delete held.choice;
        delete entry.choice;
      }
      calls.set(key, entry);
      fromCalls.set(name, calls);
      return;
    }
    const prev = byName.get(name);
    if (prev === undefined) byName.set(name, entry);
    else if (prev && (prev.type !== entry.type || prev.qualifier !== entry.qualifier)) byName.set(name, null);
  };
  const add = (name: string | undefined, type: string | undefined, qualifier?: string): void => {
    if (!name || !type) return;
    const entry: LocalType = { name, type };
    if (qualifier) entry.qualifier = qualifier;
    put(name, entry);
  };
  // Declarations whose type depends on whether the name is reassigned.
  const constructed: Array<{ name: string; declared: string; built: string; node: Node }> = [];

  for (const node of found) {
    declaring = node;
    if (node.type === "assignment_expression") {
      // Any scope: a closure can reassign the local it captures.
      const left = node.childForFieldName("left");
      if (left?.type === "identifier") reassigned.add(left.text);
      else if (left?.type === "tuple_expression" && inScope(node, scopeIds, intoLambdas)) {
        // `(var club, var player) = Load();`: a fresh local per `var` position, typed by what the call returns.
        const init = node.childForFieldName("right");
        const call = init ? initializerCall(init) : null;
        if (call) {
          left.namedChildren.forEach((arg, index) => {
            const decl = arg.type === "argument" ? arg.namedChild(0) : null;
            const name = decl?.type === "declaration_expression" && decl.namedChild(0)?.type === "implicit_type" ? decl.childForFieldName("name")?.text : undefined;
            if (name) put(name, { name, type: "", ...call, fromIndex: index });
          });
        }
      }
      continue;
    }
    if (!inScope(node, scopeIds, intoLambdas)) continue;
    switch (node.type) {
      case "variable_declaration": {
        const typeNode = node.childForFieldName("type");
        if (!typeNode) break;
        const implicit = typeNode.type === "implicit_type";
        if (!implicit && !NAMED_TYPE_NODES.has(typeNode.type)) break;
        for (const decl of node.namedChildren) {
          if (decl.type !== "variable_declarator") continue;
          const pattern = implicit ? decl.namedChildren.find((c) => c.type === "tuple_pattern") : undefined;
          if (pattern) {
            // `var (club, player) = Load();`: each name at its position is a local of the call's result at that
            // index (`fromIndex`); a discard or a nested pattern only takes up a position.
            const init = decl.namedChildren.find((c) => c.id !== pattern.id && c.type !== "bracketed_argument_list");
            const call = init ? initializerCall(init) : null;
            if (call) {
              pattern.namedChildren.forEach((part, index) => {
                if (part.type === "identifier") put(part.text, { name: part.text, type: "", ...call, fromIndex: index });
              });
            }
            continue;
          }
          const nameNode = decl.childForFieldName("name");
          const name = nameNode?.text;
          if (!name) continue;
          const init = decl.namedChildren.find((c) => c.id !== nameNode!.id && c.type !== "bracketed_argument_list");
          const stated = init ? staticTypeOf(init) : null;
          if (implicit) {
            if (stated) add(name, stated.type, stated.qualifier);
            else {
              // `var s = await repo.FindAsync(id)` — typed by what the call
              // is declared to return; the linker reads that.
              const call = init ? initializerCall(init) : null;
              const read = call || !init ? null : plainMemberRead(init);
              if (call) put(name, { name, type: "", ...call });
              // `var s = _options.Value` / `var m = club.Manager`: a plain member read, for the linker to type.
              else if (read) put(name, { name, type: "", from: read, member: true });
              // `var api = x ? Clubs() : Players()`: each arm's call, marked as one choice.
              else for (const arm of init ? conditionalArmCalls(init) ?? [] : []) put(name, { name, type: "", choice: decl.startIndex, ...arm });
            }
          } else if (stated && init && unwrapExpression(init).type === "object_creation_expression") {
            constructed.push({ name, declared: typeNode.text, built: stated.type, node });
          } else {
            add(name, typeNode.text, stated?.qualifier);
          }
        }
        break;
      }
      case "foreach_statement": {
        const typeNode = node.childForFieldName("type");
        const left = node.childForFieldName("left");
        if (typeNode && NAMED_TYPE_NODES.has(typeNode.type) && left?.type === "identifier") add(left.text, typeNode.text);
        break;
      }
      case "declaration_pattern":
      case "declaration_expression": {
        const typeNode = node.childForFieldName("type");
        const nameNode = node.childForFieldName("name");
        if (typeNode && NAMED_TYPE_NODES.has(typeNode.type) && nameNode?.type === "identifier") add(nameNode.text, typeNode.text);
        break;
      }
      case "lambda_expression": {
        if (!intoLambdas || !isAnonymousFunctionExpression(node)) break;
        const params = node.childForFieldName("parameters");
        if (params?.type !== "parameter_list") break;
        for (const p of params.namedChildren) {
          if (p.type !== "parameter") continue;
          const typeNode = p.childForFieldName("type");
          if (!typeNode || !NAMED_TYPE_NODES.has(typeNode.type)) continue;
          add(p.childForFieldName("name")?.text, typeNode.text, injectionKey(p, PARAM_KEY_ATTRIBUTES));
        }
        break;
      }
    }
  }
  for (const c of constructed) {
    declaring = c.node;
    add(c.name, reassigned.has(c.name) ? c.declared : c.built);
  }

  const out: LocalType[] = [];
  for (const [name, entry] of byName) {
    if (entry) out.push(entry.type ? { ...entry, type: unanchoredType(entry.type) } : entry);
    else {
      const spans = declarations.get(name)!.sort((a, b) => a.line - b.line);
      if (spans.some((d, i) => i > 0 && d.line <= spans[i - 1]!.endLine)) continue;
      for (const { entry: own, line, endLine } of spans) out.push({ ...own, ...(own.type ? { type: unanchoredType(own.type) } : {}), line, endLine });
    }
  }
  for (const [name, calls] of fromCalls) if (!byName.has(name)) out.push(...calls.values());
  return out.length > 0 ? out : undefined;
}

/** The constructs a C# local or pattern variable is visible in to the end of. */
const SCOPES: ReadonlySet<string> = new Set([
  "block", "switch_section", "switch_expression_arm", "for_statement", "foreach_statement", "while_statement", "using_statement",
  "catch_clause", "lambda_expression", "anonymous_method_expression", "arrow_expression_clause",
]);

/**
 * The 1-based last line a local declared at `node` is visible on. An `if`'s condition declares into the block around the
 * `if` (`if (o is not Club c) return; c.Sign();`), save where the `if` is itself the body of an `else` or a loop.
 */
function scopeEndLine(node: Node): number {
  let at = node;
  for (let p = node.type === "lambda_expression" || node.type === "foreach_statement" ? node : node.parent; p; p = p.parent) {
    at = p;
    if (SCOPES.has(p.type) || (p.type === "if_statement" && p.parent && p.parent.type !== "block" && p.parent.type !== "switch_section" && p.parent.type !== "global_statement")) break;
  }
  return at.endPosition.row + 1;
}

/**
 * The calls a conditional initializer's arms make (`x ? Clubs() : Players()`, nested conditionals flattened), or null
 * when the initializer is no conditional or any arm is no call: a call's type must come from every arm.
 *
 * Conditional initializers `c ? a() : b()` mark their arms with `localTypes[].choice`; a C# local assigned on each
 * arm (`var api; if … {…} else {…}`) is typed by its declared type.
 */
function conditionalArmCalls(init: Node): Array<{ from: string; awaited?: true }> | null {
  const node = unwrapExpression(init);
  if (node.type !== "conditional_expression") return null;
  const out: Array<{ from: string; awaited?: true }> = [];
  for (const field of ["consequence", "alternative"]) {
    const arm = node.childForFieldName(field);
    if (!arm) return null;
    const nested = conditionalArmCalls(arm);
    const calls = nested ?? [initializerCall(arm)];
    for (const c of calls) {
      if (!c) return null;
      out.push(c);
    }
  }
  return out;
}

/**
 * An initializer that reads a member off plain names (`_options.Value`, `this.lazy.Value`, `club.Manager`), as
 * `localTypes[].from` spells it; null for a call in the path or a null-conditional access. Every plain read is
 * stated: the linker takes the value out of a wrapper where the manifest's `valueOut` says so, else types the
 * local by the member's declared type, and leaves it untyped where that is no project class.
 */
function plainMemberRead(init: Node): string | null {
  const node = unwrapExpression(init);
  if (node.type !== "member_access_expression") return null;
  const parts: string[] = [];
  for (let cur: Node | null = node; cur; ) {
    if (cur.type === "member_access_expression") {
      const name = cur.childForFieldName("name");
      if (name?.type !== "identifier") return null;
      parts.unshift(name.text);
      cur = cur.childForFieldName("expression");
    } else if (cur.type === "identifier") {
      parts.unshift(cur.text);
      break;
    } else if (cur.type === "this_expression" || cur.type === "this") {
      parts.unshift("this");
      break;
    } else return null;
  }
  return parts.length >= 2 ? parts.join(".") : null;
}

/**
 * An initializer that is a call (awaited or not) as `localTypes[].from`:
 * `repo.FindAsync(id)` → `repo.FindAsync()`; `await x.GetAsync().ConfigureAwait(false)`
 * awaits `x.GetAsync()`.
 *
 * A local initialized by an awaited call (`var u = await repo.FindAsync(id)`) is stated as `localTypes[].from`
 * with `awaited`, typed through the declared return type and the manifest's `asyncResultTypes`.
 */
function initializerCall(init: Node): { from: string; awaited?: true } | null {
  let node = unwrapExpression(init);
  let awaited = false;
  if (node.type === "await_expression") {
    const inner = node.namedChild(0);
    if (!inner) return null;
    awaited = true;
    node = unwrapExpression(inner);
    const callee = node.type === "invocation_expression" ? node.childForFieldName("function") : null;
    if (callee?.type === "member_access_expression" && callee.childForFieldName("name")?.text === "ConfigureAwait") {
      const target = callee.childForFieldName("expression");
      if (!target) return null;
      node = unwrapExpression(target);
    }
  }
  const from = callChainText(node, "csharp");
  if (!from) return null;
  return awaited ? { from, awaited: true } : { from };
}

/**
 * What a `foreach` iterates when its collection's type is not stated in the body: a call (awaited or not,
 * `repo.AllAsync()`) or a member read (`this.clubs`, `repo.Clubs`), as `localTypes[].from` spells it — the linker
 * reads the element of the type that call or member DECLARES.
 */
export function iterationSource(expr: Node): { from: string; awaited?: true } | null {
  const call = initializerCall(expr);
  if (call) return call;
  let node = unwrapExpression(expr);
  const parts: string[] = [];
  while (node.type === "member_access_expression") {
    const name = node.childForFieldName("name");
    const target = node.childForFieldName("expression");
    if (name?.type !== "identifier" || !target) return null;
    parts.unshift(name.text);
    node = unwrapExpression(target);
  }
  if (node.type !== "this_expression" && node.type !== "identifier") return null;
  parts.unshift(node.type === "this_expression" ? "this" : node.text);
  return parts.length >= 2 ? { from: parts.join(".") } : null;
}

/** A function expression that is not bound to a name (passed as an argument, assigned to an event). */
export function isAnonymousFunctionExpression(node: Node): boolean {
  return FUNCTION_EXPRESSIONS.has(node.type) && node.parent?.type !== "variable_declarator";
}

/**
 * Is `node` in the scope's own code — not inside a local function or a
 * named lambda (both scopes of their own, whose calls are not the body's)?
 * An anonymous lambda is part of a member body's scope (call-hooks.ts
 * descends into it the same way).
 */
function inScope(node: Node, scopeIds: ReadonlySet<number>, intoLambdas: boolean): boolean {
  for (let p = node.parent; p && !scopeIds.has(p.id); p = p.parent) {
    if (p.type === "local_function_statement") return false;
    if (FUNCTION_EXPRESSIONS.has(p.type) && (!intoLambdas || !isAnonymousFunctionExpression(p))) return false;
  }
  return true;
}
