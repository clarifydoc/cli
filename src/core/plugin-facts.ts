import type { Language } from "../types/analysis.js";
import type { CallExtractionHooks, LanguagePluginMeta } from "../types/language-plugin.js";
import type { CallFacts, LoadedFacts, ManifestFacts, ManifestHooks, Plain, PluginFactsTable, PluginHooks, SharedFacts } from "../types/plugin-facts.js";
import { CALL_FACTS, LOADED_FACTS, MANIFEST_FACTS } from "../types/plugin-facts.js";
import {
  ALL_BUILTIN_MEMBERS,
  ALL_EXTERNAL_MODULE_PREFIXES,
  EXTENSION_TO_LANGUAGE,
  FAMILY_EXTENSIONS,
  FAMILY_OF_EXTENSION,
  FRAGMENT_EXTENSIONS_OF_FAMILY,
  NAMED_FILE_LANGUAGE,
  PACKAGE_SEPARATORS,
  PATH_SCOPED_EXTENSIONS,
  REGISTERED_LANGUAGES,
  STRIP_SOURCE_EXTENSION_RE,
  manifestFor as registeredManifest,
  pluginFor as registeredPlugin,
} from "../extractors/registry.js";

/**
 * The linker's door to what the plugins state as data (`src/types/plugin-facts.ts`). `scripts/check-linker-plugin-reads.mjs`
 * keeps the linker's files from importing the plugins off the registry, and the lookups here (`manifestFor`, `pluginFor`)
 * give a plugin without its data.
 *
 * One record per language, with the same members in the same order, holds the plugin's own values. It is written as one
 * object literal: a lookup is one `Map.get` and one property read, about ten times per call of the analyzed code.
 *
 * Shared extractor files (`type-parser.ts`, `link-scoring.ts`, …) answer the linker from data the registry handed them at
 * load. The table holds that data too, for a reader outside this process; `plugin-facts-registered.test.ts` compares the two.
 */

/** Every listed member named once, so that a forgotten one does not compile. */
type Stated<T> = { [K in keyof Required<NonNullable<T>>]: NonNullable<T>[K] | undefined };

const callsOf = (calls: CallExtractionHooks): Stated<CallFacts> => ({
  argumentDependentLookup: calls.argumentDependentLookup,
  closureFitsFunctionalTypes: calls.closureFitsFunctionalTypes,
  conversionRanks: calls.conversionRanks,
  convertingConstructors: calls.convertingConstructors,
  convertingMembers: calls.convertingMembers,
  convertsAmong: calls.convertsAmong,
  convertsTo: calls.convertsTo,
  enclosedMethodsAreLocal: calls.enclosedMethodsAreLocal,
  explicitSpecializations: calls.explicitSpecializations,
  generatorBindsElement: calls.generatorBindsElement,
  hidesInheritedOverloads: calls.hidesInheritedOverloads,
  implicitCopies: calls.implicitCopies,
  importsBindOverOwnFunctions: calls.importsBindOverOwnFunctions,
  noOverloads: calls.noOverloads,
  overloadsChosenAtRuntime: calls.overloadsChosenAtRuntime,
  receiverNeverPassed: calls.receiverNeverPassed,
  signedTwin: calls.signedTwin,
  strictArity: calls.strictArity,
  uncountedCallsTie: calls.uncountedCallsTie,
  undeclaredTypesUnknown: calls.undeclaredTypesUnknown,
  valueConformances: calls.valueConformances,
  resultApplication: calls.resultApplication && ({ members: calls.resultApplication.members } satisfies Stated<CallFacts["resultApplication"]>),
});

const recordOf = (plugin: LanguagePluginMeta): Stated<LoadedFacts> => ({
  caseInsensitiveNames: plugin.caseInsensitiveNames,
  caseInsensitiveCallables: plugin.caseInsensitiveCallables,
  classCallConverts: plugin.classCallConverts,
  constructorCalls: plugin.constructorCalls,
  constructorNames: plugin.constructorNames,
  constructorsBearClassName: plugin.constructorsBearClassName,
  designFormat: plugin.designFormat,
  declarationExtensions: plugin.declarationExtensions,
  family: plugin.family,
  marksEndNames: plugin.marksEndNames,
  passedNameIsNoClass: plugin.passedNameIsNoClass,
  propertyIsGetter: plugin.propertyIsGetter,
  bindingLabels: plugin.bindingLabels,
  parenlessMemberReads: plugin.parenlessMemberReads,
  typesSpanFiles: plugin.typesSpanFiles,
  typePartsInDirectory: plugin.typePartsInDirectory,
  packageScope: plugin.packageScope,
  directoryNamesShared: plugin.directoryNamesShared,
  companionPairs: plugin.companionPairs,
  textualInclude: plugin.textualInclude,
  lexicalCallScope: plugin.lexicalCallScope,
  lexicalClassRanges: plugin.lexicalClassRanges,
  overloadedMembers: plugin.overloadedMembers,
  enclosingTypesFirst: plugin.enclosingTypesFirst,
  moduleLocalsInScope: plugin.moduleLocalsInScope,
  directoryScope: plugin.directoryScope,
  nestedPackageLookup: plugin.nestedPackageLookup,
  typesShareProject: plugin.typesShareProject,
  mainSourceRoots: plugin.mainSourceRoots,
  typesOnlyThroughImports: plugin.typesOnlyThroughImports,
  classNamesByEvidence: plugin.classNamesByEvidence,
  importsBindNames: plugin.importsBindNames,
  importsDeclaredPackages: plugin.importsDeclaredPackages,
  importsNameDeclarations: plugin.importsNameDeclarations,
  importsNameDirectories: plugin.importsNameDirectories,
  importsNamePackages: plugin.importsNamePackages,
  importsReachWholeModule: plugin.importsReachWholeModule,
  importsRelativeToPackage: plugin.importsRelativeToPackage,
  importsShareScope: plugin.importsShareScope,
  importedTypesShadow: plugin.importedTypesShadow,
  singleTypeImportsShadowPackage: plugin.singleTypeImportsShadowPackage,
  moduleBindingsFollowImports: plugin.moduleBindingsFollowImports,
  externalModulePrefixes: plugin.externalModulePrefixes,
  packageEcosystems: plugin.packageEcosystems,
  libraryNamespaces: plugin.libraryNamespaces,
  defaultImportedClasses: plugin.defaultImportedClasses,
  extensionsNeedImport: plugin.extensionsNeedImport,
  libraryPartsNeedInterfaceInScope: plugin.libraryPartsNeedInterfaceInScope,
  modulesAsReceivers: plugin.modulesAsReceivers,
  directoryIndexStems: plugin.directoryIndexStems,
  submodulesAreMembers: plugin.submodulesAreMembers,
  bareCallsHideReceivers: plugin.bareCallsHideReceivers,
  nestedClassesAreMembers: plugin.nestedClassesAreMembers,
  ownerPathNamespaces: plugin.ownerPathNamespaces,
  ownerPathTypes: plugin.ownerPathTypes,
  pathCallTypesNeedScope: plugin.pathCallTypesNeedScope,
  relativeTypeQualifiers: plugin.relativeTypeQualifiers,
  reopenableClasses: plugin.reopenableClasses,
  twinClassesByOwner: plugin.twinClassesByOwner,
  typeParameterCountNamesClass: plugin.typeParameterCountNamesClass,
  valuesRenameTypes: plugin.valuesRenameTypes,
  valuePathsNameNoType: plugin.valuePathsNameNoType,
  entryQualifierJoin: plugin.entryQualifierJoin,
  callPathsFromHead: plugin.callPathsFromHead,
  partsExtendLibraryTypes: plugin.partsExtendLibraryTypes,
  accessorTwinsByAccess: plugin.accessorTwinsByAccess,
  bareMemberReceivers: plugin.bareMemberReceivers,
  bareMembersHideFunctions: plugin.bareMembersHideFunctions,
  basesStatedOnClass: plugin.basesStatedOnClass,
  candidateTypeUnions: plugin.candidateTypeUnions,
  classMemberHolders: plugin.classMemberHolders,
  explicitSelfMembers: plugin.explicitSelfMembers,
  interfacesGiveClassMembers: plugin.interfacesGiveClassMembers,
  memberBlocks: plugin.memberBlocks,
  memberForwarders: plugin.memberForwarders,
  mixinsCallIncluders: plugin.mixinsCallIncluders,
  multipleInheritance: plugin.multipleInheritance,
  namedArgumentsByDeclaredType: plugin.namedArgumentsByDeclaredType,
  overloadsDelegate: plugin.overloadsDelegate,
  platformFunctionTypes: plugin.platformFunctionTypes,
  rightmostBaseFirst: plugin.rightmostBaseFirst,
  selfReceivers: plugin.selfReceivers,
  selfTypedMembers: plugin.selfTypedMembers,
  untypedReceiverMembers: plugin.untypedReceiverMembers,
  untypedReceiverNeedsClassInSight: plugin.untypedReceiverNeedsClassInSight,
  asyncResultTypes: plugin.asyncResultTypes,
  bindsStructFields: plugin.bindsStructFields,
  clientOnly: plugin.clientOnly,
  apiContract: plugin.apiContract,
  schemaFormat: plugin.schemaFormat,
  handlerByServiceTie: plugin.handlerByServiceTie,
  testCasesAreNoLinkTarget: plugin.testCasesAreNoLinkTarget,
  builtinMembers: plugin.builtinMembers,
  testFilePatterns: plugin.testFilePatterns,
  packageRoots: plugin.packageRoots,
  folderRoleRoots: plugin.folderRoleRoots,
  partialPrefix: plugin.partialPrefix,
  platformSuffixes: plugin.platformSuffixes,
  valueOut: plugin.valueOut && ({ index: plugin.valueOut.index, arrayIndex: plugin.valueOut.arrayIndex } satisfies Stated<ManifestFacts["valueOut"]>),
  structuralMatch: plugin.structuralMatch && ({ receiverKinds: plugin.structuralMatch.receiverKinds } satisfies Stated<ManifestFacts["structuralMatch"]>),
  nestedClassesShareNothing: plugin.nestedClassesShareNothing,
  nestedTypePaths: plugin.nestedTypePaths,
  nestedTypeSeparator: plugin.nestedTypeSeparator,
  nestedTypesScopeBare: plugin.nestedTypesScopeBare,
  builtinTypes: plugin.builtinTypes,
  transparentTypeWrappers: plugin.transparentTypeWrappers,
  peeledTypeWrappers: plugin.peeledTypeWrappers,
  typeOperators: plugin.typeOperators,
  computedTypeText: plugin.computedTypeText,
  calls: plugin.calls && callsOf(plugin.calls),
});

const FACTS = new Map<Language, ManifestFacts>();
const LOADED = new Map<Language, LoadedFacts>();

/** What the manifest of `language` states; undefined for a language no plugin registers. Needs no plugin loaded. */
export function factsFor(language: Language): ManifestFacts | undefined {
  const known = FACTS.get(language);
  if (known) return known;
  const manifest = registeredManifest(language);
  if (!manifest) return undefined;
  const facts = recordOf(manifest);
  FACTS.set(language, facts);
  return facts;
}

/**
 * What the loaded plugin of `language` states; undefined for a language no plugin registers. Throws where the plugin is
 * not loaded, as `pluginFor` does: a record of its manifest alone would read as a plugin that states nothing more.
 */
export function loadedFactsFor(language: Language): LoadedFacts | undefined {
  const known = LOADED.get(language);
  if (known) return known;
  const meta = registeredPlugin(language);
  if (!meta) return undefined;
  const facts = recordOf(meta);
  LOADED.set(language, facts);
  return facts;
}

/**
 * Whether a file of `language` declares its classes as schemas (an API contract's messages, a SQL table, a Prisma model)
 * rather than as types code can construct or call: the linker never resolves a call to one.
 */
export function declaresSchemaTypes(language: string | undefined): boolean {
  const facts = language ? factsFor(language as Language) : undefined;
  return !!facts?.apiContract || !!facts?.schemaFormat;
}

/**
 * The plugin itself, for its functions and for whether a language has one: the registry's lookups, typed without a
 * plugin's data (`Hooks`), so that data read off what they give, or by a function it is handed to, does not compile.
 */
export const manifestFor: (language: Language) => ManifestHooks | undefined = registeredManifest;
export const pluginFor: (language: Language) => PluginHooks | undefined = registeredPlugin;

/** What is one value for all languages. */
export const sharedFacts: SharedFacts = {
  builtinMembers: ALL_BUILTIN_MEMBERS,
  languageOfExtension: EXTENSION_TO_LANGUAGE,
  languageOfNamedFile: NAMED_FILE_LANGUAGE,
  pathScopedExtensions: PATH_SCOPED_EXTENSIONS.map(({ language, extension, under }) => ({ language, extension, under })),
  extensionsOfFamily: FAMILY_EXTENSIONS,
  familyOfExtension: FAMILY_OF_EXTENSION,
  fragmentExtensions: FRAGMENT_EXTENSIONS_OF_FAMILY,
  sourceExtension: STRIP_SOURCE_EXTENSION_RE,
  externalModulePrefixes: ALL_EXTERNAL_MODULE_PREFIXES,
  packageSeparators: PACKAGE_SEPARATORS,
};

/** `value` as JSON holds it (`Plain`). Throws on a function: it is no fact. */
function plain<T>(value: T): Plain<T> {
  const of = (v: unknown): unknown => {
    if (typeof v === "function") throw new Error("a function is no plugin fact");
    if (v instanceof RegExp) return { source: v.source, flags: v.flags };
    if (v instanceof Set) return [...v].sort();
    if (v instanceof Map) return of(Object.fromEntries(v));
    if (Array.isArray(v)) return v.map(of);
    if (v === null || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, of(x)]));
  };
  return of(value) as Plain<T>;
}

const pick = <T, K extends keyof T>(from: T, names: readonly K[]): Pick<T, K> => Object.fromEntries(names.map((name) => [name, from[name]])) as Pick<T, K>;

/**
 * The facts as plain data. `languages` are those of the run's analyses: a process that analyzed another folder before
 * holds more plugins, and what is loaded must not change the table.
 */
export function pluginFactsTable(languages: Iterable<Language>): PluginFactsTable {
  const table: PluginFactsTable = { shared: plain(sharedFacts), manifests: {}, loaded: {} };
  for (const language of REGISTERED_LANGUAGES) table.manifests[language] = plain(pick(factsFor(language)!, [...MANIFEST_FACTS, "valueOut", "structuralMatch"]));
  for (const language of languages) {
    const facts = loadedFactsFor(language);
    if (facts) table.loaded[language] = plain({ ...pick(facts, LOADED_FACTS), ...(facts.calls ? { calls: pick(facts.calls, [...CALL_FACTS, "resultApplication"]) } : {}) });
  }
  return table;
}
