import type { DataSourceInfo, FileAnalysis } from "../types/analysis.js";
import type { ImportIndex } from "./import-index.js";
import { isTestFile } from "./test-file-detector.js";
import { ownValue } from "../extractors/shared/own-value.js";

/** The class of a class-qualified client (`ApiService` of `ApiService.dio`), or null for a plain variable's. */
const ownerOf = (client: string): string | null => (client.indexOf(".") > 0 ? client.slice(0, client.indexOf(".")) : null);

/** The clients a file states a base for. */
const statedClients = (a: FileAnalysis): string[] => [
  ...Object.keys(a.httpClientBases ?? {}),
  ...(a.httpClientRegistrations ?? []).map((r) => r.client),
];

/**
 * Whether the base `file` states for `client` is replaced by another file of its sub-project
 * (`FileAnalysis.httpClientRebases`; a test's own base says nothing about the program's). A class's clients go
 * together: a getter hands on the field that states the base, and the write names only one of the two. A class that no
 * file of the writing sub-project states a client of is one of another sub-project.
 */
export function rebasedClients(analyses: readonly FileAnalysis[]): (file: string, client: string) => boolean {
  /** What is written → the sub-projects writing it. */
  const writes = new Map<string, Set<string | undefined>>();
  for (const a of analyses) {
    if (!a.httpClientRebases?.length || isTestFile(a.filePath, a.language)) continue;
    for (const w of a.httpClientRebases) (writes.get(w) ?? writes.set(w, new Set()).get(w)!).add(a.projectId);
  }
  if (writes.size === 0) return () => false;
  const stating = new Map<string, Set<string | undefined>>();
  for (const a of analyses) {
    for (const c of statedClients(a)) {
      const owner = ownerOf(c);
      if (owner) (stating.get(owner) ?? stating.set(owner, new Set()).get(owner)!).add(a.projectId);
    }
  }
  /** File → its classes and variables whose base is replaced. */
  const replaced = new Map<string, Set<string>>();
  for (const a of analyses) {
    const hit = new Set<string>();
    for (const c of statedClients(a)) {
      const owner = ownerOf(c);
      const member = `.${c.slice(c.indexOf(".") + 1)}`;
      const named = [...(writes.get(c) ?? [])].some((p) => p === a.projectId || (owner !== null && !stating.get(owner)!.has(p)));
      if (named || (owner !== null && writes.get(member)?.has(a.projectId))) hit.add(owner ?? c);
    }
    if (hit.size > 0) replaced.set(a.filePath, hit);
  }
  return (file, client) => replaced.get(file)?.has(ownerOf(client) ?? client) ?? false;
}

/**
 * The file stating the client a qualified name (`ApiService.dio`, a class's member) means, seen from `file`: its own
 * when it declares the class, else the one file of its sub-project and language that does; a class a test declares
 * (a fake) counts only for tests, or where nothing else declares it. A class two files declare names no client,
 * whichever of them states a base.
 */
export function qualifiedClientFiles(analyses: readonly FileAnalysis[]): (file: string, client: string) => string | null {
  const owners = new Set<string>();
  for (const a of analyses) for (const c of statedClients(a)) {
    const owner = ownerOf(c);
    if (owner) owners.add(owner);
  }
  if (owners.size === 0) return () => null;
  const byFile = new Map<string, FileAnalysis>();
  /** Sub-project, language and class → the files declaring it, each with whether it is a test. */
  const files = new Map<string, Map<string, boolean>>();
  const keyOf = (a: FileAnalysis, cls: string) => JSON.stringify([a.projectId ?? "", a.language, cls]);
  for (const a of analyses) {
    byFile.set(a.filePath, a);
    for (const c of a.classes) {
      if (!owners.has(c.name)) continue;
      const key = keyOf(a, c.name);
      (files.get(key) ?? files.set(key, new Map()).get(key)!).set(a.filePath, isTestFile(a.filePath, a.language));
    }
  }
  return (file, client) => {
    const from = byFile.get(file);
    const owner = ownerOf(client);
    const declaring = from && owner ? files.get(keyOf(from, owner)) : undefined;
    if (!declaring) return null;
    if (declaring.has(file)) return file;
    const all = [...declaring];
    const program = isTestFile(file, from!.language) ? all : all.filter(([, test]) => !test);
    const pool = program.length > 0 ? program : all;
    return pool.length === 1 ? pool[0]![0] : null;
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
 * class a qualified `ApiService.dio` names), so it is applied before the join —
 * unless another file replaces it. A target that is not app-relative
 * (`https://…`) or already carries the base is left alone.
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
  const rebased = rebasedClients(analyses);
  const baseFor = (file: string, client: string): string | null => {
    const own = ownValue(bases.get(file), client);
    if (own !== undefined) return rebased(file, client) ? null : own;
    const declaring = qualified(file, client);
    if (declaring) return rebased(declaring, client) ? null : ownValue(bases.get(declaring), client) ?? null;
    const from = importIndex.localFor(file, client);
    if (!from) return null;
    const theirs = bases.get(from);
    if (!theirs) return null;
    const same = ownValue(theirs, client);
    if (same !== undefined) return same;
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
