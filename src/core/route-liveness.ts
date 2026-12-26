import type { FileAnalysis, FunctionInfo, RouteInfo, SymbolLink } from "../types/analysis.js";
import type { LanguagePluginMeta } from "../types/language-plugin.js";
import { allPluginMetas } from "../extractors/registry.js";
import { routeSymbolName } from "./route-symbol.js";

/**
 * API routes declared (or mounted) inside a named function that nothing in the
 * scan calls. After symbol links: a registrar no link targets, no call names,
 * and that is not an entry, is dead — unless a plugin says another repository
 * or process could still call it (`keepUncalledRoutes`). Module-level and
 * `<setup>` routes stay. Decision is drop, not a dormant mark. Links whose
 * source or target is a dropped `route:` symbol go with the row.
 *
 * Router-function compose still drops uncalled `fn:` owners where a plugin
 * opts in (`uncalledIsDead`); this pass covers mounts and registrations that
 * pass never sees. A name handed on (`CallInfo.passed`, including a module-level
 * `app.register(plugin)`) is a call of that name, so the registrar is live.
 * `declaredIn` is the route file's own function; a composed mount is
 * `mountedFrom` (file + fn), never copied into `declaredIn`. A dropped row's
 * `route:` links go with it unless a surviving row in the same file shares
 * that symbol (two registrars, one path); then only a link whose target is
 * the dropped row's own handler is stripped.
 */

/** The last dotted segment of a name (`Club.register` → `register`). */
export const leafOf = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

/** A file's functions, then its classes' methods. */
export function functionsOf(a: FileAnalysis): FunctionInfo[] {
  return [...a.functions, ...a.classes.flatMap((c) => c.methods ?? [])];
}

function isEntry(fn: FunctionInfo, file: FileAnalysis): boolean {
  const leaf = leafOf(fn.name);
  if (fn.name === "<setup>" || leaf === "main") return true;
  return (file.entryPoints ?? []).some((e) => e.handler === fn.name || e.handler === leaf || e.name === fn.name || e.name === leaf);
}

function matchesName(fn: FunctionInfo, name: string): boolean {
  return fn.name === name || leafOf(fn.name) === leafOf(name);
}

export interface RouteLivenessResult {
  dropped: RouteInfo[];
  symbolLinks: SymbolLink[];
}

/**
 * Drop API routes whose enclosing / mount function is a project function
 * nothing calls, and strip `route:` symbol links that pointed at those rows.
 */
export function dropUncalledRegistrarRoutes(analyses: FileAnalysis[], symbolLinks: readonly SymbolLink[]): RouteLivenessResult {
  const targeted = new Set<string>();
  const targetedIn = new Set<string>();
  for (const l of symbolLinks) {
    const leaf = leafOf(l.targetSymbol);
    targeted.add(leaf);
    targetedIn.add(`${l.targetFile}#${leaf}`);
  }
  const called = new Set<string>();
  const byPath = new Map<string, FileAnalysis>();
  const fnsByPath = new Map<string, FunctionInfo[]>();
  const byLeaf = new Map<string, Array<{ file: FileAnalysis; fn: FunctionInfo }>>();
  for (const a of analyses) {
    byPath.set(a.filePath, a);
    const fns = functionsOf(a);
    fnsByPath.set(a.filePath, fns);
    for (const f of fns) {
      for (const c of f.calls ?? []) called.add(leafOf(c.name));
      const leaf = leafOf(f.name);
      const bucket = byLeaf.get(leaf);
      if (bucket) bucket.push({ file: a, fn: f });
      else byLeaf.set(leaf, [{ file: a, fn: f }]);
    }
  }

  const keepByLanguage = new Map<string, NonNullable<LanguagePluginMeta["keepUncalledRoutes"]>>();
  for (const m of allPluginMetas()) {
    if (m.keepUncalledRoutes) keepByLanguage.set(m.language, m.keepUncalledRoutes);
  }

  const live = (fn: FunctionInfo, file: FileAnalysis): boolean => {
    const leaf = leafOf(fn.name);
    if (isEntry(fn, file)) return true;
    if (targetedIn.has(`${file.filePath}#${leaf}`) || targeted.has(leaf)) return true;
    if (called.has(leaf)) return true;
    return keepByLanguage.get(file.language)?.(fn, file, analyses) === true;
  };

  const resolve = (fileHint: string, name: string): Array<{ file: FileAnalysis; fn: FunctionInfo }> => {
    if (!name || name === "<setup>") return [];
    const inFile = byPath.get(fileHint);
    if (inFile) {
      const local = (fnsByPath.get(fileHint) ?? []).filter((f) => matchesName(f, name));
      if (local.length > 0) return local.map((fn) => ({ file: inFile, fn }));
    }
    return byLeaf.get(leafOf(name)) ?? [];
  };

  /** True when a named registrar is a project function nothing reaches. */
  const registrarDead = (route: RouteInfo, filePath: string): boolean => {
    const refs: Array<{ file: string; fn: string }> = [];
    if (route.declaredIn) refs.push({ file: filePath, fn: route.declaredIn });
    for (const m of route.mountedFrom ?? []) refs.push({ file: m.file || filePath, fn: m.fn });
    for (const ref of refs) {
      const found = resolve(ref.file, ref.fn);
      if (found.length === 0) continue;
      if (!found.some(({ file, fn }) => live(fn, file))) return true;
    }
    return false;
  };

  const handlerAliases = (r: RouteInfo): string[] => {
    const h = r.handler;
    if (!h) return [];
    const leaf = leafOf(h);
    return r.declaredIn ? [h, leaf, `${r.declaredIn}.${leaf}`] : [h, leaf];
  };

  const dropped: RouteInfo[] = [];
  const droppedKeys = new Set<string>();
  const survivingKeys = new Set<string>();
  const deadHandlers = new Map<string, Set<string>>();
  const liveHandlers = new Map<string, Set<string>>();
  const addHandlers = (map: Map<string, Set<string>>, key: string, r: RouteInfo) => {
    let set = map.get(key);
    if (!set) map.set(key, (set = new Set()));
    for (const n of handlerAliases(r)) set.add(n);
  };
  for (const a of analyses) {
    if (a.routes.length === 0) continue;
    const next = a.routes.filter((r) => {
      if (r.kind !== "api" || r.consumed) return true;
      if (!r.declaredIn && (r.mountedFrom?.length ?? 0) === 0) return true;
      if (!registrarDead(r, a.filePath)) return true;
      const key = `${a.filePath}\0${routeSymbolName(r)}`;
      droppedKeys.add(key);
      addHandlers(deadHandlers, key, r);
      dropped.push(r);
      return false;
    });
    if (next.length !== a.routes.length) a.routes = next;
    for (const r of a.routes) {
      if (r.kind !== "api") continue;
      const key = `${a.filePath}\0${routeSymbolName(r)}`;
      survivingKeys.add(key);
      addHandlers(liveHandlers, key, r);
    }
  }
  if (droppedKeys.size === 0) return { dropped, symbolLinks: symbolLinks as SymbolLink[] };
  const gone = (file: string, symbol: string, target: string): boolean => {
    const key = `${file}\0${symbol}`;
    if (!droppedKeys.has(key)) return false;
    if (!survivingKeys.has(key)) return true;
    return (deadHandlers.get(key)?.has(target) === true) && liveHandlers.get(key)?.has(target) !== true;
  };
  return {
    dropped,
    symbolLinks: symbolLinks.filter((l) => !gone(l.sourceFile, l.sourceSymbol, l.targetSymbol) && !gone(l.targetFile, l.targetSymbol, l.sourceSymbol)),
  };
}
