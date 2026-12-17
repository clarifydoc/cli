import type { DataSourceInfo, FileAnalysis } from "../types/analysis.js";
import type { ImportIndex } from "./import-index.js";

/**
 * The file stating the client a qualified name (`ApiService.dio`, a class's member) means, seen from `file`: its own
 * when it declares the class, else the one file of its sub-project that does. A class two files of the sub-project
 * declare names no client, whichever of them states a base.
 */
export function qualifiedClientFiles(analyses: readonly FileAnalysis[]): (file: string, client: string) => string | null {
  const heads = new Set<string>();
  for (const a of analyses) {
    for (const c of [...Object.keys(a.httpClientBases ?? {}), ...(a.httpClientRegistrations ?? []).map((r) => r.client)]) {
      const dot = c.indexOf(".");
      if (dot > 0) heads.add(c.slice(0, dot));
    }
  }
  if (heads.size === 0) return () => null;
  const projectOf = new Map<string, string | undefined>();
  /** Sub-project and class → the files declaring it. */
  const files = new Map<string, Set<string>>();
  const keyOf = (project: string | undefined, cls: string) => JSON.stringify([project ?? "", cls]);
  for (const a of analyses) {
    projectOf.set(a.filePath, a.projectId);
    for (const c of a.classes) {
      if (!heads.has(c.name)) continue;
      const key = keyOf(a.projectId, c.name);
      (files.get(key) ?? files.set(key, new Set()).get(key)!).add(a.filePath);
    }
  }
  return (file, client) => {
    const dot = client.indexOf(".");
    if (dot <= 0) return null;
    const declaring = files.get(keyOf(projectOf.get(file), client.slice(0, dot)));
    if (!declaring) return null;
    if (declaring.has(file)) return file;
    return declaring.size === 1 ? [...declaring][0]! : null;
  };
}

/**
 * Prepend a client instance's base URL to the api-calls made through it.
 *
 * `apiClient.get("/users")` on `const apiClient = axios.create({ baseURL:
 * "/api" })` requests `/api/users`; the call site only spells `/users`. Left
 * as is, the route join had to GUESS a base — and once a service really
 * serving `/users` appeared, it bound the call to the wrong backend. The
 * client's base is a stated fact (`FileAnalysis.httpClientBases`, in the
 * calling file, the one `client` is imported from, or the one declaring the
 * class a qualified `ApiService.dio` names), so it is applied before the join. A target that is not app-relative (`https://…`) or already
 * carries the base is left alone.
 *
 * Mutates the aggregated api-call rows in place; returns how many changed.
 */
export function applyHttpClientBases(
  apiCalls: Array<DataSourceInfo & { filePath: string }>,
  analyses: FileAnalysis[],
  importIndex: ImportIndex,
): number {
  const bases = new Map<string, Record<string, string>>();
  for (const a of analyses) if (a.httpClientBases) bases.set(a.filePath, a.httpClientBases);
  if (bases.size === 0) return 0;

  const qualified = qualifiedClientFiles(analyses);
  const baseFor = (file: string, client: string): string | null => {
    const own = bases.get(file)?.[client];
    if (own !== undefined) return own;
    const declaring = qualified(file, client);
    if (declaring) return bases.get(declaring)?.[client] ?? null;
    const from = importIndex.localFor(file, client);
    if (!from) return null;
    const theirs = bases.get(from);
    if (!theirs) return null;
    if (theirs[client] !== undefined) return theirs[client]!;
    // Imported under another name (a default export bound as `api`): the
    // source file's one client is the one it exports.
    const only = Object.values(theirs);
    return only.length === 1 ? only[0]! : null;
  };

  const apply = (target: string, base: string): string =>
    !base || !target.startsWith("/") || target === base || target.startsWith(base + "/") ? target : base + target;

  let changed = 0;
  for (const call of apiCalls) {
    if (call.kind !== "api-call" || !call.client || !call.target) continue;
    const base = baseFor(call.filePath, call.client);
    if (base === null) continue;
    // A relative path (`session`) was relative to exactly this base: once it
    // is known, the base is no longer unknown.
    if (call.baseExpr === "") delete call.baseExpr;
    const target = apply(call.target, base);
    if (target === call.target) continue;
    call.target = target;
    if (call.targetAlternatives) call.targetAlternatives = call.targetAlternatives.map((t) => apply(t, base));
    changed++;
  }
  return changed;
}
