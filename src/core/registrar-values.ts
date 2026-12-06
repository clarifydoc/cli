import type { CallInfo, FileAnalysis, RouteInfo, SymbolLink } from "../types/analysis.js";

/** A route entry as the cross-tier join sees it: the row with its file. */
type Entry = RouteInfo & { filePath: string };

const leafOf = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

/**
 * The values a registrar's calls hand its path holes. A registrar function declares a route at a path with a hole its
 * own parameter fills (`RouteInfo.registrarHoles`: `registerClub(api, "derby")` serves `/club/derby/migrate`, a second
 * call with `"friendly"` the same route again). Per such route and hole, the literals every call site hands the
 * parameter (`CallInfo.argOrigins`, a `literal` at the parameter's position).
 *
 * A hole is stated only when the values are all known: every call of the registrar's name in the scan is a link to it
 * and hands a literal there; one call that hands anything else (a variable, a call's result), a call no link resolves,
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
  const keys = new Set(wanted.map((r) => `${r.filePath}\0${r.registrar}`));
  const leaves = new Set(wanted.map((r) => leafOf(r.registrar!)));
  // The links to each registrar, and how many calls of its leaf name the scan holds at all.
  const sites = new Map<string, SymbolLink[]>();
  for (const l of links) {
    const key = `${l.targetFile}\0${l.targetSymbol}`;
    if (keys.has(key)) (sites.get(key) ?? sites.set(key, []).get(key)!).push(l);
  }
  const named = new Map<string, number>();
  const callsAt = new Map<string, CallInfo[]>();
  for (const a of analyses.values()) {
    for (const fn of [...a.functions, ...a.classes.flatMap((c) => c.methods ?? [])]) {
      for (const c of fn.calls) {
        const leaf = leafOf(c.name);
        if (leaves.has(leaf)) {
          named.set(leaf, (named.get(leaf) ?? 0) + 1);
          (callsAt.get(`${a.filePath}\0${c.line}\0${c.name}`) ?? callsAt.set(`${a.filePath}\0${c.line}\0${c.name}`, []).get(`${a.filePath}\0${c.line}\0${c.name}`)!).push(c);
        }
      }
    }
  }
  for (const route of wanted) {
    const linked = sites.get(`${route.filePath}\0${route.registrar}`) ?? [];
    const distinct = new Set(linked.map((l) => `${l.sourceFile}\0${l.sourceLine}\0${l.callName}`));
    // A call of the name the scan holds but no link reaches this registrar: another function, or unresolved.
    if (distinct.size === 0 || distinct.size !== (named.get(leafOf(route.registrar!)) ?? 0)) continue;
    const holes = new Map<string, Set<string>>();
    for (const { hole, param } of route.registrarHoles!) {
      const values = new Set<string>();
      let known = true;
      for (const site of distinct) {
        const [file, line, name] = site.split("\0");
        const call = callsAt.get(`${file}\0${line}\0${name}`)?.[0];
        const given = call?.argOrigins?.find((o) => o.index === param && o.field === undefined && o.origin.kind === "literal");
        if (!given || given.origin.kind !== "literal") {
          known = false;
          break;
        }
        values.add(given.origin.value);
      }
      if (known) holes.set(hole, values);
    }
    if (holes.size > 0) out.set(route, holes);
  }
  return out;
}
