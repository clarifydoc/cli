import type { FileAnalysis, Language, PackageEcosystem, SubProject } from "../types/analysis.js";
import type { CallExtractionHooks, LanguagePluginManifest, LanguagePluginMeta } from "../types/language-plugin.js";
import type { CallFacts, LoadedFacts, ManifestFacts, PackageKey, Plain, PluginFactsTable, PluginHooks, SharedFacts } from "../types/plugin-facts.js";
import {
  ALL_BUILTIN_MEMBERS,
  ALL_EXTERNAL_MODULE_PREFIXES,
  ECOSYSTEMS_WITH_IMPORT_KEY,
  EXTENSION_TO_LANGUAGE,
  FAMILY_EXTENSIONS,
  FAMILY_OF_EXTENSION,
  FRAGMENT_EXTENSIONS_OF_FAMILY,
  NAMED_FILE_LANGUAGE,
  OWN_IMPORT_RULE_EXTENSIONS,
  PACKAGE_SEPARATORS,
  PATH_SCOPED_EXTENSIONS,
  REGISTERED_LANGUAGES,
  STRIP_SOURCE_EXTENSION_RE,
  manifestFor as registeredManifest,
  packageKeyOf,
  pluginFor as registeredPlugin,
} from "../extractors/registry.js";
import { MATCH_EXTENSIONS } from "../extractors/shared/link-scoring.js";

/**
 * The linker's door to what the plugins state as data (`src/types/plugin-facts.ts`). `scripts/check-linker-plugin-reads.mjs`
 * keeps the linker's files from importing the plugins off the registry, and the one lookup of a plugin here (`hooksFor`)
 * gives it without its data.
 *
 * Two records per language, each with the same members in the same order, hold the plugin's own values: what its manifest
 * states, and what only the loaded plugin has. Each is written as one object literal: a lookup is one `Map.get` and one
 * property read, about ten times per call of the analyzed code.
 *
 * Shared extractor files (`type-parser.ts`, `link-scoring.ts`, …) answer the linker from data the registry handed them at
 * load. The table holds that data too, for a reader outside this process; `plugin-facts-registered.test.ts` compares the two.
 */

/** Every listed member named once, so that a forgotten one does not compile. */
type Stated<T> = { [K in keyof Required<NonNullable<T>>]: NonNullable<T>[K] };

/** The flag of a plugin's function: `true`, or left out of the JSON. */
const there = (hook: unknown): true | undefined => (hook ? true : undefined);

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
  has: {
    overloadTypeKey: there(calls.overloadTypeKey),
    refusesArgument: there(calls.refusesArgument),
    handedArguments: there(calls.handedArguments),
    valueForm: there(calls.valueForm),
    valueSupertypes: there(calls.valueSupertypes),
    libraryAncestors: there(calls.libraryAncestors),
    isFunctionType: there(calls.isFunctionType),
    emptyClosurePicks: there(calls.emptyClosurePicks),
    resultTypeHint: there(calls.resultTypeHint),
    bracedListType: there(calls.bracedListType),
    forwardedParameter: there(calls.forwardedParameter),
    misfitCheckedParam: there(calls.misfitCheckedParam),
    parameterBinding: there(calls.parameterBinding),
    placeholderType: there(calls.placeholderType),
    pointeeConst: there(calls.pointeeConst),
    templateArgumentKind: there(calls.templateArgumentKind),
    knownForeignType: there(calls.knownForeignType),
    aliasedValue: there(calls.aliasedValue),
    libraryMemberResult: there(calls.libraryMemberResult),
    libraryStaticResult: there(calls.libraryStaticResult),
    superStartClass: there(calls.superStartClass),
  } satisfies Stated<CallFacts["has"]>,
  resultApplication: calls.resultApplication && ({ members: calls.resultApplication.members } satisfies Stated<CallFacts["resultApplication"]>),
});

const manifestRecord = (plugin: LanguagePluginManifest): Stated<ManifestFacts> => ({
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
  ownObjectWords: plugin.ownObjectWords,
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
  componentExtensions: plugin.componentExtensions,
  has: {
    resolveImport: there(plugin.resolveImport),
    resolveImportByFiles: there(plugin.resolveImportByFiles),
    standardImport: there(plugin.standardImport),
    importedFile: there(plugin.importedFile),
    foreignImportTarget: there(plugin.foreignImportTarget),
    childModules: there(plugin.childModules),
    importBindingNames: there(plugin.importBindingNames),
    importedItemName: there(plugin.importedItemName),
    importConfinement: there(plugin.importConfinement),
    packageDirectory: there(plugin.packageDirectory),
    autoloadedFiles: there(plugin.autoloadedFiles),
    lexicalConstants: there(plugin.lexicalConstants),
    seesRestrictedMember: there(plugin.seesRestrictedMember),
    directoryMemberName: there(plugin.directoryMemberName),
    typeNamedByReceiver: there(plugin.typeNamedByReceiver),
    beanPropertyReads: there(plugin.beanPropertyReads),
    collectionElementOf: there(plugin.collectionElementOf),
    functionTypeParameters: there(plugin.functionTypeParameters),
    composedTypeOf: there(plugin.composedTypeOf),
    parameterInjector: there(plugin.parameterInjector),
  } satisfies Stated<ManifestFacts["has"]>,
  valueOut: plugin.valueOut && ({ index: plugin.valueOut.index, arrayIndex: plugin.valueOut.arrayIndex } satisfies Stated<ManifestFacts["valueOut"]>),
  structuralMatch: plugin.structuralMatch && ({ receiverKinds: plugin.structuralMatch.receiverKinds, namesTypes: there(plugin.structuralMatch.typeNames) } satisfies Stated<ManifestFacts["structuralMatch"]>),
});

const loadedRecord = (plugin: LanguagePluginMeta): Stated<LoadedFacts> => ({
  nestedClassesShareNothing: plugin.nestedClassesShareNothing,
  nestedTypePaths: plugin.nestedTypePaths,
  nestedTypeSeparator: plugin.nestedTypeSeparator,
  nestedTypesScopeBare: plugin.nestedTypesScopeBare,
  builtinTypes: plugin.builtinTypes,
  transparentTypeWrappers: plugin.transparentTypeWrappers,
  peeledTypeWrappers: plugin.peeledTypeWrappers,
  typeOperators: plugin.typeOperators,
  computedTypeText: plugin.computedTypeText,
  hasLoaded: {
    tupleElementsOf: there(plugin.tupleElementsOf),
    grpcServiceOf: there(plugin.grpcServiceOf),
    libraryPropertyType: there(plugin.libraryPropertyType),
    librarySupertypes: there(plugin.librarySupertypes),
    recordChoice: there(plugin.recordChoice),
    keepUncalledRoutes: there(plugin.keepUncalledRoutes),
  } satisfies Stated<LoadedFacts["hasLoaded"]>,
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
  const facts = manifestRecord(manifest);
  FACTS.set(language, facts);
  return facts;
}

/**
 * What only the loaded plugin of `language` states; undefined for a language no plugin registers. Throws where the plugin
 * is not loaded, as `hooksFor` does: nothing would read as a plugin that states none of it.
 */
export function loadedFactsFor(language: Language): LoadedFacts | undefined {
  const known = LOADED.get(language);
  if (known) return known;
  const meta = registeredPlugin(language);
  if (!meta) return undefined;
  const facts = loadedRecord(meta);
  LOADED.set(language, facts);
  return facts;
}

/** The package ecosystems `language` imports from. */
export function packageEcosystemsOf(language: Language): readonly PackageEcosystem[] {
  return factsFor(language)?.packageEcosystems ?? [];
}

/** Whether `language` describes an API rather than implementing it (`LanguagePluginManifest.apiContract`). */
export function isApiContractLanguage(language: string | undefined): boolean {
  return !!language && !!factsFor(language as Language)?.apiContract;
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
 * The functions of a loaded plugin, to call where a flag of its record says it has them: the registry's lookup, typed
 * without a plugin's data (`Hooks`), so that data read off what it gives, or by a function it is handed to, does not
 * compile. Undefined for a language no plugin registers; throws where the plugin is not loaded, so a language only a fact
 * names (`foreignImportTarget`), which no file need have, is asked of `factsFor` alone.
 */
export const hooksFor: (language: Language) => PluginHooks | undefined = registeredPlugin;

/**
 * The key of each package the linker compares by one: what the sub-projects are called and hold, and what the manifests
 * declare. A plugin's function makes the keys, so they are worked out ahead of a run, each pair of ecosystem and name once.
 */
export function packageKeysOf(subProjects: readonly SubProject[], declared: Iterable<{ ecosystem: PackageEcosystem; name: string }> = []): PackageKey[] {
  const keys = new Map<string, PackageKey>();
  const add = (ecosystem: PackageEcosystem, name: string) => keys.set(`${ecosystem}\0${name}`, { ecosystem, name, key: packageKeyOf(ecosystem, name) });
  for (const p of subProjects) {
    if (p.packageName && p.packageEcosystem) add(p.packageEcosystem, p.packageName);
    for (const pkg of p.packages ?? []) add(pkg.ecosystem, pkg.name);
  }
  for (const pkg of declared) add(pkg.ecosystem, pkg.name);
  return [...keys.values()];
}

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
  matchExtensions: MATCH_EXTENSIONS,
  ownImportRuleExtensions: OWN_IMPORT_RULE_EXTENSIONS,
  externalModulePrefixes: ALL_EXTERNAL_MODULE_PREFIXES,
  packageSeparators: PACKAGE_SEPARATORS,
  ecosystemsWithImportKey: ECOSYSTEMS_WITH_IMPORT_KEY,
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

/** The languages of these files, each once, in one order. */
export const languagesOf = (analyses: readonly FileAnalysis[]): Language[] => [...new Set(analyses.map((a) => a.language))].sort();

/**
 * The facts as plain data. `languages` are those of the run's analyses: a process that analyzed another folder before
 * holds more plugins, and what is loaded must not change the table.
 */
export function pluginFactsTable(languages: Iterable<Language>): PluginFactsTable {
  const table: PluginFactsTable = { shared: plain(sharedFacts), manifests: {}, loaded: {} };
  for (const language of REGISTERED_LANGUAGES) table.manifests[language] = plain(factsFor(language)!);
  for (const language of languages) {
    const facts = loadedFactsFor(language);
    if (facts) table.loaded[language] = plain(facts);
  }
  return table;
}
