/**
 * The linker's indexes as text, for a recording (linker-recording.ts): what a second reader of the same input has to
 * build. They are taken once, when the last of them is built and no call is resolved yet, because later builders add to
 * the tables of earlier ones.
 *
 * A table is a list of lines, one JSON text for each entry of its Map (`[key, value]`) or Set, in the order of
 * insertion: a lookup takes the first match, so the order is part of what the table says. In a line
 *
 * - a record of the input is `{"$at": <its place>}`;
 * - an entry of the table within another entry is `{"$entry": <its key>}`: two interfaces can extend each other;
 * - the keys of any other record are sorted, and one that holds `undefined` is absent;
 * - a Map is `{"$map": [[key, value], …]}`, a Set a list.
 *
 * Some Maps of the linker answer lookups from further Maps they hold, which no walk over their entries meets: each of
 * those is a table of its own, `<table>.<name of the field>`. For the Maps in a table, theirs are listed by its key.
 */
import type { FileAnalysis } from "../types/analysis.js";
import type { LinkContext } from "./symbol-linker.js";

/**
 * Where a record of the input is: `12.functions.3.calls.4` is the fifth call of the fourth function of the thirteenth
 * file the caller hands over, all counted from 0. That is the caller's order, not the path order the linker works in.
 */
export type Place = string;

/**
 * The place of each record of `analyses`: the linker's own, since it puts a new record where it corrects one of the
 * input. `paths` are the files as the caller orders them. Two places can hold one record: the first names it.
 */
export function placesOf(paths: readonly string[], analyses: readonly FileAnalysis[]): Map<object, Place> {
  const places = new Map<object, Place>();
  const note = (record: object, at: Place): void => {
    if (!places.has(record)) places.set(record, at);
  };
  const callers = (list: ReadonlyArray<{ calls: readonly object[] }>, at: Place): void =>
    list.forEach((caller, i) => {
      note(caller, `${at}.${i}`);
      caller.calls.forEach((call, k) => note(call, `${at}.${i}.calls.${k}`));
    });
  const lineOf = new Map(paths.map((path, line) => [path, line]));
  for (const analysis of analyses) {
    const line = String(lineOf.get(analysis.filePath));
    note(analysis, line);
    callers(analysis.functions, `${line}.functions`);
    analysis.classes.forEach((cls, i) => {
      note(cls, `${line}.classes.${i}`);
      callers(cls.methods, `${line}.classes.${i}.methods`);
    });
    callers(analysis.routes, `${line}.routes`);
    callers(analysis.dataSources, `${line}.dataSources`);
  }
  return places;
}

const FUNCTIONS = "answers through functions: what it reads is the input, what it says shows in the tables";
const PRIVATE = "keeps its Maps to itself: built from the input alone";
const FILLED_LATER = "a cache, filled as calls are resolved from the tables and the input";
const OF_THE_CALL = "about the call being resolved: its run says it";
const OF_A_STEP = "a result: the lists and the state after each step have it";
const INPUT = "the input, with the patches of the output in it";

/** Each field of the linker's context: whether it is a table that gets written, or why it is not. */
export const LINKER_TABLES: Readonly<Record<keyof LinkContext, true | string>> = {
  symbolIndex: true,
  projectOf: true,
  languageOf: true,
  filePathMap: true,
  typeAliases: true,
  collectionTypes: true,
  packageRoots: true,
  implicitImports: true,
  rootNamespaces: true,
  declaredReferences: true,
  memberTypes: true,
  injectionMap: true,
  bindings: true,
  classAt: true,
  classFiles: true,
  extensionMethods: true,
  qualifiedDefs: true,
  interfaceImplMap: true,
  classByProject: true,
  leafCatalog: true,
  dirTailIndex: true,
  classNameIndex: true,
  namespaceSuffixIndex: true,
  dottedClassSuffixIndex: true,
  packageProjects: true,
  classCatalog: true,
  invokeSites: true,
  invokeFiles: true,

  analyses: INPUT,
  analysisAt: INPUT,

  importDirectory: FUNCTIONS,
  importResolve: FUNCTIONS,
  nameScope: FUNCTIONS,
  supertypes: FUNCTIONS,
  arityTwins: PRIVATE,
  lineTwins: PRIVATE,

  attributeWrites: OF_A_STEP,
  callOf: OF_A_STEP,
  extraLinks: OF_A_STEP,
  settledTwins: OF_A_STEP,

  callAt: OF_THE_CALL,
  chainSite: OF_THE_CALL,
  mapCallsInFlight: OF_THE_CALL,
  receiverWrittenIn: OF_THE_CALL,
  runs: OF_THE_CALL,
  tailHead: OF_THE_CALL,

  aliasNames: FILLED_LATER,
  ancestorPaths: FILLED_LATER,
  autoImportProjects: FILLED_LATER,
  callableFieldNames: FILLED_LATER,
  callableNames: FILLED_LATER,
  classNamespaceLanguages: FILLED_LATER,
  collectionExtensions: FILLED_LATER,
  constantNames: FILLED_LATER,
  crateProjectsCache: FILLED_LATER,
  directoryFiles: FILLED_LATER,
  entryPrograms: FILLED_LATER,
  extensions: FILLED_LATER,
  facadeFiles: FILLED_LATER,
  filesByName: FILLED_LATER,
  filesByStem: FILLED_LATER,
  filesBySymbol: FILLED_LATER,
  flatFunctions: FILLED_LATER,
  fnTypeAnswers: FILLED_LATER,
  fnTypeDecls: FILLED_LATER,
  fnTypePackages: FILLED_LATER,
  foldedSymbols: FILLED_LATER,
  functionNamespaceLanguages: FILLED_LATER,
  functionsByName: FILLED_LATER,
  getterNames: FILLED_LATER,
  hasQualifiedBindings: FILLED_LATER,
  hasResultHops: FILLED_LATER,
  implementerNames: FILLED_LATER,
  importedFilesCache: FILLED_LATER,
  importedProjectsCache: FILLED_LATER,
  importedStemsCache: FILLED_LATER,
  includers: FILLED_LATER,
  injectingClasses: FILLED_LATER,
  macroNames: FILLED_LATER,
  macroReach: FILLED_LATER,
  memos: FILLED_LATER,
  namespacedFunctions: FILLED_LATER,
  nestedScopes: FILLED_LATER,
  packageClassFiles: FILLED_LATER,
  packageFiles: FILLED_LATER,
  packageImportsCache: FILLED_LATER,
  packageNames: FILLED_LATER,
  packageRuns: FILLED_LATER,
  packageScopeCache: FILLED_LATER,
  packageTestMemo: FILLED_LATER,
  packagesByLanguage: FILLED_LATER,
  parentAt: FILLED_LATER,
  projectGlobalIndex: FILLED_LATER,
  projectStemsCache: FILLED_LATER,
  projectWideImports: FILLED_LATER,
  recordChoices: FILLED_LATER,
  reexportedNames: FILLED_LATER,
  renamingMacroNames: FILLED_LATER,
  samePackageIndex: FILLED_LATER,
  scopeLibraries: FILLED_LATER,
  subclasses: FILLED_LATER,
  typeHierarchy: FILLED_LATER,
  typePaths: FILLED_LATER,
  typePathsByLeaf: FILLED_LATER,
};

type Table = ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>;

/** The tables of the linker, by name, each with its lines. One that the input gives no reason to build is left out. */
export function* tableLines(context: LinkContext, places: ReadonlyMap<object, Place>): Generator<[name: string, lines: Generator<string>]> {
  for (const [field, written] of Object.entries(LINKER_TABLES) as Array<[keyof LinkContext, true | string]>) {
    if (written !== true || !context[field]) continue;
    for (const [name, table] of partsOf(field, context[field])) yield [name, linesOf(table, places)];
  }
}

/** A field of the context as the Maps and Sets it is made of. */
function partsOf(name: string, value: unknown): Array<[name: string, table: Table]> {
  if (value instanceof Map) return [[name, value], ...hiddenIn(name, value)];
  if (value instanceof Set) return [[name, value]];
  // An index of type names (type-aliases.ts): two Maps beside the functions they are asked through.
  const { byName, unions } = value as NonNullable<LinkContext["typeAliases"]>;
  return [[`${name}.byName`, byName], [`${name}.unions`, unions]];
}

/** The Maps `table` answers from beside its entries, and those the Maps in it have. */
function hiddenIn(name: string, table: ReadonlyMap<unknown, unknown>): Array<[name: string, table: Table]> {
  const own = Object.entries(table).map(([field, map]): [string, Table] => [`${name}.${field}`, map as Table]);
  const byField = new Map<string, Map<unknown, unknown>>();
  for (const [key, inner] of table) {
    if (!(inner instanceof Map)) continue;
    for (const [field, map] of Object.entries(inner)) {
      const hidden = byField.get(field) ?? byField.set(field, new Map()).get(field)!;
      hidden.set(key, map);
    }
  }
  return [...own, ...[...byField].map(([field, map]): [string, Table] => [`${name}.${field}`, map])];
}

/** What stands in a line for a record that is written elsewhere, or nothing for one that is not. */
type Mention = (record: object) => string | undefined;

function* linesOf(table: Table, places: ReadonlyMap<object, Place>): Generator<string> {
  const placed: Mention = (record) => {
    const at = places.get(record);
    return at === undefined ? undefined : `{"$at":${JSON.stringify(at)}}`;
  };
  if (table instanceof Set) {
    for (const value of table) yield textOf(value, placed);
    return;
  }
  const keyOf = new Map<object, unknown>();
  for (const [key, value] of table as ReadonlyMap<unknown, unknown>) if (value !== null && typeof value === "object" && !keyOf.has(value)) keyOf.set(value, key);
  const mention: Mention = (record) => placed(record) ?? (keyOf.has(record) ? `{"$entry":${JSON.stringify(keyOf.get(record))}}` : undefined);
  for (const [key, value] of table as ReadonlyMap<unknown, unknown>) yield `[${JSON.stringify(key)},${entryText(value, mention, placed)}]`;
}

/** The value of an entry: a mention only where it is a record of the input. Its hidden Maps are tables of their own. */
function entryText(value: unknown, mention: Mention, placed: Mention): string {
  if (value === null || typeof value !== "object") return textOf(value, mention);
  return placed(value) ?? (value instanceof Map ? mapText(value, mention) : recordText(value, mention));
}

function textOf(value: unknown, mention: Mention): string {
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") throw new TypeError(`a ${typeof value} in a table of the linker`);
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const hidden = value instanceof Map || value instanceof Set ? Object.keys(value)[0] : undefined;
  if (hidden !== undefined) throw new TypeError(`a Map in a table of the linker holds ${hidden}`);
  return mention(value) ?? (value instanceof Map ? mapText(value, mention) : recordText(value, mention));
}

const mapText = (map: ReadonlyMap<unknown, unknown>, mention: Mention): string =>
  `{"$map":[${Array.from(map, ([key, value]) => `[${JSON.stringify(key)},${textOf(value, mention)}]`).join(",")}]}`;

/** A list, a Set or a plain record. */
function recordText(value: object, mention: Mention): string {
  if (Array.isArray(value) || value instanceof Set) return `[${Array.from(value as Iterable<unknown>, (item) => textOf(item, mention)).join(",")}]`;
  const type = Object.getPrototypeOf(value) as { constructor?: { name: string } } | null;
  if (type !== null && type !== Object.prototype) throw new TypeError(`a ${type.constructor?.name} in a table of the linker`);
  const fields = Object.entries(value).filter(([, held]) => held !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${fields.map(([key, held]) => `${JSON.stringify(key)}:${textOf(held, mention)}`).join(",")}}`;
}
