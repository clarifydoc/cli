import type { FileAnalysis, LinkInfo, LinkProximity, Confidence } from "../../types/analysis.js";
import type { LanguagePluginManifest } from "../../types/language-plugin.js";
import { posix } from "path";
import { pickByPathAffinity, extensionFamily, isFragmentExtension, relativeModulePath } from "../plugins/shared/path-utils.js";
import { bestConfidence } from "./confidence.js";
// Registry-aggregated data, PUSHED here by the registry (same pattern as
// call-patterns/parser-manager registration): this module is imported by
// plugin code, and plugin metas are imported by the registry, so importing
// the registry from here would close an ESM cycle and TDZ the plugin classes.
// Deliberately null until registered — resolving with partial data would
// silently mis-link, so consumers throw with an actionable message instead.
let externalModulePrefixes: readonly string[] | null = null;
let stripSourceExtensionReSlot: RegExp | null = null;
/** Language → its partials' prefix (`_` for Sass) — see `LanguagePluginManifest.partialPrefix`. */
let partialPrefixByLanguage: ReadonlyMap<string, string> = new Map();
/** Language → its platform infixes (`.ios`, `.android`) — see `LanguagePluginManifest.platformSuffixes`. */
let platformSuffixesByLanguage: ReadonlyMap<string, readonly string[]> = new Map();

/** The importing file's language says the import names its standard library (`LanguagePluginManifest.standardImport`). */
let standardImportRule: (importingFile: string, source: string, hasFile: (path: string) => boolean) => boolean = () => false;

/** Languages whose imports name the package a file declares (`LanguagePluginManifest.importsDeclaredPackages`). */
let declaredPackageLanguages: ReadonlySet<string> = new Set();

/** The extensions, in lower case, of the languages that resolve their own imports (`LanguagePluginManifest.resolveImport`). */
let ownImportRuleExtensions: ReadonlySet<string> = new Set();

/**
 * The importing file's language, by the file's extension, resolves its own imports: a dotted import is the
 * module at the path it spells, never a file named like its last segment.
 */
const ownModuleRules = (importingFile: string): boolean => ownImportRuleExtensions.has(importingFile.slice(importingFile.lastIndexOf(".")).toLowerCase());

type ChildModules = NonNullable<LanguagePluginManifest["childModules"]>;
/** Language → the modules a file declares below itself, with their files (`LanguagePluginManifest.childModules`). */
let childModulesByLanguage: ReadonlyMap<string, ChildModules> = new Map();

/** Called once by the registry after aggregating every plugin's data. */
export function registerLinkScoringData(
  prefixes: readonly string[],
  stripRe: RegExp,
  partialPrefixes: ReadonlyMap<string, string> = new Map(),
  platformSuffixes: ReadonlyMap<string, readonly string[]> = new Map(),
  standardImport?: (importingFile: string, source: string, hasFile: (path: string) => boolean) => boolean,
  declaredPackages: ReadonlySet<string> = new Set(),
  ownImportRules: ReadonlySet<string> = new Set(),
  childModules: ReadonlyMap<string, ChildModules> = new Map(),
): void {
  childModulesByLanguage = childModules;
  declaredPackageLanguages = declaredPackages;
  ownImportRuleExtensions = ownImportRules;
  if (standardImport) standardImportRule = standardImport;
  externalModulePrefixes = prefixes;
  stripSourceExtensionReSlot = stripRe;
  partialPrefixByLanguage = partialPrefixes;
  platformSuffixesByLanguage = platformSuffixes;
}

function requireRegistered<T>(value: T | null): T {
  if (value === null) {
    throw new Error(
      "link-scoring: plugin-aggregated data not registered — import the plugin " +
        'registry ("extractors/registry.js") before building link/path maps',
    );
  }
  return value;
}

/** Lifecycle hooks — calls here run on mount/create → tight (1) */
const LIFECYCLE_HOOKS = new Set([
  // React
  "useEffect", "useLayoutEffect",
  // Vue
  "onMounted", "onBeforeMount", "onServerPrefetch",
  "onActivated",
]);

/** Lifecycle class methods → tight (1) */
const LIFECYCLE_METHODS = new Set([
  "constructor", "componentDidMount", "connectedCallback",
  "ngOnInit", "ngAfterViewInit",
  "mounted", "created", // Vue Options API
]);

/** Watcher/computed/memo hooks — calls here run on state change → medium (2) */
const WATCHER_HOOKS = new Set([
  // React
  "useMemo", "useCallback", "useSelector",
  // Vue
  "watch", "watchEffect", "watchPostEffect", "watchSyncEffect",
  "computed",
]);

/** Update lifecycle class methods → medium (2) */
const UPDATE_METHODS = new Set([
  "componentDidUpdate", "shouldComponentUpdate", "componentWillUpdate",
  "ngOnChanges", "ngDoCheck",
  "updated", // Vue Options API
]);

/**
 * Build a weighted link graph from all file analyses.
 * Each link has a proximity score: 1 (tight: lifecycle hooks, immediate imports — `useEffect`, `onMounted`),
 * 2 (medium: watchers, computed, store use — `watch`, `useSelector`), 3 (loose: event handlers — `onClick`).
 */
export function buildLinkGraph(analyses: FileAnalysis[]): LinkInfo[] {
  const filePathMap = buildFilePathMap(analyses);
  const linkMap = new Map<string, {
    proximity: LinkProximity;
    reasons: Set<string>;
    calls: Set<string>;
    confidence?: Confidence;
  }>();

  function addLink(
    sourceFile: string,
    target: string,
    callName: string,
    proximity: LinkProximity,
    reason: string,
    confidence: Confidence,
  ) {
    const targetFile = resolveTarget(target, sourceFile, filePathMap);
    if (!targetFile || targetFile === sourceFile) return;

    const key = `${sourceFile}\u2192${targetFile}`;
    const existing = linkMap.get(key);
    if (existing) {
      if (proximity < existing.proximity) existing.proximity = proximity;
      existing.reasons.add(reason);
      existing.calls.add(callName);
      existing.confidence = bestConfidence(existing.confidence, confidence);
    } else {
      linkMap.set(key, {
        proximity,
        reasons: new Set([reason]),
        calls: new Set([callName]),
        confidence,
      });
    }
  }

  for (const a of analyses) {
    // 1. ALL imports create links — explicit in source.
    for (const imp of a.imports) {
      if (imp.isType) continue;
      // An include's header stem is the name its link row states.
      const names = imp.includeStem ? [...imp.specifiers, imp.includeStem] : imp.specifiers;
      const proximity = getImportProximity(names, a);
      for (const spec of names) {
        addLink(a.filePath, imp.source, spec, proximity, `imports ${spec}`, "EXTRACTED");
      }
    }

    // 2. Cross-file calls inside functions (may refine proximity)
    for (const fn of a.functions) {
      for (const call of fn.calls) {
        if (call.kind === "cross-file" && call.target) {
          const prox = getFunctionProximity(fn.name, a);
          addLink(a.filePath, call.target, call.name, prox, `function ${fn.name}`,
            call.confidence ?? "INFERRED");
        }
      }
    }

    // 3. Cross-file calls inside class methods
    for (const cls of a.classes) {
      for (const method of cls.methods) {
        for (const call of method.calls) {
          if (call.kind === "cross-file" && call.target) {
            const prox = getMethodProximity(method.name);
            addLink(a.filePath, call.target, call.name, prox, `${cls.name}.${method.name}`,
              call.confidence ?? "INFERRED");
          }
        }
      }
    }

    // 4. Cross-file calls inside dataSources (lifecycle hooks, watchers)
    for (const ds of a.dataSources) {
      for (const call of ds.calls) {
        if (call.kind === "cross-file" && call.target) {
          const prox = getHookProximity(ds.name);
          addLink(a.filePath, call.target, call.name, prox, `${ds.name} callback`,
            call.confidence ?? "INFERRED");
        }
      }
    }

    // 5. Route handler calls
    for (const route of a.routes) {
      for (const call of route.calls) {
        if (call.kind === "cross-file" && call.target) {
          addLink(a.filePath, call.target, call.name, 3, `route ${route.httpMethod ?? "USE"} ${route.path}`,
            call.confidence ?? "INFERRED");
        }
      }
    }

    // 6. Sub-components (rendered on mount → tight)
    for (const comp of a.subComponents) {
      if (comp.importSource) {
        addLink(a.filePath, comp.importSource, comp.name, 1, `renders <${comp.name}>`, "EXTRACTED");
      }
    }
  }

  // Convert to LinkInfo[]
  const links: LinkInfo[] = [];
  for (const [key, data] of linkMap) {
    const [source, target] = key.split("\u2192");
    const link: LinkInfo = {
      source: source!,
      target: target!,
      proximity: data.proximity,
      reason: [...data.reasons].join("; "),
      calls: [...data.calls],
    };
    if (data.confidence) link.confidence = data.confidence;
    links.push(link);
  }

  return links;
}

/** Determine proximity based on the lifecycle hook name */
function getHookProximity(hookName: string): LinkProximity {
  if (LIFECYCLE_HOOKS.has(hookName)) return 1;
  if (WATCHER_HOOKS.has(hookName)) return 2;
  return 3;
}

/** Determine proximity based on function name and whether it's an event handler */
function getFunctionProximity(fnName: string, analysis: FileAnalysis): LinkProximity {
  const isEventHandler = analysis.interactiveElements.some(el => el.handler === fnName);
  if (isEventHandler) return 3;
  if (LIFECYCLE_METHODS.has(fnName)) return 1;
  if (UPDATE_METHODS.has(fnName)) return 2;
  if (/^handle[A-Z]/.test(fnName) || /^on[A-Z]/.test(fnName)) return 3;
  return 3;
}

/** Determine proximity based on class method name */
function getMethodProximity(methodName: string): LinkProximity {
  if (LIFECYCLE_METHODS.has(methodName)) return 1;
  if (UPDATE_METHODS.has(methodName)) return 2;
  if (/^handle[A-Z]/.test(methodName) || /^on[A-Z]/.test(methodName)) return 3;
  return 3;
}

/**
 * Determine import proximity based on how the imported symbols are used.
 */
function getImportProximity(specifiers: string[], analysis: FileAnalysis): LinkProximity {
  let best: LinkProximity = 3;

  // Sub-component rendered on mount = tight
  for (const spec of specifiers) {
    if (analysis.subComponents.some(c => c.name === spec)) return 1;
  }

  // Check if specifier is called inside a lifecycle hook
  for (const ds of analysis.dataSources) {
    const hookProx = getHookProximity(ds.name);
    for (const call of ds.calls) {
      if (specifiers.includes(call.name) && hookProx < best) {
        best = hookProx;
      }
    }
  }

  return best;
}

/**
 * Priority of a file for extensionless-key collisions: lower = preferred.
 * Follows MATCH_EXTENSIONS order, which mirrors module-resolution conventions —
 * when `UserForm.tsx` and `UserForm.vue` both exist, an extensionless import
 * `../components/UserForm` means the .tsx (the .vue is imported with its
 * extension spelled out). Unknown extensions sort last.
 */
function extPriority(filePath: string): number {
  const dot = filePath.lastIndexOf(".");
  const ext = dot >= 0 ? filePath.slice(dot) : "";
  const idx = MATCH_EXTENSIONS.indexOf(ext);
  return idx === -1 ? MATCH_EXTENSIONS.length : idx;
}

/** Set key → filePath, resolving collisions by extension priority (ties keep the first). */
function setPreferring(map: Map<string, string>, key: string, filePath: string): void {
  const existing = map.get(key);
  if (existing === undefined || extPriority(filePath) < extPriority(existing)) {
    map.set(key, filePath);
  }
}

/** filePath → sub-project id per filePathMap — same-project candidates win
 *  bare-name resolution in a multi-project solution. */
const projectOfCache = new WeakMap<Map<string, string>, Map<string, string>>();

/**
 * Per filePathMap, `${family}\0${package}\0${name}` → the files declaring that package and a type or top-level
 * function of that name (`importsDeclaredPackages`: Java, Kotlin) — what an import resolves to whatever
 * directory holds the file.
 */
const declaredMembersCache = new WeakMap<Map<string, string>, Map<string, string[]>>();

/** Per filePathMap: file → the modules it declares below itself, name → file (`childModules`). */
const childModulesCache = new WeakMap<Map<string, string>, Map<string, ReadonlyMap<string, string>>>();

/** The one file that declares the package and the member `source` names; undefined when none or several do. */
function declaredPackageTarget(source: string, sourceFile: string, filePathMap: Map<string, string>): string | undefined {
  const index = declaredMembersCache.get(filePathMap);
  if (!index || index.size === 0 || source.includes("*")) return undefined;
  const family = extensionFamily(sourceFile) ?? "";
  const segments = source.split(".");
  // The longest package that has a declaring file: `com.x.Club.Builder` names `Club` in `com.x`.
  for (let i = segments.length - 1; i > 0; i--) {
    const files = index.get(`${family}\0${segments.slice(0, i).join(".")}\0${segments[i]}`);
    if (files) return files.length === 1 ? files[0] : undefined;
  }
  return undefined;
}

/** Build a map for resolving import sources to file paths */
export function buildFilePathMap(analyses: FileAnalysis[]): Map<string, string> {
  const map = new Map<string, string>();
  const projectOf = new Map<string, string>();
  const declared = new Map<string, string[]>();
  declaredMembersCache.set(map, declared);
  const children = new Map<string, ReadonlyMap<string, string>>();
  childModulesCache.set(map, children);
  let paths: Set<string> | undefined;
  for (const a of analyses) {
    if (a.packageName && declaredPackageLanguages.has(a.language)) {
      const family = extensionFamily(a.filePath) ?? "";
      const names = new Set<string>();
      for (const c of a.classes) names.add(c.name.split(".")[0]!);
      for (const f of a.functions) if (!f.name.includes(".") && !f.name.startsWith("<")) names.add(f.name);
      for (const name of names) {
        const key = `${family}\0${a.packageName}\0${name}`;
        const list = declared.get(key);
        if (list) list.push(a.filePath);
        else declared.set(key, [a.filePath]);
      }
    }
    const childModules = childModulesByLanguage.get(a.language)?.(a.filePath, a.imports ?? [], (paths ??= new Set(analyses.map((x) => x.filePath))));
    if (childModules?.size) children.set(a.filePath, childModules);
    if (a.projectId) projectOf.set(a.filePath, a.projectId);
    map.set(a.filePath, a.filePath);
    const base = a.filePath.replace(requireRegistered(stripSourceExtensionReSlot), "");
    setPreferring(map, base, a.filePath);
    const noIndex = base.replace(/\/index$/, "");
    if (noIndex !== base) setPreferring(map, noIndex, a.filePath);
    // A partial answers to its name without the prefix: `_buttons.scss` is
    // what `@use "buttons"` loads, `theme/_index.scss` what `@use "theme"` does.
    const partial = partialPrefixByLanguage.get(a.language);
    if (partial) {
      const slash = base.lastIndexOf("/");
      const name = base.slice(slash + 1);
      if (name.startsWith(partial)) {
        const plain = base.slice(0, slash + 1) + name.slice(partial.length);
        setPreferring(map, plain, a.filePath);
        if (name === `${partial}index`) setPreferring(map, base.slice(0, Math.max(0, slash)), a.filePath);
      }
    }
    // Bare-name (basename) resolution is handled by the per-map candidates
    // index in tryMatch — a single basename key here would pick an arbitrary
    // winner when several projects in one repo share a unit/module name.
  }
  // `Button.ios.tsx` answers to `Button` once every plain file is in: a plain
  // `Button.tsx` keeps the name, else the first suffix the manifest lists.
  const platformKeys = new Map<string, { rank: number; file: string }>();
  for (const a of analyses) {
    const suffixes = platformSuffixesByLanguage.get(a.language);
    if (!suffixes) continue;
    const base = a.filePath.replace(requireRegistered(stripSourceExtensionReSlot), "");
    const rank = suffixes.findIndex((s) => base.endsWith(s));
    if (rank < 0) continue;
    const plain = base.slice(0, -suffixes[rank]!.length);
    if (map.has(plain)) continue;
    const prev = platformKeys.get(plain);
    if (!prev || rank < prev.rank) platformKeys.set(plain, { rank, file: a.filePath });
  }
  for (const [plain, { file }] of platformKeys) map.set(plain, file);
  projectOfCache.set(map, projectOf);
  return map;
}

/** The importing file of one resolution, and what `nearestCandidate` reads and reports. */
interface Importer {
  file: string;
  /** The segments of a dotted import (`folderKey`): the folders it spells. Absent for an import of one name. */
  spelled?: ReadonlySet<string>;
  /** The import ends with the file's own name: the file may be a candidate for its own import. */
  mayNameItself: boolean;
  /** Set when the file's own name, not only its directory, had a say in the answer. */
  nameDecided: boolean;
}

/** In `resolveCache` under a directory's key: the answer differs between that directory's files, look under the file. */
const PER_FILE = Symbol("per file");

/**
 * Memoized resolutions per filePathMap. Resolution is a pure function of
 * (importSource, importer's directory, extension and sub-project, map contents) — and of
 * the importer's name where `nearestCandidate` had to ask for it — and the map is never
 * mutated after buildFilePathMap, so results can be cached for the map's
 * lifetime. The same import string ("react", "./utils") recurs across many
 * files and call sites — caching avoids re-running the fallback chain.
 */
const resolveCache = new WeakMap<Map<string, string>, ResolveCache>();

interface ResolveCache {
  resolved: Map<string, string | null | typeof PER_FILE>;
  /** Per importing file, its part of the keys. */
  importers: Map<string, { stem: string; scope: string; directory: string }>;
  /** `folderKey` per import source. */
  spelled: Map<string, string>;
}

/**
 * Resolve an import source to an actual file path.
 * Handles:
 *  - Relative: "../hooks/useUsers" → resolved against importer's dir
 *  - Bare unit: "UserModel" → matched against file basenames (Delphi, Pascal)
 *  - Dotted module: "models.user", "services.user_service" → converted to path (Python)
 *  - Package: "com.example.api.service.UserService" → last segment matched (Java/Kotlin)
 *  - A path written with its extension (C `#include "league/club.h"`, PHP `include 'inc/header.php'`) from no
 *    directory the importer or the root spells: the one file whose path ENDS with it, extension included
 *    (`uniquePathEnding`) — never the `club.c` sharing the header's stem; two files spelling it alike stay unresolved
 * External packages (prefixes contributed by plugin metas through the registry) resolve to null.
 */
export function resolveTarget(importSource: string, sourceFile: string, filePathMap: Map<string, string>): string | null {
  // A module the file declares below itself is a fact of that file alone, whatever else bears the name.
  const child = childModulesCache.get(filePathMap)?.get(sourceFile)?.get(importSource);
  if (child !== undefined && !isExternalPackage(importSource)) return child;
  let cache = resolveCache.get(filePathMap);
  if (!cache) resolveCache.set(filePathMap, (cache = { resolved: new Map(), importers: new Map(), spelled: new Map() }));
  const { resolved, importers, spelled } = cache;
  // Relative imports resolve against the importer's directory, and bare-name
  // (basename) matches pick by path affinity to the importer and keep to its
  // language family — the key always carries the directory, the extension (which names the family) and
  // the sub-project (two can share a directory, and each file reads its own first).
  let own = importers.get(sourceFile);
  if (!own) {
    importers.set(sourceFile, (own = {
      stem: folderKey(stemOf(sourceFile)),
      scope: `\u0000${projectOfCache.get(filePathMap)?.get(sourceFile) ?? ""}\u0000${ownModuleRules(sourceFile) ? "own" : ""}\u0000`,
      directory: `${posix.dirname(sourceFile)}\u0000${posix.extname(sourceFile)}`,
    }));
  }
  let spelling = spelled.get(importSource);
  if (spelling === undefined) spelled.set(importSource, (spelling = folderKey(importSource)));
  const { stem, scope, directory } = own;
  // No directory key equals this one: a leading NUL is no path.
  const fileKey = (): string => `\u0000${sourceFile}${scope}${importSource}`;
  const mayNameItself = spelling.endsWith(stem);
  const sharedKey = mayNameItself ? fileKey() : `${directory}${scope}${importSource}`;
  let cached = resolved.get(sharedKey);
  if (cached === PER_FILE) cached = resolved.get(fileKey());
  if (cached !== undefined && cached !== PER_FILE) return cached;

  const importer: Importer = { file: sourceFile, mayNameItself, nameDecided: false };
  const result = resolveTargetUncached(importSource, importer, filePathMap);
  if (importer.nameDecided) {
    resolved.set(sharedKey, PER_FILE);
    resolved.set(fileKey(), result);
  } else resolved.set(sharedKey, result);
  return result;
}

function resolveTargetUncached(importSource: string, importer: Importer, filePathMap: Map<string, string>): string | null {
  const sourceFile = importer.file;
  // 1. Relative imports (JS/TS/Python relative)
  if (importSource.startsWith(".")) {
    // A discovered file whose basename starts with `.` (`.bashrc`): match as written
    // before `relativeModulePath` rewrites a leading-dot name as a relative module
    // (`.graph` → `./graph`). Only a path-scoped named-file claim puts these in the
    // map; a decoy hidden file is never admitted and stays unresolved.
    if (!importSource.startsWith("./") && !importSource.startsWith("..")) {
      const named = filePathMap.get(importSource);
      if (named) return named;
    }
    const sourceDir = posix.dirname(sourceFile);
    const resolved = posix.normalize(posix.join(sourceDir, relativeModulePath(importSource)));
    const match = tryMatch(resolved, filePathMap, importer);
    if (match) return match;
    return null;
  }

  // 1b. An alias with no name of its own (`@/lib/helper`, `~/lib/helper`) is no package — `@` and `~` stand
  // for a source root no config here maps: the one file whose path ends so is the module.
  const bare = /^[@~]\/(.+)$/.exec(importSource);
  if (bare) {
    const hit = uniqueSuffixMatch(bare[1]!.replace(ALIASED_EXTENSION, ""), filePathMap);
    return hit ?? null;
  }

  // 2. Skip well-known external packages/standard libraries
  if (isExternalPackage(importSource)) return null;
  // ...and the importing language's own standard library, unless a project module shadows it.
  if (standardImportRule(sourceFile, importSource, (p) => filePathMap.get(p) === p)) return null;

  // 2b. A file path with an extension of the importer's own family, written without `./`
  // (`include 'inc/header.php'`, `include 'lib/db.inc'`, `source lib/x.sh`): the language
  // looks it up from where the program runs, then (PHP) beside the importer. The project
  // root stands in for the working directory, then beside the importer, then
  // wherever exactly one file's path ends so — a site rarely runs from the
  // repository root.
  const ownExt = posix.extname(sourceFile);
  const importExt = posix.extname(importSource);
  const family = extensionFamily(sourceFile);
  const ext = ownExt && (importSource.endsWith(ownExt) || (importExt && family !== null && (extensionFamily(importSource) === family || isFragmentExtension(family, importExt)))) ? importExt : "";
  // A bare file name (`#include "helpers.h"`) is looked up the same way, before any file of that name elsewhere.
  if (ext) {
    const fromRoot = filePathMap.get(posix.normalize(importSource));
    if (fromRoot) return fromRoot;
    const beside = filePathMap.get(posix.normalize(posix.join(posix.dirname(sourceFile), importSource)));
    if (beside) return beside;
    if (importSource.includes("/") && !importSource.startsWith("../")) {
      // The extension is part of the name: `league/club.h` is the header, not the `club.c` that shares its stem.
      const written = uniquePathEnding(posix.normalize(importSource), filePathMap);
      if (written) return written;
      const hit = uniqueSuffixMatch(posix.normalize(importSource).slice(0, -ext.length), filePathMap);
      if (hit) return hit;
    }
  }

  // 3. Bare unit name: "UserModel" → try matching against file basenames
  const bareMatch = tryMatch(importSource, filePathMap, importer);
  if (bareMatch) return bareMatch;

  // 4. Dotted module path: "models.user" → "models/user", "services.user_service" → "services/user_service"
  if (importSource.includes(".")) {
    // A type of a declared package is in the file that declares it, whichever directory holds it.
    const declared = declaredPackageTarget(importSource, sourceFile, filePathMap);
    if (declared) return declared;
    importer.spelled = new Set(importSource.split(".").map(folderKey));
    const asPath = importSource.replace(/\./g, "/");
    const dotMatch = tryMatch(asPath, filePathMap, importer);
    if (dotMatch) return dotMatch;

    // The last segment: "com.example.api.service.UserService" → "UserService" — among the
    // files of that name, the ones whose path spells most of the package. One in no directory
    // named like its package while such a directory exists is another package's namesake
    // (`…/persistent/tables/Kit.java` for `com.example.league.model.Kit`): the type lives in
    // a file of its own package not named after it.
    const segs = importSource.split(".");
    const lastSegment = segs.pop()!;
    // A language with module rules of its own (`from cloudvendor.docs.models import Report`):
    // only a file whose directories spell the whole package is that module — a `league/models.py`
    // is a namesake, the import a package's.
    if (ownModuleRules(sourceFile)) return packagedCandidate(segs, lastSegment, filePathMap, importer, true) ?? null;
    const packaged = packagedCandidate(segs, lastSegment, filePathMap, importer);
    if (packaged !== undefined) {
      if (packaged) return packaged;
    } else {
      const segMatch = tryMatch(lastSegment, filePathMap, importer);
      if (segMatch) return segMatch;
    }

    // A module named in CamelCase lives in a snake_case file (Elixir, Ruby):
    // `League.Stats.QueryRunner` → `…/league/stats/query_runner.ex`.
    if (/[a-z][A-Z]/.test(importSource)) {
      const snake = importSource.split(".").map(snakeCase);
      for (let k = snake.length; k >= 2; k--) {
        const hit = uniqueSuffixMatch(snake.slice(snake.length - k).join("/"), filePathMap);
        if (hit !== undefined) return hit;
      }
      const snakeLast = tryMatch(snake[snake.length - 1]!, filePathMap, importer);
      if (snakeLast) return snakeLast;
    }
  }

  // 4b. A PHP namespace (`App\\Services\\Auth\\AuthenticationService`): PSR-4 puts the
  // class at the path its segments spell under some root (`app/Services/Auth/…`),
  // so the longest unique path suffix; two same-named classes in other namespaces
  // never collide this way.
  if (importSource.includes("\\")) {
    const segs = importSource.replace(/^\\+/, "").split("\\").filter(Boolean);
    for (let k = segs.length; k >= 2; k--) {
      const hit = uniqueSuffixMatch(segs.slice(segs.length - k).join("/"), filePathMap);
      if (hit !== undefined) return hit;
    }
  }

  // 5. `::` namespace: "Shop::Orders" → "Shop/Orders"; else the longest unique
  // path suffix (`league_api_crud::site::read` → `…/site/read.rs`, the crate name
  // being a directory the path does not spell); the last segment alone only
  // when one file in the project bears it — `read` names a dozen.
  if (importSource.includes("::")) {
    const asPath = importSource.replace(/::/g, "/");
    const direct = tryMatch(asPath, filePathMap, importer);
    if (direct) return direct;
    const segs = importSource.split("::").filter((x) => x && x !== "crate" && x !== "self" && x !== "super");
    for (let k = segs.length; k >= 2; k--) {
      const hit = uniqueSuffixMatch(segs.slice(segs.length - k).join("/"), filePathMap);
      if (hit !== undefined) return hit;
    }
    const last = segs[segs.length - 1];
    if (last) {
      const candidates = getBasenameCandidates(filePathMap).get(last.toLowerCase()) ?? [];
      if (candidates.length === 1) return candidates[0]!;
      if (candidates.length === 0) return tryMatch(last, filePathMap, importer);
    }
  }

  return null;
}

/**
 * The file a dotted name's last segment names, judged by its package
 * (`pkg`, the segments before it): among the same-family files of that
 * basename and the entry files of directories of that name, those whose directories end with the longest run of the package's
 * segments, the importer's nearest on a tie; the one file that bears it.
 * `null` when several do, every one outside a directory named like the
 * package's last segment, and such a directory exists — namesakes of other
 * packages; `undefined` when no file bears the name, or nothing says
 * (decide by the name alone).
 */
function packagedCandidate(pkg: string[], name: string, filePathMap: Map<string, string>, importer: Importer, wholePackage = false): string | null | undefined {
  if (pkg.length === 0) return undefined;
  const family = extensionFamily(importer.file);
  const lower = name.toLowerCase();
  const index = getBasenameCandidates(filePathMap);
  // A file of that name, or a directory's entry file (`generation/__init__.py`).
  const entries = [...(index.get("__init__") ?? []), ...(index.get("index") ?? [])]
    .filter((f) => f.split("/").at(-2)?.toLowerCase() === lower);
  const kin = [...(index.get(lower) ?? []), ...entries]
    .filter((c) => !family || extensionFamily(c) === null || extensionFamily(c) === family);
  // The name as written first: a generated `Leagueclubs.java` is no `LeagueClubs`.
  const exact = kin.filter((c) => entries.includes(c) || stemOf(c) === name);
  const candidates = exact.length > 0 ? exact : kin;
  if (candidates.length === 0) return undefined;
  const scored = candidates.map((file) => {
    const dirs = file.split("/").slice(0, entries.includes(file) ? -2 : -1);
    // A directory may spell several segments (`League.Services/` for `….Services`).
    let k = 0;
    for (let d = dirs.length - 1; d >= 0 && k < pkg.length; d--) {
      const parts = dirs[d]!.split(".");
      if (parts.length > pkg.length - k || !parts.every((x, j) => x === pkg[pkg.length - k - parts.length + j])) break;
      k += parts.length;
    }
    return { file, k };
  });
  const best = Math.max(...scored.map((c) => c.k));
  if (wholePackage && best < pkg.length) return null;
  if (best === 0) {
    if (candidates.length === 1) return candidates[0]!;
    return directoryNames(filePathMap).has(pkg[pkg.length - 1]!) ? null : undefined;
  }
  const top = scored.filter((c) => c.k === best).map((c) => c.file);
  return top.length === 1 ? top[0]! : nearestCandidate(top, importer, filePathMap);
}

/**
 * The candidate nearest to the importer. Of several under the importer's own directory: for a dotted import the one
 * with the most folders the import spells (`League.Cup.Rules` in `league/match.ex` is `league/domain/cup/rules.ex`,
 * not `league/rules.ex`); then the importer itself, whose name the import is (`#include <barrier>` in `barrier.h` is
 * a library's header, no link to `barrier.cc`); then the one the fewest folders down, so the file beside the importer
 * before any in a folder. For an import of one name, a tie between folders goes to the folder named after the
 * importer. Every other choice is the longest common path, which the directory alone decides.
 */
function nearestCandidate(candidates: readonly string[], importer: Importer, filePathMap: Map<string, string>): string | null {
  const { file, spelled } = importer;
  const directory = file.slice(0, file.lastIndexOf("/") + 1);
  const under = candidates.filter((c) => c.startsWith(directory));
  if (under.length < 2) return pickByPathAffinity(candidates, (c) => c, file);
  const foldersOf = (c: string): string[] => c.slice(directory.length).split("/").slice(0, -1);
  const meant = (c: string): number => (spelled ? foldersOf(c).filter((f) => spelled.has(folderKey(f))).length : 0);
  const near = lowest(lowest(under, (c) => -meant(c)), (c) => (importer.mayNameItself && c === file ? -1 : foldersOf(c).length));
  if (near.length === 1 || spelled) return near[0]!;
  const owner = (c: string): string | undefined => foldersOf(c)[0];
  // Where no file beside the importer owns one of the folders, every file of the directory gets this answer.
  if (near.some((c) => owner(c) !== undefined && filePathMap.has(directory + owner(c)))) importer.nameDecided = true;
  return near.find((c) => owner(c) === stemOf(file)) ?? near[0]!;
}

/** The items with the lowest value of `measure`, in their order. */
function lowest<T>(items: readonly T[], measure: (item: T) => number): T[] {
  const values = items.map(measure);
  const least = values.reduce((a, b) => Math.min(a, b), Infinity);
  return items.filter((_, i) => values[i] === least);
}

/** A file's name without its folders and source extension. */
function stemOf(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1).replace(requireRegistered(stripSourceExtensionReSlot), "");
}

/** A name without its case and word separators: `League.KickOff` spells `kick-off/` and `kick_off.ex`. */
function folderKey(name: string): string {
  return name.replace(/[-_]/g, "").toLowerCase();
}

const directoryNamesCache = new WeakMap<Map<string, string>, Set<string>>();

/** Every directory name some analyzed file sits in (any depth), built once per map. */
function directoryNames(filePathMap: Map<string, string>): Set<string> {
  let names = directoryNamesCache.get(filePathMap);
  if (!names) {
    names = new Set();
    for (const [key, value] of filePathMap) {
      if (key !== value) continue;
      for (const d of value.split("/").slice(0, -1)) names.add(d);
    }
    directoryNamesCache.set(filePathMap, names);
  }
  return names;
}

/** `QueryRunner` → `query_runner`, `HTTPClient` → `http_client`. */
function snakeCase(segment: string): string {
  return segment.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase();
}

/**
 * The one file whose extension-stripped path ends with `/<suffix>` (or
 * `/<suffix>/mod`), `null` when several do, `undefined` when none does.
 */
function uniqueSuffixMatch(suffix: string, filePathMap: Map<string, string>): string | null | undefined {
  const lower = suffix.toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  const candidates = [...(getBasenameCandidates(filePathMap).get(base) ?? []), ...(getBasenameCandidates(filePathMap).get("mod") ?? [])];
  return uniqueOf(candidates, (file) => {
    const stripped = file.replace(requireRegistered(stripSourceExtensionReSlot), "").toLowerCase();
    return stripped.endsWith(`/${lower}`) || stripped === lower || stripped.endsWith(`/${lower}/mod`);
  });
}

/** The one candidate `test` accepts: `null` when several do, `undefined` when none does. */
function uniqueOf(candidates: Iterable<string>, test: (file: string) => boolean): string | null | undefined {
  const hits = new Set<string>();
  for (const file of candidates) if (test(file)) hits.add(file);
  if (hits.size === 1) return [...hits][0]!;
  return hits.size > 1 ? null : undefined;
}

/**
 * The one file whose path is `name` or ends with `/<name>`, the extension as written: `null` when several do,
 * `undefined` when none does.
 */
function uniquePathEnding(name: string, filePathMap: Map<string, string>): string | null | undefined {
  const lower = name.toLowerCase();
  return uniqueOf(getBasenameCandidates(filePathMap).get(stemOf(lower)) ?? [], (file) => {
    const path = file.toLowerCase();
    return path === lower || path.endsWith(`/${lower}`);
  });
}

/** The ending an import by an alias of the source root may state (`@/lib/helper.ts`). */
export const ALIASED_EXTENSION = /\.(?:[mc]?[jt]sx?|vue|svelte)$/;
/** The ending of a compiled module, which an import names in place of its source's (`./router.js` for `router.ts`). */
export const COMPILED_EXTENSION = /\.(?:mjs|cjs|jsx|js)$/;
/** The extensions an import may leave out, in the order they are tried; `extPriority` ranks the files of one name by it. */
export const MATCH_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".js", ".jsx", ".vue", ".py", ".java", ".kt", ".cs", ".pas", ".go", ".rs", ".rb", ".php", ".swift", ".lua", ".scala", ".pl", ".pm", ".vb", ".bas"];

/**
 * Lazily-built index per filePathMap: LOWERCASED extension-stripped basename →
 * every file carrying it, extension-priority-sorted. Case-insensitive because
 * the languages that resolve by bare name (Delphi/Pascal foremost) are
 * case-insensitive (`uses Progress` ↔ PROGRESS.PAS); all candidates are kept
 * so the caller can pick by path affinity instead of by insertion accident —
 * a repo of many small projects shares default names (Unit1, fMain) freely.
 */
const basenameCandidatesCache = new WeakMap<Map<string, string>, Map<string, string[]>>();

function getBasenameCandidates(filePathMap: Map<string, string>): Map<string, string[]> {
  let idx = basenameCandidatesCache.get(filePathMap);
  if (!idx) {
    idx = new Map();
    for (const [key, value] of filePathMap) {
      if (key !== value) continue; // identity entries enumerate each file once
      const base = stemOf(value).toLowerCase();
      const list = idx.get(base);
      if (list) list.push(value);
      else idx.set(base, [value]);
    }
    for (const list of idx.values()) {
      if (list.length > 1) list.sort((a, b) => extPriority(a) - extPriority(b));
    }
    basenameCandidatesCache.set(filePathMap, idx);
  }
  return idx;
}

/** Try to match a candidate path against the file path map (with extension/index fallbacks) */
function tryMatch(candidate: string, filePathMap: Map<string, string>, importer: Importer): string | null {
  const sourceFile = importer.file;
  // A file the import names with its extension is that file, whatever its
  // language (`import "./x.scss"`). One whose extension is IMPLIED is a module
  // of the importer's own family: `./Car` from a `.py` file never means `Car.cs`.
  const family = extensionFamily(sourceFile);
  const kin = (f: string | undefined): f is string => {
    if (!f) return false;
    if (!family || f === candidate) return true;
    const other = extensionFamily(f);
    return other === null || other === family;
  };

  // Direct match
  const direct = filePathMap.get(candidate);
  if (kin(direct)) return direct;

  // ESM-TS convention: the specifier says `./router.js` (what the COMPILED
  // module will be) while the file on disk is `router.ts`. The map's keys are
  // extension-stripped, so stripping the script extension off the CANDIDATE
  // bridges .js→.ts/.tsx, .mjs→.mts, .cjs→.cts in one step. Restricted to
  // script extensions — stripping `.json`/`.css` could alias a sibling source
  // file that is NOT the import's target.
  const scriptExt = candidate.match(COMPILED_EXTENSION);
  if (scriptExt) {
    const stripped = filePathMap.get(candidate.slice(0, -scriptExt[0].length));
    if (kin(stripped)) return stripped;
  }

  // With common extensions
  for (const ext of MATCH_EXTENSIONS) {
    const withExt = filePathMap.get(candidate + ext);
    if (kin(withExt)) return withExt;
  }

  // /index variants — and a Python package's `__init__`
  const withIndex = [filePathMap.get(candidate + "/index"), filePathMap.get(candidate + "/__init__")].find(kin);
  if (withIndex) return withIndex;

  // Basename match: "UserModel" → files whose basename matches
  // (case-insensitive). Several projects in one repo routinely share a
  // name — prefer the candidate closest to the importing file.
  if (!candidate.includes("/")) {
    const candidates = getBasenameCandidates(filePathMap).get(candidate.toLowerCase());
    if (candidates && candidates.length > 0) {
      // Same LANGUAGE FAMILY only — `uses X` never imports a .js file, and a
      // doc-generator TOC stub must not shadow a same-named unit. Importers
      // with an unknown family keep every candidate.
      const sameFamily = family ? candidates.filter((c) => extensionFamily(c) === family) : candidates;
      if (sameFamily.length === 0) return null;
      // In a multi-project solution the importer's OWN project wins outright;
      // path affinity only breaks ties within the chosen scope.
      const projectOf = projectOfCache.get(filePathMap);
      const srcProject = projectOf?.get(sourceFile);
      const sameProject = srcProject !== undefined
        ? sameFamily.filter((c) => projectOf!.get(c) === srcProject)
        : [];
      return nearestCandidate(sameProject.length > 0 ? sameProject : sameFamily, importer, filePathMap);
    }
  }

  return null;
}

/**
 * The registered prefixes split by how they match, built once per registered
 * list: one ending in a namespace delimiter ("java.", "std::", "Illuminate\\",
 * "net/") is a full prefix, matched literally; a bare root ("fmt", "lodash")
 * matches itself, or itself followed by "." or "/". (The bare-root rule once
 * appended its own delimiter to every entry, which made the delimited ones
 * unmatchable — "java." + "." never prefixes java.util.List.)
 */
const prefixSets = new WeakMap<readonly string[], { literal: Set<string>; roots: Set<string>; maxLiteral: number }>();

export function isExternalPackage(source: string): boolean {
  const prefixes = requireRegistered(externalModulePrefixes);
  let sets = prefixSets.get(prefixes);
  if (!sets) {
    sets = { literal: new Set(), roots: new Set(), maxLiteral: 0 };
    for (const prefix of prefixes) {
      if (/[./\\:]$/.test(prefix)) {
        sets.literal.add(prefix);
        sets.maxLiteral = Math.max(sets.maxLiteral, prefix.length);
      } else sets.roots.add(prefix);
    }
    prefixSets.set(prefixes, sets);
  }
  if (sets.roots.has(source)) return true;
  for (let i = 1; i <= source.length; i++) {
    const ch = source[i - 1];
    if (ch !== "." && ch !== "/" && ch !== "\\" && ch !== ":") continue;
    // `source[0, i)` ends in a delimiter: a literal prefix, or a root followed by "." or "/".
    if (i <= sets.maxLiteral && sets.literal.has(source.slice(0, i))) return true;
    if ((ch === "." || ch === "/") && sets.roots.has(source.slice(0, i - 1))) return true;
  }
  return false;
}
