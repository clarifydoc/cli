import type { DataSourceInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";
import { generatedClientName } from "../extractors/registry.js";
import { isApiContractLanguage } from "./plugin-facts.js";

type ApiCall = DataSourceInfo & { filePath: string };

/** A source file's script extension, which an import leaves out. */
const SCRIPT_EXT = /\.(?:[cm]?[jt]sx?|svelte|vue)$/;
/** The service a generated class is named for, without its role word (the plugins state the words): `PlayerService` → `player`. */
const stemOf = (name: string): string => generatedClientName(name).stem;

/**
 * Whether an import source names a folder the tree lacks: a relative path, a project path the import index already
 * read an alias into, or a project alias (`$lib/…`, `@/…`,
 * `~/…`, `#…`), that matches no analysed file and no folder holding one. A bare specifier is a package
 * (`@sdk/club`, declared or not) and never a generated folder; an alias is read from the importer's package up, by the
 * root convention (`$lib` is `src/lib`, `@` and `~` are `src`). A generator's output folder that exists but is unanalysed (git-ignored, built) is not told apart from a
 * present one: only an absent folder counts.
 */
function absentFolder(file: string, source: string, present: ReadonlySet<string>): boolean {
  if (source.startsWith("./") || source.startsWith("../")) {
    const parts = file.split("/").slice(0, -1);
    for (const seg of source.split("/")) {
      if (seg === "..") parts.pop();
      else if (seg !== "." && seg !== "") parts.push(seg);
    }
    const target = parts.join("/").replace(SCRIPT_EXT, "");
    return !present.has(target);
  }
  // An alias the import index already read: a project path (`web/src/lib/gen`), told from a package by its first folder.
  if (present.has(source.split("/")[0]!)) return !present.has(source.replace(SCRIPT_EXT, ""));
  const alias = /^(\$[A-Za-z]\w*|@|~|#[\w-]*)\/(.+)$/.exec(source);
  if (!alias) return false;
  const rest = alias[2]!.replace(/\/$/, "").replace(SCRIPT_EXT, "");
  // The alias roots a package declares: `$lib` is `src/lib`, `@` and `~` are `src` (or the package folder), by convention.
  const roots = alias[1]!.startsWith("$") ? [`src/${alias[1]!.slice(1)}`] : ["src", ""];
  const dirs = file.split("/").slice(0, -1);
  for (let n = dirs.length; n >= 0; n--) {
    const base = dirs.slice(0, n).join("/");
    for (const root of roots) {
      if (present.has([base, root, rest].filter(Boolean).join("/"))) return false;
    }
  }
  return true;
}

/**
 * The classes and modules a generator writes from the repository's own OpenAPI documents, as one file imports them.
 *
 * A generator writes one class per tag (`PlayerService`, `PlayerApi`) with one method per operation, or one
 * function per operation, usually into a git-ignored folder the analyzed tree does not hold — so an import of it
 * resolves to no file and its calls stay plain cross-file calls. What the code does state is the name, imported from
 * nowhere in the project, and the method: the spec row declares `PlayerApi#listPlayers` (its tag and operationId).
 * A name is a generated class when the file imports it from a folder the tree lacks (not a package), it ends in a
 * role word a contract plugin states, it is no class the project declares, and its stem is a spec tag's.
 */
export interface SpecClients {
  /** Whether `name`, as `file` imports it, is a generated class of one of the spec's tags. */
  isGenerated(file: string, name: string): boolean;
  /** The spec type a call of `method` on the class `name` requests, as `file` imports it: null for another tag's operation or a method no row declares. */
  contractOf(file: string, name: string, method: string): string | null;
  /** The spec type a call of the function `method` of the namespace `ns` requests (`import * as ns from '../gen'`): one operationId of one type. */
  namespaceContractOf(file: string, ns: string, method: string): string | null;
}

export function specClients(
  analyses: readonly FileAnalysis[],
  /** The project file an imported name comes from (`importIndex.localFor`). */
  localFor: (file: string, name: string) => string | null,
  /** The raw import source of an imported name (`importIndex.sourceFor`). */
  sourceFor: (file: string, name: string) => string | null,
): SpecClients | null {
  // stem → operation → the spec rows' contract types (one per tag spelling); operation → every type declaring it.
  const declared = new Map<string, Map<string, Set<string>>>();
  const byOperation = new Map<string, Set<string>>();
  for (const a of analyses) {
    if (!isApiContractLanguage(a.language)) continue;
    for (const r of a.routes) {
      if (r.kind !== "api" || !r.contract || r.contract.type.includes(".")) continue;
      const stem = stemOf(r.contract.type);
      if (!stem) continue;
      const ops = declared.get(stem) ?? declared.set(stem, new Map()).get(stem)!;
      (ops.get(r.contract.method) ?? ops.set(r.contract.method, new Set()).get(r.contract.method)!).add(r.contract.type);
      (byOperation.get(r.contract.method) ?? byOperation.set(r.contract.method, new Set()).get(r.contract.method)!).add(r.contract.type);
    }
  }
  if (declared.size === 0) return null;

  // Every analysed path without its extension, and each folder holding one.
  const present = new Set<string>();
  for (const a of analyses) {
    const segments = a.filePath.replace(/\.[^./]+$/, "").split("/");
    for (let i = 1; i <= segments.length; i++) present.add(segments.slice(0, i).join("/"));
  }
  const namespaces = new Map<string, Map<string, string>>();
  for (const a of analyses) {
    if (isApiContractLanguage(a.language)) continue;
    for (const imp of a.imports) {
      const ns = imp.isNamespace ? imp.specifiers[0] : undefined;
      if (!ns || imp.isType) continue;
      (namespaces.get(a.filePath) ?? namespaces.set(a.filePath, new Map()).get(a.filePath)!).set(ns, imp.source);
    }
  }

  const classes = new Map<string, Map<string, Set<string>> | null>();
  const opsOf = (file: string, name: string): Map<string, Set<string>> | null => {
    const key = `${file}\0${name}`;
    const known = classes.get(key);
    if (known !== undefined) return known;
    let ops: Map<string, Set<string>> | null = null;
    const source = generatedClientName(name).hasRole && !localFor(file, name) ? sourceFor(file, name) : null;
    if (source !== null && absentFolder(file, source, present)) ops = declared.get(stemOf(name)) ?? null;
    classes.set(key, ops);
    return ops;
  };
  const one = (types: Set<string> | undefined): string | null => (types?.size === 1 ? [...types][0]! : null);
  return {
    isGenerated: (file, name) => opsOf(file, name) !== null,
    contractOf: (file, name, method) => one(opsOf(file, name)?.get(method)),
    namespaceContractOf: (file, ns, method) => {
      const source = namespaces.get(file)?.get(ns);
      return source !== undefined && absentFolder(file, source, present) ? one(byOperation.get(method)) : null;
    },
  };
}

/**
 * Static calls on a generated service class (`PlayerService.listPlayers(…)`), and calls of a generated module's
 * functions through a namespace import (`import * as sdk from '../gen'`, `sdk.listPlayers(…)`), as requests to the
 * operations of the repository's own spec (`specClients`). Another tag's class carrying a namesake operation, a
 * class the project declares, a receiver that is not an import, and an operationId two tags declare join nothing.
 * Calls on an instance of a generated class are `clientProxyCalls`' (typed receivers).
 *
 * The row is the contract call a client proxy makes (`contract: { type, method }`); the route linker
 * joins it to the spec row, and on to the code route implementing it.
 */
export function specClientCalls(analyses: readonly FileAnalysis[], clients: SpecClients | null): ApiCall[] {
  if (!clients) return [];
  const out: ApiCall[] = [];
  for (const a of analyses) {
    if (isApiContractLanguage(a.language)) continue;
    const emit = (fn: FunctionInfo): void => {
      for (const call of fn.calls) {
        const dot = call.name.indexOf(".");
        if (dot <= 0) continue;
        const method = call.name.slice(dot + 1);
        if (!/^[A-Za-z_$][\w$]*$/.test(method)) continue;
        const head = call.name.slice(0, dot);
        const type = clients.contractOf(a.filePath, head, method) ?? clients.namespaceContractOf(a.filePath, head, method);
        if (!type) continue;
        out.push({
          kind: "api-call",
          name: `${type}.${method}`,
          target: null,
          line: call.line,
          ...(call.column !== undefined ? { column: call.column } : {}),
          calls: [],
          filePath: a.filePath,
          contract: { type, method },
        });
      }
    };
    for (const fn of a.functions) emit(fn);
    for (const cls of a.classes) for (const m of cls.methods) emit(m);
  }
  return out;
}
