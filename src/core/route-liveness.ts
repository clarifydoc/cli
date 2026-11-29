import type { FileAnalysis, FunctionInfo, RouteInfo, SymbolLink } from "../types/analysis.js";
import { allPluginMetas } from "../extractors/registry.js";

/**
 * API routes declared (or mounted) inside a named function that nothing in the
 * scan calls. After symbol links: a registrar no link targets, no call names,
 * and that is not an entry, is dead — unless a plugin says another repository
 * could still call it (`keepUncalledRoutes`). Module-level and `<setup>`
 * routes stay. Decision is drop, not a dormant mark.
 *
 * Router-function compose still drops uncalled `fn:` owners where a plugin
 * opts in (`uncalledIsDead`); this pass covers mounts and registrations that
 * pass never sees. A name handed on (`CallInfo.passed`, including a module-level
 * `app.register(plugin)`) is a call of that name, so the registrar is live.
 */

const leafOf = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

function functionsOf(a: FileAnalysis): FunctionInfo[] {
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

/**
 * Drop API routes whose enclosing / mount function is a project function
 * nothing calls. Returns how many rows were removed.
 */
export function dropUncalledRegistrarRoutes(analyses: FileAnalysis[], symbolLinks: readonly SymbolLink[]): number {
  const targeted = new Set<string>();
  const targetedIn = new Set<string>();
  for (const l of symbolLinks) {
    const leaf = leafOf(l.targetSymbol);
    targeted.add(leaf);
    targetedIn.add(`${l.targetFile}#${leaf}`);
  }
  const called = new Set<string>();
  for (const a of analyses) {
    for (const f of functionsOf(a)) {
      for (const c of f.calls ?? []) called.add(leafOf(c.name));
    }
  }
  const hookOf = (language: string) => allPluginMetas().find((m) => m.language === language)?.keepUncalledRoutes;

  const live = (fn: FunctionInfo, file: FileAnalysis): boolean => {
    const leaf = leafOf(fn.name);
    if (isEntry(fn, file)) return true;
    if (targetedIn.has(`${file.filePath}#${leaf}`) || targeted.has(leaf)) return true;
    if (called.has(leaf)) return true;
    return hookOf(file.language)?.(fn, file, analyses) === true;
  };

  const resolve = (fileHint: string, name: string): Array<{ file: FileAnalysis; fn: FunctionInfo }> => {
    if (!name || name === "<setup>") return [];
    const inFile = analyses.find((a) => a.filePath === fileHint);
    if (inFile) {
      const local = functionsOf(inFile).filter((f) => matchesName(f, name));
      if (local.length > 0) return local.map((fn) => ({ file: inFile, fn }));
    }
    const all: Array<{ file: FileAnalysis; fn: FunctionInfo }> = [];
    for (const a of analyses) {
      for (const fn of functionsOf(a)) if (matchesName(fn, name)) all.push({ file: a, fn });
    }
    return all;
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

  let dropped = 0;
  for (const a of analyses) {
    if (a.routes.length === 0) continue;
    const next = a.routes.filter((r) => {
      if (r.kind !== "api" || r.consumed) return true;
      if (!r.declaredIn && (r.mountedFrom?.length ?? 0) === 0) return true;
      if (!registrarDead(r, a.filePath)) return true;
      dropped++;
      return false;
    });
    if (next.length !== a.routes.length) a.routes = next;
  }
  return dropped;
}
