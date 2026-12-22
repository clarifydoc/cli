import type { ClassInfo, DataSourceInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";
import { receiverTypeName } from "../extractors/shared/type-parser.js";
import { SELF_HEADS, isConstructor } from "./typed-receivers.js";
import { resolveImportSource } from "./import-index.js";
import { isTestFile } from "./test-file-detector.js";
import { extensionFamily } from "../extractors/plugins/shared/path-utils.js";
import type { SpecClients } from "./spec-client-calls.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { blockReadings } from "./block-locals.js";
import { importBinding } from "./import-scope.js";

type ApiCall = DataSourceInfo & { filePath: string };
/** A client proxy's type: the interface a registration names, or a class generated from the spec as one file imports it. */
type LocalType = NonNullable<FunctionInfo["localTypes"]>[number];
type Proxy = string | { file: string; name: string };
const proxyKey = (p: Proxy): string => (typeof p === "string" ? p : `${p.file}\0${p.name}`);

/**
 * Calls through REST client proxies, as outbound API calls.
 *
 * A proxy implements an API interface and turns each method call into the
 * request the interface's annotations declare (JAX-RS, Feign, MicroProfile,
 * Spring HTTP interfaces). In the calling code nothing says HTTP —
 * `playerRepository.getPlayer(id, …)` is an ordinary call on an
 * interface-typed field — and the URL usually lives in a shared API jar the
 * repository does not contain. What IS stated: the proxy registration
 * (`HttpClientRegistration.proxyOf`, from a Spring XML factory bean or a
 * `RestClient.createClient(X.class, url)` call) and the receiver's declared
 * type. Every call on a receiver of a proxied type becomes an api-call
 * carrying its `contract` — the interface operation — and `baseRef` to the
 * registration (for where the service is). The route linker joins it to the
 * route declared on the same operation, here or in another repository.
 *
 * Language-agnostic: declared types come from the classes and functions any
 * plugin reports, a simple type name is qualified through the file's imports
 * (`import a.b.PlayerApi` → `a.b.PlayerApi`), or by being the one registered
 * type of that name. The row is `{ contract: { type, method }, baseRef: client }`, the contract an interface
 * operation such as `a.b.PersonApi#getPerson`.
 *
 * A class generated from the repository's own spec into a folder the tree lacks (`specClients`) is a proxy in the
 * file importing it, with no registration: its row names the spec row's type, carries no `baseRef`, and is made only
 * for a method the class's tag declares. A receiver is typed by its declared type, by a module binding another file
 * exports, or by a factory: a function or static method that declares no return type and whose every return
 * constructs one proxy class (`FunctionInfo.returnedFrom`: `const clubsApi = () => new ClubsApi(cfg)`), called in
 * place (`clubsApi().listClubs()`, `LeagueApi.players().listPlayers()`) or bound to a local. A call on the
 * construction itself (`new ClubsApi(cfg).getClub(id)`) is one too.
 */
export function clientProxyCalls(
  analyses: readonly FileAnalysis[],
  /** The project file an imported name comes from (`importIndex.localFor`): a client instance a module exports. */
  localFor?: (file: string, name: string) => string | null,
  /**
   * The classes generated from the repository's own spec (`specClients`): a class one file imports from a folder the
   * tree lacks is a proxy in that file, and a call on it requests the operation of the class's tag — none for a
   * method the tag does not declare.
   */
  spec?: SpecClients | null,
): ApiCall[] {
  const bySimple = new Map<string, Set<string>>();
  const notHttp = notHttpTypes(analyses);
  const proxied = liveProxyTypes(analyses, notHttp);
  for (const t of proxied) {
    const simple = t.split(".").pop()!;
    (bySimple.get(simple) ?? bySimple.set(simple, new Set()).get(simple)!).add(t);
  }
  if (proxied.size === 0 && !spec) return [];

  const byPath = new Map(analyses.map((a) => [a.filePath, a]));
  /** A type as another file names it: the proxied type, simple or qualified. */
  const proxyOfIn = (f: FileAnalysis, raw: string): Proxy | null => {
    const t = raw.trim();
    if (proxied.has(t)) return t;
    const cands = bySimple.get(t.split(".").pop()!);
    if (cands?.size === 1) return [...cands][0]!;
    return generatedIn(f, receiverTypeName(t, f.language) ?? t);
  };
  /** A class generated from the spec, as `f` imports it. */
  const generatedIn = (f: FileAnalysis, name: string): Proxy | null =>
    spec && /^[A-Za-z_$][\w$]*$/.test(name) && spec.isGenerated(f.filePath, name) ? { file: f.filePath, name } : null;
  /**
   * What a function of `f` returns when it declares no type and every return constructs one proxy class
   * (`FunctionInfo.returnedFrom`: `const clubsApi = () => new ClubsApi(config)`, a static `getClubsApi()`).
   */
  const factoryResult = (f: FileAnalysis, fn: FunctionInfo | undefined): Proxy | null => {
    if (!fn?.returnedFrom?.length || fn.returnType || fn.isAsync) return null;
    let found: Proxy | null = null;
    for (const returned of fn.returnedFrom) {
      const cls = /^new\s+([A-Za-z_$][\w$]*)\(\)$/.exec(returned)?.[1];
      const p = cls ? proxyOfIn(f, cls) : null;
      if (!p || (found && proxyKey(found) !== proxyKey(p))) return null;
      found = p;
    }
    return found;
  };
  /** The module `f` imports `name` from, and the name that module declares it under. */
  const importedDeclaration = (f: FileAnalysis, name: string): { file: FileAnalysis; local: string } | null => {
    const from = localFor?.(f.filePath, name);
    const source = from ? byPath.get(from) : undefined;
    if (!source) return null;
    const imp = importBinding(f, name, (i) => !i.isType && !i.isNamespace && i.specifiers.includes(name));
    const exported = ownValue(imp?.aliases, name) ?? (imp?.isDefault && imp.specifiers[0] === name ? "default" : name);
    return { file: source, local: source.exports.find((e) => e.name === exported && !e.source)?.sourceName ?? exported };
  };
  const factories = new Map<string, Proxy | null>();
  /** The proxy a call of `callee` (`clubsApi`, `LeagueApi.players`) hands back, read in `f`: its own function or class, or the one it imports. */
  const factoryOf = (f: FileAnalysis, callee: string): Proxy | null => {
    const key = `${f.filePath}\0${callee}`;
    if (factories.has(key)) return factories.get(key)!;
    factories.set(key, null);
    const [head, member, extra] = callee.split(".");
    let found: Proxy | null = null;
    if (head && !extra) {
      const own = member ? f.classes.find((c) => c.name === head) : undefined;
      const ownFn = member ? undefined : f.functions.find((fn) => fn.name === head);
      if (own || ownFn) found = factoryResult(f, ownFn ?? own!.methods.find((m) => m.name === member && m.isStatic));
      else {
        const decl = importedDeclaration(f, head);
        if (decl) {
          const fn = member
            ? decl.file.classes.find((c) => c.name === decl.local)?.methods.find((m) => m.name === member && m.isStatic)
            : decl.file.functions.find((fn) => fn.name === decl.local);
          found = factoryResult(decl.file, fn);
        }
      }
    }
    factories.set(key, found);
    return found;
  };
  /** A local or module binding read off its initializers: a typed one by its type, else every call initializing it a factory of one proxy. */
  const boundBy = (f: FileAnalysis, entries: readonly LocalType[]): Proxy | null => {
    let found: Proxy | null = null;
    for (const l of entries) {
      // A typed initializer is `bind`'s; a part of the result (an element, a destructured key, a member) is not the result.
      if (l.type || l.element || l.destructured || l.member || l.field || l.iterator || l.aliasOf) return null;
      const callee = !l.awaited ? /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(\)$/.exec(l.from ?? "")?.[1] : undefined;
      const p = callee ? factoryOf(f, callee) : null;
      if (!p || (found && proxyKey(found) !== proxyKey(p))) return null;
      found = p;
    }
    return found;
  };
  const moduleTypes = (f: FileAnalysis | undefined) => f?.functions.find((fn) => fn.name === "<setup>")?.localTypes ?? [];
  const knownFiles = new Set(byPath.keys());
  /**
   * The module that holds what `file` exports as `name`, and its own name there — through
   * `export { defaultLeagueClient as leagueClient }` and barrels (`export * from "./client"`).
   * Two barrels leading to different modules decide nothing.
   */
  const holderOf = (file: string, name: string, depth: number, seen: Set<string>): { file: FileAnalysis; local: string } | null => {
    const f = byPath.get(file);
    if (!f || depth > 5 || seen.has(file)) return null;
    seen.add(file);
    const local = f.exports.find((e) => e.name === name && !e.source)?.sourceName ?? name;
    if (moduleTypes(f).some((l) => l.name === local || l.name.startsWith(local + "."))) return { file: f, local };
    let found: { file: FileAnalysis; local: string } | null = null;
    for (const e of f.exports) {
      if (e.kind !== "re-export" || !e.source || (e.name !== name && e.name !== "*")) continue;
      const target = resolveImportSource(file, e.source, knownFiles);
      const hit = target ? holderOf(target, e.name === "*" ? name : e.sourceName ?? name, depth + 1, seen) : null;
      if (!hit) continue;
      if (found && found.file !== hit.file) return null;
      found = hit;
    }
    return found;
  };
  // Many files import the same name from the same module: each is followed once.
  const holders = new Map<string, { file: FileAnalysis; local: string } | null>();
  const exportHolder = (file: string, name: string): { file: FileAnalysis; local: string } | null => {
    const key = `${file}\0${name}`;
    let held = holders.get(key);
    if (held === undefined) holders.set(key, (held = holderOf(file, name, 0, new Set())));
    return held;
  };
  /** Binds each untyped local of `locals` that every initializer makes through a factory of one proxy (`const p = LeagueApi.players()`). */
  const bindFactoryLocals = (into: Map<string, Proxy>, f: FileAnalysis, locals: readonly LocalType[] | undefined): void => {
    if (!locals?.some((l) => !l.type && l.from)) return;
    for (const name of new Set(locals.filter((l) => !l.type && l.from).map((l) => l.name))) {
      if (into.has(name)) continue;
      const p = boundBy(f, locals.filter((l) => l.name === name));
      if (p) into.set(name, p);
    }
  };
  // A project class by its simple name (one of that name), for a member holding a proxy one level down.
  const classesNamed = new Map<string, Array<{ file: string; cls: ClassInfo }>>();
  for (const a of analyses) for (const c of a.classes) (classesNamed.get(c.name) ?? classesNamed.set(c.name, []).get(c.name)!).push({ file: a.filePath, cls: c });
  /** The one class of that name in the caller's language family — a test's own fake only for a test. */
  const classFor = (name: string, from: FileAnalysis): ClassInfo | undefined => {
    const fromTest = isTestFile(from.filePath, from.language);
    const hits = (classesNamed.get(name) ?? []).filter((h) => extensionFamily(h.file) === extensionFamily(from.filePath) && (fromTest || !isTestFile(h.file, byPath.get(h.file)?.language ?? from.language)));
    return hits.length === 1 ? hits[0]!.cls : undefined;
  };
  const out: ApiCall[] = [];
  for (const a of analyses) {
    const imported = new Map<string, string>();
    for (const imp of a.imports) {
      for (const spec of imp.specifiers ?? []) if (imp.source.endsWith("." + spec)) imported.set(spec, imp.source);
    }
    const withdrawn = notHttp.get(a.projectId ?? "");
    const proxyOf = (raw: string | null | undefined): Proxy | null => {
      const t = receiverTypeName(raw, a.language) ?? raw?.trim() ?? null;
      if (!t || withdrawn?.has(t.split(".").pop()!)) return null;
      if (proxied.has(t)) return t;
      const imp = imported.get(t);
      if (imp) return proxied.has(imp) ? imp : null;
      // Not imported: the same package, or a name only one registration has.
      const cands = bySimple.get(t);
      return cands?.size === 1 ? [...cands][0]! : generatedIn(a, t);
    };
    const push = (p: Proxy, method: string, line: number, column?: number): void => {
      if (typeof p === "string") {
        out.push(contractCall(p, method, line, a.filePath, column));
        return;
      }
      const type = spec!.contractOf(p.file, p.name, method);
      if (type) out.push({ ...contractCall(type, method, line, a.filePath, column), baseRef: undefined });
    };

    const emit = (calls: FunctionInfo["calls"], scope: ReadonlyMap<string, Proxy>, returns?: ReadonlyMap<string, Proxy>) => {
      for (const call of calls) {
        // `getClubService(id).getClub(id)`: a method of the same class declared to return the proxy; `clubsApi().listClubs()`,
        // `LeagueApi.players().listPlayers()`: a function or static method that returns a new one.
        const helper = helperCall(call.name);
        const returned = helper ? returns?.get(helper.fn) ?? (helper.self ? null : factoryOf(a, helper.fn)) : null;
        if (helper && returned) {
          push(returned, helper.method, call.line, call.column);
          continue;
        }
        // `new ClubsApi(config).getClub(id)`: called on the construction itself.
        const built = constructedCall(call.name);
        const builtProxy = built ? proxyOf(built.cls) : null;
        if (built && builtProxy) {
          push(builtProxy, built.method, call.line, call.column);
          continue;
        }
        // `Factory.fromClient(client, PlayerApi.class).getPlayer(id)`: the plugin states the receiver's type.
        const stated = call.receiverType ? proxyOf(call.receiverType) : null;
        const statedMethod = stated ? /\.([A-Za-z_$][\w$]*)$/.exec(call.name)?.[1] : undefined;
        if (stated && statedMethod) {
          push(stated, statedMethod, call.line, call.column);
          continue;
        }
        const parts = call.name.split(".");
        if (parts.length < 2) continue;
        let receiver = parts.slice(0, -1);
        if (receiver.length >= 2 && SELF_HEADS.has(receiver[0]!)) receiver = receiver.slice(1);
        // `api.content.clubs.listClubs()`: a path into a module-level client object (`<setup>`'s `api.content.clubs`).
        if (receiver.length > 4 || !receiver.every((r) => /^[A-Za-z_$][\w$]*$/.test(r))) continue;
        const type = scope.get(receiver.join("."));
        if (!type) continue;
        const method = parts[parts.length - 1]!;
        if (!/^[A-Za-z_$][\w$]*$/.test(method)) continue;
        push(type, method, call.line, call.column);
      }
    };
    /**
     * `name` typed `raw`: the proxy itself, or — a project class holding proxies
     * (`final ApiService _apiService;` whose `AuthenticationApi authenticationApi`) —
     * each proxy member under `name.member`.
     */
    const bind = (into: Map<string, Proxy>, name: string, raw: string | null | undefined): void => {
      const t = proxyOf(raw);
      if (t) {
        into.set(name, t);
        return;
      }
      const held = raw ? classFor(receiverTypeName(raw, a.language) ?? raw.trim(), a) : undefined;
      for (const p of held?.properties ?? []) {
        const inner = proxyOf(p.type);
        if (inner) into.set(`${name}.${p.name}`, inner);
      }
    };
    const scopeOf = (fn: FunctionInfo, members: ReadonlyMap<string, Proxy>) => {
      const scope = new Map(members);
      for (const p of fn.params) bind(scope, p.name, p.type);
      for (const l of fn.localTypes ?? []) bind(scope, l.name, l.type);
      bindFactoryLocals(scope, a, fn.localTypes);
      return scope;
    };
    const membersOf = (cls: ClassInfo) => {
      const members = new Map<string, Proxy>();
      for (const p of cls.properties) bind(members, p.name, p.type);
      for (const m of cls.methods) {
        if (!isConstructor(m, cls)) continue;
        for (const p of m.params) bind(members, p.name, p.type);
      }
      return members;
    };

    // Module-level instances — this file's own (`const api = new ClubsApi(cfg)`) and those
    // a module it imports exports (`export const clubsApi = new ClubsApi(cfg)`) — are in
    // scope in every function of the file.
    const moduleScope = new Map<string, Proxy>();
    for (const l of moduleTypes(a)) {
      const t = proxyOf(l.type);
      if (t) moduleScope.set(l.name, t);
    }
    bindFactoryLocals(moduleScope, a, moduleTypes(a));
    if (localFor) {
      for (const imp of a.imports) {
        for (const name of imp.specifiers ?? []) {
          if (moduleScope.has(name)) continue;
          const from = localFor(a.filePath, name);
          const held = from ? exportHolder(from, name) : null;
          if (!held) continue;
          const heldTypes = moduleTypes(held.file);
          for (const l of heldTypes) {
            if (l.name !== held.local && !l.name.startsWith(held.local + ".")) continue;
            const t = l.type ? proxyOfIn(held.file, l.type) : boundBy(held.file, heldTypes.filter((h) => h.name === l.name));
            if (t) moduleScope.set(name + l.name.slice(held.local.length), t);
          }
        }
      }
    }
    for (const f of a.functions) for (const { fn, calls } of blockReadings(f)) emit(calls, scopeOf(fn, moduleScope));
    for (const cls of a.classes) {
      const members = new Map([...moduleScope, ...membersOf(cls)]);
      const returns = new Map<string, Proxy>();
      for (const m of cls.methods) {
        const t = proxyOf(m.returnType) ?? factoryResult(a, m);
        if (t) returns.set(m.name, t);
      }
      for (const m of cls.methods) for (const { fn, calls } of blockReadings(m)) emit(calls, scopeOf(fn, members), returns);
    }
  }
  return out;
}

function contractCall(type: string, method: string, line: number, filePath: string, column?: number): ApiCall {
  return {
    kind: "api-call",
    name: `${type.split(".").pop()}.${method}`,
    target: null,
    line,
    ...(column !== undefined ? { column } : {}),
    calls: [],
    filePath,
    contract: { type, method },
    baseRef: { kind: "client", key: type },
  };
}

/**
 * `helper(args).method`, `this.helper(args).method`, `Factory.make(args).method` → its parts (`self` for `this.`);
 * null for any other shape.
 */
function helperCall(name: string): { fn: string; method: string; self: boolean } | null {
  const head = /^(this\.)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(/.exec(name);
  if (!head || (head[1] && head[2]!.includes("."))) return null;
  const tail = closedCall(name, head[0].length - 1);
  return tail ? { fn: head[2]!, method: tail, self: !!head[1] } : null;
}

/** `new ClubsApi(config).getClub` → the class and the method; null for any other shape. */
function constructedCall(name: string): { cls: string; method: string } | null {
  const head = /^new\s+([A-Za-z_$][\w$]*)\(/.exec(name);
  const method = head ? closedCall(name, head[0].length - 1) : null;
  return head && method ? { cls: head[1]!, method } : null;
}

/** The method called on the result of the parenthesised arguments opening at `open`: `(…).method` and nothing after. */
function closedCall(name: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < name.length; i++) {
    if (name[i] === "(") depth++;
    else if (name[i] === ")" && --depth === 0) return /^\.([A-Za-z_$][\w$]*)$/.exec(name.slice(i + 1))?.[1] ?? null;
  }
  return null;
}

/** The types client-proxy registrations name (`proxyOf`), without those a plugin withdrew as no network client. */
function liveProxyTypes(analyses: readonly FileAnalysis[], notHttp = notHttpTypes(analyses)): Set<string> {
  const out = new Set<string>();
  for (const a of analyses) {
    const withdrawn = notHttp.get(a.projectId ?? "");
    for (const r of a.httpClientRegistrations ?? []) if (r.proxyOf && !withdrawn?.has(r.proxyOf.split(".").pop()!)) out.add(r.proxyOf);
  }
  return out;
}

/** Per sub-project, the simple names a plugin states are no network client (`HttpClientRegistration.notHttp`). */
function notHttpTypes(analyses: readonly FileAnalysis[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const a of analyses) {
    for (const r of a.httpClientRegistrations ?? []) {
      if (!r.notHttp) continue;
      const key = a.projectId ?? "";
      (out.get(key) ?? out.set(key, new Set()).get(key)!).add(r.client);
    }
  }
  return out;
}

/**
 * The API interfaces a project only calls: each type a client-proxy registration
 * names (`HttpClientRegistration.proxyOf`) that no class of the project
 * implements or extends. Its routes are the remote service's endpoints, which
 * this project reaches through the proxy — not routes it serves.
 */
export function proxiedOnlyTypes(analyses: readonly FileAnalysis[]): Set<string> {
  const proxied = liveProxyTypes(analyses);
  if (proxied.size === 0) return proxied;
  const simple = (t: string) => t.replace(/<.*$/s, "").trim().split(".").pop()!;
  const implemented = new Set<string>();
  for (const a of analyses) {
    for (const c of a.classes) for (const t of [...(c.implements ?? []), ...(c.extends ? [c.extends] : [])]) implemented.add(simple(t));
  }
  return new Set([...proxied].filter((t) => !implemented.has(simple(t))));
}

/**
 * The API-contract rows (a WSDL, an OpenAPI document) a project only consumes:
 * the row's contract type is one the project reaches only through a client
 * proxy (`proxiedOnlyTypes` — a `getPort(X.class)`, a generated client no class
 * implements), and no code route implements the row (`implemented`: its code
 * twin or the spec join of its own sub-project). The document is bundled so
 * the client has the binding; the operation is served elsewhere. The rows are
 * kept — the project's contract calls join them — and marked `consumed`, so
 * nothing counts them as routes the project serves. Returns how many it marked.
 */
export function markConsumedContracts<R extends { kind: string; contract?: { type: string; method: string }; consumed?: true }>(
  routes: readonly R[],
  proxiedOnly: ReadonlySet<string>,
  isContract: (route: R) => boolean,
  implemented: (route: R) => boolean,
): number {
  if (proxiedOnly.size === 0) return 0;
  const simple = (t: string) => t.slice(t.lastIndexOf(".") + 1);
  const bySimple = new Set([...proxiedOnly].map(simple));
  // The same rule as the linker's contract join: a qualified type names
  // exactly; a document that states no package (a WSDL portType) by its name.
  const consumedType = (t: string) => proxiedOnly.has(t) || (!t.includes(".") && bySimple.has(t));
  let marked = 0;
  for (const r of routes) {
    if (r.kind !== "api" || !r.contract || !isContract(r) || !consumedType(r.contract.type) || implemented(r)) continue;
    r.consumed = true;
    marked++;
  }
  return marked;
}

/**
 * A call through a client proxy is a request, not also a database access: a
 * plugin that reads a repository-named receiver (`playerRepository.findPlayers(…)`)
 * as a data-access row cannot see per file that the receiver is a REST proxy.
 * Drops the database row each contract call shadows — same file, same line,
 * the operation's method named — and returns how many went.
 */
export function dropProxiedDatabaseRows(analyses: readonly FileAnalysis[], proxyCalls: readonly ApiCall[]): number {
  const shadowed = new Map<string, Set<string>>();
  for (const c of proxyCalls) {
    // A contract call names its operation; a gRPC stub call's path ends with its rpc (`/pkg.Svc/Convert`).
    const method = c.contract?.method ?? (c.target ? /\/([A-Za-z_]\w*)$/.exec(c.target)?.[1] : undefined);
    if (!method) continue;
    const key = `${c.filePath}\0${c.line}`;
    (shadowed.get(key) ?? shadowed.set(key, new Set()).get(key)!).add(method.toLowerCase());
  }
  if (shadowed.size === 0) return 0;
  let dropped = 0;
  for (const a of analyses) {
    if (!a.dataSources?.length) continue;
    const kept = a.dataSources.filter((ds) => {
      if (ds.kind !== "database") return true;
      const methods = shadowed.get(`${a.filePath}\0${ds.line}`);
      const method = /([A-Za-z_$][\w$]*)\s*$/.exec(ds.name)?.[1];
      // gRPC stubs name an rpc in the language's case (`client.convert` for `Convert`).
      if (!methods || !method || !methods.has(method.toLowerCase())) return true;
      dropped++;
      return false;
    });
    if (kept.length !== a.dataSources.length) a.dataSources = kept;
  }
  return dropped;
}
