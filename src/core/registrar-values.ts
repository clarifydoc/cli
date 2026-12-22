import type { CallInfo, ClassInfo, FileAnalysis, RouteInfo, SymbolLink } from "../types/analysis.js";
import { pluginFor } from "../extractors/registry.js";
import { functionsOf, leafOf } from "./route-liveness.js";

/** A route entry as the cross-tier join sees it: the row with its file. */
type Entry = RouteInfo & { filePath: string };

/** How many registrar calls deep a value is followed (`registerClub` → `registerStatus` → …). */
const MAX_DEPTH = 4;

/**
 * The values a registrar's calls hand its path holes. A registrar function declares a route at a path with a hole its
 * own parameter fills (`RouteInfo.registrarHoles`: `registerClub(api, "derby")` serves `/club/derby/migrate`, a second
 * call with `"friendly"` the same route again). Per such route and hole, the values every call site hands the
 * parameter: a literal (`CallInfo.argOrigins`, a `literal` at the parameter's position), or, followed through the
 * caller's own calls (`CallInfo.argSources`), the caller's parameter handed on, and the string a method returns
 * (`FunctionInfo.returnsString`) on the type a function literal builds (`func() Source { return &derby.Source{} }`,
 * the hole read as `name := factory().Name()`): the type is the target of the construction's own link, so a namesake
 * type or method of another package never answers.
 *
 * A hole is stated only when the values are all known: every call of the registrar's name in the scan is a link to it
 * and hands a value read so; one call that hands anything else (a variable, a call's result), a call no link resolves,
 * a registrar handed on as a value or never called leaves the hole out, and the route serves any name. Pure function.
 */
export function registrarValues(
  routes: readonly Entry[],
  links: readonly SymbolLink[],
  analyses: ReadonlyMap<string, FileAnalysis>,
): Map<Entry, Map<string, Set<string>>> {
  const out = new Map<Entry, Map<string, Set<string>>>();
  const wanted = routes.filter((r) => r.registrarHoles && r.registrarHoles.length > 0 && r.registrar);
  if (wanted.length === 0) return out;
  // The links to each function, the construction links by calling function and name, and how many calls of each name the scan holds.
  const sites = new Map<string, SymbolLink[]>();
  const built = new Map<string, SymbolLink[]>();
  for (const l of links) {
    const key = `${l.targetFile}\0${l.targetSymbol}`;
    (sites.get(key) ?? sites.set(key, []).get(key)!).push(l);
    if (l.relation === "instantiates") {
      const at = `${l.sourceFile}\0${l.sourceSymbol}\0${l.callName}`;
      (built.get(at) ?? built.set(at, []).get(at)!).push(l);
    }
  }
  const named = new Map<string, number>();
  // The first call at each file, line and name, among those stating where an argument comes from.
  const callsAt = new Map<string, CallInfo>();
  for (const a of analyses.values()) {
    for (const fn of functionsOf(a)) {
      for (const c of fn.calls) {
        const leaf = leafOf(c.name);
        named.set(leaf, (named.get(leaf) ?? 0) + 1);
        if (!c.argOrigins && !c.argSources) continue;
        const key = `${a.filePath}\0${c.line}\0${c.name}`;
        if (!callsAt.has(key)) callsAt.set(key, c);
      }
    }
  }

  /** The files directly in each directory, built on the first type whose method sits in another file of its own. */
  let byDir: Map<string, FileAnalysis[]> | undefined;
  const dirOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
  const returnedMemo = new Map<string, string | undefined>();

  /** The string `method` returns on the class a construction link reaches, read in its declaring file or a part beside it. */
  const returned = (target: SymbolLink, method: string): string | undefined => {
    const key = `${target.targetFile}\0${target.targetSymbol}\0${method}`;
    if (returnedMemo.has(key)) return returnedMemo.get(key);
    const file = analyses.get(target.targetFile);
    let value: string | undefined;
    if (file) {
      const own = (f: FileAnalysis): ClassInfo[] => f.classes.filter((c) => c.name === target.targetSymbol);
      const found = own(file).flatMap((c) => c.methods).filter((m) => m.name === method);
      if (found.length === 0 && pluginFor(file.language)?.typesSpanFiles) {
        // A type whose methods sit in other files of its directory: the method is in whichever states it.
        if (!byDir) {
          byDir = new Map();
          for (const f of analyses.values()) {
            const dir = dirOf(f.filePath);
            (byDir.get(dir) ?? byDir.set(dir, []).get(dir)!).push(f);
          }
        }
        for (const f of byDir.get(dirOf(file.filePath)) ?? []) {
          if (f !== file && f.language === file.language) found.push(...own(f).flatMap((c) => c.methods).filter((m) => m.name === method));
        }
      }
      value = found.length === 1 ? found[0]!.returnsString : undefined;
    }
    returnedMemo.set(key, value);
    return value;
  };

  /**
   * The values the function `file`/`symbol` is handed at parameter `param` by every call of it (`method` set: the
   * string that method returns on what calling the handed function returns), or undefined when one is not known.
   */
  const handedMemo = new Map<string, Set<string> | undefined>();
  const handed = (file: string, symbol: string, param: number, method: string | undefined, depth: number): Set<string> | undefined => {
    const key = `${file}\0${symbol}\0${param}\0${method ?? ""}\0${depth}`;
    if (handedMemo.has(key)) return handedMemo.get(key);
    const values = handedOnce(file, symbol, param, method, depth);
    handedMemo.set(key, values);
    return values;
  };
  const handedOnce = (file: string, symbol: string, param: number, method: string | undefined, depth: number): Set<string> | undefined => {
    if (depth > MAX_DEPTH) return undefined;
    const linked = sites.get(`${file}\0${symbol}`) ?? [];
    const distinct = new Map<string, SymbolLink>();
    for (const l of linked) {
      const key = `${l.sourceFile}\0${l.sourceLine}\0${l.callName}`;
      if (!distinct.has(key)) distinct.set(key, l);
    }
    // A call of the name the scan holds but no link reaches this function: another function, or unresolved.
    if (distinct.size === 0 || distinct.size !== (named.get(leafOf(symbol)) ?? 0)) return undefined;
    const values = new Set<string>();
    for (const [key, site] of distinct) {
      const call = callsAt.get(key);
      if (!call) return undefined;
      // The row's own site, then each later site of the same call in the function (`argSources[].line`).
      const later = [...new Set((call.argSources ?? []).flatMap((s) => (s.line === undefined ? [] : [s.line])))];
      for (const line of [undefined, ...later]) {
        const got = siteValues(call, line, site, param, method, depth);
        if (!got) return undefined;
        for (const v of got) values.add(v);
      }
    }
    return values;
  };

  /** What one site of `call` (`line` unset: the row's own) hands at `param`, read as `handed` reads it. */
  const siteValues = (call: CallInfo, line: number | undefined, site: SymbolLink, param: number, method: string | undefined, depth: number): Set<string> | undefined => {
    const source = call.argSources?.find((s) => s.index === param && s.line === line);
    if (!method) {
      const literal = line === undefined ? call.argOrigins?.find((o) => o.index === param && o.field === undefined && o.origin.kind === "literal") : undefined;
      if (literal?.origin.kind === "literal") return new Set([literal.origin.value]);
      if (source?.literal !== undefined) return new Set([source.literal]);
    }
    if (!source) return undefined;
    if (source.param !== undefined) {
      // Handed on from the caller's own parameter, as it is or as what a method returns on its result.
      if (method && source.method) return undefined;
      return handed(site.sourceFile, site.sourceSymbol, source.param, method ?? source.method, depth + 1);
    }
    if (source.builds && method) {
      // The construction's own link names the type: one target, or the type is not known.
      const links = built.get(`${site.sourceFile}\0${site.sourceSymbol}\0${source.builds}`) ?? [];
      const target = new Set(links.map((l) => `${l.targetFile}\0${l.targetSymbol}`)).size === 1 ? links[0] : undefined;
      const value = target ? returned(target, method) : undefined;
      return value === undefined ? undefined : new Set([value]);
    }
    return undefined;
  };

  for (const route of wanted) {
    const holes = new Map<string, Set<string>>();
    for (const { hole, param, method } of route.registrarHoles!) {
      if (param === undefined) continue;
      const values = handed(route.filePath, route.registrar!, param, method, 0);
      if (values) holes.set(hole, new Set(values));
    }
    if (holes.size > 0) out.set(route, holes);
  }
  return out;
}
