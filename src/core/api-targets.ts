import type { ClassInfo, DataSourceInfo, FileAnalysis, Language, FunctionInfo, PathArgCall } from "../types/analysis.js";
import { receiverTypeName } from "../extractors/shared/type-parser.js";
import { splitTopLevel } from "../extractors/shared/split-top-level.js";
import { HTTP_VERBS } from "../extractors/shared/http-verbs.js";
import { escapeRegex } from "../extractors/plugins/shared/path-utils.js";
import type { ClassIndex, ClassRef, ImportIndex, ProjectContext } from "../types/project.js";
import { buildModuleValueLookup } from "./module-values.js";
import { buildImportDirectoryResolver } from "./import-directories.js";
import { manifestFor, pluginFor } from "../extractors/registry.js";
import { factsFor } from "./plugin-facts.js";
import { isTestFile } from "./test-file-detector.js";
import { buildWrapperIndex } from "./wrapper-index.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { importBinding, importsAtLine } from "./import-scope.js";
import { classHolders } from "./class-nesting.js";
import { LOCAL_MACHINE } from "./url-values.js";

type ApiCall = DataSourceInfo & { filePath: string };

/**
 * The last word on an api-call's URL before the cross-tier linker reads it:
 * what extractors and project passes could not resolve is made explicit.
 *
 * A URL whose LEADING part is a runtime value — `${this.baseUrl}email/all`,
 * `{}{}/bulk_delete/`, `${this.itemRoute(id)}/duplicate` — names an
 * app-relative path behind a base nobody could compute. Left as written, the
 * linker read the base as part of the path: fused into the first segment
 * (`/{}email/all`, which matches nothing) or standing alone as a wildcard
 * segment (`/{}/duplicate`, which matched any `/:slug/duplicate`). Here the base
 * is split off into `baseExpr` and the target keeps only what follows, so the
 * linker can treat the base as what it is — an unknown prefix of any length.
 *
 * A loopback origin (`http://localhost:5000/api/x`, a dev `environment.ts`) is
 * a server on this machine: it is dropped from the target and kept as the
 * call's literal base, so the call-origin pass can tell WHICH server by its
 * port. A host the source leaves as a hole (`http://${IP}:5000`) states no
 * machine at all: it is an unknown base like any other. Any other absolute
 * URL is another service and stays as written. A bare relative path
 * (`session`, `me`, `forgot-password`) is relative to its client's base, which
 * is just as unknown.
 *
 * Language-agnostic: it reads only the `${…}` / `{…}` hole notation every URL
 * fold renders. Mutates the aggregated rows; returns how many it rewrote.
 *
 * Leading holes spelling `${protocol}://${host}[:${port}]` are an absolute URL of unknown origin, the path
 * after it the target; a literal host after the scheme hole stays that host. Values the source chooses between
 * stay AMBIGUOUS: `DataSourceInfo.targetChoice` (and `PathArgCall.argAlternatives`) marks `targetAlternatives`
 * that are the values one local takes, and the route linker links every route a value reaches, where a helper's
 * `urlTemplateAlternatives` stay first-hit.
 */
export function finalizeApiTargets(calls: ApiCall[]): number {
  let changed = 0;
  for (const call of calls) {
    if (call.kind !== "api-call" || !call.target) continue;
    // Answered by a server the caller starts itself: the URL stays whole, so its path is never read as one of the project's.
    if (call.baseRef?.kind === "own-server") continue;
    if (call.targetAlternatives) {
      call.targetAlternatives = call.targetAlternatives.map((alt) => splitUnknownBase(alt)?.target ?? alt);
    }
    // A method called on a runtime value where the URL would be (a service's
    // `${this.matches}.getDownloadUrl(id)` no helper template resolved): code, not a
    // URL behind a base — split, it read as the path `/.getDownloadUrl(…)`.
    if (isCodeText(call.target)) {
      call.target = null;
      changed++;
      continue;
    }
    const split = splitUnknownBase(call.target);
    if (!split) continue;
    call.target = split.target;
    if (split.baseExpr !== undefined) call.baseExpr = split.baseExpr;
    if (split.origin !== undefined) call.baseRef = { kind: "literal", key: split.origin };
    changed++;
  }
  return changed;
}

/** Leading holes, then a method called on them, with no path in it: the source of a URL, not one. */
function isCodeText(url: string): boolean {
  let s = url.trim();
  const start = s;
  for (let len = leadingHoleLength(s); len > 0; len = leadingHoleLength(s)) s = s.slice(len);
  return s !== start && !s.includes("/") && /^\.[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\(/.test(s);
}

/** A server on this machine: a loopback host. */
const LOOPBACK_ORIGIN = new RegExp(String.raw`^(?:https?|wss?):\/\/(?:${LOCAL_MACHINE})(?::\d+)?(?=\/|$)`, "i");
/** A host the source leaves as a hole (`http://${IP}:5000`, a websocket's `//${host}`): some server, not stated which. */
const HOLE_HOST_ORIGIN = /^(?:(?:https?|wss?):)?\/\/[^/]*\$\{[^/]*?(?=\/|$)/i;
const RELATIVE_PATH = /^[A-Za-z0-9_.~-]+(?:[/?#]|$)/;

/**
 * Split an unresolved leading base off a URL. Null when there is nothing to
 * split (an app path already, another host's URL, or nothing but holes).
 * Exported for tests.
 */
export function splitUnknownBase(url: string): { target: string; baseExpr?: string; origin?: string } | null {
  let s = url.trim();
  let base: string | undefined;
  // A server on this machine: the path after it is complete, so no base is
  // unknown — the origin itself is returned for the port it names.
  const origin = LOOPBACK_ORIGIN.exec(s);
  if (origin) s = s.slice(origin[0].length) || "/";
  // An unstated host: the base is unknown, whatever port it carries.
  const holeHost = origin ? null : HOLE_HOST_ORIGIN.exec(s);
  if (holeHost) s = s.slice(holeHost[0].length) || "/";
  let holes = "";
  for (;;) {
    const len = leadingHoleLength(s);
    if (len === 0) break;
    holes += s.slice(0, len);
    s = s.slice(len);
  }
  if (holes) base = stripHole(holes);
  if (holeHost) base = holes ? `${holeHost[0]} + ${base}` : holeHost[0];
  // A scheme left as a hole, then the host (`${protocol}//${host}/ws/x`): the host is part of the base.
  // `${protocol}://${host}:${port}/api/x` spells the scheme's colon too; a literal host after it stays a host.
  const lateHost = holes && !holeHost && !origin ? HOLE_HOST_ORIGIN.exec(s.startsWith("://") ? s.slice(1) : s) : null;
  if (lateHost) {
    base = `${base} + ${lateHost[0]}`;
    s = s.slice(lateHost[0].length + (s.startsWith("://") ? 1 : 0)) || "/";
  }
  if (!holes && !origin && !holeHost) {
    // `session` on a client with a base: as unknown a base as a hole.
    if (s.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(s) || !RELATIVE_PATH.test(s)) return null;
    base = "";
  }
  if (!s || s.startsWith("?") || s.startsWith("#")) {
    // Only a base and a query: no path to link — leave the URL as written.
    return origin ? { target: "/" + s, origin: origin[0] } : null;
  }
  const target = s.startsWith("/") ? s : "/" + s;
  return {
    target,
    ...(base !== undefined ? { baseExpr: base } : {}),
    ...(origin ? { origin: origin[0] } : {}),
  };
}

/** Length of a `${…}` or `{…}` hole (braces balanced) at the start of `s`, or 0. */
function leadingHoleLength(s: string): number {
  const open = s.startsWith("${") ? 1 : s.startsWith("{") ? 0 : -1;
  if (open === -1) return 0;
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i + 1;
  }
  return 0;
}

/** `${this.baseUrl}${this.endpoint}` → `this.baseUrl + this.endpoint`; `{}` → "". */
function stripHole(holes: string): string {
  const parts: string[] = [];
  let rest = holes;
  for (;;) {
    const len = leadingHoleLength(rest);
    if (len === 0) break;
    const h = rest.slice(0, len);
    const inner = h.startsWith("${") ? h.slice(2, -1) : h.slice(1, -1);
    if (inner) parts.push(inner);
    rest = rest.slice(len);
  }
  return parts.join(" + ");
}

// ─── Request factories ───────────────────────────────────────────────────────

interface FactoryRow {
  row: ApiCall;
  /** Parameter name → its position in the factory's parameter list. */
  params: Map<string, number>;
  /** The line the factory function is declared on: which of a file's same-named methods it is. */
  ownerLine: number;
  /** The factory function's name. */
  owner: string;
}

// `${url}`, or PHP's `{$url}`.
const HOLE = /\$\{([A-Za-z_$][\w$]*)\}|\{\$([A-Za-z_]\w*)\}/g;
/** The hole a URL opens with, after its scheme when that is written. */
const LEADING_HOLE = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\$\{([A-Za-z_$][\w$]*)\}|\{\$([A-Za-z_]\w*)\})/i;
/** The verb a row's name states (`dio.get`, `$client->post`, `GET`), or null. */
const rowVerb = (row: ApiCall): string | null => {
  const leaf = (row.name ?? "").split(/\.|->/).pop()!.replace(/\(.*$/, "").toUpperCase();
  return HTTP_VERBS.has(leaf) ? leaf : null;
};

/**
 * A request FACTORY builds its request from its parameters, and every call
 * site names the endpoint:
 *
 *     export default function createFetchHandler(section, url) {
 *       … createAjaxRequest({ url: id == null ? url : `${url}/${id}`, data }) …
 *     }
 *     export const fetchStatus = createFetchHandler('system.status', '/system/status');
 *
 * The factory's own api-call carries `${url}` and says nothing; the call site
 * is where the endpoint is. For each call that hands a literal to a function
 * (`FileAnalysis.pathArgCalls`), this resolves the callee — a function of
 * that name in the caller's file, else the file the name is imported from —
 * and, for every api-call of that function whose URL holes are ITS parameters
 * (the innermost enclosing function declaring the name), adds a row at the
 * call site with the literals substituted by position. A callee whose import
 * does not resolve (a bundler source-root path) falls back to the one factory
 * of that name in the project. A hole whose argument
 * is not a literal leaves that row out; a callee resolving to anything but
 * one function adds nothing. A bare call inside a class that no import names
 * (`await Get<T>(uri)` in a client deriving from a base client) resolves up
 * that class's chain, and only there. A call on a receiver whose class the
 * site states (`receiverType`) resolves on that class's chain instead. A site
 * naming a verb (`method`: `request(RequestType.POST, '/x')`) keeps the rows
 * of the wrapper's branch for that verb, or applies it to a row that names
 * none (`$client->request($verb, $url)`). One level deep: a factory calling a
 * factory is not followed.
 *
 * Returns the number of rows added (appended to `calls`). A factory's own row whose every call was expanded is
 * added to `covered` (see `markExpandedFactories`); pass the same set on every round and on to the route linker.
 */
export function expandRequestFactories(
  calls: ApiCall[],
  analyses: readonly FileAnalysis[],
  importIndex: ImportIndex,
  classes?: ClassIndex,
  /** The package-import resolver the project shares (built from `analyses` alone when absent). */
  sharedImportDirectory?: (source: string, fromFile: string) => string | null,
  /** The factory rows whose callers' rows carry the real URLs (the route linker links none of them). */
  covered: Set<ApiCall> = new Set(),
): number {
  const byFile = new Map<string, FileAnalysis>(analyses.map((a) => [a.filePath, a]));
  if (!analyses.some((a) => a.pathArgCalls?.length)) return 0;
  const wrappers = buildWrapperIndex(analyses, importIndex);

  const fnsOf = new Map<string, FunctionInfo[]>();
  const functionsIn = (file: string): FunctionInfo[] => {
    let fns = fnsOf.get(file);
    if (!fns) {
      const a = byFile.get(file);
      fns = a ? [...a.functions, ...a.classes.flatMap((c) => c.methods)] : [];
      fnsOf.set(file, fns);
    }
    return fns;
  };
  /** Per factory row, over every level: its entries (one per sending function) and the call sites that filled it. */
  const factoryState = new Map<ApiCall, { entries: FactoryRow[]; filled: number }>();
  /** Factory rows per (file, function name): the rows whose URL holes are their function's parameters. */
  const factoriesOf = (rows: readonly ApiCall[]): Map<string, FactoryRow[]> => {
    const factories = new Map<string, FactoryRow[]>();
    for (const row of rows) {
      if (row.kind !== "api-call" || !row.target) continue;
      const holes = new Set<string>();
      for (const url of [row.target, ...(row.targetAlternatives ?? [])]) for (const m of url.matchAll(HOLE)) holes.add((m[1] ?? m[2])!);
      if (holes.size === 0) continue;
      for (const name of holes) {
        // The innermost function enclosing the row that declares this name.
        const owner = functionsIn(row.filePath)
          .filter((f) => f.line <= row.line && row.line <= f.endLine && f.params.some((p) => p.name === name))
          .sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0];
        if (!owner) continue;
        const key = `${row.filePath}::${owner.name}`;
        const list = factories.get(key) ?? [];
        let entry = list.find((e) => e.row === row);
        if (!entry) {
          entry = { row, params: new Map(), ownerLine: owner.line, owner: owner.name };
          list.push(entry);
          const state = factoryState.get(row);
          if (state) state.entries.push(entry);
          else factoryState.set(row, { entries: [entry], filled: 0 });
        }
        entry.params.set(name, owner.params.findIndex((p) => p.name === name));
        factories.set(key, list);
      }
    }
    return factories;
  };
  let factories = factoriesOf(calls);
  if (factories.size === 0) return 0;

  /**
   * A method the caller inherits (`Get<T>(uri)` in a client deriving from a
   * base client): the factory in the nearest class up the chain that has
   * one. `inClass` says whether the call sits in a class at all.
   */
  const inherited = (file: string, line: number): { inClass: boolean; find(callee: string): FactoryRow[] | undefined } => {
    const own = classes?.classesIn(file).filter((r) => r.cls.line <= line && line <= r.cls.endLine).sort((x, y) => y.cls.line - x.cls.line)[0];
    return {
      inClass: own !== undefined,
      find: (callee) => {
        if (!own || !classes) return undefined;
        for (const s of classes.ancestors(own)) {
          const rows = s.ref ? factories.get(`${s.ref.filePath}::${callee}`) : undefined;
          if (rows) return rows;
        }
        return undefined;
      },
    };
  };

  /**
   * `use App\Http\Model\ApiConnection;` names the class of that name a file
   * declaring namespace `App\Http\Model` holds — an import the module index
   * does not resolve to a file.
   */
  const importedClass = (file: string, name: string): ClassRef | null => {
    const src = importIndex.sourceFor(file, name);
    if (!src || !classes) return null;
    const norm = (s: string) => s.replace(/^\\/, "").replace(/\\|::/g, ".");
    const hits = analyses
      .filter((x) => x.declaredNamespace && norm(`${x.declaredNamespace}.${name}`) === norm(src))
      .flatMap((x) => classes.classesIn(x.filePath).filter((r) => r.cls.name === name));
    return hits.length === 1 ? hits[0]! : null;
  };

  // Classes by name per sub-project, for a type whose members are declared over several files.
  let byName: Map<string, ClassRef[]> | null = null;
  const namesakes = (ref: ClassRef): ClassRef[] => {
    if (!byName && classes) {
      byName = new Map();
      for (const a of analyses) for (const r of classes.classesIn(a.filePath)) {
        const key = `${r.projectId}\0${r.cls.name}`;
        (byName.get(key) ?? byName.set(key, []).get(key)!).push(r);
      }
    }
    return byName?.get(`${ref.projectId}\0${ref.cls.name}`) ?? [];
  };
  const known = new Set(calls.filter((c) => c.kind === "api-call" && c.target).map((c) => `${c.filePath}:${c.line}:${c.target}`));
  let importDirectory: ((source: string, fromFile: string) => string | null) | null = sharedImportDirectory ?? null;
  const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  let added = 0;
  // A factory calling a factory: a site handing on its own function's parameter
  // (`argNames`) makes that function a factory of the next level.
  for (let level = 0; level < 6 && factories.size > 0; level++) {
  const produced: Array<{ row: ApiCall; onward: boolean }> = [];
  for (const a of analyses) {
    for (const site of a.pathArgCalls ?? []) {
      const ownKey = `${a.filePath}::${site.callee}`;
      // `ApiConnection().request(…)`: that class's method (or an inherited one),
      // and only that — a receiver of no project class (`Uri.parse`,
      // `Route::get`) calls no project factory.
      if (site.receiverType) {
        let receiver = classes?.resolve(a.filePath, site.receiverType) ?? importedClass(a.filePath, site.receiverType);
        // `session.api.post(…)`: the type of each field in turn, as the class declaring it states it.
        for (const field of site.receiverFields ?? []) receiver = receiver && classes ? fieldClass(classes, receiver, field, namesakes) : null;
        if (receiver && classes) {
          const chain = [receiver, ...classes.ancestors(receiver).flatMap((s) => (s.ref ? [s.ref] : []))];
          const owner = chain.find((c) => c.cls.methods.some((m) => m.name === site.callee));
          // That class's method, never a namesake another class of the same file declares.
          const own = owner ? new Set(owner.cls.methods.filter((m) => m.name === site.callee).map((m) => m.line)) : undefined;
          let rows = owner ? factories.get(`${owner.filePath}::${site.callee}`)?.filter((f) => own!.has(f.ownerLine)) : undefined;
          if (rows?.length === 0) rows = undefined;
          // An interface (`IRequestProvider _requestProvider`): the one implementation whose method is the factory.
          if (!rows) {
            const impls = classes.descendants(receiver).filter((d) => factories.has(`${d.filePath}::${site.callee}`));
            if (impls.length === 1) rows = factories.get(`${impls[0]!.filePath}::${site.callee}`);
          }
          if (rows) expandSite(produced, a.filePath, site, rows, known, factoryState);
        }
        continue;
      }
      // `signedUrlService.fetch(url)`: the method of that object, in its own module or the one it is imported from.
      let objectRows: FactoryRow[] | undefined;
      if (site.receiver) {
        const home = importIndex.localFor(a.filePath, site.receiver) ?? a.filePath;
        const found = factories.get(`${home}::${site.receiver}.${site.callee}`);
        // Every same-named member the receiver can be must forward the URL: a namesake that does not refuses it.
        const defs = wrappers.memberDefinitions(home, site.receiver, site.callee);
        const forwarding = found ? new Set(found.map((f) => f.ownerLine)) : undefined;
        if (found && defs.every((d) => forwarding!.has(d.line))) objectRows = found;
      }
      // `httplib.NewClientRequest(method, url)`: a function of the package directory the import names.
      if (!objectRows && site.receiver && factsFor(a.language)?.importsNameDirectories) {
        const imp = importsAtLine(a, site.line).find((i) => i.specifiers.includes(site.receiver!));
        const dir = imp ? (importDirectory ??= buildImportDirectoryResolver(analyses))(imp.source, a.filePath) : null;
        const hits = dir === null ? [] : [...factories.keys()].filter((k) => k.endsWith(`::${site.callee}`) && dirOf(k.slice(0, k.indexOf("::"))) === dir);
        if (hits.length === 1) objectRows = factories.get(hits[0]!);
      }
      // A site naming its object joins that object's method only, never a same-named function elsewhere.
      if (site.receiver) {
        if (objectRows) expandSite(produced, a.filePath, site, objectRows, known, factoryState);
        continue;
      }
      const bound = wrappers.importedFrom(a.filePath, site.callee);
      const source = importIndex.localFor(a.filePath, site.callee);
      // `import { request as send } from './http'`: the file declares the exported name, not the local one.
      const exported = bound?.exported ?? ownValue((a.imports ?? []).find((i) => ownValue(i.aliases, site.callee) !== undefined && (!source || (importIndex.fileForSource?.(a.filePath, i.source) ?? source) === source))?.aliases, site.callee) ?? site.callee;
      let rows = factories.get(ownKey) ?? (source ? factories.get(`${source}::${exported}`) : undefined);
      // A bare call from inside a class, of a name no import brings in, is a
      // method of that class's own chain — never another class's helper.
      const imported = (a.imports ?? []).some((i) => i.specifiers.includes(site.callee));
      const chain = rows || source || imported ? null : inherited(a.filePath, site.line);
      if (chain?.inClass) {
        rows = chain.find(site.callee);
      } else if (!rows && !source && pluginFor(a.language)?.directoryScope) {
        // A function of another file of the caller's own package (Go): that one, or nothing.
        const dir = dirOf(a.filePath);
        const named = [...factories.keys()].filter((k) => k.endsWith(`::${site.callee}`) && dirOf(k.slice(0, k.indexOf("::"))) === dir);
        if (named.length === 1) rows = factories.get(named[0]!);
      }
      // A bare call in a package-scoped language (Go) never reaches another package.
      const packageScoped = pluginFor(a.language)?.directoryScope && factsFor(a.language)?.importsNameDirectories;
      // A function the caller's own file declares is that one, factory or not: never a namesake elsewhere.
      const declaredHere = !rows && functionsIn(a.filePath).some((f) => f.name === site.callee);
      if (!rows && !source && !chain?.inClass && !packageScoped && !declaredHere) {
        // An import the index cannot resolve — a bundler's source-root path
        // (`'Store/Actions/Creators/createFetchHandler'`): the ONE factory in
        // the caller's sub-project with that name, or nothing.
        const named = [...factories.keys()].filter((k) => k.endsWith(`::${site.callee}`) && byFile.get(k.slice(0, k.indexOf("::")))?.projectId === a.projectId);
        // The one factory of that name in the sub-project — refused when a top-level function of the name that is
        // not this factory exists there too (the call may be that one).
        const declared = wrappers.declarationsInProject(a.filePath, site.callee);
        if (named.length === 1 && declared.every((file) => named[0] === `${file}::${site.callee}`)) rows = factories.get(named[0]!);
      }
      if (!rows && source) {
        // A default export bound under another name (`import fetchIt from './createFetchHandler'`):
        // the file's default export, if it is a factory.
        // The export records no name, but it sits on the function's own line.
        const def = byFile.get(source)?.exports.find((e) => e.kind === "default");
        const fnName = def ? functionsIn(source).find((f) => f.line === def.line)?.name : undefined;
        if (fnName) rows = factories.get(`${source}::${fnName}`);
      }
      if (rows) expandSite(produced, a.filePath, site, rows, known, factoryState);
    }
  }
  // A site whose literal itself names its own function's parameter (`fmt.Sprintf("hook/%s", hookName)`
  // handed to the factory) is a request as it stands AND the next level's factory, which its
  // callers' literals fill (`"pre-receive"`).
  const nextLevel: ApiCall[] = [];
  for (const p of produced) {
    if (p.onward) continue;
    const fns = functionsIn(p.row.filePath).filter((f) => f.line <= p.row.line && p.row.line <= f.endLine);
    const names = [...p.row.target!.matchAll(HOLE)].map((m) => (m[1] ?? m[2])!);
    if (names.some((name) => fns.some((f) => f.params.some((x) => x.name === name)))) nextLevel.push(p.row);
  }
  const onward = [...produced.filter((p) => p.onward).map((p) => p.row), ...nextLevel];
  for (const p of produced) {
    if (p.onward) continue;
    calls.push(p.row);
    known.add(`${p.row.filePath}:${p.row.line}:${p.row.target}`);
    added++;
  }
  factories = factoriesOf(onward);
  }
  markExpandedFactories(factoryState, covered, analyses, importIndex);
  return added;
}

/**
 * Adds a factory row to `covered` (the route linker then gives it no link) when every hole of its URL is
 * a parameter of the sending function and EVERY call of that function in the project was expanded. A call that
 * hands a variable, spreads its arguments or forwards through a wrapper adds no row and may reach any route, so
 * a factory that has one keeps its row as it was. Calls are counted by name in the factory's file and the files
 * importing it: a namesake there only keeps a row uncovered.
 */
function markExpandedFactories(
  factoryState: ReadonlyMap<ApiCall, { entries: FactoryRow[]; filled: number }>,
  covered: Set<ApiCall>,
  analyses: readonly FileAnalysis[],
  importIndex: ImportIndex,
): void {
  // The files importing each file, resolved once.
  let importers: Map<string, FileAnalysis[]> | null = null;
  const importersOf = (file: string): FileAnalysis[] => {
    if (!importers) {
      importers = new Map();
      for (const a of analyses) {
        const targets = new Set<string>();
        for (const i of a.imports ?? []) {
          const target = importIndex.fileForSource?.(a.filePath, i.source) ?? null;
          if (target !== null) targets.add(target);
        }
        for (const t of targets) (importers.get(t) ?? importers.set(t, []).get(t)!).push(a);
      }
    }
    return importers.get(file) ?? [];
  };
  const callsTo = new Map<string, number>();
  const callsOf = (file: string, owner: string): number => {
    const key = `${file}::${owner}`;
    let n = callsTo.get(key);
    if (n !== undefined) return n;
    n = 0;
    // Only the factory's own file and the files that import it can call it.
    const reaching = new Set<FileAnalysis>(importersOf(file));
    for (const a of analyses) if (a.filePath === file || importIndex.localFor(a.filePath, owner) === file) reaching.add(a);
    // A name is the owner when one of its `.`, `->` or `::` separated parts is.
    if (!/\.|->|::/.test(owner)) {
      for (const a of reaching) {
        for (const fn of a.functions ?? []) for (const c of fn.calls ?? []) if (namesPart(c.name, owner)) n++;
        for (const cls of a.classes ?? []) for (const m of cls.methods ?? []) for (const c of m.calls ?? []) if (namesPart(c.name, owner)) n++;
      }
    }
    callsTo.set(key, n);
    return n;
  };
  for (const [row, state] of factoryState) {
    if (state.filled === 0 || covered.has(row)) continue;
    const holes = [row.target!, ...(row.targetAlternatives ?? [])].flatMap((u) => [...u.matchAll(HOLE)].map((m) => (m[1] ?? m[2])!));
    for (const f of state.entries) {
      if (!holes.every((h) => f.params.has(h))) continue;
      if (callsOf(row.filePath, f.owner) <= state.filled) covered.add(row);
    }
  }
}

/** Whether a call's name has `part` as one of its `.`, `->` or `::` separated parts (`part` holds no separator). */
function namesPart(name: string, part: string): boolean {
  for (let at = name.indexOf(part); at !== -1; at = name.indexOf(part, at + 1)) {
    const end = at + part.length;
    const before = at === 0 || name[at - 1] === "." || name.startsWith("->", at - 2) || name.startsWith("::", at - 2);
    const after = end === name.length || name[end] === "." || name.startsWith("->", end) || name.startsWith("::", end);
    if (before && after) return true;
  }
  return false;
}

/**
 * The class a field of `ref` (or of a class it extends) is declared with — or, for `name()`, the class a
 * method of it returns — else null. A type declared over several files (Rust `impl` blocks, partial classes)
 * answers from the one declaration of that name in its sub-project that has the member.
 */
function fieldClass(classes: ClassIndex, ref: ClassRef, field: string, namesakes: (ref: ClassRef) => ClassRef[]): ClassRef | null {
  const method = field.endsWith("()") ? field.slice(0, -2) : null;
  const typeIn = (r: ClassRef): string | null | undefined => {
    if (method) {
      const m = r.cls.methods.find((x) => x.name === method && x.params.length === 0);
      return m ? (m.returnType ? receiverTypeName(m.returnType, r.language) : null) : undefined;
    }
    const prop = r.cls.properties?.find((p) => p.name === field && !p.isStatic);
    return prop ? (prop.type ? receiverTypeName(prop.type, r.language) : null) : undefined;
  };
  const chain = [ref, ...classes.ancestors(ref).flatMap((s) => (s.ref ? [s.ref] : []))];
  for (const r of chain) {
    const type = typeIn(r);
    if (type !== undefined) return type ? classes.resolve(r.filePath, type) : null;
  }
  const others = namesakes(ref).filter((r) => r !== ref && typeIn(r) !== undefined);
  if (others.length !== 1) return null;
  const type = typeIn(others[0]!);
  return type ? classes.resolve(others[0]!.filePath, type) : null;
}

/** The rows one call site of a factory adds: each factory row with the site's literals in its holes. */
function expandSite(calls: Array<{ row: ApiCall; onward: boolean }>, filePath: string, site: PathArgCall, rows: FactoryRow[], known: ReadonlySet<string>, factoryState: ReadonlyMap<ApiCall, { filled: number }>): number {
  // A bare word in a test names a fixture (`"club-1"`), not an endpoint's parameter.
  if (site.bare && isTestFile(filePath)) return 0;
  let chosen = rows;
  let method: string | null = null;
  if (site.method && HTTP_VERBS.has(site.method)) {
    // The wrapper's branch for that verb; else the rows whose verb is a parameter.
    const branch = rows.filter((f) => rowVerb(f.row) === site.method);
    const open = rows.filter((f) => rowVerb(f.row) === null);
    if (branch.length > 0 || open.length > 0) {
      chosen = branch.length > 0 ? branch : open;
      method = site.method;
    }
  }
  const seen = new Set<string>();
  let added = 0;
  for (const f of chosen) {
    // A hole handed the caller's own parameter (`argNames`) stays a hole of that name: the row is the next level's factory.
    let onward = false;
    const fill = (url: string, swap?: { index: number; value: string }): string | null => {
      let ok = true;
      const out = url.replace(HOLE, (whole, js: string | undefined, php: string | undefined, at: number) => {
        const i = f.params.get((js ?? php)!);
        if (i === undefined) return whole;
        const arg = swap?.index === i ? swap.value : site.args[i];
        if (arg === null || arg === undefined) {
          const name = site.argNames?.[i];
          if (name) {
            onward = true;
            return `\${${name}}`;
          }
          ok = false;
          return whole;
        }
        // A bare word is a path segment, never a query value (`?q=${term}` handed `"term"`).
        if (/^[A-Za-z][\w-]*$/.test(arg) && url.lastIndexOf("?", at) >= 0) {
          ok = false;
          return whole;
        }
        // `/api/` + `/players` is one slash at the join (never the `//` of a scheme: `https://` + `/x`).
        return arg.startsWith("/") && url[at - 1] === "/" && url[at - 2] !== "/" && url[at - 2] !== ":" ? arg.slice(1) : arg;
      });
      return ok ? out : null;
    };
    const target = fill(f.row.target!);
    if (target === null) continue;
    // Two branches of one verb (`post(url, data: d)` / `post(url)`), or overloads of one method
    // that request alike (`PostAsync(uri, data)` / `PostAsync(uri, form)`), are one request.
    const key = method ? target : `${f.row.name} ${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // A site already read as that request (a configured client pattern) is not a second one.
    if (known.has(`${filePath}:${site.line}:${target}`)) continue;
    const alternatives = (f.row.targetAlternatives ?? []).map((u) => fill(u)).filter((u): u is string => u !== null);
    // A site argument that is one of several values: each is a request of this row, any of which the site may make.
    const chosen: string[] = [];
    (site.argAlternatives ?? []).forEach((alts, index) => {
      for (const value of alts ?? []) {
        const u = fill(f.row.target!, { index, value });
        if (u !== null && u !== target && !chosen.includes(u)) chosen.push(u);
      }
    });
    alternatives.push(...chosen.filter((u) => !alternatives.includes(u)));
    const { methodParam, ...base } = f.row;
    // The base the request opens with, when it is an argument whose origin the site states.
    const opening = LEADING_HOLE.exec(f.row.target!);
    const baseRef = opening ? site.argBaseRefs?.[f.params.get((opening[1] ?? opening[2])!) ?? -1] : undefined;
    calls.push({
      row: {
        ...base,
        ...(chosen.length > 0 ? { targetChoice: true as const } : {}),
        // A row named by its verb is what the route linker reads the method from.
        ...(method ? { name: method } : methodParam !== undefined && site.args.length <= methodParam ? { name: "GET" } : {}),
        filePath,
        line: site.line,
        target,
        ...(alternatives.length ? { targetAlternatives: alternatives } : {}),
        ...(baseRef ? { baseRef } : {}),
        via: site.callee,
      },
      onward,
    });
    factoryState.get(f.row)!.filled++;
    added++;
  }
  return added;
}

// ─── Symbols in URLs ─────────────────────────────────────────────────────────

const ANY_HOLE = /\$\{([^{}]*)\}/g;

/**
 * Fill the holes in api-call URLs that the project states the value of:
 *
 *   - `${this.baseUrl}` — a field the enclosing class, or the nearest class it
 *     extends, gives a value (`ClassInfo.fieldValues`: `baseUrl =
 *     environment.apiUrl`, a constructor's `this.resourceName = 'tags'`);
 *   - `${environment.apiUrl}`, `${config.PREFIX}` — a module-level value
 *     (`FileAnalysis.moduleValues`) of the file the name is IMPORTED from,
 *     or of the call's own file.
 *
 * A value may itself hold holes (`baseUrl` → `${environment.apiUrl}`), which
 * resolve in the context of the file and class that declared it, up to four
 * levels. Names are only followed through the class chain and the import
 * index — never looked up project-wide — and a hole nothing explains stays a
 * hole for `finalizeApiTargets`. An Angular service's `${this.baseUrl}series/${id}`
 * becomes `http://localhost:5000/api/series/${id}`, then `/api/series/${id}`.
 *
 * Returns the number of rows changed.
 */
export function resolveSymbolicTargets(calls: ApiCall[], analyses: readonly FileAnalysis[], ctx: ProjectContext): number {
  const byFile = new Map<string, FileAnalysis>(analyses.map((a) => [a.filePath, a]));
  const moduleValue = ctx.moduleValue ?? buildModuleValueLookup(analyses, ctx.importIndex);
  const classAt = (file: string, line: number): ClassRef | null => {
    let best: ClassRef | null = null;
    for (const ref of ctx.classes.classesIn(file)) {
      const { line: start, endLine } = ref.cls;
      if (start <= line && line <= endLine && (!best || start >= best.cls.line)) best = ref;
    }
    return best;
  };

  /** The class chain from `self` up, each with the class directly below it (the one whose `super(…)` reached it). */
  const chainOf = (self: ClassRef): Array<{ c: ClassRef; below: ClassRef | null }> => {
    const up = [self, ...ctx.classes.ancestors(self).flatMap((s) => (s.ref ? [s.ref] : []))];
    return up.map((c, i) => ({ c, below: i > 0 ? up[i - 1]! : null }));
  };
  const CTOR = new Set(["constructor", "__init__", "__construct", "init", "new"]);

  /**
   * `this.x` seen from `self`: a field value along the chain — a base field set
   * from a constructor parameter (`this.resource = resource`) holds what the
   * subclass below passed to `super(…)`. Getters read as `this.url` are the
   * URL-builder pass's (url-builders.ts), which runs first.
   */
  const ctorParamIndex = (c: ClassRef, value: string): number => {
    const param = /^\$\{([\w$]+)\}$/.exec(value)?.[1];
    const ctor = param ? c.cls.methods.find((m) => CTOR.has(m.name) || m.name === c.cls.name) : undefined;
    return ctor ? ctor.params.findIndex((p) => p.name === param) : -1;
  };

  /** Does `target`, seen from `self`, still read a field only a subclass's `super(…)` would state? */
  const awaitsSubclass = (target: string, self: ClassRef): boolean => {
    for (const m of target.matchAll(/\$\{this\.([\w$]+)\}/g)) {
      const owner = chainOf(self).find(({ c }) => ownValue(c.cls.fieldValues, m[1]!) !== undefined)?.c;
      if (owner && ctorParamIndex(owner, ownValue(owner.cls.fieldValues, m[1]!)!) >= 0) return true;
    }
    return false;
  };

  const resolveMember = (member: string, self: ClassRef, depth: number): string | null => {
    const chain = chainOf(self);
    for (let k = 0; k < chain.length; k++) {
      const { c } = chain[k]!;
      const v = ownValue(c.cls.fieldValues, member);
      if (v === undefined) continue;
      let index = ctorParamIndex(c, v);
      if (index < 0) return resolveValue(v, c.filePath, self, depth + 1);
      // Walk down to the class that states the argument: one that only
      // forwards its own parameter (`super(resource, options)`) passes it on.
      for (let j = k - 1; j >= 0; j--) {
        const below = chain[j]!.c;
        const passed = below.cls.superArgs?.[index];
        if (passed === undefined) return null;
        const next = ctorParamIndex(below, passed);
        if (next < 0) return resolveValue(passed, below.filePath, self, depth + 1);
        index = next;
      }
      return null;
    }
    return null;
  };

  /** A static member's value seen from `self`: the nearest class up the chain that declares it static. An instance field of that name is no static. */
  const resolveStatic = (member: string, self: ClassRef, depth: number): string | null => {
    for (const { c } of chainOf(self)) {
      const prop = c.cls.properties.find((p) => p.name === member);
      if (!prop) continue;
      const v = prop.isStatic ? ownValue(c.cls.fieldValues, member) : undefined;
      return v === undefined ? null : resolveValue(v, c.filePath, self, depth + 1);
    }
    return null;
  };

  /** What `this.<member>` holds seen from `self`, as stated and where: a field value, or the `super(…)` argument it was handed. */
  const memberText = (member: string, self: ClassRef): { text: string; file: string } | null => {
    const chain = chainOf(self);
    for (let k = 0; k < chain.length; k++) {
      const { c } = chain[k]!;
      const v = ownValue(c.cls.fieldValues, member);
      if (v === undefined) continue;
      let index = ctorParamIndex(c, v);
      if (index < 0) return { text: v, file: c.filePath };
      for (let j = k - 1; j >= 0; j--) {
        const below = chain[j]!.c;
        const passed = below.cls.superArgs?.[index];
        if (passed === undefined) return null;
        const next = ctorParamIndex(below, passed);
        if (next < 0) return { text: passed, file: below.filePath };
        index = next;
      }
      return null;
    }
    return null;
  };

  const resolveHole = (expr: string, file: string, cls: ClassRef | null, depth: number): string | null => {
    if (depth > 6) return null;
    // `options.apiVersion || DEFAULT_API_VERSION`: the first side the project states.
    const fallback = /^(.+?)\s*(?:\|\||\?\?)\s*(.+)$/.exec(expr);
    if (fallback) return resolveHole(fallback[1]!.trim(), file, cls, depth) ?? resolveHole(fallback[2]!.trim(), file, cls, depth);
    // `'v1'` — the default a fallback names.
    const literal = /^(['"`])([\w.\-/]*)\1$/.exec(expr);
    if (literal) return literal[2]!;
    // `this.constructor.BASE` in an instance method: the static the class seen from states (a subclass's own first).
    const statik = /^this\.constructor\.([\w$]+)$/.exec(expr);
    if (statik) return cls ? resolveStatic(statik[1]!, cls, depth) : null;
    const field = /^this\.([\w$]+)$/.exec(expr);
    // A read of a getter (`this.url`) no field states: the URL its method builds, seen from this class.
    if (field) return cls ? resolveMember(field[1]!, cls, depth) ?? resolveThisCall(field[1]!, "", cls, depth) : null;
    // `this.matches.resourceName`: a member of the class a field of `this` is declared as.
    const fieldMember = /^this\.([\w$]+)\.([\w$]+)$/.exec(expr);
    if (fieldMember && cls) {
      const type = chainOf(cls).flatMap(({ c }) => c.cls.properties).find((p) => p.name === fieldMember[1])?.type?.replace(/<[\s\S]*$/, "").trim();
      const typed = type && /^[A-Za-z_$][\w$]*$/.test(type) ? ctx.classes.resolve(cls.filePath, type) : null;
      if (typed) return resolveMember(fieldMember[2]!, typed, depth);
    }
    // `options.apiVersion`: a member of a constructor parameter, stated by the
    // object literal the subclass below passed to `super(…)` (walked down like `resolveMember`).
    const paramMember = /^([A-Za-z_$][\w$]*)\.([\w$]+)$/.exec(expr);
    if (paramMember && cls) {
      const chain = chainOf(cls);
      for (let k = 0; k < chain.length; k++) {
        let index = ctorParamIndex(chain[k]!.c, `\${${paramMember[1]}}`);
        if (index < 0) continue;
        for (let j = k - 1; j >= 0; j--) {
          const below = chain[j]!.c;
          const passed = below.cls.superArgs?.[index];
          if (passed === undefined) break;
          const next = ctorParamIndex(below, passed);
          if (next >= 0) { index = next; continue; }
          const v = new RegExp(`[{,]\\s*${paramMember[2]}\\s*:\\s*(['"\`])([\\w.\\-/]*)\\1`).exec(passed)?.[2];
          if (v !== undefined) return v;
          break;
        }
        break;
      }
    }
    // `routes.clubsId(id)`, `leaguePath(slug)`: a URL helper the file declares or imports, called with
    // these arguments (a subclass's `super(requests, routes.clubs(slug))` hands the base such a call).
    const helperCall = /^([A-Za-z_$][\w$]*(?:\.[\w$]+)?)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)$/.exec(expr);
    if (helperCall) {
      const fn = helperCall[1]!;
      const source = ctx.importIndex.localFor(file, fn.split(".")[0]!) ?? file;
      // `urls.club_url(id)` through a module the file imports: a function of that module's file, by its own name.
      // Only where the head IS the module (a namespace import, a `mod`/`from . import` of the module's own file), not a named export of it.
      const member = fn.includes(".") && source !== file && bindsModule(byFile, file, fn.split(".")[0]!, source) ? fn.slice(fn.indexOf(".") + 1) : undefined;
      const helper = byFile.get(source)?.functions.find((f) => f.name === fn && f.urlTemplate)
        ?? (member ? byFile.get(source)?.functions.find((f) => f.name === member && f.urlTemplate) : undefined);
      return helper ? resolveThisCallWith(helper, source, splitArgs(helperCall[2]!), cls, depth) : null;
    }
    const name = /^([A-Za-z_$][\w$]*)((?:\.[\w$]+)*)$/.exec(expr);
    if (!name) return null;
    const hit = moduleValue.locate(file, expr);
    if (hit) return resolveValue(hit.value, hit.file, null, depth + 1);
    // `Settings.apiBasePath`: a field value of the project class the name resolves to.
    const member = /^[A-Za-z_$][\w$]*\.([\w$]+)$/.exec(expr)?.[1];
    const owner = member ? ctx.classes.resolve(file, name[1]!) : null;
    const fv = ownValue(owner?.cls.fieldValues, member!);
    return fv === undefined ? null : resolveValue(fv, owner!.filePath, owner, depth + 1);
  };

  /**
   * `this.m(args)` where, seen from `cls`, `m` is a field holding a URL helper
   * (`itemRoute = routes.adminUsersId`, the helper `(id) => `${prefix}/admin/groups/${id}``)
   * or a method with a URL template: that template with the call's arguments.
   */
  const resolveThisCall = (name: string, argsText: string, cls: ClassRef, depth: number): string | null => {
    for (const { c } of chainOf(cls)) {
      const field = ownValue(c.cls.fieldValues, name);
      let helper: FunctionInfo | undefined;
      let helperFile = c.filePath;
      if (field !== undefined) {
        const ref = /^\$\{([A-Za-z_$][\w$.]*)\}$/.exec(field)?.[1];
        if (!ref) return null;
        const source = ctx.importIndex.localFor(c.filePath, ref.split(".")[0]!) ?? c.filePath;
        helper = byFile.get(source)?.functions.find((f) => f.name === ref && f.urlTemplate);
        helperFile = source;
      } else {
        const m = c.cls.methods.find((x) => x.name === name);
        if (!m) continue;
        helper = m.urlTemplate ? m : undefined;
        // `itemRoute = (id) => routes.clubsId(id)`: a member whose one call is a URL helper,
        // handed the member's own parameters — that helper with them.
        const only = !helper && m.calls.length === 1 ? m.calls[0]! : undefined;
        if (only && /^[A-Za-z_$][\w$]*(?:\.[\w$]+)?$/.test(only.name)) {
          const source = ctx.importIndex.localFor(c.filePath, only.name.split(".")[0]!) ?? c.filePath;
          const inner = byFile.get(source)?.functions.find((f) => f.name === only.name && f.urlTemplate);
          const outer = splitArgs(argsText);
          if (inner) {
            const handed = inner.params.map((_, i) => {
              const o = only.argOrigins?.find((a) => a.index === i && a.field === undefined && !a.transform && !a.derivation)?.origin;
              return o?.kind === "param" ? outer[o.index] ?? "" : o?.kind === "literal" ? JSON.stringify(o.value) : "";
            });
            return resolveThisCallWith(inner, source, handed, cls, depth);
          }
        }
        // `itemRoute(id) { return this.itemRouteFn(id) }`, the field a subclass hands `super(…)` as an
        // arrow calling a URL helper (`(id) => routes.clubsInLeagueId(slug, id)`): that helper, the
        // arrow's parameters filled by what the method hands it.
        const field = only ? /^this\.([\w$]+)$/.exec(only.name)?.[1] : undefined;
        const stated = field ? memberText(field, cls) : null;
        const arrow = stated ? /^\$\{\s*\(([^()]*)\)\s*=>\s*([A-Za-z_$][\w$]*(?:\.[\w$]+)?)\s*\(([^()]*)\)\s*\}$/.exec(stated.text) : null;
        if (arrow && stated) {
          const outer = splitArgs(argsText);
          const arrowParams = arrow[1]!.split(",").map((x) => x.split(":")[0]!.trim());
          const handedTo = (i: number): string => {
            const o = only!.argOrigins?.find((a) => a.index === i && a.field === undefined && !a.transform && !a.derivation)?.origin;
            return o?.kind === "param" ? outer[o.index] ?? "" : o?.kind === "literal" ? JSON.stringify(o.value) : "";
          };
          const args = splitArgs(arrow[3]!).map((x) => (arrowParams.includes(x.trim()) ? handedTo(arrowParams.indexOf(x.trim())) : x));
          const source = ctx.importIndex.localFor(stated.file, arrow[2]!.split(".")[0]!) ?? stated.file;
          const inner = byFile.get(source)?.functions.find((f) => f.name === arrow[2] && f.urlTemplate);
          if (inner) return resolveThisCallWith(inner, source, args, cls, depth);
        }
      }
      if (!helper?.urlTemplate) return null;
      return resolveThisCallWith(helper, helperFile, splitArgs(argsText), cls, depth);
    }
    return null;
  };

  /** A URL helper's template with the call's arguments: a literal spliced in, anything else a wildcard. */
  const resolveThisCallWith = (helper: FunctionInfo, helperFile: string, args: string[], cls: ClassRef | null, depth: number): string => {
    // The base the extractor dropped from the template (`${this.constructor.getCollectionResource()}`), put back.
    let out = (helper.urlTemplateBase ? `\${${helper.urlTemplateBase}}` : "") + helper.urlTemplate;
    helper.params.forEach((p, i) => {
      const a = args[i]?.trim();
      const lit = a ? /^(['"`])([^'"`]*)\1$/.exec(a)?.[2] : undefined;
      out = out.split(`{${p.name}}`).join(lit ?? "{}");
    });
    return resolveValue(out, helperFile, cls, depth + 1);
  };

  const resolveValue = (value: string, file: string, cls: ClassRef | null, depth: number): string => {
    let out = value;
    if (cls && depth < 6 && out.includes("this.")) {
      out = out.replace(THIS_CALL, (whole, n1: string | undefined, a1: string | undefined, n2: string | undefined, a2: string | undefined) => {
        const r = resolveThisCall((n1 ?? n2)!, (n1 !== undefined ? a1 : a2) ?? "", cls, depth);
        return r === null ? whole : r;
      });
    }
    return out.replace(ANY_HOLE, (hole, expr: string) => resolveHole(expr.trim(), file, cls, depth) ?? hole);
  };

  /**
   * `new CascadeService("rooms")`: each construction with a string argument,
   * as a class of its own that extends the constructed one and passes those
   * arguments to `super(…)` — which is what the constructor receives.
   */
  let instances: Map<ClassRef, ClassRef[]> | null = null;
  const constructed = new Map<ClassRef, ClassRef>();
  const instancesOf = (cls: ClassRef): ClassRef[] => {
    if (!instances) {
      instances = new Map();
      for (const a of analyses) {
        for (const inst of a.instantiations ?? []) {
          const of = ctx.classes.resolve(a.filePath, inst.className);
          if (!of) continue;
          const label = inst.name ?? `${inst.className}(${inst.args.map((x) => JSON.stringify(x)).join(", ")})`;
          const pseudo: ClassRef = {
            filePath: a.filePath,
            projectId: a.projectId,
            language: a.language,
            cls: { name: label, extends: inst.className, implements: [], decorators: [], methods: [], properties: [], superArgs: inst.args, isExported: false, line: inst.line, endLine: inst.line },
          };
          (instances.get(of) ?? instances.set(of, []).get(of)!).push(pseudo);
          constructed.set(pseudo, of);
        }
      }
    }
    return instances.get(cls) ?? [];
  };

  /** Per file, the classes a function holds (a test callback's, a factory's), each with the narrowest such function. */
  const holders = new Map<string, Map<ClassInfo, FunctionInfo>>();

  /**
   * A call in a base class whose URL reads `this` (`axios.get(this.url)` in
   * `ApiClient.get`) requests a different URL for every subclass that inherits
   * the method: one row per concrete subclass that does not override it, each
   * resolved as seen from that subclass — and per instance a string argument
   * configures (`instancesOf`).
   *
   * A class of a function's own (`functionOwn`: the function does not hold the base too) only adds to that: it has a
   * row where its URL is not the one of the class above it (a factory's `class GarageApi extends CarApi` handing
   * `super("garages")`), and none where it states nothing the URL reads (a test's `class WithNote extends Club`),
   * which leaves every other row as it is without it.
   */
  const perSubclass = (call: ApiCall, cls: ClassRef): SubclassRequest[] => {
    const method = cls.cls.methods.find((m) => m.line <= call.line && call.line <= m.endLine);
    const texts = [call.target!, ...(call.targetAlternatives ?? [])];
    if (!method || (call.getterReads === undefined && !texts.some((t) => t.includes("${this.") || THIS_METHOD.test(t)))) return [];
    const functionOwn = (d: ClassRef): boolean => {
      // An instance is where the class it is of is.
      const { filePath, cls: own } = constructed.get(d) ?? d;
      let ofFile = holders.get(filePath);
      if (!ofFile) {
        const a = byFile.get(filePath);
        holders.set(filePath, (ofFile = a ? classHolders(a) : new Map()));
      }
      const holder = ofFile.get(own);
      return !!holder && !(filePath === cls.filePath && holder.line <= cls.cls.line && cls.cls.endLine <= holder.endLine);
    };
    const callsSuper = (m: { calls: Array<{ name: string }> }): boolean => m.calls.some((c) => new RegExp(`^(?:super|parent|base)(?:\\(\\))?(?:\\.|::)${escapeRegex(method.name)}$`).test(c.name));
    // A parent is asked once for all the classes below it.
    const requests = new Map<ClassRef, SubclassRequest | null>();
    /** The URL the call builds as seen from `d`; null where `d` does not inherit the method, or an override replaces it. */
    const seenFrom = (d: ClassRef): SubclassRequest | null => {
      let request = requests.get(d);
      if (request === undefined) requests.set(d, (request = requestFrom(d)));
      return request;
    };
    const requestFrom = (d: ClassRef): SubclassRequest | null => {
      // The method `this.m()` dispatches to from `d`: the first definition up its chain.
      // Overrides on the way that call `super.<name>(…)` keep the inherited request (under `d`'s URL);
      // one that does not replaces it.
      const up = chainOf(d);
      const reached = up.findIndex(({ c }) => c === cls);
      if (reached < 0) return null;
      const replaced = up.slice(0, reached).some(({ c }) => {
        const own = c.cls.methods.find((m) => m.name === method.name);
        return own !== undefined && !callsSuper(own);
      });
      if (replaced) return null;
      // A subclass that states the getter the base reads (`get url()`): the URL its own getter builds.
      const reads = call.getterReads;
      const names = reads ? [...reads.text.matchAll(/\$\{\s*this\s*\.\s*([\w$]+)\s*\}|\bthis\s*\.\s*([\w$]+)(?=\s*\.\s*replace(?:All)?\s*\()/g)].map((g) => (g[1] ?? g[2])!) : [];
      const owner = up.slice(0, reached).find(({ c }) => names.some((n) => c.cls.methods.some((m) => m.name === n) || ownValue(c.cls.fieldValues, n) !== undefined));
      const stated = owner ? reads!.by.get(owner.c.cls) : undefined;
      const alternatives = (stated ? stated.alternatives : call.targetAlternatives)?.map((a) => collapseEmptySegments(resolveValue(a, call.filePath, d, 0)));
      return { target: collapseEmptySegments(resolveValue(stated?.target ?? call.target!, call.filePath, d, 0)), ...(alternatives ? { alternatives } : {}) };
    };
    const sameUrl = (a: SubclassRequest, b: SubclassRequest): boolean =>
      a.target === b.target && (a.alternatives ?? []).join("\n") === (b.alternatives ?? []).join("\n");
    /** The fields the URL reads, through other fields and URL methods too, that the base states as `''` (`resource = ""`). */
    const emptyFields = (): string[] => {
      const names = new Set(texts.flatMap(thisReads));
      for (const read of names) {
        const name = read.slice(read.lastIndexOf(".") + 1);
        const m = chainOf(cls).flatMap(({ c }) => c.cls.methods).find((x) => x.name === name);
        for (const next of thisReads(memberText(name, cls)?.text ?? `${m?.urlTemplateBase ?? ""} ${m?.urlTemplate ?? ""}`)) names.add(next);
      }
      return [...names].map((read) => read.slice(read.lastIndexOf(".") + 1)).filter((name) => resolveMember(name, cls, 0) === "");
    };

    const out: SubclassRequest[] = [];
    const held: Array<{ of: ClassRef; request: SubclassRequest }> = [];
    let differs = false;
    const below = ctx.classes.descendants(cls);
    // The class itself requests too when its own `this.constructor.BASE` is a static it states: a concrete base.
    const self = texts.some((t) => t.includes("${this.constructor.")) && !cls.cls.abstract ? [cls] : [];
    for (const d of [...self, ...below, ...[cls, ...below].flatMap(instancesOf)]) {
      const seen = seenFrom(d);
      if (!seen) continue;
      // An abstract middle class (`CacheEnabledApiClient`) leaves a field its own
      // subclasses state through `super(…)`, or a method they override: it requests nothing itself.
      // A leaf class's own runtime field (`${this.clubId}`, set before each call) stays a hole the URL's
      // wildcard fills; a class with subclasses may leave it to them.
      const t = seen.target;
      if (awaitsSubclass(t, d) || t.includes("${this.") && (d === cls || ctx.classes.descendants(d).some((x) => functionOwn(d) || !functionOwn(x))) || THIS_METHOD.test(t)) continue;
      if (d !== cls && functionOwn(d)) {
        // The nearest class above it that is no function's own and inherits the method (a mixin beside the base does not).
        let parent: SubclassRequest | null = null;
        for (const { c } of chainOf(d)) {
          if (c === cls || !functionOwn(c)) parent = seenFrom(c);
          if (parent) break;
        }
        if (!parent || !sameUrl(seen, parent)) held.push({ of: d, request: { ...seen, subclass: d.cls.name } });
        continue;
      }
      // A subclass whose URL is the written one still requests it: kept beside the ones that differ, so the row the
      // others replace does not take its request with it. When none differs, the written row stands alone.
      if (t !== call.target || seen.alternatives?.some((a, i) => a !== call.targetAlternatives?.[i])) differs = true;
      // One row per subclass even when two request the same URL: each is its
      // own subclass's request (`DocumentService` and `DocumentNotesService`
      // both under `documents/`), and the trace starts at that subclass.
      out.push({ ...seen, ...(d === cls ? {} : { subclass: d.cls.name }) });
    }
    const heldRequests = held.map((h) => h.request);
    if (differs) return [...out, ...heldRequests];
    if (held.length === 0) return [];
    // The written row stands alone without the function's own classes, so it stands beside theirs. Where no other
    // subclass requests it (`out`), it may be a placeholder: an abstract class's, or one that leaves open, or states
    // as `''`, a member of `this` those classes fill.
    const own = seenFrom(cls)!;
    if (out.length === 0) {
      const leftOpen = thisReads(own.target).some((read) => heldRequests.some((h) => !thisReads(h.target).includes(read)));
      if (cls.cls.abstract || leftOpen) return heldRequests;
      const empty = emptyFields();
      const fills = (d: ClassRef): boolean => {
        const up = chainOf(d).map(({ c }) => c);
        return up.slice(0, up.indexOf(cls)).some((c) => empty.some((name) => ownValue(c.cls.fieldValues, name) !== undefined));
      };
      if (held.some((h) => fills(h.of))) return heldRequests;
    }
    return [own, ...heldRequests];
  };

  let changed = 0;
  const fanned: ApiCall[] = [];
  for (const call of calls) {
    // A field read as a helper's argument (`route(this.baseRoute, {…})`) is the
    // same hole as `${this.baseRoute}`.
    // (`this.constructor.m()` is the class's static method, not a field.)
    if (call.kind === "api-call" && call.target && /\bthis\.(?!constructor\.)[\w$]+(?![\w$(])/.test(call.target) && !call.target.includes("${this.")) {
      call.target = call.target.replace(/(?<![{\w$.])this\.(?!constructor\.)([\w$]+)(?![\w$(])/g, "${this.$1}");
    }
    if (call.kind !== "api-call" || !call.target || !(call.target.includes("${") || THIS_METHOD.test(call.target) || call.getterReads !== undefined)) continue;
    const cls = classAt(call.filePath, call.line);
    const variants = cls ? perSubclass(call, cls) : [];
    if (variants.length > 0) {
      const [first, ...rest] = variants;
      call.target = first!.target;
      if (first!.alternatives) call.targetAlternatives = first!.alternatives;
      if (first!.subclass) call.viaSubclass = first!.subclass;
      for (const v of rest) fanned.push({ ...call, target: v.target, ...(v.subclass ? { viaSubclass: v.subclass } : {}), ...(v.alternatives ? { targetAlternatives: v.alternatives } : {}) });
      changed++;
      continue;
    }
    const target = resolveValue(call.target, call.filePath, cls, 0);
    const alternatives = call.targetAlternatives?.map((alt) => resolveValue(alt, call.filePath, cls, 0));
    if (target === call.target && (alternatives ?? []).every((a, i) => a === call.targetAlternatives![i])) continue;
    call.target = target;
    if (alternatives) call.targetAlternatives = alternatives;
    changed++;
  }
  calls.push(...fanned);
  for (const call of calls) delete call.getterReads;
  // A project helper that takes a URL first and states no template of its own
  // (`route(rest, params)` adding a query string through `new URL`): the
  // request goes to that URL.
  const passThrough = passThroughHelpers(analyses);
  if (passThrough.size > 0) {
    for (const call of calls) {
      for (const key of ["target"] as const) {
        const t = call[key];
        const m = t ? /^([A-Za-z_$][\w$]*)\(([\s\S]*)\)$/.exec(t.trim()) : null;
        if (!m || !passThrough.has(m[1]!)) continue;
        const first = splitArgs(m[2]!)[0]?.trim();
        if (first && /^\/|^\$\{|^https?:/.test(first)) { call.target = first; changed++; }
        // A module's URL table handed on (`route(routes.clubsBase, query)`, `route(routes.club(id))`), or a
        // template built on one (`` route(`${routes.club(id)}/players`) ``): what that resolves to.
        else if (first) {
          const candidate = /^`[^`]*`$/.test(first) ? first.slice(1, -1)
            : /^[A-Za-z_$][\w$]*\.[\w$]+(?:\([^()]*(?:\([^()]*\)[^()]*)*\))?$/.test(first) ? `\${${first}}` : null;
          const value = candidate ? resolveValue(candidate, call.filePath, classAt(call.filePath, call.line), 0) : null;
          if (value && /^\/|^https?:/.test(value)) { call.target = value; changed++; }
        }
      }
    }
  }
  return changed;
}

/** A request a base class's call makes: as itself, or as the subclass it is resolved for. */
interface SubclassRequest {
  target: string;
  alternatives?: string[];
  subclass?: string;
}

/** The members of `this` a URL still reads, unresolved: `${this.clubId}`, `this.path(…)`. */
const thisReads = (url: string): string[] => [...url.matchAll(/\bthis\.(?:constructor\.)?[\w$]+/g)].map((m) => m[0]);

/** A field a subclass states as `''` leaves an empty segment (`/api/v1//${id}`): the request goes to `/api/v1/${id}`. */
function collapseEmptySegments(url: string): string {
  return url.replace(/([^:/])\/{2,}/g, "$1/");
}

/** `this.m(args)` in a URL, bare or as a whole `${…}` hole (args without nested parentheses). */
/** A call of a method `this` dispatches: `this.m(…)`, or the class's static one, `this.constructor.m(…)`. */
const THIS_METHOD = /\bthis\.(?:constructor\.)?[\w$]+\s*\(/;

/** `this.m(…)`, `${this.m(…)}` — and `this.constructor.m(…)`, an instance asking its class's static method. */
const THIS_CALL = /\$\{\s*this\.(?:constructor\.)?([\w$]+)\s*\(([^()]*)\)\s*\}|\bthis\.(?:constructor\.)?([\w$]+)\s*\(([^()]*)\)/g;

/** Top-level comma split of an argument list (brackets and quotes respected). */
function splitArgs(text: string): string[] {
  return splitTopLevel(text, { escapes: "'\"`", dropBlank: true });
}

/**
 * Project functions whose first parameter is a URL (`url`, `path`, `rest`,
 * `route`, `endpoint`…) and that state no URL template of their own but that
 * parameter: a call of one requests what it is given. Unique names only.
 */
function passThroughHelpers(analyses: readonly FileAnalysis[]): Set<string> {
  const seen = new Map<string, boolean>();
  for (const a of analyses) {
    for (const fn of a.functions) {
      if (fn.name.includes(".")) continue;
      // A template that is the first parameter itself (`(await origin()) + path` → `{path}`) still hands it on.
      const ok = (!fn.urlTemplate || (fn.urlTemplate === `{${fn.params[0]?.name}}` && !fn.urlTemplateAlternatives)) && /^(?:url|uri|path|pathname|rest|route|endpoint|href|resource)$/i.test(fn.params[0]?.name ?? "");
      seen.set(fn.name, seen.has(fn.name) ? false : ok);
    }
  }
  return new Set([...seen].filter(([, ok]) => ok).map(([n]) => n));
}

/**
 * Whether `head`, imported by `file` from `source` (the file it resolves to), names that module itself rather than
 * a member the module exports: a namespace import (`import * as urls`), or a binding whose declared name is the
 * module file's own name (`mod urls`, `from . import urls as u`) that the module does not export as a member.
 */
export function bindsModule(byFile: ReadonlyMap<string, FileAnalysis>, file: string, head: string, source: string): boolean {
  const analysis = byFile.get(file);
  const imp = analysis && importBinding(analysis, head, (i) => i.specifiers.includes(head));
  if (!imp || imp.isDefault) return false;
  if (imp.isNamespace) return true;
  const declared = ownValue(imp.aliases, head) ?? head;
  const parts = source.split("/");
  const stem = parts[parts.length - 1]!.replace(/\.[^.]*$/, "");
  // A directory imported by name is its index module: `routes/__init__.py` for `from league.utils import routes`.
  const language = byFile.get(source)?.language;
  const indexOf = language ? manifestFor(language as Language)?.directoryIndexStems?.includes(stem) : false;
  const named = stem === declared || (indexOf === true && parts[parts.length - 2] === declared);
  return named && !byFile.get(source)?.exports.some((e) => e.name === declared);
}
