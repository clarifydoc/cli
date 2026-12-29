import type { Language, PackageEcosystem } from "./analysis.js";
import type { CallExtractionHooks, LanguagePluginManifest, LanguagePluginMeta, StructuralMatch, ValueOutHook } from "./language-plugin.js";

/**
 * The plugin members the linker reads as plain data: booleans, strings, lists, sets, regular expressions and small
 * objects of them. `src/core/plugin-facts.ts` builds two records per language from these lists and is the linker's only
 * way to them, so a member missing here does not compile there. A function of a plugin is no fact; that a language has it is
 * one (`MANIFEST_HOOKS`, `LOADED_HOOKS`, `CALL_HOOKS`).
 */

/** Facts every manifest may state: they answer for any registered language, loaded or not. */
export const MANIFEST_FACTS = [
  // how names are written and compared
  "caseInsensitiveNames", "caseInsensitiveCallables", "classCallConverts", "constructorCalls", "constructorNames",
  "constructorsBearClassName", "designFormat", "declarationExtensions", "family", "marksEndNames",
  "passedNameIsNoClass", "propertyIsGetter", "bindingLabels", "parenlessMemberReads",
  // where a name is in scope
  "typesSpanFiles", "typePartsInDirectory", "packageScope", "directoryNamesShared", "companionPairs", "textualInclude",
  "lexicalCallScope", "lexicalClassRanges", "overloadedMembers", "enclosingTypesFirst", "moduleLocalsInScope",
  // what an import gives
  "directoryScope", "nestedPackageLookup", "typesShareProject", "mainSourceRoots", "typesOnlyThroughImports",
  "classNamesByEvidence", "importsBindNames", "importsDeclaredPackages", "importsNameDeclarations",
  "importsNameDirectories", "importsNamePackages", "importsReachWholeModule", "importsRelativeToPackage",
  "importsShareScope", "importedTypesShadow", "singleTypeImportsShadowPackage", "moduleBindingsFollowImports",
  "externalModulePrefixes", "packageEcosystems", "libraryNamespaces", "defaultImportedClasses", "extensionsNeedImport",
  "libraryPartsNeedInterfaceInScope", "modulesAsReceivers",
  // nested and same-named types
  "directoryIndexStems", "submodulesAreMembers", "bareCallsHideReceivers", "nestedClassesAreMembers",
  "ownerPathNamespaces", "ownerPathTypes", "pathCallTypesNeedScope", "relativeTypeQualifiers", "reopenableClasses",
  "twinClassesByOwner", "typeParameterCountNamesClass", "valuesRenameTypes", "valuePathsNameNoType",
  "entryQualifierJoin", "callPathsFromHead", "partsExtendLibraryTypes",
  // members, receivers and inheritance
  "accessorTwinsByAccess", "bareMemberReceivers", "bareMembersHideFunctions", "basesStatedOnClass",
  "candidateTypeUnions", "classMemberHolders", "explicitSelfMembers", "interfacesGiveClassMembers", "memberBlocks",
  "memberForwarders", "mixinsCallIncluders", "multipleInheritance", "namedArgumentsByDeclaredType", "overloadsDelegate",
  "platformFunctionTypes", "rightmostBaseFirst", "selfReceivers", "selfTypedMembers", "untypedReceiverMembers",
  "untypedReceiverNeedsClassInSight", "asyncResultTypes", "bindsStructFields", "ownObjectWords",
  // what a language is for
  "clientOnly", "apiContract", "schemaFormat", "handlerByServiceTie", "testCasesAreNoLinkTarget",
  // what file and member names mean
  "builtinMembers", "testFilePatterns", "packageRoots", "folderRoleRoots", "partialPrefix", "platformSuffixes",
  "componentExtensions",
] as const satisfies readonly (keyof LanguagePluginManifest)[];

/** Facts only a loaded plugin has: its manifest does not state them. */
export const LOADED_FACTS = [
  "nestedClassesShareNothing", "nestedTypePaths", "nestedTypeSeparator", "nestedTypesScopeBare",
  // asked of the shared extractor files, which the registry hands them to; here for a reader outside this process
  "builtinTypes", "transparentTypeWrappers", "peeledTypeWrappers", "typeOperators", "computedTypeText",
] as const satisfies readonly (keyof LanguagePluginMeta)[];

/** Facts of a loaded plugin's `calls`, whose other members are functions. */
export const CALL_FACTS = [
  "argumentDependentLookup", "closureFitsFunctionalTypes", "conversionRanks", "convertingConstructors",
  "convertingMembers", "convertsAmong", "convertsTo", "enclosedMethodsAreLocal", "explicitSpecializations",
  "generatorBindsElement", "hidesInheritedOverloads", "implicitCopies", "importsBindOverOwnFunctions", "noOverloads",
  "overloadsChosenAtRuntime", "receiverNeverPassed", "signedTwin", "strictArity", "uncountedCallsTie",
  "undeclaredTypesUnknown", "valueConformances",
] as const satisfies readonly (keyof CallExtractionHooks)[];

/** The data of a member that holds functions too: two of the manifest and one of `calls`. */
export const MIXED_FACTS = {
  valueOut: ["index", "arrayIndex"],
  structuralMatch: ["receiverKinds"],
  resultApplication: ["members"],
} as const satisfies {
  valueOut: readonly (keyof ValueOutHook)[];
  structuralMatch: readonly (keyof StructuralMatch)[];
  resultApplication: readonly (keyof NonNullable<CallExtractionHooks["resultApplication"]>)[];
};

/**
 * The functions the linker calls of a manifest, itself or through a shared extractor file. That a language has one is a
 * fact, `has.<name>` of its record: the linker branches on it, and calls the function where it is `true`.
 */
export const MANIFEST_HOOKS = [
  // what an import names
  "resolveImport", "resolveImportByFiles", "standardImport", "importedFile", "foreignImportTarget", "childModules",
  "importBindingNames", "importedItemName", "importConfinement", "packageDirectory", "autoloadedFiles",
  // names, members and types
  "lexicalConstants", "seesRestrictedMember", "directoryMemberName", "typeNamedByReceiver", "beanPropertyReads",
  "collectionElementOf", "functionTypeParameters", "composedTypeOf", "parameterInjector",
] as const satisfies readonly (keyof ManifestHooks)[];

/**
 * The functions a loaded plugin may add to its manifest, `hasLoaded.<name>` of its record. `tupleElementsOf` is here and
 * not above because one plugin (Swift) states it only once loaded: its manifest would answer that it has none.
 */
export const LOADED_HOOKS = [
  "tupleElementsOf", "grpcServiceOf", "libraryPropertyType", "librarySupertypes", "recordChoice", "keepUncalledRoutes",
] as const satisfies readonly (keyof PluginHooks)[];

/** The functions of a loaded plugin's `calls`, `calls.has.<name>` of its record. */
export const CALL_HOOKS = [
  // the overload a call means
  "overloadTypeKey", "refusesArgument", "handedArguments", "valueForm", "valueSupertypes", "libraryAncestors",
  "isFunctionType", "emptyClosurePicks", "resultTypeHint", "bracedListType", "forwardedParameter", "misfitCheckedParam",
  "parameterBinding", "placeholderType", "pointeeConst", "templateArgumentKind", "knownForeignType",
  // what a value or a member of a library is
  "aliasedValue", "libraryMemberResult", "libraryStaticResult", "superStartClass",
] as const satisfies readonly (keyof CallHooks)[];

/** The functions inside the members that hold more than one, or data too. The record of the member is there where they are. */
export const NESTED_HOOKS = {
  lexicalConstants: ["pathOf", "nesting"],
  valueOut: ["takes", "at"],
  structuralMatch: ["typeKey", "typeNames", "packagePrivate"],
  resultApplication: ["never", "takes"],
} as const satisfies {
  lexicalConstants: readonly (keyof NonNullable<ManifestHooks["lexicalConstants"]>)[];
  valueOut: readonly (keyof NonNullable<ManifestHooks["valueOut"]>)[];
  structuralMatch: readonly (keyof NonNullable<ManifestHooks["structuralMatch"]>)[];
  resultApplication: readonly (keyof NonNullable<CallHooks["resultApplication"]>)[];
};

/** Which functions a language has: `true`, or no member. */
export type HookFlags<Name extends string> = Partial<Record<Name, true>>;

/** What `factsFor` answers. */
export type ManifestFacts = Pick<LanguagePluginManifest, (typeof MANIFEST_FACTS)[number]> & {
  has: HookFlags<(typeof MANIFEST_HOOKS)[number]>;
  /** There where the language has the member, whose functions `valueOut` of the plugin gives. */
  valueOut?: Pick<ValueOutHook, (typeof MIXED_FACTS.valueOut)[number]>;
  /** The same; `namesTypes`: it has the optional `typeNames` among them. */
  structuralMatch?: Pick<StructuralMatch, (typeof MIXED_FACTS.structuralMatch)[number]> & { namesTypes?: true };
};

/** What a language states about its calls. */
export type CallFacts = Pick<CallExtractionHooks, (typeof CALL_FACTS)[number]> & {
  has: HookFlags<(typeof CALL_HOOKS)[number]>;
  resultApplication?: Pick<NonNullable<CallExtractionHooks["resultApplication"]>, (typeof MIXED_FACTS.resultApplication)[number]>;
};

/** What `loadedFactsFor` answers. `calls` is there where the plugin has call rules at all. */
export type LoadedFacts = Pick<LanguagePluginMeta, (typeof LOADED_FACTS)[number]> & {
  hasLoaded: HookFlags<(typeof LOADED_HOOKS)[number]>;
  calls?: CallFacts;
};

/** What is left of a plugin's member for its functions: a function whole, an object without its data, nothing of a value. */
type HookOf<V> = V extends (...args: never[]) => unknown
  ? V
  : V extends RegExp | readonly unknown[] | ReadonlySet<unknown> | ReadonlyMap<unknown, unknown>
    ? never
    : V extends object
      ? keyof Hooks<V> extends never
        ? never
        : Hooks<V>
      : never;

/** The functions of `T`, in the objects it holds too. Data is no member of it, so reading data off it does not compile. */
export type Hooks<T> = {
  [K in keyof T as [HookOf<NonNullable<T[K]>>] extends [never] ? never : K]: HookOf<NonNullable<T[K]>> | Extract<T[K], undefined>;
};

/** What the linker may ask a manifest, a loaded plugin and its `calls` themselves. */
export type ManifestHooks = Hooks<LanguagePluginManifest>;
export type PluginHooks = Hooks<LanguagePluginMeta>;
export type CallHooks = Hooks<CallExtractionHooks>;

/** What the plugins state together: one value for all languages. */
export interface SharedFacts {
  /** The member names of every language's standard library (`builtinMembers`). */
  builtinMembers: ReadonlySet<string>;
  /** The language of a file extension, with its dot and in lower case (`extensions`). */
  languageOfExtension: Readonly<Record<string, Language>>;
  /** The language of a file name, in lower case (`namedFiles`). */
  languageOfNamedFile: ReadonlyMap<string, Language>;
  /** The extensions a language claims only below a folder, in the order they are asked (`pathScopedExtensions`). */
  pathScopedExtensions: readonly { language: Language; extension: string; under: string }[];
  /** The extensions of a language family, in the order they are tried. */
  extensionsOfFamily: ReadonlyMap<string, readonly string[]>;
  /** The family of a file extension, without its dot and in lower case (`family`). */
  familyOfExtension: ReadonlyMap<string, string>;
  /** Per family, the extensions of the fragments its includes name (`includedFragments`). */
  fragmentExtensions: ReadonlyMap<string, ReadonlySet<string>>;
  /** The source extension at the end of a path an import may name: not one of a language with `importTarget: false`. */
  sourceExtension: RegExp;
  /** The extensions an import may leave out, in the order they are tried: a list of its own, not the order the languages are registered in. */
  matchExtensions: readonly string[];
  /** The extensions, in lower case, of the languages that read a dotted import only as the path it spells (`resolveImport`). */
  ownImportRuleExtensions: ReadonlySet<string>;
  /** The first segments of what an import names outside the project, of every language (`externalModulePrefixes`). */
  externalModulePrefixes: readonly string[];
  /** What stands between a package's name and the rest of an import, per ecosystem (`prefixMatch`). */
  packageSeparators: ReadonlyMap<PackageEcosystem, string>;
  /** The ecosystems whose imports name a package (`importKey`). */
  ecosystemsWithImportKey: ReadonlySet<PackageEcosystem>;
}

/** The name of a package in its ecosystem's own form, by which two spellings of it compare (`packageKeyOf`). */
export interface PackageKey {
  ecosystem: PackageEcosystem;
  name: string;
  key: string;
}

/** A fact as JSON holds it: a regular expression as its source and flags, a set as a sorted list, a map as an object. */
export type Plain<T> = T extends RegExp
  ? { source: string; flags: string }
  : T extends ReadonlyMap<string, infer V>
    ? Record<string, Plain<V>>
    : T extends ReadonlySet<infer V>
      ? V[]
      : T extends readonly (infer V)[]
        ? Plain<V>[]
        : T extends object
          ? { [K in keyof T]: Plain<T[K]> }
          : T;

/** The facts of a run as plain data, for a reader outside this process. */
export interface PluginFactsTable {
  shared: Plain<SharedFacts>;
  /** Per registered language, what its manifest states. */
  manifests: Record<string, Plain<ManifestFacts>>;
  /** Per language of the run, what only its loaded plugin has. */
  loaded: Record<string, Plain<LoadedFacts>>;
}
