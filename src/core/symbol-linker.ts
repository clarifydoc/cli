import { buildOverloadAliases } from "./overload-aliases.js";
import { arityOf, overloadsFitting } from "./overload-fit.js";
import { fittingByCount, type DeclaredMember, type MemberLookup } from "./member-lookup.js";
import { declaresEvidenceName, evidenceFullName, filesByTypePath } from "./class-evidence.js";
import { buildDecoratorLinks } from "./decorator-links.js";
import { routeSymbolName } from "./route-symbol.js";
import { codeTwinsIndex, isJoinableRoute, normalizeRoutePath, type TwinRoute } from "./route-linker.js";
import {
  relationForStrategy,
  type ClassInfo,
  type DiBinding,
  type FileAnalysis,
  type FunctionInfo,
  type MacroInfo,
  type Language,
  type SymbolLink,
  type SymbolLinkStrategy,
  type CallInfo,
  type EntryPart,
  type Confidence,
  type ParamInfo,
  type PackageEcosystem,
  type RouteInfo,
  type SubProject,
  type GlobalMemberDef,
  type ImportInfo,
  type InteractiveElementInfo,
  type ModuleBindingInfo,
  type PropertyInfo,
  type NamespaceAliasInfo,
  type ValueCell,
  type ValueFlowFact,
} from "../types/analysis.js";
import { reactiveTriggerLinks } from "./reactive-triggers.js";
import type { ImportResolveContext, LanguagePluginManifest, PackageRoot, RecordChoice, StructuralMatch, ValueOutHook } from "../types/language-plugin.js";
import { awaitedType } from "../extractors/shared/awaited-type.js";
import { resolveTarget, buildFilePathMap } from "../extractors/shared/link-scoring.js";
import { classEncloses, classesOpenAt } from "./class-nesting.js";
import { isExternalImportSource, importResolveContext as buildImportResolveContext } from "./import-index.js";
import { BEST_RANK as CONFIDENCE_RANK } from "../extractors/shared/confidence.js";
import { commonPrefixLength, extensionFamily, escapeRegex, isNamespacePath } from "../extractors/plugins/shared/path-utils.js";
import { receiverTypeCandidates, receiverTypeName, ownerTypePath } from "../extractors/shared/type-parser.js";
import { isBuiltinType } from "../extractors/shared/builtin-types.js";
import { ELEMENT_HOP } from "../extractors/shared/collection-element.js";
import { inFixtureFolder, isTestFile, isTestSupport } from "./test-file-detector.js";
import type { CallableMemberQuestion, CallableQuestions, FunctionTypeQuestion } from "./value-flow.js";
import { callSiteKey, hasValueFlowFacts, solveValueFlow, valueFlowInvokeSites } from "./value-flow.js";
import { getLanguageForFile } from "../parsers/language-map.js";
import { ALL_BUILTIN_MEMBERS, BUILTIN_MEMBERS_BY_LANGUAGE, CLIENT_ONLY_LANGUAGES, declaresSchemaTypes, importsNameDirectories, isApiContractLanguage, manifestFor, requiresServiceTie, packageEcosystemsFor, packageMatchingFor, pluginFor, testCasesAreNoLinkTarget, testFilePatternsFor } from "../extractors/registry.js";
import { buildImportDirectoryResolver, narrowImportBindings, packageRootLookup, packageRootsOf, type ImportDirectoryResolver } from "./import-directories.js";
import { SELF_HEADS, bareSupertypeName, declaredSupertypes, isConstructor, sameTypeSpace } from "./typed-receivers.js";
import { byOrdinal, byOrdinalKey } from "./ordinal.js";
import { splitTopLevel } from "../extractors/shared/split-top-level.js";
import { lambdaTargets } from "./lambda-targets.js";
import { argFit, BRACED_LIST, NOT_A_LAMBDA_TARGET, NOT_FROM_BRACED_LIST, bestOverload, isValueKey, pointerParts, possibleOverloads, rankingOf, type Ranking, type TypeHierarchy } from "./overload-args.js";
import { markOverloadLink, markTwinCaller } from "./symbol-dedup.js";
import { ownerIndex, type OwnerIndex } from "./owner-paths.js";
import { buildCollectionTypeIndex, buildTypeAliasIndex, followTypeAlias, followUnionAlias, type TypeAliasIndex } from "./type-aliases.js";
import { placeNamespacedParts } from "./class-namespaces.js";
import { ownValue } from "../extractors/shared/own-value.js";
import { hasMarker, markersOf } from "./markers.js";

/** One method of an overloaded name: its parameter count, `FunctionInfo.generic` and declared result. */
interface OverloadEntry {
  arity: number;
  generic?: { typeParams: string[]; params: Array<string | null> };
  ret?: string;
}

/** The overload entry of one method. */
function overloadEntry(method: FunctionInfo): OverloadEntry {
  const ret = method.declaredReturnType ?? method.returnType;
  return { arity: method.params.length, ...(method.generic ? { generic: method.generic } : {}), ...(ret ? { ret } : {}) };
}

interface SymbolDef {
  name: string;
  line: number;
  endLine: number;
  /**
   * The declared return type as written — what a call chained onto this one
   * (`a.getB().c()`) is made on. Undefined when overloads of the name declare
   * different ones: the arguments would have to pick, and nothing here does.
   */
  returnType?: string | null;
  /** `FunctionInfo.declaredReturnType`: the return type as written where `returnType` keeps less of it. */
  declaredReturn?: string;
  /** Every method of an overloaded name, in declaration order: the parameter count, `FunctionInfo.generic` and the declared result of each. */
  overloads?: OverloadEntry[];
  /** The first method of the name as an overload entry, kept to start `overloads` when a second one arrives. */
  first?: OverloadEntry;
  /** `FunctionInfo.generic`: the type parameters a call's type arguments, or its arguments' types, bind into the declared result. */
  generic?: { typeParams: string[]; params: Array<string | null> };
  /** `FunctionInfo.returnsModule`: the module (as its import states it) every return of the function hands back. */
  returnsModule?: string;
  /** Only a re-export names it here (`from .impl import Service` in `__init__`): the definition is elsewhere. */
  reexport?: boolean;
  /** A method of the class object (`FunctionInfo.classLevel`), every definition of the name being one. */
  classLevel?: true;
  /** `FunctionInfo.returnsInstance`: its `self` return is an instance of the receiver's class. */
  returnsInstance?: true;
  /** Every definition of the name is an explicit interface implementation (`FunctionInfo.explicitInterface`): no class-typed receiver reaches it. */
  explicitOnly?: true;
  /**
   * Position of the parameter whose declared type the function returns as written (`identity<T>(c: T): T`):
   * a call hands back the type of that argument when the written type names no class.
   */
  passesThrough?: number;
  /**
   * Position of the parameter typed as a collection of the function's return type (`first<T>(items: T[]): T`):
   * a call hands back the element type of the collection the caller passes.
   */
  passesElement?: number;
  /** `FunctionInfo.visibility` is `private` on every definition of the name in its class: only its own class (and file) calls it. */
  privateMember?: true;
  /** This method comes from a trait impl (`FunctionInfo.traitImpl`). */
  traitImpl?: true;
  /**
   * Several trait impls share this bare name and a text linker cannot tell them apart by argument type:
   * a call that lands here is AMBIGUOUS (file order picked the first twin).
   */
  traitAmbiguous?: true;
}

/**
 * What the project-wide catalogs are built from: the files that declare types (`typeDecls`) and the symbol index
 * without the files that keep their definitions to themselves (`sharedSymbols`). Design files (a Delphi `.dfm`) name
 * the class their code unit declares, so only the declarations are seen or every form is ambiguous; a schema's
 * classes (an OpenAPI fragment, a proto message, a SQL table) are data shapes, never a type a call constructs; a
 * file stating `FileAnalysis.localDefinitions` (a notebook) is no type or name any other file means. The one place
 * that marker is read: a file's own calls still reach its own definitions through `symbolIndex`.
 */
function sharedCatalogInputs(analyses: FileAnalysis[], symbolIndex: ReturnType<typeof buildSymbolIndex>) {
  const typeDecls = analyses.filter((a) => !isDesignFormat(a.language) && !declaresSchemaTypes(a.language) && !a.localDefinitions);
  const hasLocal = analyses.some((a) => a.localDefinitions);
  const localFiles = hasLocal ? new Set(analyses.filter((a) => a.localDefinitions).map((a) => a.filePath)) : null;
  const sharedSymbols = localFiles ? withoutFiles(symbolIndex, localFiles) : symbolIndex;
  return { typeDecls, sharedSymbols };
}

/**
 * Build a cross-file symbol link table that maps every resolvable call
 * to the function/method definition it targets.
 *
 * Runs as a post-analysis pass after all files have been individually analyzed.
 *
 * Every link carries a `strategy` and a `relation` (`relationForStrategy`), both set at each construction
 * site. A fallback cascade picks the target, roughly in this order:
 * - Direct: where functions nest, a bare name is the function declared inside the caller, else the innermost
 *   enclosing scope's, before a top-level namesake or an import of that name (another function's inner helper
 *   only when the caller is handed it, INFERRED). Names fold case where the manifest says
 *   `caseInsensitiveNames`/`caseInsensitiveCallables`. A call into a file that only re-exports the name follows
 *   the re-exports to the definition, unique-or-nothing.
 * - Bare `super`: the base class's same-named method, or its constructor from a constructor.
 * - Inheritance: C3 order where the manifest says `multipleInheritance`; `this.foo` on the enclosing class and
 *   its bases first; another class's member of the file only from a class it encloses, never from a free
 *   function, unless `bareCallsHideReceivers` (the extractor reads `p->foo()` as `foo`: then an INFERRED
 *   guess); calls on the instance itself then reach
 *   the ONE mixed-in module, trait or interface defining it.
 * - Declared-type resolution (`resolveThroughDeclaredType`), then `linkThroughPoint`.
 * - Deep-qualified names never match a chain's leaf alone on a file its head's name chose; a factory-via link
 *   names the factory FUNCTION a library-made receiver came from, never a receiver the caller constructed.
 * - `ClassName.method`: a relative namespace falls back to the ONE declared class whose name ends that way. With
 *   `classNamesByEvidence` the class binds only through the caller's own evidence (own file, an import naming it,
 *   `declaredNamespace`, a fully qualified name) and the unique-global guess never re-links a refused head; with
 *   `valuePathsNameNoType` a `receiverCut` name is refused by the guess too.
 * - Constructor: a call naming a class lands on the constructor the class declares (`constructorNames`, never a
 *   base's); a class without one stays the target, a JSX element stays on the class, a function named `new` is
 *   reached only by `new X`. A package path whose last name is a type (`com.example.league.Scout()`) constructs
 *   that package's class the way a qualified `new` does — every qualifier segment is a lowercase package name, so a
 *   value chain (`c.Venue.Rating.IsCaptain()`) is never a construction; a library namespace is not a project namesake.
 * - Package-qualified import head; a function by its namespace-qualified name (`FileAnalysis.declaredNamespace`).
 * - Bare call into shared scope: a used unit (`importsShareScope`: a header's declarations are defined by the
 *   files sharing its stem, `declarationExtensions`; a `static` body never), a wildcard import's exports, the
 *   caller's package directory (`directoryScope`: the one non-test sibling declaring it), a module named by its
 *   DECLARED name.
 * - A procedure of the project's global scope (`FileAnalysis.projectGlobals`: a VB6 standard module's, a VB.NET `Module`'s),
 *   bare or through its module's name, when no scope of the caller answers.
 * - Unique-global-leaf, evidenced and import-blind. Imported files come from the language's
 *   `resolveImport`/`importedFile` rule, else the generic path rules; a barrel hands on what it imports, three
 *   deep; a loader finding files by the constants they define adds them (`autoloadedFiles`); where imports name
 *   packages (`importsNamePackages`) an import is the files whose `FileAnalysis.packageName` it names.
 *   Import-blind unique-name is allowed when the file imports nothing local, or when a non-path import names
 *   the candidate's crate/project (a glob or re-export that did not list the candidate still counts — same-project
 *   only where types bind by crate path, `pathCallTypesNeedScope`); a path import of another file is not that,
 *   and a namesake in a crate the file did not import is never taken.
 *   `typeNamedByReceiver` (`match_report` to `MatchReport`) is evidence too. Vetoed when the receiver's type
 *   (typed local, parameter, field or `CallInfo.receiverType`, builtin included) names another class; on a chain
 *   that type is what the chain resolves to, a class head vetoes only a call on the class itself, and a capitalized
 *   two-part head that is no project class (`MaterialApp.router`) is a library type. A
 *   receiver's name is evidence only as the segment right before the method (`club.league.markTable` is called
 *   on `league`; `PlayerService.instance.x` on what `instance` holds). Refused (`receiverTypeRefuses`)
 *   when a head the callable binds types the receiver through its chain to a project class that, with ancestors
 *   and mixins, lacks the member. `CallInfo.receiverCut` (a name keeping only the receiver's last names) has no
 *   head the caller binds, so `chainReceiverType`, `receiverTypeRefuses` and the guess's declared type leave it
 *   alone (`receiverCutName`).
 * - Generic type-argument, plus the route, spec, fan-out and reference producers.
 * - Abstract dispatch (`abstractDispatchLinks`): a call landing on an abstract method (`FunctionInfo.abstract`) is re-aimed at the ONE
 *   override below the class it dispatches on.
 * - Extensions: an extension's receiver parameter makes its type's fields the body's, and a chain step the type
 *   lacks goes on through the extension of that name. An extension on a builtin collection of one element
 *   (`collectionElementOf`) takes the one such extension (`collectionExtensionLink`).
 *
 * `resolveThroughDeclaredType` types a receiver chain through field types AND declared return types
 * (`a.getB().getC().m()`, `new X(…).m()`, a static member, fluent `$this`/`static`/`Self` returns, a local
 * typed by its initializer call `localTypes[].from`). The receiver is, in order: a typed local; a parameter; a
 * field of the ENCLOSING class (own constructor parameters, inherited fields); a typed module-level variable
 * (`FileAnalysis.moduleBindings`: the file's own, an exported one of a unit `importsShareScope` puts in scope,
 * or of a library an `ImportInfo.inScope` import names; a `show` list narrows it, two units typing it
 * differently decide nothing; `typesSpanFiles` counts other parts of one type in the directory); or a member
 * chain through declared field types, or `CallInfo.receiverType`.
 *
 * `linkThroughPoint` then tries a container registration (`di-binding`, `boundImplementation`); an interface
 * with ONE implementation and no extending interface implemented, or an abstract class with ONE concrete class
 * below it (`interface-redirect`); else the declared type's own or inherited member (`injection`); else the ONE
 * interface method the type, or one of its `ClassInfo.extension` parts, implements. A redirected or bound call
 * also emits a `reference` link to the interface method so the interface keeps its callers. Name-classified
 * `database`/`api-call` calls resolve ONLY through this tier.
 *
 * Module-level and local typing: a module-level binding types a call where the function reads it
 * (`moduleLocalsInScope`); a function rebinding the name lists it in `FunctionInfo.boundNames`, and `scopedName`
 * skips the module's `<setup>` local for it. A bare name no local, parameter or field takes reads the file's
 * `moduleBindings` (typed, or `from` an initializer call typed by its callee's declared result), then, where
 * `directoryNamesShared` makes a directory one package, its siblings' and their functions. A local typed
 * through an imported module (`m.Club`) takes the class that module's file declares (`moduleQualifiedType`).
 * A local typed by its initializer call inside a function written in place (`<watch@12>`) uses the enclosing
 * function's call, innermost first (`importedFunctionLink`). A held noise member called through a path from a
 * typed head is restored (`restoreTypedReceiverCalls`); where includes share scope, `methodBesideClass` is scoped
 * by the caller's include closure. A call the syntax makes (`CallInfo.syntax`) links only through the receiver's
 * declared type or the enclosing class, never a name guess (`resolveCallToDefinitionBody`).
 *
 * Special reads: the per-caller-and-name dedupe keeps the highest-confidence link at the EARLIEST `sourceLine`,
 * the target never moves. A name handed on rather than invoked (`CallInfo.passed`) links as `relation: "passes"`
 * (`resolvePassedName`), only to a function, method, class or default export, never through a name-only guess; a
 * factory's whole result handed on passes the factory, a name destructured from it passes what it returns under
 * that key (`CallInfo.returnedAs`) or nothing. Reach, screens, trace and impact follow it; sequence diagrams,
 * param-columns, param-origins and arity checks skip it. A read without parentheses (`CallInfo.read`) links by
 * `resolveReadName` only when it resolves without guessing to a function or method (`calls` when it returns a
 * value, `passes` when a procedure) or a construction; a field, variable or class read draws no edge.
 * `PropertyInfo.readAccessor` answers in the symbol index with its method. Schema classes
 * (`declaresSchemaTypes`) are no strategy's target and stay out of the symbol index.
 * A name a `use` imports and parentheses follow (`CallInfo.mayBeElement`, Fortran) links only to a function or subroutine the importer's module defines, never by a guess; an array of that name draws no edge.
 *
 * Heuristic-tier guards: same sub-project, never into test-fixture paths, the registry's `builtinMembers`
 * stoplist, the caller's language's `untypedReceiverMembers`. A `FunctionInfo.explicitInterface` member never
 * takes the class-qualified or bare name of a same-named member (`SymbolDef.explicitOnly`): a class-typed
 * receiver reaches the public member, an interface-typed one `explicitImplementation`. A call through a nested
 * type's owner path (three or more capitalized segments) resolves in `classNameMember` on the class declared
 * inside the owner's body; with `ownerPathTypes` a written TYPE resolves by `ownerPathIn`, both through
 * `classesAtOwnerPath`. `nestedTypePaths`/`lexicalConstants` name the class by its path in the class id and
 * `typePaths`.
 */
export function buildSymbolLinks(
  input: FileAnalysis[],
  subProjects: readonly SubProject[] = [],
  /** The package-import resolver the project shares (built here when absent). */
  importDirectory?: ImportDirectoryResolver,
  /** Receives each attribute assignment no method serves, with the class its receiver is typed as (`recordAttributeWrite`). */
  attributeWrites?: AttributeWriteSite[],
  /** Receives the run's member lookup (`MemberLookup`), for the dispatch resolvers that run after the linker. */
  memberLookupSink?: { lookup?: MemberLookup },
): SymbolLink[] {
  // In path order, whatever order the caller holds them in: where two
  // candidates tie, which one an index met first must not depend on it.
  const analyses = input.every((a, i) => i === 0 || byOrdinal(input[i - 1]!.filePath, a.filePath) <= 0)
    ? input
    : [...input].sort(byOrdinalKey((a) => a.filePath));
  const packageDirectory = importDirectory ?? buildImportDirectoryResolver(analyses, subProjects);
  narrowImportBindings(analyses, packageDirectory);
  placeNamespacedParts(analyses);
  const symbolIndex = buildSymbolIndex(analyses);
  const projectOf = new Map(analyses.map((a) => [a.filePath, a.projectId]));
  const languageOf = new Map(analyses.map((a) => [a.filePath, a.language as string]));
  const { typeDecls, sharedSymbols } = sharedCatalogInputs(analyses, symbolIndex);
  const filePathMap = buildFilePathMap(analyses);
  const analysisAt = new Map(analyses.map((a) => [a.filePath, a]));
  const typeAliases = buildTypeAliasIndex(analyses, filePathMap);
  const packageRoots = packageRootsOf(subProjects);
  const importReach = importReachLookup((f) => analysisAt.get(f), filePathMap, packageRoots, analyses);
  const memberTypes = buildMemberTypes(typeDecls, typeAliases, packageDirectory, importReach);
  const ctx: LinkContext = {
    filePathMap,
    analysisAt,
    memos: { projectStatic: new Map(), inScopeBinding: new Map(), moduleStem: new Map(), pathScope: new Map(), typeFile: new Map(), importedFiles: new Map(), includeClosure: new Map(), callableMembers: new Map(), importPath: new Map() },
    typeAliases,
    collectionTypes: buildCollectionTypeIndex(analyses, filePathMap),
    symbolIndex,
    memberTypes,
    injectionMap: buildInjectionMap(analyses, memberTypes),
    bindings: buildBindingIndex(analyses),
    classAt: buildClassAt(analyses),
    classFiles: buildClassFiles(typeDecls),
    extensionMethods: buildExtensionMethods(analyses),
    qualifiedDefs: buildQualifiedDefs(sharedSymbols, new Map(analyses.map((a) => [a.filePath, a.language as string]))),
    foldedSymbols: new Map(),
    analyses,
    extraLinks: [],
    ...(attributeWrites ? { attributeWrites } : {}),
    interfaceImplMap: buildInterfaceImplMap(typeDecls),
    classCatalog: buildClassCatalog(typeDecls),
    classByProject: buildClassCatalogByProject(typeDecls),
    languageOf,
    leafCatalog: buildLeafCatalog(sharedSymbols, projectOf, buildClassAt(analyses), languageOf),
    dirTailIndex: buildDirTailIndex(sharedSymbols),
    classNameIndex: buildClassNameIndex(sharedSymbols),
    namespaceSuffixIndex: buildNamespaceSuffixIndex(sharedSymbols),
    dottedClassSuffixIndex: buildDottedClassSuffixIndex(typeDecls),
    projectOf,
    importedFilesCache: new Map(),
    packageProjects: buildPackageProjectIndex(subProjects),
    importDirectory: packageDirectory,
    packageRoots,
    importReach,
    implicitImports: new Map(subProjects.filter((p) => p.implicitImports?.length).map((p) => [p.id, p.implicitImports!])),
    declaredReferences: declaredReferenceClosure(subProjects),
    packagesByLanguage: new Map(),
    packageImportsCache: new Map(),
    importedProjectsCache: new Map(),
    crateProjectsCache: new Map(),
    projectStemsCache: new Map(),
    importedStemsCache: new Map(),
  };
  if (memberLookupSink) memberLookupSink.lookup = memberLookupOf(ctx);
  // After the context exists: the function-type question reads its import and scope resolution.
  if (hasValueFlowFacts(analyses)) ctx.invokeSites = valueFlowInvokeSites(analyses, callableQuestions(ctx));
  const interfaceImplMap = ctx.interfaceImplMap;
  const links: SymbolLink[] = [];

  // Spec-route joins must never bind a test file (a uniquely-named test
  // helper is not the route's implementation). Built lazily — most repos
  // have no spec-file routes.
  let specTestFiles: Set<string> | null = null;
  let frontendProjects: Set<string> | null = null;
  const isSpecJoinExcluded = (filePath: string): boolean => {
    if (SPEC_JOIN_CLASS_SUFFIX_RE.test(filePath)) return true;
    // A test file, or a file of a language that serves no endpoint (`clientOnly`), never implements a contract row.
    specTestFiles ??= new Set(
      analyses.filter((a) => isTestFile(a.filePath, a.language) || CLIENT_ONLY_LANGUAGES.has(a.language)).map((a) => a.filePath),
    );
    return specTestFiles.has(filePath);
  };
  // A file of a frontend project (no code route of its own, screens or UI components) calls an endpoint, never serves
  // it: the join by the operation's name never picks it, yet a namesake there still makes the name ambiguous (the one
  // function left in a client library is not the handler either).
  const isFrontendFile = (filePath: string): boolean => {
    frontendProjects ??= frontendProjectIds(analyses);
    const project = projectOf.get(filePath);
    return project !== undefined && frontendProjects.has(project);
  };

  // The production code API routes a contract row can be paired with, built on the first spec route that asks:
  // a twin is one row, by the very rule `pairContractTwins` pairs with (`codeTwinsIndex`: method, normalized path,
  // the path's API version), and where that finds none, the same row under a conventional base or behind a
  // parameter (`loose`) — the file declaring it, or null when there is not exactly one.
  type FiledTwin = TwinRoute & { filePath: string };
  let codeTwins: ((contract: TwinRoute, loose?: boolean) => FiledTwin[]) | null = null;
  const codeTwinFile = (route: TwinRoute): string | null => {
    if (!codeTwins) {
      const code: FiledTwin[] = [];
      for (const a of analyses) {
        if (isApiContractLanguage(a.language) || isSpecJoinExcluded(a.filePath)) continue;
        for (const r of a.routes) if (r.kind === "api" && isJoinableRoute(r)) {
          code.push({ ...r, filePath: a.filePath });
        }
      }
      codeTwins = codeTwinsIndex(code);
    }
    if (!isJoinableRoute(route)) return null;
    const twins = codeTwins(route, true);
    return twins.length === 1 ? twins[0]!.filePath : null;
  };

  for (const analysis of analyses) {
    const sourceFile = analysis.filePath;
    // Spec/contract files (OpenAPI, WSDL, GraphQL, JSight) declare an API
    // surface but no executable code. Their routes join to the implementing
    // handler BY NAME (operationId / field / operation), not by resolving a
    // same-repo `Controller#action` handler — so they route through the
    // unique-or-nothing spec join below rather than the generic handler block.
    // Gating on the file's language (not on "has no symbols") is what keeps a
    // symbol-less-but-real route file — a Laravel `routes/web.php` whose
    // `DashboardController#create` handler DOES need the generic resolution —
    // out of the spec join.
    // Contract languages (OpenAPI, GraphQL SDL, …) declare the served surface but
    // carry no handler code — their routes join the implementing method BY NAME
    // (operationId / field / operation).
    const isSpecFile = isApiContractLanguage(analysis.language);
    // A call's link, then the links of the calls a macro it lands on makes.
    const linkCall = (sourceSymbol: string, call: CallInfo): void => {
      const link = resolveCallToDefinition(sourceFile, sourceSymbol, call, analysis, ctx);
      if (!link) {
        // A copybook's bare call is a paragraph of each program that copies it and defines it.
        if (!call.entry && textualInclude(analysis.language)) links.push(...includedByLinks(ctx, analysis, sourceSymbol, call));
        return;
      }
      links.push(call.linkAs ? stampLinkAs(link, call.linkAs) : link);
      macroBodyLinks(ctx, analysis, sourceFile, sourceSymbol, call, link, links);
    };

    // Functions
    for (const fn of analysis.functions) {
      for (const call of fn.calls) {
        linkCall(fn.name, call);
      }
    }

    // Class methods
    for (const cls of analysis.classes) {
      for (const method of cls.methods) {
        const sourceSymbol = `${cls.name}.${method.name}`;
        for (const call of method.calls) linkCall(sourceSymbol, call);
      }
    }

    // Route handlers
    for (const route of analysis.routes) {
      const sourceSymbol = routeSymbolName(route);

      // Link route → its handler method (e.g., route:GET /api/users → getAllUsers).
      // Spec files route through the unique-or-nothing spec join below instead
      // (their `handler` is a spec operationId, not a same-repo symbol), so the
      // generic first-match fallback never binds an operationId to a coincidental
      // same-named symbol.
      if (route.handler && !isSpecFile) {
        // Extract the method name from qualified handlers like "h.ListUsers" or "UsersController#index"
        const handlerName = route.handler.includes("#")
          ? route.handler.split("#").pop()!
          : route.handler.includes(".")
            ? route.handler.split(".").pop()!
            : route.handler;

        let handlerLink: SymbolLink | null = resolveCallToDefinition(
          sourceFile, sourceSymbol,
          { name: route.handler, kind: "internal", target: null, line: route.line },
          analysis, ctx, true,
        ) ?? resolveDottedOwnerHandler(sourceFile, sourceSymbol, route.handler, route.line, analysis, ctx)
          ?? resolveRegistrarHandler(sourceFile, sourceSymbol, route.handler, route.line, analysis, ctx);
        // A handler named by its class (`BookController.create`, Play's
        // `OrderController.list`) is that class's method or nothing: a
        // same-named method of ANOTHER class, found by name alone, is a
        // different action (a Grails `resources:` mapping names actions the
        // controller may not define). A lowercase qualifier is a variable
        // (`h.ListUsers`) and keeps the name fallback. The owner may be
        // namespaced on the target side (Phoenix's `MyAppWeb.UserController`).
        const owner = /^([A-Z]\w*)\.\w+$/.exec(route.handler)?.[1];
        const targetClass = handlerLink?.targetSymbol.slice(0, Math.max(0, handlerLink.targetSymbol.lastIndexOf(".")));
        const nameOnlyElsewhere =
          handlerLink !== null && owner !== undefined && targetClass !== undefined &&
          (handlerLink.strategy === "unique-global" || handlerLink.strategy === "unique-global-blind") &&
          targetClass !== owner && !targetClass.endsWith("." + owner);
        // A route declared on a method (a decorator, an annotation) inside a
        // class is THAT class's method: three controllers in one file each
        // define `get_all`, and the name alone found the first.
        const declaredIn = (!handlerLink || handlerLink.targetFile === sourceFile) && !/[.#]/.test(route.handler)
          ? enclosingMethod(analysis, route.line, route.handler)
          : null;
        if (!handlerLink && declaredIn) {
          // Several classes of the file declare the name, so the file's bare entry is none of them: the class around the route is.
          handlerLink = {
            sourceFile, sourceSymbol, sourceLine: route.line, callName: route.handler, targetFile: sourceFile,
            targetSymbol: declaredIn.symbol, targetLine: declaredIn.line, confidence: "EXTRACTED", strategy: "direct", relation: relationForStrategy("direct"),
          };
        } else if (handlerLink && declaredIn) {
          handlerLink.targetSymbol = declaredIn.symbol;
          handlerLink.targetLine = declaredIn.line;
        }
        if (nameOnlyElsewhere) {
          // No link: the route keeps its handler name, unresolved.
        } else if (handlerLink) {
          links.push(handlerLink);
        } else {
          // Frontend routes: the handler is a COMPONENT defined in another
          // file (`{ path: '/wagesetup', component: WageSetup }` /
          // `<Route element={<ProductList/>}>`) — no same-file symbol exists,
          // so these routes had no trace anchor at all. Resolve through the
          // route's componentPath (lazy `import('./X.vue')`) or the router
          // file's import of the handler name, and anchor at the component's
          // root symbol so the trace continues into its data calls.
          // Try the componentPath (lazy-import module path OR a bare
          // identifier), THEN the import that binds the handler name — a
          // statically-imported component's componentPath is just the
          // identifier, which misses when the file's basename differs in case
          // (component `WageSetup`, file `Wagesetup.vue`); the
          // import's module path is exact.
          //
          // A componentPath that is a bare identifier the file IMPORTS is
          // decided by that import: the identifier only reaches resolveTarget's
          // fuzzy basename match, which bound `<Route element={<Dashboard />}>`
          // (imported from a missing `./pages/Dashboard`) to an unrelated
          // `Dashboard.vue` elsewhere. A relative import that resolves to no
          // file stops there; a non-relative one (an unresolved alias such as
          // `@/views/Home`) may still fall back to the name.
          const candidateSpecs: string[] = [];
          const isModuleSpec = (s: string) => s.startsWith(".") || s.startsWith("/");
          const bindingName =
            route.componentPath && !isModuleSpec(route.componentPath) ? route.componentPath : handlerName;
          const handlerImport = analysis.imports.find(
            (imp) => !imp.isType && imp.specifiers.includes(bindingName),
          );
          if (route.componentPath && isModuleSpec(route.componentPath)) candidateSpecs.push(route.componentPath);
          if (handlerImport) candidateSpecs.push(handlerImport.source);
          if (route.componentPath && !isModuleSpec(route.componentPath) && !(handlerImport && isModuleSpec(handlerImport.source))) {
            candidateSpecs.push(route.componentPath);
          }
          let compFile: string | null = null;
          for (const spec of candidateSpecs) {
            compFile = ownImportFile(ctx, spec, sourceFile) ?? resolveTarget(spec, sourceFile, ctx.filePathMap);
            if (compFile) break;
          }
          const compSyms = compFile ? symbolIndex.get(compFile) : undefined;
          // Every anchor branch emits the same route→target link shape.
          // (route.handler is narrowed to string by the enclosing if, but the
          // narrowing doesn't survive into a closure — capture it.)
          const callName = route.handler;
          const pushRouteLink = (
            targetFile: string,
            def: { name: string; line: number },
            confidence: Confidence,
            strategy: SymbolLinkStrategy,
          ) => {
            links.push({
              sourceFile,
              sourceSymbol,
              sourceLine: route.line,
              callName,
              targetFile,
              targetSymbol: def.name,
              targetLine: def.line,
              confidence,
              strategy,
              relation: relationForStrategy(strategy),
            });
          };
          let componentLinked = false;
          if (compFile && compSyms) {
            const base = compFile.split("/").pop()!.replace(/\.\w+$/, "");
            // A layout/template-only component may extract NO symbols at all
            // (imports-only script setup) — anchor at a `<component>` pseudo-
            // symbol so the route still deep-links to the component's node in
            // the trace view instead of silently having no handler link.
            const def = compSyms.get(handlerName) ?? compSyms.get("<setup>") ?? compSyms.get(base)
              ?? { name: "<component>", line: 1 };
            pushRouteLink(compFile, def, "EXTRACTED", "route-component");
            componentLinked = true;
          }
          // File-based routing: the route's own file IS the page component
          // (`routes/index/messagecenter.vue` → `/messagecenter`) — anchor at
          // the file's own component root. Gated on a component file
          // extension so a ROUTER-CONFIG route whose component couldn't be
          // resolved never self-anchors to the config file.
          if (!componentLinked && route.kind === "frontend" && /\.(vue|jsx|tsx|svelte)$/.test(sourceFile)) {
            const ownDef = symbolIndex.get(sourceFile)?.get("<setup>") ?? { name: "<component>", line: route.line };
            pushRouteLink(sourceFile, ownDef, "EXTRACTED", "route-self");
            componentLinked = true;
          }
          // A row a route resolver moved onto its handler's definition (a Rails
          // `resources` row on `def index`) is served by that method: the name
          // search below took the first namesake (`Api::V1::ClubsController#index`).
          const anchoredOn = componentLinked ? null : enclosingMethod(analysis, route.line, handlerName);
          if (anchoredOn && anchoredOn.line === route.line) {
            pushRouteLink(sourceFile, { name: anchoredOn.symbol, line: anchoredOn.line }, "INFERRED", "route-scan");
          } else if (!componentLinked) {
            // Fallback: search all files for the handler name — best-effort, no
            // import proof. Two guards keep it from linking noise (pit-stop: a
            // Laravel `DashboardController#create` bound the first `create`
            // anywhere — a Kotlin DAO; a Kotlin route's `sendMessage` bound a
            // Dart widget): candidates must be in the route file's language
            // family, and a qualified handler's class must be evidenced in the
            // candidate (a same-named symbol or the file's basename).
            //
            // The first candidate is linked. It is a guess (AMBIGUOUS) unless
            // the handler names its class and exactly one file defines that
            // class's method (`UserController#index` → the one
            // `UserController.index`): then the route states its target and
            // only the import is missing (INFERRED), and reach through it is
            // not a guess either.
            const srcFamily = extensionFamily(sourceFile);
            const qualParts = route.handler.split(/[#.]/).filter(Boolean);
            const classPart = qualParts.length > 1 ? qualParts[qualParts.length - 2]! : null;
            let first: { filePath: string; def: { name: string; line: number } } | null = null;
            let candidates = 0;
            let exact = 0;
            // A route that names its class fully (`owner`: `League\Http\Controllers\Squad\ShowController`)
            // is that class's method, in the file declaring its namespace, among same-named classes.
            const ownerParts = classPart && route.owner && /[\\.:]/.test(route.owner) ? route.owner.split(/\\|::|\./).filter(Boolean) : null;
            const ownerNamespace = ownerParts && ownerParts[ownerParts.length - 1] === classPart ? ownerParts.slice(0, -1).join("\\").toLowerCase() : null;
            let declared: { filePath: string; def: { name: string; line: number } } | null = null;
            let declaredCount = 0;
            for (const filePath of filesDefining(ctx, handlerName)) {
              const syms = symbolIndex.get(filePath)!;
              const def = syms.get(handlerName)!;
              const tgtFamily = extensionFamily(filePath);
              if (srcFamily && tgtFamily && srcFamily !== tgtFamily) continue;
              if (classPart) {
                const base = filePath.split("/").pop()!.replace(/\.\w+$/, "");
                if (!syms.has(classPart) && !syms.has(`${classPart}.${handlerName}`) && base !== classPart) continue;
                if (def.name === `${classPart}.${handlerName}`) exact++;
                // The class is in this file but the name is another class's member
                // (or a free function beside it): not the handler the route names.
                else if (def.name.includes(".")) {
                  const owner = def.name.slice(0, def.name.lastIndexOf("."));
                  if (owner !== classPart && ![`::${classPart}`, `.${classPart}`, `\\${classPart}`].some((tail) => owner.endsWith(tail))) continue;
                } else {
                  const cls = ctx.classAt.get(memberKey(filePath, classPart));
                  if (cls && (def.line < cls.line || def.line > cls.endLine)) continue;
                }
              }
              candidates++;
              first ??= { filePath, def };
              const ns = ownerNamespace !== null ? ctx.analysisAt.get(filePath)?.declaredNamespace : undefined;
              if (ns !== undefined && ns.split(/\\|::|\./).filter(Boolean).join("\\").toLowerCase() === ownerNamespace && def.name === `${classPart}.${handlerName}`) {
                declared ??= { filePath, def };
                declaredCount++;
              }
            }
            if (declared && declaredCount === 1) {
              pushRouteLink(declared.filePath, declared.def, "INFERRED", "route-scan");
            } else if (first) {
              const stated = classPart !== null && candidates === 1 && exact === 1;
              pushRouteLink(first.filePath, first.def, stated ? "INFERRED" : "AMBIGUOUS", "route-scan");
              // A handler the route states on an INTERFACE (`handler::list`, `ClubHandler#list`) runs in the one
              // implementation a registration binds or the interface has — never a pick between two.
              if (stated && classPart && ctx.interfaceImplMap.has(memberKey(first.filePath, classPart))) {
                const through = linkThroughPoint(
                  ctx, analysis, sourceFile,
                  { typeName: classPart, typeFile: first.filePath, member: handlerName, consumer: "", container: true },
                  handlerName,
                  (targetFile, targetSymbol, targetLine, confidence, strategy) => ({
                    sourceFile, sourceSymbol, sourceLine: route.line, callName, targetFile, targetSymbol, targetLine, confidence, strategy, relation: relationForStrategy(strategy),
                  }),
                );
                if (through && (through.strategy === "di-binding" || through.strategy === "interface-redirect") && through.targetFile !== first.filePath) links.push(through);
              }
            }
          }
        }
      }

      // A route a subclass serves through a base-class action
      // (`RestController<T>.GetResourceByIdWithErrorHandler` for
      // `MatchController`): what the action calls on itself is the subclass's.
      if (route.owner && route.handler && !isSpecFile) links.push(...ownerOverrideLinks(route, sourceFile, sourceSymbol, analysis, ctx));

      // Spec-file routes (JSight/OpenAPI/WSDL/GraphQL): the file declares the
      // API surface but contains no code, so there is no same-repo handler
      // symbol. Join by the spec operationId (route.handler) when present, else
      // derive a handler name from the path — unique-or-nothing, no guessing.
      // A code route serving the same method and path is the implementation — the pairing of the two rows
      // (`pairContractTwins`) says so — so a name derived from the path (a client's `deleteClubs`) is not tried;
      // the operation's own id still is.
      if (route.kind === "api" && isSpecFile) {
        const specLink = specRouteHandlerLink(route, sourceFile, sourceSymbol, ctx, isSpecJoinExcluded, codeTwinFile(route), requiresServiceTie(analysis.language), isFrontendFile);
        if (specLink) links.push(specLink);
      }

      // Link route → the middleware that runs before its handler (`RouteInfo.middlewareCalls`): the function
      // named, or the factory building it, resolved as a handler is. What it reads at request time is the
      // route's; the registrar around it is not, so the link leaves the route's own symbol.
      for (const name of route.middlewareCalls ?? []) {
        if (name === route.handler) continue;
        const mw = resolveMiddlewareName(sourceFile, sourceSymbol, name, route.line, analysis, ctx);
        if (mw) links.push(mw);
      }
      // The guards a route inherits from its mount site are named in the mount's file: they resolve there.
      for (const { file, calls } of route.inheritedMiddleware ?? []) {
        const mounted = ctx.analysisAt.get(file);
        if (!mounted) continue;
        for (const name of calls) {
          if (name === route.handler) continue;
          const mw = resolveMiddlewareName(file, sourceSymbol, name, route.line, mounted, ctx);
          if (mw) links.push({ ...mw, sourceFile });
        }
      }

      // Link route → functions it calls. Its body (a lambda or closure written
      // inside a method) sees that method's fields, parameters and typed locals,
      // so its calls resolve in the method's scope and are the route's.
      const scope = route.calls.length > 0 ? callableAtLine(analysis, route.line) : null;
      for (const call of route.calls) {
        const link = resolveCallToDefinition(
          sourceFile, scope ?? sourceSymbol, call, analysis, ctx,
        );
        if (link) links.push(scope ? { ...link, sourceSymbol } : link);
      }
    }

    // Data source callbacks (lifecycle hooks, watchers)
    for (const ds of analysis.dataSources) {
      for (const call of ds.calls) {
        const link = resolveCallToDefinition(
          sourceFile, ds.name, call, analysis, ctx,
        );
        if (link) links.push(link);
      }
    }
  }

  links.push(...ctx.extraLinks);
  links.push(...reactiveTriggerLinks(analyses));
  links.push(...inheritedHandlerLinks(analyses, ctx));
  links.push(...fieldHandlerLinks(analyses, ctx));
  links.push(...parameterDispatchLinks(links, analyses, interfaceImplMap, ctx));
  links.push(...handedParameterLinks(links, ctx));
  const handed = handedClientLinks(links, ctx);
  if (handed.length > 0) {
    // The factory stood in for a member it could not name; once the member is found, the stand-in goes —
    // else the call reaches whatever the factory itself calls too.
    const found = new Set(handed.map((l) => `${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.callName}`));
    let kept = 0;
    for (const l of links) if (l.strategy !== "factory-via" || !found.has(`${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.callName}`)) links[kept++] = l;
    links.length = kept;
    links.push(...handed);
  }

  // Function values followed through locals, parameters, fields, lists and returns to the call that runs them.
  links.push(...valueFlowLinks(links, ctx));

  abstractDispatchLinks(links, ctx);

  // Fan-out: emit a link from each interface method to every implementation's
  // matching method so the trace tab can navigate from interface → impls. A
  // call is redirected to a single implementation at the call site already
  // (resolveCallToDefinition), but a route declared on the interface (JAX-RS
  // `@Path` on the API, the class in another module) anchors on the interface
  // method itself, and reaches what it does only through this link.
  for (const [, info] of interfaceImplMap) {
    // A class implementing an interface that extends this one (`SeasonProvider : ISeasonProvider`,
    // `ISeasonProvider : IProvider`) implements this one's methods too, at any depth.
    const family = interfaceFamily(info);
    const impls = family.length === 1 ? info.impls : uniqueImpls(family.flatMap((f) => f.impls));
    if (impls.length < 1) continue;
    for (const ifaceMethod of info.methods) {
      if (ifaceMethod.inherited) continue; // its own interface's fan-out links it
      const ifaceSymbol = `${info.interfaceName}.${ifaceMethod.name}`;
      for (const impl of impls) {
        // Where the method actually is: the class body, a sibling file of its
        // package (Go), or a base class it inherits from.
        // A class that implements one generic interface for several arguments (`impl Scout<Pitch> for Club` and
        // `impl Scout<Ball> for Club`) declares the member once for each: the interface's method reaches every one.
        const explicit = explicitImplementations(ctx, impl.className, impl.classFile, info.interfaceName, ifaceMethod.name);
        const declared = explicit.length > 0 ? explicit : [findMethodInClass(ctx, impl.className, impl.classFile, ifaceMethod.name)];
        // An abstract base that names the interface and declares none: what runs is the override of each
        // class below it that inherits the interface through it (`ClubRepo extends BaseRepo implements Repo`).
        if (!declared[0]) {
          const implIsTest = isTestSupport(info.interfaceFile, (ctx.languageOf.get(info.interfaceFile) ?? "") as Language);
          for (const target of overridesBelow(ctx, impl.className, impl.classFile, ifaceMethod.name, implIsTest)) {
            links.push({
              sourceFile: info.interfaceFile, sourceSymbol: ifaceSymbol, sourceLine: ifaceMethod.line, callName: ifaceMethod.name,
              targetFile: target.file, targetSymbol: target.symbol, targetLine: target.line,
              confidence: "INFERRED", strategy: "interface-fanout", relation: "implements", navigational: true,
            });
          }
          continue;
        }
        for (const implMethod of declared) {
          // A class that declares none takes the interface's own (a C# `class Match : Club`
          // whose base list names the interface), or an extending interface's restatement
          // of it: no implementation to fan out to.
          if (!implMethod || family.some((f) => implMethod.file === f.interfaceFile && implMethod.symbol === `${f.interfaceName}.${ifaceMethod.name}`)) continue;
          // A test double implementing a production interface is no implementation production code reaches.
          if (testFileAt(ctx, implMethod.file) && !testFileAt(ctx, info.interfaceFile)) continue;
          links.push({
            sourceFile: info.interfaceFile,
            sourceSymbol: ifaceSymbol,
            sourceLine: ifaceMethod.line,
            callName: ifaceMethod.name,
            targetFile: implMethod.file,
            targetSymbol: implMethod.symbol,
            targetLine: implMethod.line,
            confidence: "INFERRED",
            strategy: "interface-fanout",
            relation: "implements",
            // Navigational only: an interface does not depend on its implementors.
            // Kept for the trace view, excluded from the dependency/cycle graph.
            navigational: true,
          });
        }
      }
    }
  }

  // Phase B: Reverse reference scanning — find which files import each exported symbol
  const reverseLinks = buildReverseReferenceLinks(analyses, ctx, symbolIndex);
  links.push(...reverseLinks);
  links.push(...buildDecoratorLinks(analyses, links));

  // Each call to an overloaded method points at the overload it means, before
  // the dedupe below: `score("a", 1)` and `score(new Object(), "t")` from one
  // method reach two bodies, and stay two links.
  const overloaded = pickOverloads(links, analyses, ctx.analysisAt, ctx);
  for (const l of overloaded) markOverloadLink(l);

  // Deduplicate links (same source→target with same call can appear from handler + calls).
  // Keep the highest-confidence entry per key — a directly-extracted match should win
  // over a fallback heuristic that happened to fire first.
  const seen = new Map<string, number>();
  const deduped: SymbolLink[] = [];
  const twinCallers = new Map<string, OwnerIndex | null>();
  /** Two functions of one file spelling one name (nested `handleSave`s) are told apart by the id they get last. */
  const callerTwin = (link: SymbolLink): string => {
    let ix = twinCallers.get(link.sourceFile);
    if (ix === undefined) {
      const a = ctx.analysisAt.get(link.sourceFile);
      const declared = new Set<string>();
      let twins = false;
      for (const f of a?.functions ?? []) twins ||= declared.size === declared.add(f.name).size;
      ix = a && twins ? ownerIndex(a) : null;
      twinCallers.set(link.sourceFile, ix);
    }
    if (!ix) return "";
    const q = ix.functionContaining(link.sourceSymbol, link.sourceLine, link.sourceColumn);
    return q === link.sourceSymbol ? "" : q;
  };
  /**
   * Whether the target is one of several same-named functions of its file whose final id is not its name (a block's
   * `const kickoff = () => …` beside the module's `kickoff`): its line says which, so one caller reaching both keeps two links.
   */
  const twinTarget = (link: SymbolLink): boolean => {
    if (link.targetFile !== link.sourceFile) return false;
    callerTwin(link);
    const ix = twinCallers.get(link.targetFile);
    return !!ix && ix.functionSymbol(link.targetSymbol, link.targetLine, link.targetColumn) !== link.targetSymbol;
  };
  for (const link of links) {
    // An inherited method reached on two classes (a local typed per branch) is two calls: each moves onto its class's member.
    const via = link.viaType ? `~${link.viaTypeFile ?? ""}:${link.viaType}` : "";
    const twin = callerTwin(link);
    const pinned = overloaded.has(link) || twinTarget(link);
    if (pinned && !link.overload) markOverloadLink(link);
    const key = `${link.sourceFile}::${link.sourceSymbol}::${link.targetFile}::${link.targetSymbol}::${link.callName}${pinned ? `@${link.targetLine}` : ""}${via}${twin && `^${twin}`}`;
    const existingIdx = seen.get(key);
    if (existingIdx === undefined) {
      seen.set(key, deduped.length);
      deduped.push(link);
      // The analyzer dedupes again after later passes: the links carry their twin caller to those keys.
      if (twin) markTwinCaller(link, twin);
    } else {
      const existing = deduped[existingIdx]!;
      const existingRank = existing.confidence ? CONFIDENCE_RANK[existing.confidence] : 0;
      const newRank = link.confidence ? CONFIDENCE_RANK[link.confidence] : 0;
      // On a tie, a line that spells the call beats a macro use whose body makes it (`viaMacro`).
      const spelledWins = newRank === existingRank && !!existing.viaMacro !== !!link.viaMacro;
      const winner = spelledWins ? (link.viaMacro ? existing : link) : newRank > existingRank ? link : existing;
      // One link per caller and name: it stands at the earliest line either record gave it,
      // whichever record (two passes list one name in no fixed order) wins on confidence —
      // never at a line of the other kind (a macro use does not spell the call, a spelled call is no macro use).
      const sameKind = !!existing.viaMacro === !!link.viaMacro;
      const earliest = sameKind ? Math.min(existing.sourceLine, link.sourceLine) : winner.sourceLine;
      const kept = Number.isFinite(earliest) && winner.sourceLine !== earliest ? { ...winner, sourceLine: earliest } : winner;
      if (kept !== existing) {
        const keptTwin = kept === link ? twin : callerTwin(kept);
        if (keptTwin) markTwinCaller(kept, keptTwin);
      }
      deduped[existingIdx] = kept;
    }
  }
  annotateTypeArguments(deduped, ctx);
  return deduped;
}

/**
 * A generic handler dispatches on what its caller hands it: `DoCreate(ctx, obj
 * CObject, a)` calls `obj.Create(s, a)`, and `projectUsersCreate` passes it a
 * `models.ProjectUser` (named in its own parameter or local types). The call
 * site, not the handler, knows the concrete type, so the caller gets a link to
 * that implementation's `Create`. Only when the parameter's type is an
 * interface with implementations, the handler calls a method on the parameter
 * itself, and exactly one implementation is named in the caller's types.
 */
function parameterDispatchLinks(
  links: readonly SymbolLink[],
  analyses: readonly FileAnalysis[],
  interfaceImplMap: Map<string, InterfaceImplInfo>,
  ctx: LinkContext,
): SymbolLink[] {
  const ifaceByName = new Map<string, InterfaceImplInfo | null>();
  for (const info of interfaceImplMap.values()) {
    if (info.impls.length === 0) continue;
    ifaceByName.set(info.interfaceName, ifaceByName.has(info.interfaceName) ? null : info);
  }
  if (ifaceByName.size === 0) return [];
  const bare = (t: string | null | undefined): string => (t ?? "").replace(/^[*&\s]+|\[\]|<.*$/gs, "").split(/[.:\\]/).pop()!.trim();
  type Dispatch = { param: string; iface: InterfaceImplInfo; methods: Array<{ name: string; line: number }> };
  const dispatchOf = new Map<string, Dispatch[]>();
  const fnAt = new Map<string, FunctionInfo>();
  for (const a of analyses) {
    const consider = (symbol: string, fn: FunctionInfo) => {
      fnAt.set(`${a.filePath}\0${symbol}`, fn);
      const out: Dispatch[] = [];
      for (const p of fn.params) {
        const iface = ifaceByName.get(bare(p.type));
        if (!iface) continue;
        const methods = fn.calls.filter((c) => c.name.startsWith(`${p.name}.`) && !c.name.slice(p.name.length + 1).includes("."))
          .map((c) => ({ name: c.name.slice(p.name.length + 1), line: c.line }));
        if (methods.length > 0) out.push({ param: p.name, iface, methods });
      }
      if (out.length > 0) dispatchOf.set(`${a.filePath}\0${symbol}`, out);
    };
    for (const fn of a.functions) consider(fn.name, fn);
    for (const cls of a.classes) for (const m of cls.methods) consider(`${cls.name}.${m.name}`, m);
  }
  if (dispatchOf.size === 0) return [];

  const out: SymbolLink[] = [];
  const seen = new Set<string>();
  const dispatchTo = (l: SymbolLink, dispatches: readonly Dispatch[], mentioned: string): void => {
    for (const d of dispatches) {
      const named = d.iface.impls.filter((impl) => new RegExp(String.raw`(?:^|[^\w])${impl.className}(?![\w])`).test(mentioned));
      if (named.length !== 1) continue;
      const impl = named[0]!;
      for (const m of d.methods) {
        const target = findMethodInClass(ctx, impl.className, impl.classFile, m.name);
        if (!target) continue;
        const key = `${l.sourceFile}\0${l.sourceSymbol}\0${target.file}\0${target.symbol}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          sourceFile: l.sourceFile,
          sourceSymbol: l.sourceSymbol,
          sourceLine: l.sourceLine,
          callName: `${d.param}.${m.name}`,
          targetFile: target.file,
          targetSymbol: target.symbol,
          targetLine: target.line,
          confidence: "INFERRED",
          strategy: "interface-redirect",
          relation: relationForStrategy("interface-redirect"),
        });
      }
    }
  };
  for (const l of links) {
    const dispatches = dispatchOf.get(`${l.targetFile}\0${l.targetSymbol}`);
    const caller = dispatches ? fnAt.get(`${l.sourceFile}\0${l.sourceSymbol}`) : undefined;
    if (!dispatches || !caller) continue;
    const mentioned = [...caller.params.map((p) => p.type ?? ""), ...(caller.localTypes ?? []).map((t) => t.type ?? "")].join(" ");
    // A composite literal the call hands the dispatching parameter names its type outright
    // (`DoReadAll(ctx, &models.Club{}, a)`), whatever else the caller's types mention.
    const site = caller.calls.find((c) => c.line === l.sourceLine && c.name === l.callName && c.args);
    const handler = site ? fnAt.get(`${l.targetFile}\0${l.targetSymbol}`) : undefined;
    for (const d of dispatches) {
      const arg = handler ? site!.args![handler.params.findIndex((p) => p.name === d.param)] : undefined;
      const literal = arg ? /^&?([\w.]+)\{/.exec(arg)?.[1] : undefined;
      dispatchTo(l, [d], literal ?? mentioned);
    }
  }

  // A route whose handler's receiver is built for one type (`RouteInfo.handlerTypes`: a Go
  // `WebHandler{EmptyStruct: func() CObject { return &models.Club{} }}` serving `h.ReadOneWeb`)
  // reaches that type's implementation in every generic handler its handler hands the value
  // on to, three calls deep (`ReadOneWeb` → `DoReadOne(obj CObject)` → `obj.ReadOne`).
  const typedRoutes = analyses.flatMap((a) => a.routes.filter((r) => r.handlerTypes?.length).map((r) => ({ a, r })));
  if (typedRoutes.length > 0) {
    const forward = new Map<string, SymbolLink[]>();
    for (const l of links) {
      if (l.navigational) continue;
      const k = `${l.sourceFile}\0${l.sourceSymbol}`;
      (forward.get(k) ?? forward.set(k, []).get(k)!).push(l);
    }
    for (const { a, r } of typedRoutes) {
      const symbol = routeSymbolName(r);
      const mentioned = r.handlerTypes!.join(" ");
      const visited = new Set<string>();
      let frontier = [`${a.filePath}\0${symbol}`];
      for (let depth = 0; depth < 3 && frontier.length > 0; depth++) {
        const next: string[] = [];
        for (const k of frontier) {
          for (const l of forward.get(k) ?? []) {
            const tk = `${l.targetFile}\0${l.targetSymbol}`;
            if (visited.has(tk)) continue;
            visited.add(tk);
            const dispatches = dispatchOf.get(tk);
            if (dispatches) {
              dispatchTo({ ...l, sourceFile: a.filePath, sourceSymbol: symbol, sourceLine: r.line }, dispatches, mentioned);
            } else next.push(tk);
          }
        }
        frontier = next;
      }
    }
  }
  return out;
}

/**
 * A composable / hook takes its collaborators as parameters and calls them by the parameter's name:
 * `useCrud(actions, refresh)` runs `actions.updateItem()` and `refresh()`, `useDialog(items, onSave)` runs
 * `onSave(items)`, and the screen wrote what they are (`useCrud(playerActions, resetPage)`,
 * `useDialog([], x => save(x))`). The parameter states no type of its own (untyped, `any`), so the
 * receiver resolved nowhere; the argument is what the call site STATES. Every call site of the function
 * the parameter belongs to (`CallInfo.args`) must resolve its argument — a function, a member of a local
 * holding a factory's result, a callback arrow's one call — to the same target, else nothing is linked.
 * A parameter whose DEFAULT names a binding (`mutation = updateMutation`) states that binding too, which
 * joins the call sites' arguments: the parameter is whichever of them a caller picks.
 * The link leaves the function that makes the call, so a trace reaches the screen's own function.
 */
/** The value an options spelling (`{onSubmit:=>save,onSuccess:close}`, `CallInfo.args`) holds under `key`. */
function optionsMember(text: string, key: string): string | null {
  for (const part of text.slice(1, -1).split(",")) {
    const colon = part.indexOf(":");
    if (colon > 0 && part.slice(0, colon) === key) return part.slice(colon + 1) || null;
  }
  return null;
}

function handedParameterLinks(links: readonly SymbolLink[], ctx: LinkContext): SymbolLink[] {
  const analysisAt = ctx.analysisAt;
  const NAME = /^[\w$]+$/;
  // `typed`: the parameter states a type, so only call sites handing an options object literal state what it holds.
  type Candidate = { analysis: FileAnalysis; fn: FunctionInfo; owner: FunctionInfo; index: number; call: CallInfo; typed: boolean };
  // What each call made in a function resolved to — a call that resolved is not this pass's.
  const resolved = new Set<string>();
  for (const l of links) if (l.relation !== "reference") resolved.add(`${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.callName}`);

  const wanted: Candidate[] = [];
  for (const analysis of ctx.analyses) {
    const language = analysis.language as Language;
    const untyped = (type: string | null | undefined): boolean => !type || receiverTypeName(type, language) === null;
    for (const fn of analysis.functions) {
      if (fn.name === "<setup>") continue;
      for (const call of fn.calls) {
        if (call.kind !== "internal") continue;
        if (resolved.has(`${analysis.filePath}\0${fn.name}\0${call.line}\0${call.name}`)) continue;
        const head = call.name.split(".")[0]!;
        if (!NAME.test(head) || head === "this") continue;
        // The function itself, or one it is nested in, whose parameter the call is made on; an own parameter shadows.
        const own = fn.params.findIndex((p) => p.name === head);
        const owners = own >= 0 ? [fn] : analysis.functions.filter((g) => g !== fn && g.name !== "<setup>" && g.line <= fn.line && g.endLine >= fn.endLine && g.params.some((p) => p.name === head));
        if (owners.length !== 1) continue;
        const owner = owners[0]!;
        const index = owner.params.findIndex((p) => p.name === head);
        const param = owner.params[index]!;
        // A typed parameter counts only for a member called on it (`config.onSubmit(…)`), read off each site's options literal.
        const typed = !untyped(param.type);
        if (param.variadic || (typed && call.name.length <= head.length + 1)) continue;
        // `(x) => …` style callbacks only matter where something is called on / as the parameter.
        wanted.push({ analysis, fn, owner, index, call, typed });
      }
    }
  }
  if (wanted.length === 0) return [];

  // The call sites of each owner, with the call as written.
  type Site = { file: string; symbol: string; call: CallInfo };
  const sitesOf = new Map<string, Site[]>();
  const owners = new Set(wanted.map((w) => `${w.analysis.filePath}\0${w.owner.name}`));
  for (const l of links) {
    if (l.relation === "reference" || l.relation === "decorates" || l.navigational) continue;
    const key = `${l.targetFile}\0${l.targetSymbol}`;
    if (!owners.has(key)) continue;
    const site = analysisAt.get(l.sourceFile)?.functions.find((f) => f.name === l.sourceSymbol)?.calls.find((c) => c.line === l.sourceLine && c.name === l.callName);
    if (!site) continue;
    const list = sitesOf.get(key) ?? sitesOf.set(key, []).get(key)!;
    if (!list.some((x) => x.file === l.sourceFile && x.symbol === l.sourceSymbol && x.call === site)) list.push({ file: l.sourceFile, symbol: l.sourceSymbol, call: site });
  }

  /** What `text` (an argument, or a default) stands for with `rest` called on it, in the scope of `symbol` of `file`. */
  const resolveStated = (file: string, symbol: string, text: string, rest: string, line: number): SymbolLink | null => {
    // An options object the site wrote (`{onSubmit:=>save,onSuccess:close}`): the member the call reads, then the rest on it.
    if (text.startsWith("{")) {
      const dot = rest.indexOf(".");
      const key = (dot < 0 ? rest : rest.slice(0, dot)).replace(/(?<!\?)\?+$/, "");
      const value = optionsMember(text, key);
      return value ? resolveStated(file, symbol, value, dot < 0 ? "" : rest.slice(dot + 1).replace(/^\?\.?/, ""), line) : null;
    }
    const analysis = analysisAt.get(file);
    if (!analysis) return null;
    const callback = text.startsWith("=>");
    if (callback && rest) return null;
    const name = callback ? text.slice(2) : rest ? `${text}.${rest}` : text;
    const head = name.split(".")[0]!;
    const scopes = [analysis.functions.find((f) => f.name === symbol), analysis.functions.find((f) => f.name === "<setup>")];
    let synth: CallInfo = { name, kind: "internal", target: null, line };
    const imported = analysis.imports.find((i) => !i.isType && !i.executes && (i.specifiers.includes(head) || ownValue(i.aliases, head) !== undefined));
    if (imported) synth = { ...synth, kind: "cross-file", target: imported.source };
    else {
      // A local holding a factory's result (`const playerActions = usePlayers()`): the call is on that factory's module.
      const held = scopes.flatMap((f) => f?.localTypes ?? []).find((l) => l.name === head && !l.type && l.from);
      const from = held?.from?.replace(/\(.*$/s, "");
      const factory = from && NAME.test(from) ? analysis.imports.find((i) => !i.isType && !i.executes && i.specifiers.includes(from)) : undefined;
      // A name destructured from the factory's result (`const { load } = useMatch()`) is one of its members, not the factory.
      if (factory) synth = { ...synth, kind: "cross-file", target: factory.source, via: from!, ...(held!.destructured && !name.includes(".") ? { member: /\)\.([\w$]+)$/.exec(held!.from!)?.[1] ?? name } : {}) };
      // A factory of this very file (`const { kickoff } = useMatch()` beside `useMatch`): the member it nests, read in place.
      const sameFile = !factory && held?.destructured && !name.includes(".") && from && NAME.test(from) && !analysis.imports.some((i) => i.specifiers.includes(from))
        ? factoryMemberDef(ctx, file, from, /\)\.([\w$]+)$/.exec(held.from!)?.[1] ?? name) : undefined;
      if (sameFile) {
        const target = analysis.functions.find((f) => f.name === sameFile.name && f.line === sameFile.line);
        if (target && isCallableSymbol(analysis, target.name)) {
          return { sourceFile: file, sourceSymbol: symbol, sourceLine: line, callName: name, targetFile: file, targetSymbol: target.name, targetLine: target.line, confidence: "INFERRED", relation: "calls" };
        }
      }
    }
    const link = resolveCallToDefinition(file, symbol, synth, analysis, ctx);
    if (!link || (link.strategy && GUESSING_STRATEGIES.has(link.strategy))) return null;
    const target = analysisAt.get(link.targetFile);
    if (!target || !isCallableSymbol(target, link.targetSymbol)) return null;
    if (isTestFile(link.targetFile, target.language as Language) && !isTestFile(file, analysis.language as Language)) return null;
    return link;
  };

  const out: SymbolLink[] = [];
  const seen = new Set<string>();
  // Call edges of one file, and every call into a file, in link order. Built once: the walk below
  // runs per composable call, and reading the whole link list each time is quadratic once a
  // repository holds a six-figure link set. Reference and navigational rows are never read.
  const sameFileLinks = new Map<string, SymbolLink[]>();
  const linksInto = new Map<string, SymbolLink[]>();
  for (const l of links) {
    if (l.relation === "reference" || l.relation === "decorates" || l.navigational) continue;
    if (l.sourceFile === l.targetFile) {
      const list = sameFileLinks.get(l.sourceFile);
      if (list) list.push(l);
      else sameFileLinks.set(l.sourceFile, [l]);
    }
    const into = linksInto.get(l.targetFile);
    if (into) into.push(l);
    else linksInto.set(l.targetFile, [l]);
  }
  // First function of a name, matching `functions.find`.
  const fnByNameOf = new Map<string, Map<string, FunctionInfo>>();
  const fnByName = (analysis: FileAnalysis): Map<string, FunctionInfo> => {
    let names = fnByNameOf.get(analysis.filePath);
    if (!names) {
      names = new Map();
      for (const g of analysis.functions) if (!names.has(g.name)) names.set(g.name, g);
      fnByNameOf.set(analysis.filePath, names);
    }
    return names;
  };
  const instanceLinks = (w: Candidate, rest: string, dflt: string | undefined): void => {
    const ownerKey = `${w.analysis.filePath}\0${w.owner.name}`;
    // The function that makes the call, and the functions of the composable that reach it (`open` → `fetchPage`
    // → `fetcher(…)`): a screen calling any of them runs its own instance's argument.
    const inside = (g: FunctionInfo): boolean => g !== w.owner && g.name !== "<setup>" && g.line >= w.owner.line && g.endLine <= w.owner.endLine;
    const runs = new Set([w.fn.name]);
    const fileLinks = sameFileLinks.get(w.analysis.filePath) ?? [];
    const names = fnByName(w.analysis);
    for (let grown = true, round = 0; grown && round < 6; round++) {
      grown = false;
      for (const l of fileLinks) {
        if (!runs.has(l.targetSymbol) || runs.has(l.sourceSymbol)) continue;
        const caller = names.get(l.sourceSymbol);
        if (caller && inside(caller)) (runs.add(l.sourceSymbol), (grown = true));
      }
    }
    for (const into of linksInto.get(w.analysis.filePath) ?? []) {
      if (!runs.has(into.targetSymbol)) continue;
      // A call made inside the composable itself is no screen's.
      if (into.sourceFile === w.analysis.filePath && runs.has(into.sourceSymbol)) continue;
      // The calls of the composable made in the file the nested function was reached from.
      const made = (sitesOf.get(ownerKey) ?? []).filter((x) => x.file === into.sourceFile);
      if (made.length !== 1) continue;
      const site = made[0]!;
      const arg = site.call.args?.[w.index];
      // A call passing fewer arguments than the parameter's place runs its default (`useReport()`): its stated
      // arguments end before it, or its count does.
      const passed = site.call.args?.length ?? site.call.argCount;
      const byDefault = !arg && dflt !== undefined && passed !== undefined && passed <= w.index;
      if (w.typed && !arg?.startsWith("{")) continue;
      const hit = arg ? resolveStated(site.file, site.symbol, arg, rest, w.call.line)
        : byDefault ? resolveStated(w.analysis.filePath, "<setup>", dflt, rest, w.call.line) : null;
      if (!hit) continue;
      const key = `${into.sourceFile}\0${into.sourceSymbol}\0${into.sourceLine}\0${into.callName}\0${hit.targetFile}\0${hit.targetSymbol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        sourceFile: into.sourceFile, sourceSymbol: into.sourceSymbol, sourceLine: into.sourceLine, callName: into.callName,
        targetFile: hit.targetFile, targetSymbol: hit.targetSymbol, targetLine: hit.targetLine,
        confidence: "INFERRED", strategy: "dispatch:param-arg", relation: "dispatch",
      });
    }
  };
  for (const w of wanted) {
    const head = w.call.name.split(".")[0]!;
    const rest = w.call.name.slice(head.length + 1);
    const stated: Array<{ file: string; symbol: string; text: string }> = [];
    const allSites = sitesOf.get(`${w.analysis.filePath}\0${w.owner.name}`) ?? [];
    // A spec calling the composable with a mock states nothing about the screens that run it: with a production
    // call site beside it, the production sites are the call sites (a function written only for tests keeps its own).
    const productionSites = allSites.filter((s) => !isTestFile(s.file, (analysisAt.get(s.file)?.language ?? w.analysis.language) as Language));
    const sites = productionSites.length > 0 && !isTestFile(w.analysis.filePath, w.analysis.language as Language) ? productionSites : allSites;
    let complete = sites.length > 0;
    for (const site of sites) {
      const arg = site.call.args?.[w.index];
      if (arg && (!w.typed || arg.startsWith("{"))) stated.push({ file: site.file, symbol: site.symbol, text: arg });
      else complete = false;
    }
    const param = w.owner.params[w.index]!;
    // A default naming a function (`onDone = close`), or a callback calling one (`fetcher = (p) => Api.get(p)`).
    const dflt = param.defaultValue && /^[\w$]+$/.test(param.defaultValue) ? param.defaultValue : param.defaultCallback;
    if (dflt) stated.push({ file: w.analysis.filePath, symbol: "<setup>", text: dflt });
    // Without a default, every call site must state it; with one, the sites that do and the default.
    if (stated.length === 0 || (!dflt && !complete)) {
      if (w.fn !== w.owner) instanceLinks(w, rest, dflt);
      continue;
    }
    const found = stated.map((st) => resolveStated(st.file, st.symbol, st.text, rest, w.call.line));
    const targets = new Map<string, SymbolLink>();
    for (const f of found) if (f) targets.set(`${f.targetFile}\0${f.targetSymbol}`, f);
    // With a default the sites and it may disagree too: where the composable runs it from a nested function, each
    // screen's own instance (the default for a site passing none) says more than all of them at once.
    if (found.some((f) => !f) || (targets.size > 1 && (!dflt || w.fn !== w.owner))) {
      // The call sites disagree (`useTableSort(a, onA)` in one screen, `useTableSort(b, onB)` in another):
      // each screen's own instance is what ITS call of the nested function (`sort(…)`) runs. When the
      // file holds one call of the composable, that call's arguments are the instance's.
      if (w.fn !== w.owner) instanceLinks(w, rest, dflt);
      continue;
    }
    for (const t of targets.values()) {
      const key = `${w.analysis.filePath}\0${w.fn.name}\0${w.call.line}\0${w.call.name}\0${t.targetFile}\0${t.targetSymbol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        sourceFile: w.analysis.filePath,
        sourceSymbol: w.fn.name,
        sourceLine: w.call.line,
        callName: w.call.name,
        targetFile: t.targetFile,
        targetSymbol: t.targetSymbol,
        targetLine: t.targetLine,
        confidence: "INFERRED",
        strategy: "dispatch:param-arg",
        relation: "dispatch",
      });
    }
  }
  return out;
}

/**
 * A client handed to the factory that builds what the caller uses: the screen
 * calls `clubStore.actions.updateOne(club)` on `const clubStore = useClubStore()`,
 * `useClubStore` returns `useStore("club", store, api.clubs)`, `useStore` passes
 * its `api` on to `useStoreActions(key, api)`, and the `updateOne` that factory
 * returns calls `api.updateOne(…)`. The call site resolved only to the factory
 * (`factory-via`); this follows the argument (`CallInfo.args`) through the
 * parameters it is handed on as, to the members a function of the leaf's name
 * nested in the receiving factory calls on it, and resolves each on the
 * argument where the factory was given it (`api.clubs.updateOne` → the clubs
 * client's own request). Unique per argument, three hand-offs deep.
 */
function handedClientLinks(links: readonly SymbolLink[], ctx: LinkContext): SymbolLink[] {
  type Fn = { fn: FunctionInfo; file: string; symbol: string };
  const fnAt = new Map<string, Fn>();
  const fnsIn = new Map<string, Fn[]>();
  let anyArgs = false;
  for (const a of ctx.analyses) {
    const list: Fn[] = [];
    for (const fn of a.functions) {
      const entry = { fn, file: a.filePath, symbol: fn.name };
      fnAt.set(`${a.filePath}\0${fn.name}`, entry);
      list.push(entry);
      if (!anyArgs && fn.calls.some((c) => c.args)) anyArgs = true;
    }
    fnsIn.set(a.filePath, list);
  }
  if (!anyArgs) return [];
  // What each call made in a function resolved to: `${file}\0${symbol}\0${line}\0${callName}`.
  const resolved = new Map<string, SymbolLink>();
  for (const l of links) {
    if (l.relation === "reference" || l.relation === "decorates") continue;
    resolved.set(`${l.sourceFile}\0${l.sourceSymbol}\0${l.sourceLine}\0${l.callName}`, l);
  }
  const NAME = /^[\w$]+$/;
  const CHAIN = /^[\w$]+(?:\.[\w$]+)+$/;
  /** The members functions named `leaf` nested in `at` call on its parameter `index`, through the calls handing it on. */
  const usesOf = (at: Fn, index: number, leaf: string, depth: number, seen: Set<string>): string[] => {
    const param = at.fn.params[index]?.name;
    const key = `${at.file}\0${at.symbol}\0${index}`;
    if (!param || !NAME.test(param) || depth > 3 || seen.has(key)) return [];
    seen.add(key);
    const out = new Set<string>();
    for (const inner of fnsIn.get(at.file) ?? []) {
      if (inner === at || inner.symbol !== leaf || inner.fn.line < at.fn.line || inner.fn.endLine > at.fn.endLine) continue;
      // The nested function's own parameter of that name shadows the factory's.
      if (inner.fn.params.some((p) => p.name === param)) continue;
      for (const c of inner.fn.calls) {
        const parts = c.name.split(".");
        if (parts.length === 2 && parts[0] === param && NAME.test(parts[1]!)) out.add(parts[1]!);
      }
    }
    for (const c of at.fn.calls) {
      const i = c.args?.indexOf(param) ?? -1;
      if (i < 0) continue;
      const hop = resolved.get(`${at.file}\0${at.symbol}\0${c.line}\0${c.name}`);
      const next = hop ? fnAt.get(`${hop.targetFile}\0${hop.targetSymbol}`) : undefined;
      if (next) for (const m of usesOf(next, i, leaf, depth + 1, seen)) out.add(m);
    }
    return [...out];
  };

  const out: SymbolLink[] = [];
  for (const l of links) {
    if (l.strategy !== "factory-via") continue;
    const factory = fnAt.get(`${l.targetFile}\0${l.targetSymbol}`);
    const leaf = l.callName.split(".").pop()!;
    const analysis = ctx.analysisAt.get(l.targetFile) ?? ctx.analyses.find((a) => a.filePath === l.targetFile);
    if (!factory || !analysis || !l.callName.includes(".")) continue;
    for (const c of factory.fn.calls) {
      if (!c.args) continue;
      const hop = resolved.get(`${factory.file}\0${factory.symbol}\0${c.line}\0${c.name}`);
      const next = hop ? fnAt.get(`${hop.targetFile}\0${hop.targetSymbol}`) : undefined;
      if (!next) continue;
      c.args.forEach((arg, i) => {
        // A chain the factory itself holds; its own parameter is its caller's to say.
        if (!CHAIN.test(arg) || factory.fn.params.some((p) => p.name === arg.split(".")[0])) return;
        for (const member of usesOf(next, i, leaf, 0, new Set())) {
          const link = resolveCallToDefinition(factory.file, factory.symbol, { name: `${arg}.${member}`, kind: "internal", target: null, line: c.line }, analysis, ctx);
          if (!link || link.strategy === "factory-via" || link.strategy?.startsWith("unique-global")) continue;
          out.push({ ...link, sourceFile: l.sourceFile, sourceSymbol: l.sourceSymbol, sourceLine: l.sourceLine, callName: l.callName, confidence: "INFERRED" });
        }
      });
    }
  }
  return out;
}

const twinNamesMemo = new WeakMap<readonly ClassInfo[], Set<string> | null>();

/**
 * The names a file declares more than once (`Garage::Table` and `League::Table`, two nested `Builder`s, a reopened
 * class); null for the usual file with none. Memoized per `classes` array, which the index, `classAt` and the twin
 * lookups all read.
 */
function twinClassNames(classes: readonly ClassInfo[]): Set<string> | null {
  if (classes.length < 2) return null;
  const hit = twinNamesMemo.get(classes);
  if (hit !== undefined) return hit;
  const seen = new Set<string>();
  let twins: Set<string> | null = null;
  for (const c of classes) {
    if (c.synthetic) continue;
    if (seen.has(c.name)) (twins ??= new Set()).add(c.name);
    seen.add(c.name);
  }
  twinNamesMemo.set(classes, twins);
  return twins;
}

/**
 * A map (a file's symbols, `classAt`) whose twin keys (`Table@L12`, `Table@L12.build`: one declaration of a class name
 * a file declares twice) answer `get` and `has` but are never enumerated, so every pass that walks it sees each name
 * once. Every lookup of a type reference's `typeName` goes through `get`/`has` (over a hundred sites), which is why the
 * twin keys answer there rather than in a map only the twin-aware callers read. Only a run or file that holds a twin
 * builds this class; every other map is a plain `Map`, so the common `get`/`has` stays the builtin.
 */
class TwinKeyedMap<V> extends Map<string, V> {
  readonly twin = new Map<string, V>();
  /**
   * The members of a nested class under its qualified path (`Garage.Car.Builder.build`), as `ownerIndex` states the
   * path: a call written through the path finds the member by key. Answered by `get` and `has` like a twin's key, never
   * enumerated; the plain `Builder.build` keys keep the last namesake's.
   */
  readonly qualified = new Map<string, V>();
  /**
   * The nested classes themselves by qualified path (`Garage.Car.Builder`), answered by no `get`: `Garage.Car` as a key
   * also reads as a member `Car` of `Garage`, which a lookup of a bare name inside `Garage` must not take for one.
   */
  readonly nestedClasses = new Map<string, V>();
  override get(key: string): V | undefined {
    return super.get(key) ?? (key.includes("@L") ? this.twin.get(key) : this.qualified.size > 0 ? this.qualified.get(key) : undefined);
  }
  override has(key: string): boolean {
    return super.has(key) || (key.includes("@L") ? this.twin.has(key) : this.qualified.size > 0 && this.qualified.has(key));
  }
}

/** Marks a class key that names one declaration of a twin (`Table@L12`); never a source spelling. */
const TWIN_KEY = /@L\d+(?=\.|$)/g;

/** A twin's key: the name and the line it is declared on. */
function classKey(cls: ClassInfo): string {
  return `${cls.name}@L${cls.line}`;
}

/** The key a type reference gives `cls` of `classes`: its own where the file declares the name twice, else the name. */
function classKeyIn(classes: readonly ClassInfo[], cls: ClassInfo): string {
  return twinClassNames(classes)?.has(cls.name) ? classKey(cls) : cls.name;
}

/** A symbol as the links spell it: a twin's key (`Table@L12.build`) is the class name. */
function plainSymbol(symbol: string): string {
  return symbol.includes("@L") ? symbol.replace(TWIN_KEY, "") : symbol;
}

/**
 * The one declaration of `name` in `file` that a path index (`typePaths`) lists at a path: the class of `classes`
 * (that file's) declared on the line the entry states. Undefined where the path lists none of the file's or two (a
 * class reopened at that path), so the plain name stands.
 */
function twinAtPath(decls: ReadonlyArray<{ file: string; name: string; line?: number }>, file: string, name: string, classes: readonly ClassInfo[]): ClassInfo | undefined {
  const here = decls.filter((d) => d.file === file && d.name === name);
  return here.length === 1 && here[0]!.line !== undefined ? classes.find((c) => c.name === name && c.line === here[0]!.line) : undefined;
}

/** The overloads of `prev`'s name with `method` added, in declaration order (the first starts the list). */
function addOverload(prev: SymbolDef, method: FunctionInfo): OverloadEntry[] {
  const overloads = (prev.overloads ??= [prev.first ?? { arity: -1, ...(prev.generic ? { generic: prev.generic } : {}) }]);
  overloads.push(overloadEntry(method));
  return overloads;
}

/**
 * Register one method of `cls` in `defs` under `${keyPrefix}.${method.name}`: the class-level member beside an instance
 * one of its name goes to `${keyPrefix}.self.<name>`, an explicit interface implementation never displaces the class's
 * own member, and overloads fold their return types. The def is named `${cls.name}.<name>`, whatever the key prefix.
 * Returns the def it stored under the qualified key (undefined when it stored none there).
 */
function registerMethod(defs: Map<string, SymbolDef>, keyPrefix: string, cls: ClassInfo, method: FunctionInfo): SymbolDef | undefined {
  const key = `${keyPrefix}.${method.name}`;
  const name = `${cls.name}.${method.name}`;
  const seen = defs.get(key);
  // What an explicit interface implementation stored first is not an overload of the class's own member.
  const prev = seen?.explicitOnly && !method.explicitInterface ? undefined : seen;
  // A class-level member beside an instance one of its name (a Kotlin companion's `foo` and the
  // class's own): the instance one answers `x.foo()`, the class-level one `X.foo()` (`X.self.foo`).
  if (method.classLevel && prev && !prev.classLevel && prev.line !== method.line) {
    defs.set(`${keyPrefix}.self.${method.name}`, { name, line: method.line, endLine: method.endLine, classLevel: true });
    return undefined;
  }
  // An explicit interface implementation shares its name with the class's own member: the member a
  // class-typed receiver reaches is the latter, whichever line comes first.
  if (method.explicitInterface && prev && !prev.explicitOnly) return undefined;
  // A Rust trait-impl method beside an inherent one of the same name: a concrete receiver reaches the inherent.
  // Two trait twins of the same name: keep the first, mark it AMBIGUOUS (argument types are not told apart).
  if (method.traitImpl && prev && !prev.explicitOnly) {
    if (prev.traitImpl) prev.traitAmbiguous = true;
    return undefined;
  }
  const def: SymbolDef = {
    name,
    line: method.line,
    endLine: method.endLine,
    ...(method.explicitInterface ? { explicitOnly: true as const } : {}),
    ...(method.traitImpl ? { traitImpl: true as const } : {}),
    ...(method.visibility === "private" && (!prev || prev.privateMember) ? { privateMember: true as const } : {}),
    returnType: overloadReturn(prev, method.returnType),
    ...(method.declaredReturnType && !prev ? { declaredReturn: method.declaredReturnType } : {}),
    ...(method.generic && !prev ? { generic: method.generic } : {}),
    ...(!prev ? { first: overloadEntry(method) } : {}),
    ...(prev ? { overloads: addOverload(prev, method) } : {}),
    ...(method.classLevel && (!prev || prev.classLevel) ? { classLevel: true as const } : {}),
    ...(method.returnsInstance && (!prev || prev.returnsInstance) ? { returnsInstance: true as const } : {}),
  };
  defs.set(key, def);
  return def;
}

/** A property read through its accessor method (`property Points read GetPoints`): the property's name answers with that method, so a read or call of it lands there. */
function registerReadAccessors(defs: Map<string, SymbolDef>, keyPrefix: string, cls: ClassInfo): void {
  for (const prop of cls.properties ?? []) {
    if (!prop.readAccessor) continue;
    const accessor = defs.get(`${keyPrefix}.${prop.readAccessor}`);
    const key = `${keyPrefix}.${prop.name}`;
    if (accessor && !defs.has(key)) defs.set(key, accessor);
  }
}

/**
 * The classes of `analysis` that are nested (inside another class, a function, or a namespace or module a plugin states),
 * each with its qualified path as `ownerIndex` reads it (`Garage.Car.Builder`); undefined where none is. A top-level class
 * has no path of its own: its name is its key.
 */
function nestedClassPaths(analysis: FileAnalysis): Map<ClassInfo, string> | undefined {
  const classes = analysis.classes;
  if (classes.length === 0 || (classes.length === 1 && !classes[0]!.owner && !classes[0]!.idPath)) return undefined;
  const index = ownerIndex(analysis);
  if (!index.nested) return undefined;
  let found: Map<ClassInfo, string> | undefined;
  for (const cls of classes) {
    if (cls.synthetic) continue;
    const path = index.classSymbol(cls.name, cls.line);
    if (path !== cls.name) (found ??= new Map()).set(cls, path);
  }
  return found;
}

/**
 * The symbol index, with per file the bare names it has no entry for because several unrelated classes of the file declare
 * them (still counted as declarations by the leaf catalog).
 */
class SymbolIndexMap extends Map<string, Map<string, SymbolDef>> {
  readonly several = new Map<string, Set<string>>();
}

/** The index without `files`, keeping what it states of the others (their several-declarer names). */
function withoutFiles(index: Map<string, Map<string, SymbolDef>>, files: ReadonlySet<string>): Map<string, Map<string, SymbolDef>> {
  const copy = new SymbolIndexMap();
  for (const [file, syms] of index) {
    if (files.has(file)) continue;
    copy.set(file, syms);
    const several = index instanceof SymbolIndexMap ? index.several.get(file) : undefined;
    if (several) copy.several.set(file, several);
  }
  return copy;
}

/** Whether `file`'s index has no bare entry for `name` because several unrelated classes of the file declare it. */
function severalDeclared(index: Map<string, Map<string, SymbolDef>>, file: string, name: string): boolean {
  return index instanceof SymbolIndexMap && !!index.several.get(file)?.has(name);
}

/**
 * Where two or more classes of `file` declare `leaf` (so the file has no bare entry for it) and the call writes a class path
 * before its first call (`parts`: `League.Club.builder().name(n).build`): the declarer nested directly under the longest
 * written path that names a class of the file, or exactly that class's own member (`ownOnly`: only that member). Two equally near declarers, or none, is none (classes are told apart by their lines: a nested class lies inside its owner's).
 */
function declarerUnderWrittenPath(ctx: LinkContext, file: string, syms: Map<string, SymbolDef>, parts: string[], leaf: string, ownOnly = false): SymbolDef | undefined {
  const written: string[] = [];
  for (const part of parts) {
    if (!/^\w+$/.test(part)) break;
    written.push(part);
  }
  if (written.length > 0 && written[written.length - 1] === leaf && written.length === parts.length) written.pop();
  const classes = analysisByFileOf(ctx).get(file)?.classes ?? [];
  for (let n = written.length; n >= 1; n--) {
    // A path the file indexes (`Club.Kit` for a `Kit` nested in `Club`): the class at the longest written tail that is one, and its own member.
    if (ownOnly && syms instanceof TwinKeyedMap) {
      for (let from = 0; from < n - 1; from++) {
        const path = written.slice(from, n).join(".");
        if (syms.nestedClasses.has(path)) {
          const own = syms.qualified.get(`${path}.${leaf}`);
          if (own) return own;
        }
      }
    }
    // The written name is a class's own, or the last segment of a namespaced one a module alias shortens (`alias A.B.Modal`).
    const named = written[n - 1]!;
    const head = ctx.classAt.get(memberKey(file, named)) ?? classNamedBySuffix(ctx, file, classes, named);
    if (!head) continue;
    const exact = syms.get(`${head.name}.${leaf}`);
    if (exact) return exact;
    // Own member only: the nearest written class that names the leaf is not the call's when it does not own it.
    if (ownOnly) return undefined;
    const memo = (ctx.memos.writtenPathDeclarer ??= new Map());
    const memoKey = `${file}\0${head.name}@${head.line}\0${leaf}`;
    if (memo.has(memoKey)) return memo.get(memoKey) ?? undefined;
    // The declarers inside the head, then for each how many classes of the file lie between it and the head.
    const inside = classes.filter((c) => c !== head && c.line >= head.line && c.endLine <= head.endLine);
    let best: SymbolDef | undefined;
    let bestDepth = Infinity;
    let tied = false;
    for (const cls of inside) {
      const def = syms.get(`${cls.name}.${leaf}`);
      if (!def) continue;
      const depth = inside.filter((o) => o !== cls && o.line <= cls.line && cls.endLine <= o.endLine).length;
      if (depth < bestDepth) { best = def; bestDepth = depth; tied = false; } else if (depth === bestDepth) tied = true;
    }
    const found = tied ? undefined : best;
    memo.set(memoKey, found ?? null);
    return found;
  }
  return undefined;
}

/**
 * Where `file` declares the class a call writes before its member twice (`Cup.Club` and `Cup.Kit.Club`: a namespace or a
 * nesting holds the second), the member of the twin at the written path (`Cup.Club.make`): the twin whose id path (its
 * owners and name) the written class path ends with, the longest such; else the one sharing the most trailing segments
 * with it. Undefined when the file holds no twin of the name, the path is not all names, or two twins tie (a reopened class).
 */
function twinUnderWrittenPath(ctx: LinkContext, file: string, syms: Map<string, SymbolDef>, parts: string[], leaf: string): SymbolDef | undefined {
  if (!(syms instanceof TwinKeyedMap) || parts.length < 2) return undefined;
  const written = parts.slice(0, -1);
  if (!written.every((p) => /^\w+$/.test(p))) return undefined;
  const name = written[written.length - 1]!;
  const analysis = analysisByFileOf(ctx).get(file);
  if (!analysis || !twinClassNames(analysis.classes)?.has(name)) return undefined;
  const memo = (ctx.memos.twinOwnerIndex ??= new Map());
  let ix = memo.get(file);
  if (!ix) memo.set(file, (ix = ownerIndex(analysis)));
  let best: SymbolDef | undefined;
  let bestScore = -1;
  let tied = false;
  for (const cls of analysis.classes) {
    if (cls.name !== name || cls.synthetic) continue;
    const def = syms.get(`${classKey(cls)}.${leaf}`);
    if (!def) continue;
    const path = ix.classSymbol(cls.name, cls.line).split(".");
    let shared = 0;
    while (shared < path.length && shared < written.length && path[path.length - 1 - shared] === written[written.length - 1 - shared]) shared++;
    // A path the written one ends with outranks one it only partly spells.
    const score = (shared === path.length ? path.length + written.length : 0) + shared;
    if (score > bestScore) { best = def; bestScore = score; tied = false; } else if (score === bestScore) tied = true;
  }
  return tied ? undefined : best;
}

/** The one class of `file` whose namespaced name ends in `.name` or `::name` (a module alias shortens it); several or none: undefined. */
function classNamedBySuffix(ctx: LinkContext, file: string, classes: readonly ClassInfo[], name: string): ClassInfo | undefined {
  const memo = (ctx.memos.classBySuffix ??= new Map());
  const key = `${file}\0${name}`;
  if (memo.has(key)) return memo.get(key);
  const ends = classes.filter((c) => c.name.endsWith(`.${name}`) || c.name.endsWith(`::${name}`));
  const found = ends.length === 1 ? ends[0] : undefined;
  memo.set(key, found);
  return found;
}

/**
 * For the classes of one file, a lookup of every class a class descends from (through `extends`, and `implements` of an
 * interface the file declares), transitively; built once per file, whatever the order the classes are declared in.
 */
function familyAncestors(classes: readonly ClassInfo[]): (cls: string) => Set<string> {
  const interfaces = new Set(classes.filter((c) => c.kind === "interface").map((c) => c.name));
  const byName = new Map<string, ClassInfo>();
  for (const c of classes) if (!byName.has(c.name)) byName.set(c.name, c);
  const parents = new Map<string, string[]>();
  for (const c of classes) {
    const list = parents.get(c.name) ?? [];
    if (c.extends) list.push(bareClassName(c.extends));
    for (const i of c.implements) if (interfaces.has(bareClassName(i))) list.push(bareClassName(i));
    parents.set(c.name, list);
  }
  // A type that has every method of an interface of the file answers to it where the language states no `implements`
  // (Go's implicit interfaces): the interface is one more ancestor.
  const methodNames = new Map<ClassInfo, Set<string>>();
  for (const iface of classes) {
    if (iface.kind !== "interface" || iface.methods.length === 0) continue;
    const wanted = iface.methods.map((m) => m.name);
    for (const c of classes) {
      if (c === iface || c.kind === "interface" || c.name === iface.name) continue;
      let has = methodNames.get(c);
      if (!has) methodNames.set(c, (has = new Set(c.methods.map((m) => m.name))));
      if (wanted.every((n) => has!.has(n))) parents.get(c.name)?.push(iface.name);
    }
  }
  const memo = new Map<string, Set<string>>();
  return (cls) => {
    let up = memo.get(cls);
    if (up) return up;
    up = new Set();
    // A class nested in another stands under it: the owner's member is the one the name means from outside.
    const own = byName.get(cls);
    const todo = [...(parents.get(cls) ?? [])];
    if (own) for (const o of classes) if (classEncloses(o, own)) todo.push(o.name);
    while (todo.length > 0) {
      const next = todo.pop()!;
      if (up.has(next) || next === cls) continue;
      up.add(next);
      todo.push(...(parents.get(next) ?? []));
      const outer = byName.get(next);
      if (outer) for (const o of classes) if (classEncloses(o, outer)) todo.push(o.name);
    }
    memo.set(cls, up);
    return up;
  };
}

/** A free function's symbol entry; `prev` is the entry an earlier declaration of the name left (overloads). */
function functionDef(analysis: FileAnalysis, fn: FunctionInfo, prev?: SymbolDef): SymbolDef {
  const through = prev ? -1 : passThroughIndex(fn);
  const element = prev || through >= 0 ? -1 : passElementIndex(fn, pluginFor(analysis.language)?.collectionElementOf);
  return {
    name: fn.name,
    line: fn.line,
    endLine: fn.endLine,
    returnType: overloadReturn(prev, fn.returnType),
    ...(fn.declaredReturnType && !prev ? { declaredReturn: fn.declaredReturnType } : {}),
    ...(fn.returnsModule && !prev ? { returnsModule: fn.returnsModule } : {}),
    ...(fn.generic && !prev ? { generic: fn.generic } : {}),
    ...(through >= 0 ? { passesThrough: through } : {}),
    ...(element >= 0 ? { passesElement: element } : {}),
  };
}

/**
 * Build a per-file symbol index from all analyses.
 * Maps filePath → Map<symbolName → SymbolDef>
 */
function buildSymbolIndex(
  analyses: FileAnalysis[],
): Map<string, Map<string, SymbolDef>> {
  const index = new SymbolIndexMap();

  for (const analysis of analyses) {
    // A file that declares a class name twice also holds that name's declarations (`twinDefs`, below).
    const twins = twinClassNames(analysis.classes);
    // A nested class's qualified path, where the file's lines or its plugin state one (`ownerIndex`); a file that nests nothing has none.
    const nestedPaths = nestedClassPaths(analysis);
    const fileSymbols: Map<string, SymbolDef> = twins || nestedPaths ? new TwinKeyedMap<SymbolDef>() : new Map<string, SymbolDef>();

    // Functions (a test case a harness runs is no target of a call, for a language that says so)
    const casesAreNoTarget = testCasesAreNoLinkTarget(analysis.language);
    const caseNames = new Set<string>();
    for (const fn of analysis.functions) {
      if (casesAreNoTarget && fn.testCase?.kind === "case") {
        caseNames.add(fn.name);
        continue;
      }
      const prev = fileSymbols.get(fn.name);
      fileSymbols.set(fn.name, functionDef(analysis, fn, prev));
    }

    // Class methods (store both qualified and unqualified names). A schema's
    // classes (an API contract's messages, a SQL table, a Prisma model) are
    // data shapes no call runs or constructs: no strategy may land on one.
    const schemaClasses = declaresSchemaTypes(analysis.language) ? new Set(analysis.classes.map((c) => c.name)) : null;
    // The bare-name entries set from a method, and the classes behind each: a name two differently named classes
    // declare has no bare entry (which one a call means is not known; the first declared is no answer).
    const bareFromMethod = new Map<string, SymbolDef>();
    // The classes behind each bare method name: the first one as a string, a Set once a second one declares it.
    const declarers = new Map<string, string | Set<string>>();
    for (const cls of schemaClasses ? [] : analysis.classes) {
      // The class itself
      fileSymbols.set(cls.name, {
        name: cls.name,
        line: cls.line,
        endLine: cls.endLine,
      });

      for (const method of cls.methods) {
        const def = registerMethod(fileSymbols, cls.name, cls, method);
        if (!def) continue;
        // Also store unqualified as fallback (if not already taken by a function). A constructor
        // its name does not mark (Dart's `Event.openPage`) is reached through its type only: by its
        // bare name it would be a candidate for every `x.openPage()` on a value.
        const bare = fileSymbols.get(method.name);
        if (!method.isConstructor) {
          const owned = declarers.get(method.name);
          if (owned === undefined) declarers.set(method.name, cls.name);
          else if (typeof owned === "string") { if (owned !== cls.name) declarers.set(method.name, new Set([owned, cls.name])); }
          else owned.add(cls.name);
        }
        if ((!bare || (bare.explicitOnly && !method.explicitInterface && bare.name === def.name)) && !method.isConstructor) {
          const entry: SymbolDef = {
            name: def.name,
            line: method.line,
            endLine: method.endLine,
            ...(method.explicitInterface ? { explicitOnly: true as const } : {}),
          };
          fileSymbols.set(method.name, entry);
          bareFromMethod.set(method.name, entry);
        }
      }
      registerReadAccessors(fileSymbols, cls.name, cls);
    }

    // A class the file declares twice (`Garage::Table`, `League::Table`; two nested `Builder`s) is also keyed by its own
    // declaration (`classKey`): a type reference that names one twin lands on that twin's members. The plain
    // `Class.member` keys above keep the last twin's, which is what a reference by name alone has always reached.
    // The twin's members are registered as the plain ones are, accessors included, but with no bare-name entry: a bare
    // member name belongs to the plain keys, where the last twin already answers it.
    if (twins && !schemaClasses && fileSymbols instanceof TwinKeyedMap) {
      const twinDefs = fileSymbols.twin;
      for (const cls of analysis.classes) {
        if (!twins.has(cls.name)) continue;
        const key = classKey(cls);
        twinDefs.set(key, { name: cls.name, line: cls.line, endLine: cls.endLine });
        for (const method of cls.methods) registerMethod(twinDefs, key, cls, method);
        registerReadAccessors(twinDefs, key, cls);
      }
    }

    // A nested class (`Garage.Car.Builder`) is also keyed by its qualified path: its members, as the twin keys hold them, and the class apart.
    if (nestedPaths && !schemaClasses && fileSymbols instanceof TwinKeyedMap) {
      const qualifiedDefs = fileSymbols.qualified;
      for (const [cls, path] of nestedPaths) {
        fileSymbols.nestedClasses.set(path, { name: cls.name, line: cls.line, endLine: cls.endLine });
        for (const method of cls.methods) registerMethod(qualifiedDefs, path, cls, method);
        registerReadAccessors(qualifiedDefs, path, cls);
      }
    }

    // Exports (fill in symbols not already captured by functions/methods)
    const exported = new Set<string>();
    for (const exp of analysis.exports) {
      if (!fileSymbols.has(exp.name) && !schemaClasses?.has(exp.name) && !caseNames.has(exp.name)) {
        exported.add(exp.name);
        fileSymbols.set(exp.name, {
          name: exp.name,
          line: exp.line,
          endLine: exp.line,
          ...(exp.kind === "re-export" ? { reexport: true } : {}),
        });
      }
    }

    // A class that descends (extends, or implements an interface of the file) from another declarer overrides its member:
    // the base's is the one the name means. Only unrelated declarers make the name ambiguous.
    let ancestors: ((cls: string) => Set<string>) | undefined;
    for (const [name, def] of bareFromMethod) {
      const owners = declarers.get(name);
      if (!owners || typeof owners === "string" || fileSymbols.get(name) !== def) continue;
      ancestors ??= familyAncestors(analysis.classes);
      let unrelated = 0;
      let root = "";
      for (const owner of owners) {
        const up = ancestors(owner);
        let derived = false;
        for (const u of up) if (u !== owner && owners.has(u)) { derived = true; break; }
        if (!derived) { unrelated++; root = owner; }
      }
      // One family: the entry is the root's member, even where a subclass was declared first.
      const rootDef = unrelated === 1 ? fileSymbols.get(`${root}.${name}`) : undefined;
      if (rootDef && def.name !== rootDef.name) fileSymbols.set(name, { name: rootDef.name, line: rootDef.line, endLine: rootDef.endLine });
      if (unrelated > 1) {
        fileSymbols.delete(name);
        const set = index.several.get(analysis.filePath);
        if (set) set.add(name); else index.several.set(analysis.filePath, new Set([name]));
      }
    }

    // An exported module-level alias (`export const s = attrs`) forwards to
    // another definition, as a re-export does (`forwardedDefinition` follows
    // it); one that is not exported is no symbol of its own.
    for (const alias of analysis.nameAliases ?? []) {
      const own = fileSymbols.get(alias.name);
      if (own && exported.has(alias.name)) fileSymbols.set(alias.name, { ...own, reexport: true });
    }

    index.set(analysis.filePath, fileSymbols);
  }

  return index;
}

/** The methods of a class written inside another of its methods (an anonymous instance's override): one sweep by start line. */
function enclosedMethods(cls: ClassInfo): ReadonlySet<FunctionInfo> {
  const out = new Set<FunctionInfo>();
  if (cls.methods.length < 2) return out;
  const byLine = [...cls.methods].sort((x, y) => x.line - y.line);
  let reach = -Infinity;
  for (let k = 0; k < byLine.length; ) {
    // Methods starting on one line are not inside each other: test the group against the earlier ones, then widen.
    let j = k;
    while (j < byLine.length && byLine[j]!.line === byLine[k]!.line) j++;
    for (let g = k; g < j; g++) if (byLine[g]!.endLine <= reach) out.add(byLine[g]!);
    for (let g = k; g < j; g++) reach = Math.max(reach, byLine[g]!.endLine);
    k = j;
  }
  return out;
}

/**
 * The type parameters whose placeholders an overload's parameters may write: its class's (`typeParameters`, or the names a
 * plugin without generic substitution states, but not where a ranked language binds them by position) and its own.
 */
function typeParametersOf(fn: FunctionInfo, owner: ClassInfo | undefined, ranked: Ranking | undefined, outerNames?: readonly string[]): ReadonlySet<string> | undefined {
  const names = [...(owner?.typeParameters ?? (ranked ? [] : owner?.typeParameterNames ?? [])), ...(outerNames ?? []), ...(fn.typeParameterNames ?? [])];
  return names.length > 0 ? new Set(names) : undefined;
}

/**
 * The key of a variadic parameter's element type (`Object... args` → `object`) and of the array it is typed as (`String[]`);
 * the element null for a type parameter the overload's class or method binds.
 */
function variadicTail(o: { params: readonly ParamInfo[]; typeParameters?: ReadonlySet<string> }, typeKey: (t: string) => string): { tail: string | null; tailArray?: string } {
  const written = o.params.find((p) => p.variadic)?.type?.trim().replace(/\?$/, "") ?? "";
  // The element of the array a language types the parameter as (`String[]`, Scala `String*`).
  const element = written.replace(/(?:\[\]|\*|\.\.\.)$/, "");
  return element && !o.typeParameters?.has(element) ? { tail: typeKey(element), tailArray: typeKey(`${element}[]`) } : { tail: null };
}

/** The hierarchy with the language's value supertypes (`calls.valueSupertypes`), where it states them; memoized per hook. */
const valueSupertypeHierarchies = new WeakMap<object, WeakMap<TypeHierarchy, TypeHierarchy>>();
function typesWithValueSupertypes(types: TypeHierarchy, calls: { valueSupertypes?(valueKey: string): readonly string[] | undefined } | undefined): TypeHierarchy {
  const hook = calls?.valueSupertypes;
  if (!calls || !hook) return types;
  let byTypes = valueSupertypeHierarchies.get(calls);
  if (!byTypes) valueSupertypeHierarchies.set(calls, (byTypes = new WeakMap()));
  let wrapped = byTypes.get(types);
  if (!wrapped) byTypes.set(types, (wrapped = { ancestors: (t) => types.ancestors(t), valueSupertypes: (k) => hook.call(calls, k) }));
  return wrapped;
}

/**
 * Point each link to an overloaded method at the overload the call can mean.
 * The symbol index keys `Class.method` once, so every overload's call landed
 * on the last one declared: with `save(Order)` and `save(Order, boolean)`,
 * `svc.save(o)` showed the second body. The call's argument count
 * (`CallInfo.argCount`) picks the one overload whose arity accepts it —
 * required parameters up to all of them, any number past a variadic one.
 * Where several do, the arguments' kinds (`CallInfo.argKinds`: a literal,
 * `new X(…)`, a class literal, a typed variable, a lambda's shape) are scored
 * against each overload's declared parameter types, folded to the same keys by
 * the plugin's `calls.overloadTypeKey` — `new NotFound(Club.class, id)` is the
 * `(Class, Object)` constructor, not `(String, Throwable)`. When neither tells
 * (no kinds, a tie), the link rests on one of the tied overloads (where it was, else the first declared)
 * (`overloadsFit` = how many, confidence `AMBIGUOUS`), never on a body outside
 * them. A call no overload's arity accepts links to nothing wherever the plugin
 * states parameters (an extension method also takes its receiver as the first
 * argument). Returns the links whose
 * target is overloaded (whose `targetLine` tells which overload they reach).
 */
function pickOverloads(links: SymbolLink[], analyses: readonly FileAnalysis[], analysisAt: ReadonlyMap<string, FileAnalysis>, ctx?: LinkContext): Set<SymbolLink> {
  const touched = new Set<SymbolLink>();
  type Overload = { file: string; line: number; stated: boolean; receiver: boolean; min: number; max: number; params: ParamInfo[]; variadic: boolean; typeKey?: (t: string) => string; strict?: boolean; ranked?: Ranking; specializedOn?: string[]; requiresTemplateArgs?: true; templateKinds?: NonNullable<FunctionInfo["templateParameterKinds"]>; explicit?: boolean; typeParameters?: ReadonlySet<string>; classParameters?: readonly string[]; owner?: string; span?: [number, number]; /** Written inside another method of its class (an anonymous instance's override in a factory). */ enclosed?: true };
  const overloads = new Map<string, Overload[]>();
  /** `${file}\0${name}\0${line}` → the namesakes nested in another function that start on that line (a minified file; the columns are stated on each): the group's own twins on the line are in `overloads`. */
  const sameLineNested = new Map<string, Array<{ min: number; max: number; receiver: boolean }>>();
  // `${file}\0${Class}` → the symbol its constructors share (`Club.constructor`, `Garage.Garage`): a call
  // naming the class (`Club(3)`, `new Garage(4)`) reaches one of them, whether its link names the class or one.
  const ctorsOf = new Map<string, string>();
  const add = (file: string, name: string, fn: FunctionInfo, typeKey: ((t: string) => string) | undefined, strict?: boolean, flags?: { ranked?: Ranking; explicit?: boolean }, owner?: ClassInfo, enclosed?: boolean, outerNames?: readonly string[]): void => {
    const params = fn.params.filter((p) => !p.isReceiver);
    const variadic = !!fn.variadic || params.some((p) => p.variadic);
    const { min, max } = arityOf(params, fn.variadic);
    const generics = typeParametersOf(fn, owner, flags?.ranked, outerNames);
    const key = `${file}\u0000${name}`;
    let list = overloads.get(key);
    if (!list) overloads.set(key, (list = []));
    list.push({ file, line: fn.line, stated: params.length > 0, receiver: fn.params.some((p) => p.isReceiver), min, max, params, variadic, typeKey, ...(strict ? { strict } : {}),
      ...(flags?.ranked ? { ranked: flags.ranked } : {}),
      ...(flags?.explicit ? { explicit: true } : {}),
      ...(enclosed ? { enclosed: true as const } : {}),
      ...(fn.specializedOn ? { specializedOn: fn.specializedOn } : {}),
      ...(fn.requiresTemplateArgs ? { requiresTemplateArgs: true as const } : {}),
      ...(fn.templateParameterKinds ? { templateKinds: fn.templateParameterKinds } : {}),
      ...(generics ? { typeParameters: generics } : {}),
      // A class template that states its parameter names only (C++): the receiver's declared type binds them by position.
      ...(flags?.ranked && owner?.typeParameterNames?.length && !owner.typeParameters?.length ? { classParameters: owner.typeParameterNames, owner: owner.name } : {}),
      // A class name the file declares twice (nested `Builder`s): the overloads of one are not the other's.
      ...(owner && twinClasses?.has(owner.name) ? { span: [owner.line, owner.endLine] as [number, number] } : {}) });
  };
  let twinClasses: Set<string> | undefined;
  /** The functions an anonymous function's body holds (`FunctionInfo.localTo`), by file, name and line: a link onto one is that scope's, no overload's pick. */
  const scopeBound = new Set<string>();
  for (const a of analyses) {
    const calls = pluginFor(a.language)?.calls;
    // A second definition is no overload where the language has none (a TS overload signature, a typing stub).
    if (calls?.noOverloads) continue;
    const typeKey = calls?.overloadTypeKey;
    const strict = calls?.strictArity;
    const flags = calls?.conversionRanks || calls?.explicitSpecializations ? { ranked: rankingOf(calls), explicit: calls.explicitSpecializations } : undefined;
    // A function nested in another is its own scope's, never an overload of a namesake elsewhere in the file.
    const names = new Set<string>();
    const twins = a.functions.some((fn) => names.size === names.add(fn.name).size);
    const nesting = twins ? callableNesting(a) : null;
    const seenClasses = new Set<string>();
    twinClasses = undefined;
    for (const cls of a.classes) if (seenClasses.size === seenClasses.add(cls.name).size) (twinClasses ??= new Set()).add(cls.name);
    for (const fn of a.functions) {
      if (fn.localTo) scopeBound.add(`${a.filePath}\u0000${fn.name}\u0000${fn.line}`);
      if (!nesting?.get(fn)?.parent) add(a.filePath, fn.name, fn, typeKey, strict, flags);
      // A nested namesake is a candidate of its own line (a link names a line): its arity is no other scope's overload's.
      else {
        const key = `${a.filePath}\u0000${fn.name}\u0000${fn.line}`;
        const { min, max } = arityOf(fn.params.filter((p) => !p.isReceiver), fn.variadic);
        (sameLineNested.get(key) ?? sameLineNested.set(key, []).get(key)!).push({ min, max, receiver: fn.params.some((p) => p.isReceiver) });
      }
    }
    // A class nested in a generic one (a Java inner class over the outer `T`) writes the outer parameters as placeholders too.
    const generic = a.classes.filter((c) => (c.typeParameters ?? c.typeParameterNames)?.length);
    for (const cls of a.classes) {
      const enclosed = enclosedMethods(cls);
      const outerNames = generic.length > 0 && !flags?.ranked
        ? generic.filter((g) => g !== cls && g.line <= cls.line && cls.endLine <= g.endLine).flatMap((g) => g.typeParameters ?? g.typeParameterNames ?? [])
        : undefined;
      for (const m of cls.methods) add(a.filePath, `${cls.name}.${m.name}`, m, typeKey, strict, flags, cls, enclosed.has(m), outerNames);
      const ctor = cls.methods.find((m) => isConstructor(m, cls));
      if (ctor) ctorsOf.set(`${a.filePath}\u0000${cls.name}`, `${cls.name}.${ctor.name}`);
    }
  }
  // A lone definition is kept only where its arity is checked (`strictArity`): a call it cannot accept reaches nothing.
  for (const [key, list] of overloads) if (list.length < 2 && !list[0]!.strict) overloads.delete(key);
  if (overloads.size === 0) return touched;
  const unfit = new Set<SymbolLink>();

  // The argument count and kinds of the call behind a link, with the function and class it is made from (whose
  // parameters, locals and fields type a variable argument). Read from the link's own file, one file's calls at a
  // time and only for the files a link into an overloaded symbol comes from.
  type Site = { call: CallInfo; fn: FunctionInfo; cls: ClassInfo | null; file: string; /** The callable whose scope types the call, where a route's body made it. */ typing?: string; /** With `typing`: the names the route's own body binds. */ routeNames?: ReadonlySet<string> };
  const sitesOf = new Map<string, Map<string, Site[]>>();
  /** Every distinct call of `callName` on `line`: a link names a line, not a column, so two calls there are both its candidates. */
  const sitesAt = (file: string, line: number, callName: string): Site[] => {
    let sites = sitesOf.get(file);
    if (!sites) {
      sites = new Map();
      const record = (fn: FunctionInfo, cls: ClassInfo | null): void => {
        for (const call of fn.calls) {
          if (call.argCount === undefined) continue;
          const key = `${call.line}\u0000${call.name}`;
          const had = sites!.get(key) ?? sites!.set(key, []).get(key)!;
          const same = (h: Site) => h.call.argCount === call.argCount && h.call.argKinds?.join() === call.argKinds?.join() && h.call.templateArgs?.join() === call.templateArgs?.join();
          if (!had.some(same)) had.push({ call, fn, cls, file });
        }
      };
      const a = analysisAt.get(file);
      if (a) {
        for (const fn of a.functions) record(fn, null);
        for (const cls of a.classes) for (const m of cls.methods) record(m, cls);
      }
      sitesOf.set(file, sites);
    }
    return sites.get(`${line}\u0000${callName}`) ?? [];
  };
  /**
   * A call of a route's body (`link.sourceSymbol` `route:…`) reads the enclosing callable's calls, and types its variable
   * arguments by that callable's scope with the route's own bindings first (`RouteInfo.localTypes`): the callable's list is
   * flat, so a name every case of a handler binds would take the first case's type in all of them.
   */
  const routeSite = (site: Site, link: SymbolLink): Site => {
    if (!link.sourceSymbol.startsWith("route:")) return site;
    const analysis = analysisAt.get(link.sourceFile);
    let bySymbol = routesBySymbol.get(link.sourceFile);
    if (!bySymbol) {
      routesBySymbol.set(link.sourceFile, (bySymbol = new Map()));
      for (const r of analysis?.routes ?? []) (bySymbol.get(routeSymbolName(r)) ?? bySymbol.set(routeSymbolName(r), []).get(routeSymbolName(r))!).push(r);
    }
    // The route of that name that starts last at or before the call's line.
    let route: RouteInfo | undefined;
    for (const r of bySymbol.get(link.sourceSymbol) ?? []) if (r.line <= link.sourceLine && (!route || r.line >= route.line)) route = r;
    const scope = analysis && route ? callableAtLine(analysis, route.line) : null;
    if (!analysis || !route || !scope) return site;
    const own = route.localTypes ?? [];
    const names = new Set(own.map((l) => l.name));
    return { ...site, typing: scope, routeNames: names, fn: { ...site.fn, localTypes: [...own, ...(site.fn.localTypes ?? []).filter((l) => !names.has(l.name))] } };
  };
  const routesBySymbol = new Map<string, Map<string, RouteInfo[]>>();
  let hierarchy: TypeHierarchy | null = null;
  const typesOf = (): TypeHierarchy => (hierarchy ??= projectTypeHierarchy(analyses));
  let lambdaTarget: ((name: string) => boolean | null) | undefined;
  // A parameter or variable typed by an alias (`typedef uint32_t Address`) is keyed by what the alias stands for.
  let aliases: ReturnType<typeof buildOverloadAliases> | undefined;
  const keyIn = (typeKey: (t: string) => string, file: string, written: string, ranked?: Ranking, variable?: FunctionInfo): string => {
    const whole = typeKey(written);
    const known = aliases === undefined ? (aliases = buildOverloadAliases(analyses)) : aliases;
    // A pointer keeps its stars in the key (`int*`): the alias under it folds as the alias alone does, and a pointer to a class
    // of the project is that class (the hierarchy ranks it as it ranks the class).
    const pointer = pointerParts(whole);
    const stars = pointer ? "*".repeat(pointer.stars) : "";
    const key = pointer ? pointer.element : whole;
    if (stars && stars.length === 1 && typesOf().ancestors(key) !== null) return key;
    if (!known) return whole;
    const primitives = typeof ranked === "object" ? ranked.convertsAmong : undefined;
    // An alias written through a class (`Gearbox::Offset`) is that class's own: a namespace alias of the name is another type.
    const path = written.replace(/\b(?:const|volatile)\b|[&*\s]/g, "").split(/::|\./);
    const classScoped = path.length > 1 && typesOf().ancestors(path[path.length - 2]!) !== null;
    const folded = classScoped ? key : known.fold(key, file, typeKey, (n) => typesOf().ancestors(n) !== null, (k) => isValueKey(k, primitives));
    // The pointer to the folded type is keyed as the plugin keys it (`char*` is the C string `string`).
    if (stars) return typeKey(`${folded}${stars}`);
    // A variable typed by an alias nothing folds (a class's own `Offset`, a view of a class) is known by its spelling only:
    // never a class that no parameter can take, never impossible for the primitive an alias may stand for.
    if (variable && folded === key && typesOf().ancestors(key) === null && (known.declares(key) || variable.localAliases?.some((al) => al.name === key))) return `~${key}`;
    return folded;
  };

  // The arguments describe the target only when the call IS to it: `svc.save(o)`
  // → `save`, `new Builder(x)` → the `Builder` constructor — not a link a type
  // argument made (`Assert.Throws<MyException>(…)` → `MyException`'s constructor).
  const leafOf = (name: string): string =>
    name.replace(/^new\s+/, "").replace(/<.*$/s, "").split(/\.|::/).pop() ?? "";
  /**
   * The line of the one overload in `list` the call behind `link` can mean, if the arguments tell;
   * the number that fit when several do and nothing tells them apart (`process(int)` /
   * `process(long)` with `42`).
   */
  const choose = (list: Overload[], link: SymbolLink): { line: number } | { tie: number; lines: number[] } | undefined => {
    // Several calls of the name on the link's line (`f(a) || f(a, b)`): only a choice they all agree on is the link's.
    const results = sitesAt(link.sourceFile, link.sourceLine, link.callName).map((site) => chooseAt(list, routeSite(site, link), link));
    if (results.length === 0) return undefined;
    const first = JSON.stringify(results[0]);
    return results.every((r) => JSON.stringify(r) === first) ? results[0] : undefined;
  };
  /** A field the caller's class inherits, typed from the ancestor that declares it (no context, no inherited field). */
  const inheritedOf = (file: string): ((cls: ClassInfo, name: string) => string | undefined) | undefined => (ctx ? inheritedFieldOf(ctx, file) : undefined);
  /** The type a call's receiver variable is declared with, as a class and its template arguments (`ops.push(x)` on `Queue<match> ops`). */
  const receiverArguments = (site: Site): { name: string; args: string[] } | null => {
    const head = /^(?:this(?:\.|->))?(\w+)(?:\.|->)\w+$/.exec(site.call.name)?.[1];
    const declared = head ? declaredVariableType(head, site, (t) => typesOf().ancestors(t) !== null, inheritedOf(site.file)) : null;
    const parsed = declared ? parseGenericType(declared) : null;
    return parsed && parsed.args.length > 0 ? parsed : null;
  };
  const chooseIn = (list: Overload[], site: Site, link: SymbolLink): { line: number } | { tie: number; lines: number[] } | undefined => {
    const n = site.call.argCount;
    if (n === undefined) return undefined;
    let fits = overloadsFitting(list, { count: n });
    // A function with a template parameter nothing deduces is no candidate for a call writing no template arguments, beside one that can be called without.
    if (!site.call.templateArgs && fits.some((o) => o.requiresTemplateArgs) && fits.some((o) => !o.requiresTemplateArgs)) fits = fits.filter((o) => !o.requiresTemplateArgs);
    // A call writing template arguments reaches only a function whose template head can take them (a function the plugin states
    // no parameters for, `templateParameterKinds: []`, never does, nor `bind_front<&Fn>(s)` the overload whose head is `class F, class... A`), when one is left.
    const argKind = site.call.templateArgs && fits.length > 1 ? pluginFor(analysisAt.get(fits[0]!.file)?.language as Language)?.calls?.templateArgumentKind : undefined;
    if (site.call.templateArgs && argKind) {
      const kinds = site.call.templateArgs.map(argKind);
      const takes = (o: Overload): boolean => {
        if (o.specializedOn) return true;
        if (!o.templateKinds) return true;
        const pack = o.templateKinds.indexOf("pack");
        return kinds.every((k, i) => {
          if (i >= o.templateKinds!.length) return pack >= 0;
          const declared = i >= pack && pack >= 0 ? "pack" : o.templateKinds![i]!;
          return k === null || declared === "pack" || declared === "template" || declared === "unknown" || declared === k;
        });
      };
      const takers = fits.filter(takes);
      if (takers.length > 0 && takers.length < fits.length) fits = takers;
    }
    // A call writing its template arguments (`convert<int>(x)`) reaches the explicit specialization naming them, else the primary template.
    const written = site!.call.templateArgs;
    if (written && fits.length > 1 && fits[0]!.explicit && fits[0]!.typeKey) {
      const key = fits[0]!.typeKey;
      const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((t, k) => key(t) === key(b[k]!));
      const named = fits.filter((o) => o.specializedOn && same(o.specializedOn, written));
      const primary = fits.filter((o) => !o.specializedOn);
      const chosen = named.length > 0 ? named : primary;
      if (chosen.length > 0 && chosen.length < fits.length) fits = chosen;
    }
    // A pointer variable the function declares as a pointer to const (or not) takes the overload whose parameter is the same,
    // when one is: `check(const Car*)` beside `check(Car*)` (`CallInfo.argPointee`, the plugin's `pointeeConst`).
    const pointeeConst = fits.length > 1 && site.call.argPointee ? pluginFor(analysisAt.get(fits[0]!.file)?.language as Language)?.calls?.pointeeConst : undefined;
    if (pointeeConst) {
      const marks = site.call.argPointee!;
      const same = fits.filter((o) => [...marks].every((m, i) => {
        const declared = m === "-" ? null : pointeeConst(o.params[i]?.typeAsWritten ?? o.params[i]?.type ?? "");
        return declared === null || declared === (m === "c");
      }));
      if (same.length > 0 && same.length < fits.length) fits = same;
    }
    if (fits.length === 1) return { line: fits[0]!.line };
    if (fits.length > 1 && site!.call.argKinds && fits[0]!.typeKey) {
      const typeKey = fits[0]!.typeKey;
      const keyOf = (t: string): string => keyIn(typeKey, site!.file, t, fits[0]!.ranked, site!.fn);
      // A route's body is typed in the scope of the callable around it.
      const typed = site!.typing ? { ...link, sourceSymbol: site!.typing } : link;
      const kinds = site!.call.argKinds.map((k) => {
        // A chain headed by a name the route itself binds is typed by the callable's flat list, which may be another case's: unknown.
        if (k.startsWith(".")) return ctx && !site!.routeNames?.has(/^\w+/.exec(k.slice(1))?.[0] ?? "") ? memberKind(k.slice(1), site!, typed, ctx, keyOf) : "?";
        if (k.startsWith("+")) return typesOf().ancestors(k.slice(1)) !== null ? keyOf(k.slice(1)) : "?";
        if (!k.startsWith("@")) return k;
        const declared = variableKind(k.slice(1), site!, keyOf, (t) => typesOf().ancestors(t) !== null, inheritedOf(site!.file), true);
        return declared === "?" && ctx ? initializedKind(k.slice(1), site!, typed, ctx, keyOf, !!site!.typing) : declared;
      });
      const received = receiverArguments(site);
      // A closure argument fits a project interface of one method, never a project class that is no function type (the caller's language says so).
      const closureTyped = !!pluginFor(analysisAt.get(site!.file)?.language as Language)?.calls?.closureFitsFunctionalTypes && kinds.some((k) => k.startsWith("->"));
      const closureParameter = (key: string | null, kind: string | undefined): string | null => {
        if (!closureTyped || !key || !kind?.startsWith("->")) return key;
        const target = (lambdaTarget ??= lambdaTargets(analyses))(key);
        return target === true ? "->" : target === false ? NOT_A_LAMBDA_TARGET : key;
      };
      const bracedListType = pluginFor(analysisAt.get(fits[0]!.file)?.language as Language)?.calls?.bracedListType;
      const candidates = fits.map((o) => ({
        // A parameter written as a type parameter of its class (`T t`) accepts any argument: unknown, never a class named
        // `T` (the same letter passed on, `Save(t)` inside the class, still matches exactly).
        types: o.params.map((p, a) => {
          // A class template's parameter, bound by the receiver's declared type (`Queue<match> ops; ops.push(item)`): its argument.
          const bound = !p.type && received && o.classParameters && received.name === o.owner && received.args.length === o.classParameters.length ? boundParameter(p.typeAsWritten, o.classParameters, received.args) : null;
          // The binding is an inference from the receiver: it ranks the overload when the argument is that type or a known subtype of it,
          // and never counts against one (an argument class the hierarchy cannot place, a nested class, may well derive from it).
          if (bound) {
            const boundKey = typeKey(bound);
            return kinds[a] === boundKey || typesOf().ancestors(kinds[a] ?? "")?.names.has(boundKey) ? boundKey : null;
          }
          // A parameter a template head left untyped but writes as a type over another (`std::unique_ptr<Base>&&`) still
          // says what it takes, outermost: a pointer to a class is no such wrapper. Its arguments stay unread.
          // A braced list argument deduces no template parameter of the function: the parameter one types is never its target
          // (a parameter written as the plugin's list type deduces from it, and stays as it was: unknown, a class may be built from the list too).
          if (kinds[a] === BRACED_LIST && !p.type && bracedListType) {
            const written = p.typeAsWritten ?? "";
            const heads = analysisAt.get(o.file)?.templateParameterNames;
            if (heads?.length && !bracedListType(written) && written.match(/[A-Za-z_]\w*/g)?.some((w) => heads.includes(w))) return NOT_FROM_BRACED_LIST;
          }
          if (!p.type) return p.typeAsWritten?.includes("<") ? typeKey(p.typeAsWritten).replace(/<.*$/s, "") || null : null;
          const key = keyIn(typeKey, o.file, p.typeAsWritten?.includes("*") ? p.typeAsWritten : p.type, o.ranked);
          // `queue<friendly>` argument, `queue<OtherMatch>` parameter: one class template under other arguments, which the
          // parameter's own type parameters may stand for. Unknown, never a misfit.
          // A parameter naming the class bare (`const Box&`, the injected name inside `Box<T>`) takes `Box<Club>` the same way.
          const headOf = (k: string): string => k.replace(/<.*$/s, "");
          if (kinds[a] && kinds[a] !== key && (key.includes("<") || kinds[a]!.includes("<")) && headOf(kinds[a]!) === headOf(key)) return null;
          return o.typeParameters?.has(p.type.trim().replace(/\?$/, "")) && kinds[a] !== key ? null : key;
        }).map((key, a) => closureParameter(key, kinds[a])),
        variadic: o.variadic,
        // A variadic parameter is where the untyped arguments begin; a function-level `...` begins past them all.
        ...(o.variadic && !o.params.some((p) => p.variadic) ? { restFrom: o.params.length } : {}),
        // A typed variadic parameter's element type, which the arguments in the tail are scored against (a type parameter: unknown).
        ...(o.params.some((p) => p.variadic && p.type) && !o.ranked ? variadicTail(o, typeKey) : {}),
      }));
      const types = typesWithValueSupertypes(typesOf(), pluginFor(analysisAt.get(fits[0]!.file)?.language as Language)?.calls);
      const best = bestOverload(kinds, candidates, types, fits[0]!.ranked);
      if (best >= 0) return { line: fits[best]!.line };
      // A tie: the family is the overloads no argument's kind misfits.
      const possible = possibleOverloads(kinds, candidates, types, fits[0]!.ranked).map((i) => fits[i]!);
      return tied(possible.length > 0 ? possible : fits, fits[0]!.ranked);
    }
    return tied(fits, fits[0]?.ranked);
  };
  /**
   * `chooseIn` over every overload; a tie of a call on a receiver of a declared type (or the reference that type keeps) is
   * chosen again without the overrides an anonymous instance writes inside a method (`Overload.enclosed`), which a typed
   * call never reaches: an exact override beside the member leaves two exact fits, tying the member with the one whose
   * parameter is a bare type parameter. The second choice counts only where it picks one.
   */
  const chooseAt = (list: Overload[], site: Site, link: SymbolLink): { line: number } | { tie: number; lines: number[] } | undefined => {
    const first = chooseIn(list, site, link);
    if (!first || !("tie" in first) || !list.some((o) => o.enclosed) || !list.some((o) => !o.enclosed)) return first;
    if (!(link.relation === "reference" || (link.strategy && TYPED_RECEIVER_STRATEGIES.has(link.strategy)))) return first;
    const again = chooseIn(list.filter((o) => !o.enclosed), site, link);
    return again && "line" in again ? again : first;
  };
  /**
   * The arguments cannot tell `family` apart. Where the language ranks overloads by how specialized they are (`ranked`,
   * C++: a function with a parameter pack or a C `...` is the less specialized one) and fixed-arity overloads stand beside
   * variable-arity ones, only the fixed ones are the family. One left is the choice; several are a tie, said as such. Where it
   * does not (Java and C#, whose variable-arity call may pass an array whole) the family is every overload that fits.
   */
  const tied = (family: Overload[], ranked: Ranking | undefined): { line: number } | { tie: number; lines: number[] } | undefined => {
    const fixed = ranked ? family.filter((o) => !o.variadic) : family;
    const left = fixed.length > 0 ? fixed : family;
    if (left.length === 1 && family.length > 1) return { line: left[0]!.line };
    return left.length > 1 ? { tie: left.length, lines: left.map((o) => o.line) } : undefined;
  };
  /** Whether the arguments chose one body; a tie is said (`SymbolLink.overloadsFit`) and left on the link the caller keeps. */
  const spanOwnerIndexes = new Map<string, OwnerIndex>();
  const settle = (link: SymbolLink, choice: ReturnType<typeof choose>): choice is { line: number } => {
    if (choice && "tie" in choice) link.overloadsFit = choice.tie;
    return !!choice && "line" in choice;
  };
  /** The links `climbToSupertype` moved: a link climbs once, then the supertype's own overloads choose. */
  const climbed = new Set<SymbolLink>();
  /**
   * A call on a receiver of a known type (`TYPED_RECEIVER_STRATEGIES`, `this`, the class itself) whose argument count no overload
   * of the receiver's class accepts: the nearest supertype (superclass chain, then interfaces) declaring a method of the name
   * that accepts every count. The link moves onto it (`inheritance`) and the supertype's overloads choose the body. A language
   * whose name lookup stops at the class that declares the name (`calls.hidesInheritedOverloads`) never climbs.
   */
  const climbToSupertype = (link: SymbolLink, counts: readonly number[]): boolean => {
    const dot = link.targetSymbol.lastIndexOf(".");
    if (!ctx || dot <= 0 || !link.strategy || !CLIMBING_STRATEGIES.has(link.strategy)) return false;
    if (link.strategy === "direct" && link.callName.includes(".") && !link.callName.startsWith("this.")) return false;
    const owner = link.targetSymbol.slice(0, dot);
    const method = link.targetSymbol.slice(dot + 1);
    const language = analysisAt.get(link.targetFile)?.language as Language;
    if (language && pluginFor(language)?.calls?.hidesInheritedOverloads) return false;
    const own = ctx.classAt.get(memberKey(link.targetFile, owner));
    if (!own || (!own.extends && own.implements.length === 0)) return false;
    const takes = (file: string, symbol: string): boolean => {
      const at = symbol.lastIndexOf(".");
      const group = ctx.classAt.get(memberKey(file, symbol.slice(0, at)))?.methods.filter((m) => m.name === symbol.slice(at + 1)) ?? [];
      return group.some((m) => {
        const { min, max } = arityOf(m.params.filter((p) => !p.isReceiver), m.variadic);
        return counts.every((n) => n >= min && n <= max);
      });
    };
    const hit = methodAlongAncestors(ctx, owner, link.targetFile, method, link.sourceFile, new Set(), "instance", false, true, (f, sym) => !takes(f, sym));
    if (!hit || (hit.file === link.targetFile && hit.symbol === link.targetSymbol) || !takes(hit.file, hit.symbol)) return false;
    climbed.add(link);
    link.targetFile = hit.file;
    link.targetSymbol = hit.symbol;
    link.targetLine = hit.line;
    link.strategy = "inheritance";
    link.relation = relationForStrategy("inheritance");
    if (link.confidence === "EXTRACTED") link.confidence = "INFERRED";
    return true;
  };
  const visit = (link: SymbolLink): void => {
    // A link onto one scope's function (`scopeBound`) keeps its line: the scope chose it, no overload's pick moves it.
    const scoped = scopeBound.size > 0 && scopeBound.has(`${link.targetFile}\u0000${link.targetSymbol}\u0000${link.targetLine}`);
    const callLeaf = leafOf(link.callName);
    let list = overloads.get(`${link.targetFile}\u0000${link.targetSymbol}`);
    // A call through an owner path (`Right.Builder.build`) onto one of two nested namesakes of one file: only the
    // overloads inside the class the link reaches (a link written otherwise may have named the wrong twin: the
    // overloads of both stay candidates, as ever).
    if (list?.some((o) => o.span) && link.strategy === "class-name" && link.callName.split(".").length >= 3) list = list.filter((o) => !o.span || (link.targetLine >= o.span[0] && link.targetLine <= o.span[1]));
    // A bare type the caller's own owners settle on one twin (`enclosingTypesFirst`, C#): when the link reached that
    // twin, only its overloads are candidates. A link that took the other twin keeps both, as above.
    else if (list?.some((o) => o.span)) {
      const reached = list.find((o) => o.span && link.targetLine >= o.span[0] && link.targetLine <= o.span[1])?.span;
      const source = reached ? analysisAt.get(link.sourceFile) : undefined;
      const target = source && manifestFor(source.language as Language)?.enclosingTypesFirst ? analysisAt.get(link.targetFile) : undefined;
      const dot = link.targetSymbol.lastIndexOf(".");
      const twin = target && dot > 0 ? enclosingTwin(source!, link.sourceLine, link.targetSymbol.slice(0, dot), target, (f) => {
        let ix = spanOwnerIndexes.get(f.filePath);
        if (!ix) spanOwnerIndexes.set(f.filePath, (ix = ownerIndex(f)));
        return ix;
      }) : null;
      if (twin && reached && twin.line === reached[0] && twin.endLine === reached[1]) list = list.filter((o) => !o.span || (o.span[0] === reached[0] && o.span[1] === reached[1]));
    }
    if (list?.length) {
      // `Club(3)` → `Club.constructor` (Kotlin): the call names the class, the overloads its constructors.
      const dot = link.targetSymbol.lastIndexOf(".");
      const ctorOfCalled = dot > 0 && ctorsOf.get(`${link.targetFile}\u0000${link.targetSymbol.slice(0, dot)}`) === link.targetSymbol
        && leafOf(link.targetSymbol.slice(0, dot)) === callLeaf;
      if (callLeaf !== leafOf(link.targetSymbol) && !ctorOfCalled) return;
      // A call no definition's arity accepts: the name is another's (a library's). Where arity is checked
      // (`strictArity`) a lone definition counts too; elsewhere a group whose plugin states parameters does.
      if (list[0]!.strict || list.some((o) => o.stated)) {
        const counts = sitesAt(link.sourceFile, link.sourceLine, link.callName).map((x) => (x.call.argCountApproximate ? undefined : x.call.argCount));
        // An extension method called as a plain function (`Total(club, 3)`) passes its receiver as the first argument.
        const accepts = (o: { min: number; max: number; receiver: boolean }, n: number): boolean => (n >= o.min && n <= o.max) || (o.receiver && n - 1 >= o.min && n - 1 <= o.max);
        // The link names a line, not a column: a nested namesake that starts on it is a candidate too.
        const near = sameLineNested.get(`${link.targetFile}\u0000${link.targetSymbol}\u0000${link.targetLine}`);
        if (counts.length > 0 && counts.every((n) => n !== undefined && !list.some((o) => accepts(o, n)) && !near?.some((o) => accepts(o, n)))) {
          // The arity is no overload of the receiver's own class: a supertype's overload of that arity is the call's.
          if (!climbed.has(link) && climbToSupertype(link, counts as number[])) visit(link);
          else unfit.add(link);
          return;
        }
        if (list.length < 2) return;
      }
      touched.add(link);
      const choice = choose(list, link);
      if (settle(link, choice)) {
        if (!scoped) link.targetLine = choice.line;
      // A tie: the link rests on one of the tied overloads — where it already is, else the first declared — never on a body outside them.
      } else if (choice && "tie" in choice) {
        // A call on a receiver of a declared type (or the reference that type keeps) rests on a member of the type, never on
        // a method written inside another one (the override of an anonymous instance a factory returns) while a member of
        // the type stands in the family. A bare call may well mean a local helper nested in its caller's scope.
        const typed = link.relation === "reference" || (link.strategy && TYPED_RECEIVER_STRATEGIES.has(link.strategy));
        const enclosed = typed ? new Set(list.filter((o) => o.enclosed).map((o) => o.line)) : null;
        const members = enclosed ? choice.lines.filter((l) => !enclosed.has(l)) : [];
        const lines = members.length > 0 ? members : choice.lines;
        if (!scoped && !lines.includes(link.targetLine)) link.targetLine = Math.min(...lines);
        if (lines.length === 1) delete link.overloadsFit;
        else {
          link.overloadsFit = lines.length;
          link.confidence = "AMBIGUOUS";
        }
      }
      return;
    }
    // A link to the class itself (`Club(3)` beside `class Club`): to the constructor the arguments choose.
    const ctor = callLeaf === leafOf(link.targetSymbol) ? ctorsOf.get(`${link.targetFile}\u0000${link.targetSymbol}`) : undefined;
    const ctors = ctor ? overloads.get(`${link.targetFile}\u0000${ctor}`) : undefined;
    const choice = ctors ? choose(ctors, link) : undefined;
    if (!settle(link, choice)) return;
    link.targetSymbol = ctor!;
    link.targetLine = choice.line;
    link.strategy = "constructor";
    link.relation = relationForStrategy("constructor");
    touched.add(link);
  };
  for (const link of links) visit(link);
  if (unfit.size > 0) {
    // In place, one pass: a spread of a six-figure link list into splice overflows the call stack.
    let kept = 0;
    for (const l of links) if (!unfit.has(l)) links[kept++] = l;
    links.length = kept;
  }
  return touched;
}

/** `auto c = Club(3);`: the one initializer of a local, a call written as the construction of a class the project declares. */
function constructedType(locals: readonly { type: string; from?: string }[] | undefined, isProjectClass: (t: string) => boolean): string | undefined {
  if (!locals || locals.length !== 1 || locals[0]!.type || !locals[0]!.from) return undefined;
  const name = /^([A-Za-z_]\w*)\s*[({]/.exec(locals[0]!.from)?.[1];
  return name && isProjectClass(name) ? name : undefined;
}

/**
 * What a class template's parameter, written bare as a parameter's type (`Item*`, `const Item&`), is bound to by the
 * receiver's template arguments; null for any other spelling (`Item<int>`, `Item**`, a name the class does not bind).
 */
function boundParameter(written: string | undefined, names: readonly string[], args: readonly string[]): string | null {
  const bare = written?.replace(/\b(?:const|volatile)\b/g, " ").replace(/\s*[&*]\s*/g, " ").trim();
  const at = bare ? names.indexOf(bare) : -1;
  return at >= 0 && !/[&*]\s*[&*]/.test(written!) ? args[at]! : null;
}

/**
 * The type a variable is declared with, as written: the calling function's parameter, typed local, then its class's field,
 * then (`inherited`) a field one of the class's ancestors declares.
 */
function declaredVariableType(name: string, site: { fn: FunctionInfo; cls: ClassInfo | null }, isProjectClass: (t: string) => boolean, inherited?: (cls: ClassInfo, name: string) => string | undefined): string | null | undefined {
  const own = site.cls?.properties.find((p) => p.name === name);
  return site.fn.params.find((p) => p.name === name && !p.isReceiver)?.type
    ?? site.fn.localTypes?.find((l) => l.name === name && l.type)?.type
    ?? constructedType(site.fn.localTypes?.filter((l) => l.name === name), isProjectClass)
    ?? (own ? own.type : site.cls && inherited ? inherited(site.cls, name) : undefined);
}

/**
 * The declared type of a field `cls` inherits: the nearest ancestor along the superclass chain (the project's classes,
 * located from the file that names them) that declares a field of the name, never a private one, never one typed over that
 * ancestor's own type parameter. Undefined where an ancestor is out of the project or declares nothing. Every language
 * whose classes list a superclass in `ClassInfo.extends` reaches it.
 */
function inheritedFieldType(ctx: LinkContext, cls: ClassInfo, file: string, name: string): string | undefined {
  const memo = (ctx.memos.inheritedField ??= new Map());
  let perClass = memo.get(cls);
  if (!perClass) memo.set(cls, (perClass = new Map()));
  const key = `${file}\0${name}`;
  const known = perClass.get(key);
  if (known !== undefined) return known ?? undefined;
  const found = inheritedFieldWalk(ctx, cls, file, name);
  perClass.set(key, found ?? null);
  return found;
}

/** `inheritedFieldType` as the callback `declaredVariableType` takes, for a caller in `file`. */
function inheritedFieldOf(ctx: LinkContext, file: string): (cls: ClassInfo, name: string) => string | undefined {
  return (cls, name) => inheritedFieldType(ctx, cls, file, name);
}

function inheritedFieldWalk(ctx: LinkContext, cls: ClassInfo, file: string, name: string): string | undefined {
  const seen = new Set<string>();
  let at = cls;
  let near = file;
  for (let depth = 0; depth < MAX_BASE_DEPTH && at.extends; depth++) {
    const base = parseGenericType(at.extends)?.name;
    const baseFile = base ? locateClass(ctx, base, near, ctx.projectOf.get(near) ?? "root") : null;
    const declared = base && baseFile ? ctx.classAt.get(memberKey(baseFile, declaredTypeName(ctx, baseFile, base))) : undefined;
    if (!declared || !baseFile || seen.has(memberKey(baseFile, declared.name))) return undefined;
    seen.add(memberKey(baseFile, declared.name));
    const field = declared.properties.find((p) => p.name === name);
    if (field) {
      if (field.visibility === "private" || !field.type || field.isStatic) return undefined;
      // A type written over the ancestor's own type parameter (`F`, `List<F>`) is the ancestor's, not the heir's.
      const parameters = [...(declared.typeParameters ?? []), ...(declared.typeParameterNames ?? [])];
      return parameters.length > 0 && field.type.split(/\W+/).some((w) => parameters.includes(w)) ? undefined : field.type;
    }
    at = declared;
    near = baseFile;
  }
  return undefined;
}

/**
 * An argument written as a member access or call chain (`CallInfo.argKinds` `.c.id`, `.club.name()`), typed the way a
 * receiver chain is: the declared type of the field or the declared result of the method its last hop names, read from
 * the calling function's scope. `?` where nothing declares it.
 */
function memberKind(chainText: string, site: { fn: FunctionInfo; cls: ClassInfo | null }, link: SymbolLink, ctx: LinkContext, typeKey: (t: string) => string): string {
  const analysis = ctx.analysisAt.get(link.sourceFile);
  const chain = analysis ? receiverChainOf(`${chainText}.x`, analysis.language) : null;
  if (!analysis || !chain || chain.length > MAX_RECEIVER_CHAIN + 1) return "?";
  const consumer = site.cls?.name ?? "";
  const declared = chainDeclaredType(ctx, analysis, link.sourceFile, link.sourceSymbol, consumer, chain, 0);
  if (declared) return typeKey(declared.type);
  // A type the declared-type walk cannot reach (the hop's class shares its name with a companion) may still be one the
  // chain walk places: a project class.
  const point = chainPoint(ctx, analysis, link.sourceFile, link.sourceSymbol, consumer, chain, 0, false);
  return point?.typeName && point.typeFile ? typeKey(point.typeName) : "?";
}

/**
 * A variable argument no declaration types, typed by the call it was initialized from (`res <- league.update(club)`,
 * `localTypes[].from`): the project class that call's declared result names, as a key; `?` when the initializers do not
 * agree on one or the result is no project class.
 */
function initializedKind(name: string, site: { fn: FunctionInfo; cls: ClassInfo | null }, link: SymbolLink, ctx: LinkContext, typeKey: (t: string) => string, routeScoped = false): string {
  if (!site.fn.localTypes?.some((l) => l.name === name && l.from && !l.type)) return "?";
  const analysis = ctx.analysisAt.get(link.sourceFile);
  // An awaited local binds what the effect holds: a generic result the language's async types did not unwrap
  // (`Box[Update]`, a project's own wrapper) holds an element this reading cannot name.
  const awaitedLocal = site.fn.localTypes?.find((l) => l.name === name && l.from && !l.type && l.awaited);
  if (awaitedLocal && analysis) {
    const chain = receiverChainOf(`${awaitedLocal.from}.x`, analysis.language);
    const declared = chain && chain.length >= 1 && chain.length <= MAX_RECEIVER_CHAIN + 1 ? chainDeclaredType(ctx, analysis, link.sourceFile, link.sourceSymbol, site.cls?.name ?? "", chain, 0) : null;
    if (!declared) return "?";
    const read = awaitedHeld(ctx, analysis, declared, true);
    if (read.wrapped) return read.held ? typeKey(read.held) : "?";
  }
  // A route case's own binding is read from the site's list, never the callable's flat one (`scopedName` takes the first).
  if (routeScoped && analysis) {
    const local = site.fn.localTypes!.find((l) => l.name === name && l.from && !l.type)!;
    const chain = receiverChainOf(`${local.from}.x`, analysis.language);
    const declared = chain && chain.length <= MAX_RECEIVER_CHAIN + 1 ? chainDeclaredType(ctx, analysis, link.sourceFile, link.sourceSymbol, site.cls?.name ?? "", chain, 0) : null;
    if (!declared) return "?";
    const { held } = awaitedHeld(ctx, analysis, declared, !!local.awaited);
    const head = held ? typeHeadName(held) : "";
    return held && head && ctx.classFiles.has(head) ? typeKey(held) : "?";
  }
  const point = analysis ? scopedName(ctx, analysis, link.sourceFile, link.sourceSymbol, site.cls?.name ?? "", name) : null;
  return point?.typeName && point.typeFile ? typeKey(point.typeName) : "?";
}

/**
 * What a local initialized from a call holds, given the call's declared result: the result with the language's async
 * types unwrapped when `awaited`; `wrapped` when an awaited result stays a generic wrapper the async types did not
 * unwrap (`Box[Update]`, a project's own wrapper), where a generator binds its sole element (`generatorBindsElement`)
 * and nothing else is known (`held` null).
 */
function awaitedHeld(ctx: LinkContext, analysis: FileAnalysis, declared: { type: string; file: string }, awaited: boolean): { held: string | null; wrapped: boolean } {
  const written = declared.type.trim();
  const unwrapped = awaited ? awaitedType(written, pluginFor((ctx.languageOf.get(declared.file) ?? "") as Language)?.asyncResultTypes) : written;
  if (!awaited || unwrapped !== written || !/[<[]/.test(unwrapped)) return { held: unwrapped, wrapped: false };
  return { held: pluginFor(analysis.language)?.calls?.generatorBindsElement ? soleTypeArgument(unwrapped, (n) => ctx.classFiles.has(n)) : null, wrapped: true };
}

/**
 * The one type argument of a project class's generic type (`Box[Update]` → `Update`, `Box<Update>`): what a generator over
 * the class binds, when the class has exactly one. Null for a class the project does not declare or one with several
 * arguments (which of them a generator binds is the wrapper's own).
 */
function soleTypeArgument(written: string, isProjectClass: (name: string) => boolean): string | null {
  const t = written.trim();
  const open = t.search(/[<[]/);
  if (open <= 0 || !t.endsWith(t[open] === "<" ? ">" : "]")) return null;
  if (!isProjectClass(typeHeadName(t))) return null;
  const args = splitTopLevel(t.slice(open + 1, -1), { brackets: "()[]<>", quotes: "", trim: true, tail: "keep" });
  return args.length === 1 ? args[0]! || null : null;
}

/** The bare class name a written type starts with (`league.Box<Update>` → `Box`, `League::Box[Update]` → `Box`). */
function typeHeadName(written: string): string {
  return written.replace(/[<[].*$/s, "").trim().split(/\.|::/).pop() ?? "";
}

/** A variable argument's type key, from the calling function's parameters and typed locals, then its class's fields; `?` when none declares it. */
function variableKind(written: string, site: { fn: FunctionInfo; cls: ClassInfo | null }, typeKey: (t: string) => string, isProjectClass: (t: string) => boolean, inherited?: (cls: ClassInfo, name: string) => string | undefined, pointers = false): string {
  // `*name`: what a pointer to a class points at; an iterator or a smart pointer states nothing the overloads compare.
  const dereferenced = written.startsWith("*");
  const name = dereferenced ? written.slice(1) : written;
  const declared = declaredVariableType(name, site, isProjectClass, inherited);
  // With `pointers`, a variable declared as a pointer is keyed as one (its stars after the type): the parameter as written, a local or a field flagged `pointer`.
  const param = declared ? site.fn.params.find((p) => p.name === name && !p.isReceiver) : undefined;
  const pointed = pointers && !!declared && !dereferenced && (param
    ? !!param.typeAsWritten?.includes("*")
    : site.fn.localTypes?.some((l) => l.name === name && l.type === declared && l.pointer) || (!site.fn.localTypes?.some((l) => l.name === name) && !!site.cls?.properties.find((p) => p.name === name)?.pointer));
  const key = declared ? typeKey(pointed ? (param?.typeAsWritten ?? `${declared}*`) : declared) : "?";
  // A type the template's parameter decides (`range_value_t<T>`) is unknown, unless its head is a class of the project;
  // spelled as written (`~`), it still meets a parameter written the same.
  if (declared && site.fn.dependentTyped?.includes(name) && !isProjectClass(key)) return key.startsWith("~") ? key : `~${key}`;
  return dereferenced && !isProjectClass(key) ? "?" : key;
}

/** The project's classes by simple name, and each one's supertypes as far as the project declares them. */
function projectTypeHierarchy(analyses: readonly FileAnalysis[]): TypeHierarchy {
  const supers = new Map<string, Set<string>>();
  const simple = (t: string): string => t.replace(/<.*$/s, "").split(/\.|::/).pop()!.trim();
  // A class nested in another (`League::Striker`) is looked up by its simple name, which a call's argument type spells: only where
  // exactly one class of the project is nested under that name, no class of that name stands at namespace scope, and no
  // class or function names a template parameter so (`Iterator`); otherwise the name says nothing.
  const nested = new Map<string, Set<string>>();
  const parameterNames = new Set<string>();
  for (const a of analyses) {
    for (const cls of a.classes) {
      const set = supers.get(cls.name) ?? new Set<string>();
      for (const t of [cls.extends, ...cls.implements]) if (t) set.add(simple(t));
      supers.set(cls.name, set);
      const cut = cls.name.lastIndexOf("::");
      if (cut > 0) (nested.get(cls.name.slice(cut + 2)) ?? nested.set(cls.name.slice(cut + 2), new Set()).get(cls.name.slice(cut + 2))!).add(cls.name);
      for (const n of [...(cls.typeParameters ?? []), ...(cls.typeParameterNames ?? [])]) parameterNames.add(n);
    }
    for (const fn of a.functions) for (const n of fn.typeParameterNames ?? []) parameterNames.add(n);
    for (const n of a.templateParameterNames ?? []) parameterNames.add(n);
  }
  for (const [leaf, names] of nested) if (names.size === 1 && !supers.has(leaf) && !parameterNames.has(leaf)) supers.set(leaf, supers.get([...names][0]!)!);
  const memo = new Map<string, { names: ReadonlySet<string>; closed: boolean } | null>();
  return {
    ancestors(type) {
      const start = simple(type);
      if (memo.has(start)) return memo.get(start)!;
      let result: { names: ReadonlySet<string>; closed: boolean } | null = null;
      if (supers.has(start)) {
        const names = new Set<string>();
        let closed = true;
        const queue = [...supers.get(start)!];
        while (queue.length > 0) {
          const t = queue.shift()!;
          if (names.has(t)) continue;
          names.add(t);
          const up = supers.get(t);
          if (up) queue.push(...up);
          else closed = false;
        }
        result = { names, closed };
      }
      memo.set(start, result);
      return result;
    },
  };
}

/** A name's return type once another definition of it (an overload) is seen: kept only when both agree. */
/** Index of the parameter typed as the function's return type (`c: T` of `identity<T>(c: T): T`), else -1. */
function passElementIndex(fn: { returnType: string | null; params: Array<{ type: string | null }> }, elementOf: ((t: string) => string | null) | undefined): number {
  const ret = fn.returnType?.trim();
  return ret && elementOf && /^[A-Za-z_$][\w$]*$/.test(ret) ? fn.params.findIndex((p) => !!p.type && elementOf(p.type) === ret) : -1;
}

function passThroughIndex(fn: { returnType: string | null; params: Array<{ type: string | null }> }): number {
  const ret = fn.returnType?.trim();
  return ret && /^[A-Za-z_$][\w$]*$/.test(ret) ? fn.params.findIndex((p) => p.type?.trim() === ret) : -1;
}

function overloadReturn(prev: SymbolDef | undefined, returnType: string | null): string | null | undefined {
  if (!prev) return returnType;
  return prev.returnType === returnType ? returnType : undefined;
}

interface ClassCatalogEntry {
  file: string;
  projectId: string;
  classLine: number;
  /** Explicit constructor method, when the class declares one. */
  ctorSymbol?: string;
  ctorLine?: number;
  /** How many files define a class with this name (1 = unambiguous). */
  count: number;
  /**
   * The same entry restricted to one language family, when the name is defined
   * in more than one. `isSafeHeuristicTarget` already refuses to bind across
   * families (a JS `new Error()` must not reach a C# `Error`), so counting a
   * cross-family homonym as ambiguity only destroys correct links: in a
   * full-stack repo a TypeScript `interface Owner` would silently block every
   * C# `new Owner()` from resolving. Ambiguity is judged per family.
   */
  byFamily?: Map<string, ClassCatalogEntry>;
}

const CTOR_NAMES = new Set(["constructor", "__init__", "__construct", "New", "new"]);

/** The language family a file belongs to: the manifest's `family`, else the language itself — a language with no family is never "unknown". */
function familyOf(language: string | null | undefined, filePath: string): string {
  const lang = language || getLanguageForFile(filePath) || "";
  if (!lang) return extensionFamily(filePath) ?? "";
  return manifestFor(lang as Language)?.family ?? lang;
}

/**
 * The constructor `cls` itself declares — by a shared name, the class's own
 * name, or one the language's manifest adds (`constructorNames`: Swift `init`).
 * Never a base class's: a class without one is constructed as itself (a
 * framework base's `__init__` would become every model's constructor).
 * `spelledNew` is false for a call naming the class bare, which never runs a
 * function named `new` (`Score(3)` builds a tuple struct, not `Score::new`).
 */
function ownConstructor(cls: ClassInfo, language: string | undefined, spelledNew = true): FunctionInfo | undefined {
  const extra = language ? pluginFor(language as Language)?.constructorNames : undefined;
  const leaf = cls.name.includes("::") ? cls.name.slice(cls.name.lastIndexOf("::") + 2) : cls.name;
  return cls.methods.find((m) =>
    ((CTOR_NAMES.has(m.name) && (spelledNew || (m.name !== "new" && m.name !== "New")))
      || m.name === cls.name || m.name === leaf || !!extra?.includes(m.name)));
}

/**
 * A link a call naming a class made to the class itself (`Player("Nine", 9)`
 * in Python, `new Player(…)` in TypeScript), retargeted to the constructor the
 * class declares — what runs, and what an edit of it reaches back to. A class
 * declaring none keeps the link. A JSX element names a component class
 * without calling it (no arguments are read), so it stays on the class.
 */
function constructionLink(link: SymbolLink, call: CallInfo, ctx: LinkContext): SymbolLink {
  // A struct literal builds the struct itself: no constructor function runs, whatever `new`/`New` the type declares.
  if (call.construction === "literal") {
    const built = ctx.classAt.get(memberKey(link.targetFile, link.targetSymbol));
    const leaf = call.name.split(/\.|::/).pop();
    return built && leaf === link.targetSymbol.split(/\.|::/).pop()
      ? { ...link, strategy: "constructor", relation: relationForStrategy("constructor") }
      : link;
  }
  const spelledNew = /^new\s/i.test(call.name);
  if ((call.argCount === undefined || call.argCountApproximate) && !spelledNew) return link;
  const cls = ctx.classAt.get(memberKey(link.targetFile, link.targetSymbol));
  if (!cls) return link;
  const callLeaf = call.name.replace(/^new\s+/i, "").replace(/<.*$/s, "").split(/\.|::|\\/).pop();
  const classLeaf = link.targetSymbol.split(/\.|::/).pop();
  if (!callLeaf || callLeaf !== classLeaf) return link;
  const ctor = ownConstructor(cls, ctx.languageOf.get(link.targetFile), spelledNew);
  if (!ctor) return link;
  return { ...link, targetSymbol: `${cls.name}.${ctor.name}`, targetLine: ctor.line, strategy: "constructor", relation: relationForStrategy("constructor") };
}

/** Test-class basename conventions some language plugins don't declare
 *  (e.g. Kotest `*Spec.kt`) — supplements `isTestFile` for spec-route joins. */
const SPEC_JOIN_CLASS_SUFFIX_RE = /(Test|Tests|Spec|IT)\.\w+$/;

/**
 * The sub-projects that are a frontend: none of their files declares a code API route or starts a server (a contract language's rows
 * state an API, they do not serve it) and a third or more of its code files hold a frontend route, a screen or a UI component. What a
 * contract row names in such a project is a client method or a page's function, not the handler.
 */
function frontendProjectIds(analyses: readonly FileAnalysis[]): Set<string> {
  const serves = new Set<string>();
  const files = new Map<string, number>();
  const ui = new Map<string, number>();
  for (const a of analyses) {
    if (a.projectId === undefined) continue;
    if (!isApiContractLanguage(a.language) && (a.routes.some((r) => r.kind === "api") || a.serverListens?.length)) serves.add(a.projectId);
    if (!isApiContractLanguage(a.language)) files.set(a.projectId, (files.get(a.projectId) ?? 0) + 1);
    if (a.routes.some((r) => r.kind === "frontend") || a.screens?.length || a.subComponents?.length || a.interactiveElements?.length || a.uiComponents?.length) ui.set(a.projectId, (ui.get(a.projectId) ?? 0) + 1);
  }
  // One page beside a dozen handler files is a server whose routes went unread, not a frontend: the UI files must be a
  // real share of the project's code files (a third), else the spec join keeps answering with the handler.
  return new Set([...ui].filter(([p, n]) => !serves.has(p) && n * 3 >= (files.get(p) ?? 0)).map(([p]) => p));
}

/** Whether `def` (in `file`) makes an API call to `path` — the caller of an endpoint, never its handler. */
function sendsRequestTo(file: string, def: SymbolDef, path: string, ctx: LinkContext): boolean {
  const rows = analysisByFileOf(ctx).get(file)?.dataSources;
  if (!rows?.length) return false;
  const key = normalizeRoutePath(path);
  const end = def.endLine ?? def.line;
  return rows.some((d) => d.kind === "api-call" && d.line >= def.line && d.line <= end && !!d.target && normalizeRoutePath(d.target) === key);
}

/**
 * Join a spec-file route to its implementing method BY NAME, verb-aware —
 * contract-first backends implement interfaces from an external artifact, so
 * the spec is the only in-repo route statement and no handler symbol exists:
 *   GET /grantable-club-entity-types → getGrantableClubEntityTypes
 *   GET /find-players                     → findPlayers
 * Unique-or-nothing across non-test files; misses stay unlinked (no guess).
 */
function specRouteHandlerLink(
  route: { path: string; httpMethod: string | null; line: number; handler?: string | null; contract?: { type: string; method: string } },
  sourceFile: string,
  sourceSymbol: string,
  ctx: LinkContext,
  isExcluded: (filePath: string) => boolean,
  /**
   * The file of the code route serving the row's method and path: only the operation's own id may name the
   * function, and a function found by that id alone must be in that file (a client's `register` is not it).
   */
  codeTwin: string | null = null,
  /** The contract's rows are served only by a class tied to the service: no join by the operation's name alone. */
  serviceTied = false,
  /** A file of a frontend project: counted among a name's namesakes, never the join's answer. */
  isFrontendFile: (filePath: string) => boolean = () => false,
): SymbolLink | null {
  const segment = route.path.split("/").filter((s) => s && !/[{:}]/.test(s)).pop();
  const words = segment ? segment.split(/[-_]/).filter(Boolean) : [];
  const camel = words.length > 0
    ? words.map((w, i) => (i === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join("")
    : null;
  const pascal = camel ? camel[0]!.toUpperCase() + camel.slice(1) : null;
  const verb = (route.httpMethod ?? "").toLowerCase();
  // The spec operationId (`listUsers`, `UserService.getUser` → leaf `getUser`)
  // is the most precise join key; try it before path-derived candidates. WSDL
  // and OpenAPI carry it verbatim; JSight names it only as its contract's
  // operation, and falls to the path without one.
  const opId = route.handler
    ? route.handler.includes(".") ? route.handler.split(".").pop()! : route.handler
    : route.contract?.method ?? null;
  // A WSDL/SOAP operation is PascalCase (`GetUser`); its C# impl matches
  // verbatim, but the Java (JAX-WS) impl de-capitalizes the first letter
  // (`getUser`) — try both forms of the operationId.
  const opIdLower = opId ? opId[0]!.toLowerCase() + opId.slice(1) : null;
  const candidates = [
    ...(opId ? [opId] : []),
    ...(opIdLower && opIdLower !== opId ? [opIdLower] : []),
    ...(pascal && verb && !codeTwin ? [`${verb}${pascal}`] : []),
    ...(camel && !codeTwin ? [camel] : []),
  ];
  if (candidates.length === 0) return null;
  const link = (cand: string, file: string, def: SymbolDef, strategy: "spec-join" | "spec-join-loose" = "spec-join"): SymbolLink => ({
    sourceFile,
    sourceSymbol,
    sourceLine: route.line,
    callName: cand,
    targetFile: file,
    targetSymbol: def.name,
    targetLine: def.line,
    confidence: "INFERRED",
    strategy,
    relation: "calls",
  });
  // A class method implements it: the JAX-WS / JAX-RS class implementing the
  // interface generated from the spec at build time (`FixtureFeedServiceImpl
  // implements FixtureFeedServicePort`, the WSDL portType; `PetApiImpl
  // implements PetApi`). The interface is not in the source, so the join is by
  // the operation's name, among implementors of the route's contract type —
  // unique-or-nothing.
  // Only an implementor: a class of the same name is the generated CLIENT
  // (`UsersApi.listUsers` in a TypeScript SDK), the caller, not the code.
  // Tried first: a class stating the contract outranks a function that merely
  // shares the operation's name (a client wrapper `getCart` beside the stubs).
  const contractType = route.contract?.type.split(".").pop();
  // A code row declaring the same operation (a grpc-js `addService` handler,
  // a resource implementing a jar's interface) is where it is served.
  if (contractType && route.contract) {
    const served = codeContractRoutes(ctx).get(`${contractType}#${route.contract.method.toLowerCase()}`)?.filter((r) => !isExcluded(r.file)) ?? [];
    if (served.length > 1) return null;
    if (served.length === 1) return link(served[0]!.symbol, served[0]!.file, { name: served[0]!.symbol, line: served[0]!.line, endLine: served[0]!.line });
  }
  for (const cand of contractType && opId ? candidates.slice(0, 2) : []) {
    const methods = methodLeafIndex(ctx).get(cand)?.filter((m) => !isExcluded(m.file) && !isApiContractLanguage(ctx.languageOf.get(m.file) as Language)) ?? [];
    // The class states the contract — implementing the interface by name, or
    // extending the base protoc generated for the service (`GreeterBase`, …).
    const states = (file: string, cls: ClassInfo | undefined): boolean =>
      !!cls && (cls.implements.some((t) => t.replace(/<.*$/, "").split(".").pop() === contractType) ||
        pluginFor(ctx.languageOf.get(file) as Language)?.grpcServiceOf?.(cls) === contractType);
    const pick = methods.filter((m) => statesThrough(m.file, m.className, states, ctx));
    // Several classes serving the operation: the source does not say which, and
    // a function that only shares its name is no better answer.
    if (pick.length > 1) return null;
    if (pick.length !== 1) continue;
    const def = ctx.symbolIndex.get(pick[0]!.file)?.get(pick[0]!.symbol);
    if (def) return link(cand, pick[0]!.file, def);
  }
  // A class tied to the service is the only handler: a namesake method or function is not one.
  if (serviceTied && contractType) return null;
  // A spec generated from the code (NestJS, Swashbuckle and springdoc name an
  // operation after its handler): the one code route of the same verb whose
  // handler has the operation's name serves it.
  if (opId && verb) {
    // A respelled handler (`get_club` for `getClub`) counts only inside the spec's own top-level folder: another service's is no handler of it.
    // Where a code route serves the row's method and path (`codeTwin`), a namesake handler elsewhere (a test-support
    // service's `createTransfer` at `/test/…`) is not it: only one in the twin's file is.
    const served = codeHandlerRoutes(ctx).get(`${verb} ${/^[A-Za-z0-9]+$/.test(opId) ? looseName(opId) : opId.toLowerCase()}`)?.filter((r) => !isExcluded(r.file) && (!r.loose || topFolder(r.file) === topFolder(sourceFile)) && (!codeTwin || r.file === codeTwin)) ?? [];
    if (served.length === 1) {
      const r = served[0]!;
      const def = ctx.symbolIndex.get(r.file)?.get(r.handler) ?? { name: r.handler, line: r.line, endLine: r.line };
      // Found only through the respelled name (`get_club` for `getClub`): its own strategy, so it is told from an exact-name join.
      return link(opId, r.file, def, r.handler.split(/[.#:]/).pop()!.toLowerCase() === opId.toLowerCase() ? "spec-join" : "spec-join-loose");
    }
    if (served.length > 1) return null;
  }
  for (const cand of candidates) {
    // classNameIndex maps every dot-free symbol name to its defining files in
    // symbolIndex order — same uniqueness semantics as a full scan, O(hits).
    const files = (ctx.classNameIndex.get(cand) ?? []).filter((f) => !isExcluded(f));
    if (files.length !== 1) continue;
    if (codeTwin && files[0] !== codeTwin) continue;
    // The operation's own name leads to a frontend's function: a client or a page's, so a weaker name does not stand in for it.
    if (isFrontendFile(files[0]!)) return null;
    const def = ctx.symbolIndex.get(files[0]!)?.get(cand);
    if (!def) continue;
    // A function that sends the operation's own request is its client (a frontend wrapper named after the
    // operationId), not the code that serves it.
    if (sendsRequestTo(files[0]!, def, route.path, ctx)) continue;
    // A name derived from the path alone (`GET /tag` → `tag`) joins only code of the service: a file holding a code
    // route, or the function a code route of the same verb names as its handler. A model, a record, a backend
    // trait's accessor or a client generated from the spec is not it.
    if (cand !== opId && cand !== opIdLower && !servesRoutes(files[0]!, def, sourceFile, cand, verb, ctx)) continue;
    return link(cand, files[0]!, def);
  }
  return null;
}

/**
 * Whether `file` is code of a service: written, not generated from a spec, and holding a code API route, or
 * declaring the function `name` that a code route of the same verb names as its handler, or a method of a class whose
 * supertype is named like the spec file `specFile`.
 */
function servesRoutes(file: string, def: SymbolDef, specFile: string, name: string, verb: string, ctx: LinkContext): boolean {
  const a = analysisByFileOf(ctx).get(file);
  if (!a || a.generated) return false;
  if (a.routes.some((r) => r.kind === "api")) return true;
  // A contract-first backend's class implements the interface generated from the spec and holds no route: a
  // supertype named like the spec file (`club-ui-api.jsight` → `ClubUiApi`).
  const owner = def.name.includes(".") ? def.name.slice(0, def.name.indexOf(".")) : null;
  const cls = owner ? a.classes.find((c) => c.name === owner) : undefined;
  const stem = cls ? looseName(specFile.slice(specFile.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "")) : "";
  if (cls && stem && [cls.extends, ...cls.implements].some((t) => !!t && looseName(t.replace(/<.*$/, "").split(".").pop()!) === stem)) return true;
  if (!verb) return false;
  // The route's handler is this definition: a route in the same file, an unqualified handler for a plain function, or one qualified by the
  // definition's own class (`ctrl.referee` does not name a plain function `referee` elsewhere).
  const defLeaf = def.name.slice(def.name.lastIndexOf(".") + 1).toLowerCase();
  return (codeHandlerRoutes(ctx).get(`${verb} ${name.toLowerCase()}`) ?? []).some((r) => {
    if (r.file === file) return true;
    const parts = r.handler.split(/[.#:]+/);
    if (parts.length === 1) return !owner;
    return !!owner && parts[parts.length - 1]!.toLowerCase() === defLeaf && parts[parts.length - 2] === owner;
  });
}

/** A path's top-level folder (`""` for a file at the root). */
function topFolder(f: string): string {
  return f.includes("/") ? f.slice(0, f.indexOf("/")) : "";
}

/**
 * A name as a generator respells it, case and separators aside: `getClub`, `get_club` and `GetClub` are one.
 * Only a spec's camelCase operation id is read this way: one that already has separators (`toggle-typing-status`)
 * is a name of its own, and its snake-case namesake in another controller is no handler of it.
 */
function looseName(name: string): string {
  return name.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

/** Code API routes (not a spec's) by `<verb> <handler's own name, case and separators dropped>`. */
function codeHandlerRoutes(ctx: LinkContext): Map<string, Array<{ file: string; handler: string; line: number; loose: boolean }>> {
  let idx = ctx.memos.codeHandlers;
  if (idx) return idx;
  idx = new Map();
  for (const a of ctx.analyses) {
    if (isApiContractLanguage(a.language)) continue;
    for (const r of a.routes) {
      if (r.kind !== "api" || !r.handler || !r.httpMethod) continue;
      const leaf = r.handler.split(/[.#:]/).pop()!;
      const verb = r.httpMethod.toLowerCase();
      for (const name of new Set([leaf.toLowerCase(), looseName(leaf)])) {
        const key = `${verb} ${name}`;
        (idx.get(key) ?? idx.set(key, []).get(key)!).push({ file: a.filePath, handler: r.handler, line: r.line, loose: name !== leaf.toLowerCase() });
      }
    }
  }
  ctx.memos.codeHandlers = idx;
  return idx;
}

/** Routes of code (not of a spec) declaring a contract, by `<Type>#<method lower-cased>`. */
function codeContractRoutes(ctx: LinkContext): Map<string, Array<{ file: string; symbol: string; line: number }>> {
  let idx = ctx.memos.codeContracts;
  if (idx) return idx;
  idx = new Map();
  for (const a of ctx.analyses) {
    if (isApiContractLanguage(a.language)) continue;
    for (const r of a.routes) {
      if (!r.contract || r.kind !== "api") continue;
      const key = `${r.contract.type.split(".").pop()}#${r.contract.method.toLowerCase()}`;
      (idx.get(key) ?? idx.set(key, []).get(key)!).push({ file: a.filePath, symbol: routeSymbolName(r), line: r.line });
    }
  }
  ctx.memos.codeContracts = idx;
  return idx;
}

/** Whether a class, or a project base class of it, states the contract (`EmailService(BaseEmailService)`, the base the Servicer). */
function statesThrough(file: string, className: string, states: (file: string, cls: ClassInfo | undefined) => boolean, ctx: LinkContext): boolean {
  let f = file;
  let name = className;
  for (let depth = 0; depth < MAX_BASE_DEPTH; depth++) {
    const cls = ctx.classAt.get(memberKey(f, name));
    if (states(f, cls)) return true;
    const base = bareClassName(cls?.extends);
    const entry = base ? classEntryFor(ctx.classCatalog.get(base), f) : undefined;
    if (!entry || entry.count !== 1) return false;
    f = entry.file;
    name = base;
  }
  return false;
}

/** Class methods by their own name: `getUser` → every `X.getUser`, across the project. */
function methodLeafIndex(ctx: LinkContext): Map<string, Array<{ file: string; symbol: string; className: string }>> {
  let idx = ctx.memos.methodLeaves;
  if (idx) return idx;
  idx = new Map();
  for (const [file, syms] of ctx.symbolIndex) {
    for (const name of syms.keys()) {
      const dot = name.lastIndexOf(".");
      if (dot <= 0) continue;
      const className = name.slice(0, dot);
      if (!ctx.classAt.has(memberKey(file, className))) continue;
      const leaf = name.slice(dot + 1);
      (idx.get(leaf) ?? idx.set(leaf, []).get(leaf)!).push({ file, symbol: name, className });
    }
  }
  ctx.memos.methodLeaves = idx;
  return idx;
}

/**
 * Global class-name catalog: className → defining file + constructor.
 * Lets constructor calls (`new User`, VB `UserEditForm(...)`) and typed
 * parameters resolve without an import — same-namespace languages (C#, VB,
 * Java, Go) don't spell one at the call site.
 */
function buildClassCatalog(analyses: FileAnalysis[]): Map<string, ClassCatalogEntry> {
  const map = new Map<string, ClassCatalogEntry>();
  // A type split across files of one directory (C# partial, Swift extension,
  // Go method stubs, a C++ `.cpp` beside its header) is ONE definition: its
  // parts don't make the name ambiguous. The part declaring a constructor
  // stands for it when the first one seen declares none.
  const partsSeen = new Set<string>();
  for (const a of analyses) {
    const dir = a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1);
    for (const cls of a.classes) {
      const family = familyOf(a.language, a.filePath);
      const partKey = typesSpanFiles(a.language) ? `${dir}\0${family}\0${cls.name}` : "";
      if (partKey && partsSeen.has(partKey)) {
        const ctor = ownConstructor(cls, a.language);
        const top = map.get(cls.name);
        for (const e of ctor ? [top, top?.byFamily?.get(family)] : []) {
          // Only an entry standing for THIS directory's definition, and only
          // when the part seen first declared no constructor.
          if (!e || e.ctorSymbol || e.file.slice(0, e.file.lastIndexOf("/") + 1) !== dir) continue;
          e.file = a.filePath;
          e.classLine = cls.line;
          e.ctorSymbol = `${cls.name}.${ctor!.name}`;
          e.ctorLine = ctor!.line;
        }
        continue;
      }
      const ctor = ownConstructor(cls, a.language);
      const fresh = (): ClassCatalogEntry => ({
        file: a.filePath,
        projectId: a.projectId,
        classLine: cls.line,
        ctorSymbol: ctor ? `${cls.name}.${ctor.name}` : undefined,
        ctorLine: ctor?.line,
        count: 1,
      });
      const existing = map.get(cls.name);

      if (!existing) {
        const entry = fresh();
        if (family) entry.byFamily = new Map([[family, fresh()]]);
        map.set(cls.name, entry);
        if (partKey) partsSeen.add(partKey);
        continue;
      }

      // Total stays the honest count of definitions; the per-family tally is
      // what ambiguity is judged on, since a target in another family is never
      // eligible anyway.
      existing.count++;
      if (partKey) partsSeen.add(partKey);
      if (!family) continue;
      existing.byFamily ??= new Map();
      const bucket = existing.byFamily.get(family);
      if (bucket) bucket.count++;
      else existing.byFamily.set(family, fresh());
    }
  }
  return map;
}

/**
 * The catalog entry a call in `sourceFile` should be judged against: the
 * definitions of that name in the caller's own language family (manifest
 * `family`, else the language). A missing family is the language itself, never
 * "eligible for every family". No same-family definition is no entry — not the
 * global namesake.
 */
function classEntryFor(
  entry: ClassCatalogEntry | undefined,
  sourceFile: string,
  language?: string,
): ClassCatalogEntry | undefined {
  if (!entry?.byFamily) return entry;
  const family = familyOf(language ?? getLanguageForFile(sourceFile), sourceFile);
  if (!family) return entry;
  return entry.byFamily.get(family);
}

/** Per-(project, class name) catalog: lets injection resolution disambiguate a
 *  type name that's unique within the caller's project but duplicated elsewhere. */
/** Cap on per-name candidate files kept for closest-dir disambiguation. */
const CLASS_CANDIDATE_CAP = 8;

/**
 * Per sub-project, every class name → the first file declaring it, the count
 * of declarations and the files themselves, so a class-name lookup can tell a
 * unique definition from a name declared in several places.
 */
function buildClassCatalogByProject(
  analyses: FileAnalysis[],
): Map<string, { file: string; count: number; files: string[] }> {
  const map = new Map<string, { file: string; count: number; files: string[] }>();
  const dirsSeen = new Map<string, Set<string>>();
  for (const a of analyses) {
    const dir = a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1);
    for (const cls of a.classes) {
      const key = `${a.projectId}\x00${cls.name}`;
      const existing = map.get(key);
      let dirs = dirsSeen.get(key);
      if (!dirs) dirsSeen.set(key, (dirs = new Set()));
      // Parts of one type in one directory count once (see buildClassCatalog).
      const newDefinition = !typesSpanFiles(a.language) || !dirs.has(dir);
      dirs.add(dir);
      if (existing) {
        if (newDefinition) existing.count++;
        // Keep a bounded candidate list — a name defined in a handful of
        // places can still be disambiguated by directory proximity; one
        // defined everywhere (Config, Program) is hopeless either way.
        if (existing.files.length < CLASS_CANDIDATE_CAP) existing.files.push(a.filePath);
      } else {
        map.set(key, { file: a.filePath, count: 1, files: [a.filePath] });
      }
    }
  }
  return map;
}

interface LeafCatalogEntry {
  file: string;
  projectId: string;
  def: SymbolDef;
  /** How many definitions of this name there are in the entry's family (1 = unambiguous). */
  count: number;
  /** The same entry restricted to one language family. Uniqueness is judged per family. */
  byFamily?: Map<string, LeafCatalogEntry>;
}

/**
 * Global unqualified-name catalog: symbolName → the single definition of it.
 * Backs the last-resort heuristic for untracked receivers (`processor.run()`):
 * only names defined exactly once are linkable, which is what keeps the
 * heuristic safe on large projects — common names are never unique. A file's
 * index keys a bare name once, so its definitions are counted from the
 * qualified keys: `Coach.Drill` and `Player.Drill` in one file are two. A
 * subclass overriding its base's method in the same file (`ZipSink.add` below
 * `Sink.add`) is that method again: the base's declaration stands for both,
 * and dispatch fans out from it.
 */
function buildLeafCatalog(
  symbolIndex: Map<string, Map<string, SymbolDef>>,
  projectOf: Map<string, string>,
  classAt: Map<string, ClassInfo>,
  languageOf: Map<string, string>,
): Map<string, LeafCatalogEntry> {
  const map = new Map<string, LeafCatalogEntry>();
  for (const [filePath, syms] of symbolIndex) {
    const family = familyOf(languageOf.get(filePath), filePath);
    // The classes of this file that declare each bare name as a method.
    const methods = new Map<string, string[]>();
    for (const [name, def] of syms) {
      const dot = name.lastIndexOf(".");
      if (dot <= 0 || def.reexport) continue;
      const leaf = name.slice(dot + 1);
      (methods.get(leaf) ?? methods.set(leaf, []).get(leaf)!).push(name.slice(0, dot));
    }
    // The topmost class of the file, up `extends`, that declares the method: where an override's method is declared.
    const rootOf = (cls: string, leaf: string): string => {
      let root = cls;
      const seen = new Set([cls]);
      for (let base = bareClassName(classAt.get(memberKey(filePath, cls))?.extends); base && !seen.has(base); ) {
        seen.add(base);
        if (syms.has(`${base}.${leaf}`)) root = base;
        base = bareClassName(classAt.get(memberKey(filePath, base))?.extends);
      }
      return root;
    };
    const several = symbolIndex instanceof SymbolIndexMap ? symbolIndex.several.get(filePath) : undefined;
    const named: Array<[string, SymbolDef | undefined]> = [];
    for (const entry of syms) if (!entry[0].includes(".")) named.push(entry);
    for (const name of several ?? []) named.push([name, undefined]);
    for (const [name, bareEntry] of named) {
      const roots = new Set((methods.get(name) ?? []).map((cls) => rootOf(cls, name)));
      // A defined type over a basic, collection or func type (`ClassInfo.kind: "type"`) is converted to, never reached by a
      // member call `x.Name(…)`: it is no namesake of a method of that name (`func (r Ref) Kind() Kind`).
      const bare = bareEntry && classAt.get(memberKey(filePath, name))?.kind === "type" && bareEntry.name === name ? undefined : bareEntry;
      const first = bare ?? syms.get(`${[...roots][0]}.${name}`);
      if (!first) continue;
      // One method of one hierarchy stands as its root's declaration.
      const def = first.name.includes(".") && roots.size === 1 ? syms.get(`${[...roots][0]}.${name}`) ?? first : first;
      // A free function (or class) of the name is one more.
      const count = Math.max(1, roots.size + (first.name.includes(".") ? 0 : 1));
      const existing = map.get(name);
      const projectId = projectOf.get(filePath) ?? "root";
      const fresh = (): LeafCatalogEntry => ({ file: filePath, projectId, def, count });
      if (existing) {
        existing.count += count;
        if (family) {
          existing.byFamily ??= new Map();
          const bucket = existing.byFamily.get(family);
          if (bucket) bucket.count += count;
          else existing.byFamily.set(family, fresh());
        }
      } else {
        const entry = fresh();
        if (family) entry.byFamily = new Map([[family, fresh()]]);
        map.set(name, entry);
      }
    }
  }
  return map;
}

/** The unique-name candidate in the caller's language family, or none. */
function leafEntryFor(
  entry: LeafCatalogEntry | undefined,
  sourceFile: string,
  language?: string,
): LeafCatalogEntry | undefined {
  if (!entry?.byFamily) return entry;
  const family = familyOf(language ?? getLanguageForFile(sourceFile), sourceFile);
  if (!family) return entry;
  return entry.byFamily.get(family);
}

/**
 * Pick the candidate whose file shares the longest leading directory path with
 * `sourceFile` — used to disambiguate a duplicated type name across packages
 * (`app/IAppService` vs `mobileapp/IAppService`) by caller proximity. Returns
 * null on a tie so the caller can fall through instead of guessing.
 */
export function closestByDir<T>(items: T[], sourceFile: string, fileOf: (t: T) => string): T | null {
  if (items.length === 0) return null;
  if (items.length === 1) return items[0]!;
  const src = sourceFile.split("/").slice(0, -1);
  const score = (f: string): number => {
    const p = f.split("/").slice(0, -1);
    let n = 0;
    while (n < src.length && n < p.length && src[n] === p[n]) n++;
    return n;
  };
  let best: T | null = null;
  let bestScore = -1;
  let tie = false;
  for (const it of items) {
    const s = score(fileOf(it));
    if (s > bestScore) { bestScore = s; best = it; tie = false; }
    else if (s === bestScore) tie = true;
  }
  return tie ? null : best;
}

/**
 * Does `language` split one type across files of a directory (partial
 * classes, extensions, out-of-line methods, Go methods beside their struct —
 * `LanguagePluginManifest.typesSpanFiles`)? Only there are same-named classes
 * of one directory one type; in Python or Java they are different classes.
 */
function typesSpanFiles(language: string | undefined): boolean {
  return !!language && pluginFor(language as Language)?.typesSpanFiles === true;
}

/** Does `language` write a type and its companion as two same-named declarations of one file (`LanguagePluginManifest.companionPairs`)? */
function companionPairs(language: string | undefined): boolean {
  return !!language && pluginFor(language as Language)?.companionPairs === true;
}

/** The line of the innermost class of `classes` whose lines hold `cls` (a nested class's owner), 0 for a top-level one. */
function enclosingClassLine(classes: readonly ClassInfo[], cls: ClassInfo): number {
  let line = 0;
  let size = Infinity;
  for (const c of classes) {
    if (c === cls || c.synthetic || c.line > cls.line || c.endLine < cls.endLine || (c.line === cls.line && c.endLine === cls.endLine)) continue;
    if (c.endLine - c.line < size) {
      size = c.endLine - c.line;
      line = c.line;
    }
  }
  return line;
}

/**
 * The declarations of `name` in `file` that are one type: the class `classAt` holds and its companions, the same-named
 * ones the file declares inside the same enclosing class, by their lines (a class and its object; a nested `Table` of
 * another object is another type). `name` may be a twin's key (`Player@L3`). Only the class itself where the file
 * declares the name once.
 */
function companionClasses(ctx: LinkContext, file: string, name: string): ClassInfo[] {
  const memo = (ctx.memos.companionClasses ??= new Map());
  const key = `${file}\0${name}`;
  let found = memo.get(key);
  if (!found) memo.set(key, (found = companionClassesOf(ctx, file, name)));
  return found;
}

function companionClassesOf(ctx: LinkContext, file: string, name: string): ClassInfo[] {
  const primary = ctx.classAt.get(memberKey(file, name));
  const analysis = analysisByFileOf(ctx).get(file);
  const bare = plainSymbol(name);
  if (!primary || !analysis || !twinClassNames(analysis.classes)?.has(bare)) return primary ? [primary] : [];
  const owner = enclosingClassLine(analysis.classes, primary);
  return analysis.classes.filter((c) => c.name === bare && !c.synthetic && enclosingClassLine(analysis.classes, c) === owner);
}

/** Are `language`'s identifiers case-insensitive (VB, Pascal — `caseInsensitiveNames`)? */
function caseInsensitive(language: string | undefined): boolean {
  return !!language && pluginFor(language as Language)?.caseInsensitiveNames === true;
}

/** Are a type's parts the files of its own directory only (`typePartsInDirectory`: Go)? */
function partsInDirectoryOf(language: string | undefined): boolean {
  return !!language && pluginFor(language as Language)?.typePartsInDirectory === true;
}

/** Does an import put the imported file's top-level functions in scope (`importsShareScope`)? */
function importsShareScope(language: string | undefined): boolean {
  return !!language && pluginFor(language as Language)?.importsShareScope === true;
}

/** A member/method name as `language` compares it. */
/** Is `language` a design format (`designFormat`: a Delphi `.dfm`) rather than code declaring types? */
function isDesignFormat(language: string | undefined): boolean {
  return !!language && pluginFor(language as Language)?.designFormat === true;
}

/** Class-level call names that construct an instance in `language` (`constructorCalls`). */
function constructorCallsOf(language: string | undefined): readonly string[] {
  return (language && pluginFor(language as Language)?.constructorCalls) || [];
}

/** Whether `name` is one of the language's constructor calls (`new`, …), compared as the language compares names. */
function isConstructorCall(language: string | undefined, name: string): boolean {
  const key = nameKey(language, name);
  return constructorCallsOf(language).some((c) => nameKey(language, c) === key);
}

/** Are `language`'s function and method names case-insensitive (all of its identifiers, or `caseInsensitiveCallables` — PHP)? */
function callablesFoldCase(language: string | undefined): boolean {
  if (!language) return false;
  const plugin = pluginFor(language as Language);
  return plugin?.caseInsensitiveNames === true || plugin?.caseInsensitiveCallables === true;
}
/** A symbol name as the language compares it: lowercased for case-insensitive languages. */
function nameKey(language: string | undefined, name: string): string {
  return caseInsensitive(language) ? name.toLowerCase() : name;
}

/**
 * The definition of class `name` among `files`, judged from `nearFile`: the
 * one closest by directory. When the closest are all in ONE directory of a
 * language whose types span files (`typesSpanFiles`) they are one type split
 * across files — a Swift class and its `extension`, a C#
 * partial class, Go method stubs beside their struct — and the richest
 * declaration stands for it (a base class, then the most members, then the
 * path, for determinism); its members and methods are found across the split
 * (`buildMemberTypes` partners, `methodBesideClass`). Otherwise a tie is null.
 */
function pickDefinition(
  name: string,
  files: readonly string[],
  nearFile: string,
  declOf: (file: string, name: string) => ClassInfo | undefined,
  languageOf: (file: string) => string | undefined,
  /** Whether `nearFile` reaches a file through its includes (where includes share scope). */
  reaches?: (file: string) => boolean,
): string | null {
  if (files.length === 0) return null;
  if (files.length === 1) return files[0]!;
  // The referencing file's own directory before a subdirectory sharing its whole path.
  const nearDir = nearFile.slice(0, nearFile.lastIndexOf("/") + 1);
  const sameDir = files.filter((f) => f.slice(0, f.lastIndexOf("/") + 1) === nearDir);
  if (sameDir.length > 0 && sameDir.length < files.length) return pickDefinition(name, sameDir, nearFile, declOf, languageOf, reaches);
  const src = nearFile.split("/").slice(0, -1);
  const score = (f: string): number => {
    const p = f.split("/").slice(0, -1);
    let n = 0;
    while (n < src.length && n < p.length && src[n] === p[n]) n++;
    return n;
  };
  let bestScore = -1;
  let best: string[] = [];
  for (const f of files) {
    const sc = score(f);
    if (sc > bestScore) { bestScore = sc; best = [f]; }
    else if (sc === bestScore) best.push(f);
  }
  if (best.length === 1) return best[0]!;
  const dir = (f: string) => f.slice(0, f.lastIndexOf("/") + 1);
  if (new Set(best.map(dir)).size !== 1 || !best.every((f) => typesSpanFiles(languageOf(f)))) return null;
  // Where includes put declarations in scope, a class is written once: `club.h` and the `club.cpp` defining its
  // methods are one type, but two headers each declaring `Club` are namesakes. The caller's own declaration, else
  // the one its includes reach, is the one it means; otherwise nothing here says which.
  const declared = best.filter((f) => importsShareScope(languageOf(f)) && declOf(f, name) && !declOf(f, name)!.extension);
  if (declared.length > 1) {
    if (declared.includes(nearFile)) return nearFile;
    const reached = reaches ? declared.filter(reaches) : [];
    return reached.length === 1 ? reached[0]! : null;
  }
  const rank = (f: string): [number, number, number] => {
    const c = declOf(f, name);
    return [c?.extends ? 1 : 0, c?.properties.length ?? 0, c?.methods.length ?? 0];
  };
  return [...best].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    return rb[0] - ra[0] || rb[1] - ra[1] || rb[2] - ra[2] || (a < b ? -1 : a > b ? 1 : 0);
  })[0]!;
}

/**
 * Shared guard for the heuristic (global-name) strategies: only link to an
 * unambiguous target in the same sub-project, and never from production code
 * into test-fixture files.
 */
function isSafeHeuristicTarget(
  entry: { file: string; projectId: string; count: number },
  sourceFile: string,
  sourceProjectId: string,
  opts: { allowCrossProject?: boolean } = {},
): boolean {
  // A name-only heuristic never crosses language families — a JS `new Error()`
  // must not bind a C# `Error` class even when the name is globally unique.
  // Deliberate cross-language joins (QML→C++, webflow→Java) run as dedicated
  // resolvers, not these strategies. A language with no family is the language
  // itself, never eligible for every other family's unique namesake.
  const srcFamily = familyOf(getLanguageForFile(sourceFile), sourceFile);
  const tgtFamily = familyOf(getLanguageForFile(entry.file), entry.file);
  return (
    !!srcFamily && !!tgtFamily && srcFamily === tgtFamily &&
    entry.count === 1 &&
    entry.file !== sourceFile &&
    // Clean/layered architectures deliberately reference types across sub-projects
    // (Api `new XCommand()` → Application, Application → Domain entities,
    // everyone → Shared). `count === 1` (globally unique name) already guarantees
    // the target is unambiguous, so cross-project resolution is safe to allow for
    // callers that opt in; same-name collisions (count > 1) stay blocked.
    (opts.allowCrossProject || entry.projectId === sourceProjectId) &&
    !(inFixtureFolder(entry.file) && !inFixtureFolder(sourceFile)) &&
    // Production code never reaches into a test by name alone (a Flutter `integration_test/` helper).
    !(isTestFile(entry.file, getLanguageForFile(entry.file) ?? undefined) && !isTestFile(sourceFile, getLanguageForFile(sourceFile) ?? undefined))
  );
}

/**
 * Index files by the last segment of their directory (`repository/x.go` →
 * "repository"), so Strategy 6's package-directory match is a lookup instead
 * of an all-files scan per call.
 */
function buildDirTailIndex(
  symbolIndex: Map<string, Map<string, SymbolDef>>,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const filePath of symbolIndex.keys()) {
    const slash = filePath.lastIndexOf("/");
    if (slash === -1) continue; // root files have no package dir
    const dir = filePath.slice(0, slash);
    const tail = dir.slice(dir.lastIndexOf("/") + 1);
    let arr = map.get(tail);
    if (!arr) map.set(tail, (arr = []));
    arr.push(filePath);
  }
  return map;
}

/** What a template's handler calls: the function it names, and each further one a compound handler calls. */
function handlersOf(el: InteractiveElementInfo): string[] {
  return el.handler ? [el.handler, ...(el.calls ?? [])] : [];
}

/**
 * A template's event handler that names a method its component class inherits
 * (`(click)="cancel()"` in a dialog extending a base dialog that declares
 * `cancel`): the click runs the base class's method. Linked from the file's
 * `<component>` anchor — the markup has no function of its own — so the trace
 * and the screen's reach follow it. A method the file declares itself needs
 * no link: the handler names it in place.
 */
function inheritedHandlerLinks(analyses: readonly FileAnalysis[], ctx: LinkContext): SymbolLink[] {
  const out: SymbolLink[] = [];
  for (const a of analyses) {
    if (!a.interactiveElements?.length || !a.classes.some((c) => c.extends)) continue;
    const own = new Set([...a.functions.map((f) => f.name), ...a.classes.flatMap((c) => [...c.methods.map((m) => m.name), ...c.properties.map((p) => p.name)])]);
    const done = new Set<string>();
    for (const el of a.interactiveElements) for (const handler of handlersOf(el)) {
      const name = /^\s*(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:\(|$)/.exec(handler)?.[1];
      if (!name || own.has(name) || done.has(name)) continue;
      done.add(name);
      for (const cls of a.classes) {
        if (!cls.extends) continue;
        const hit = findMethodInClass(ctx, cls.name, a.filePath, name);
        if (!hit || (hit.file === a.filePath && hit.symbol.startsWith(`${cls.name}.`))) continue;
        out.push({
          sourceFile: a.filePath,
          sourceSymbol: "<component>",
          sourceLine: el.line,
          callName: name,
          targetFile: hit.file,
          targetSymbol: hit.symbol,
          targetLine: hit.line,
          confidence: "EXTRACTED",
          strategy: "inheritance",
          relation: relationForStrategy("inheritance"),
        });
        break;
      }
    }
  }
  return out;
}

/** The strategies whose link names a receiver of a known type, the ones an arity refusal may climb from into the supertypes (`direct` only for a bare or `this` call). */
const CLIMBING_STRATEGIES: ReadonlySet<SymbolLinkStrategy> = new Set(["direct", "injection", "interface-redirect", "di-binding", "class-name", "inheritance"]);

/** Strategies that resolved a call through its receiver's declared type. */
const TYPED_RECEIVER_STRATEGIES: ReadonlySet<SymbolLinkStrategy> = new Set(["injection", "interface-redirect", "di-binding"]);

/**
 * A template's event handler that calls a member of a component field
 * (`(click)="downloads.resumeQueue()"` where the class declares
 * `downloads = inject(DownloadService)`): the markup closes over the instance,
 * so the click is the call `this.downloads.resumeQueue()` written in the class
 * body, resolved the same way — through the field's declared or injected type.
 * Only a typed receiver links: a field nothing types (a signal, a template
 * ref) is no evidence. Linked from the file's `<component>` anchor, as an
 * inherited handler is.
 */
function fieldHandlerLinks(analyses: readonly FileAnalysis[], ctx: LinkContext): SymbolLink[] {
  const out: SymbolLink[] = [];
  for (const a of analyses) {
    if (!a.interactiveElements?.length || !a.classes.length) continue;
    const done = new Set<string>();
    for (const el of a.interactiveElements) for (const handler of handlersOf(el)) {
      const chain = /^\s*(?:this\.)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*(?:\(|$)/.exec(handler)?.[1];
      if (!chain || done.has(chain)) continue;
      done.add(chain);
      const head = chain.slice(0, chain.indexOf("."));
      for (const cls of a.classes) {
        if (!cls.properties.some((p) => p.name === head) && !cls.methods.some((m) => m.name === "constructor" && m.params.some((p) => p.name === head))) continue;
        const link = resolveCallToDefinition(a.filePath, `${cls.name}.<template>`, { name: `this.${chain}`, kind: "internal", target: null, line: el.line }, a, ctx);
        if (!link || !TYPED_RECEIVER_STRATEGIES.has(link.strategy!)) continue;
        out.push({ ...link, sourceSymbol: "<component>", callName: chain });
        break;
      }
    }
  }
  return out;
}

/** What one link run caches, created with its context and never shared between two (do not spread a context); a field marked optional is built on first use. */
interface LinkMemos {
  /** `importedLibraryClassIn`: the memoized `libraryImportLookup` of this run. */
  importedLibrary?: (source: FileAnalysis, typeName: string) => boolean;
  /** `linkedHeadDef`: how many functions of a file carry each name, counted once per file. */
  functionNameCounts?: Map<FileAnalysis, Map<string, number>>;
  /** Per file, the names its classes' methods carry (`directCallMisfit`). */
  methodNames?: Map<FileAnalysis, Set<string>>;
  /** `linkedHeadDef`: the answer per caller, name and chain line (null: none), so k chains of one callable resolve its calls once each. */
  linkedHeads?: Map<string, SymbolDef | null>;
  /** `usingTarget` per using-declaration (null: it names nothing). */
  usingTargets?: Map<ImportInfo, { file: string; def: SymbolDef } | null>;
  /** `qualifiedTypeRef`: per declaring file and package, each directory's matching depth with the file's imports of that package. */
  qualifiedTails?: Map<string, Map<string, number>>;
  /** Classes named by their namespace path (`club::Player`), by last name: built on first use. */
  namespacedByLeaf?: Map<string, string[]>;
  /** Per file, the class names it declares, imports or names as a type: built per file on first ask (`classInSight`). */
  classesInSight?: Map<string, Set<string>>;
  /** `declarerUnderWrittenPath` results by file, head class and member name (null: none). */
  writtenPathDeclarer?: Map<string, SymbolDef | null>;
  /** `inheritedFieldType` results per class, by file and field name (null: none). */
  inheritedField?: Map<ClassInfo, Map<string, string | null>>;
  /** `companionClasses` results by file and name. */
  companionClasses?: Map<string, ClassInfo[]>;
  /** Per class (`memberKey`), its properties marked `embedded` (a Go struct's promoted members): built on first ask. */
  embeddedProps?: Map<string, NonNullable<ClassInfo["properties"]>>;
  projectStatic: Map<string, string[]>;
  inScopeBinding: Map<string, Array<{ holder: FileAnalysis; binding: ModuleBindingInfo }>>;
  moduleStem: Map<string, Set<string>>;
  pathScope: Map<string, boolean>;
  typeFile: Map<string, string | null>;
  importedFiles: Map<string, string[]>;
  includeClosure: Map<string, Set<string>>;
  /** `classNamedBySuffix` per (file, name). */
  classBySuffix?: Map<string, ClassInfo | undefined>;
  /** Per file that declares a class name twice, its owner index (each twin's id path; `twinUnderWrittenPath`). */
  twinOwnerIndex?: Map<string, OwnerIndex>;
  /** `visibleImports` per file (only for `importsShareScope` languages); callers only read the lists. */
  visibleImports?: Map<string, readonly ImportInfo[]>;
  /** `namespaceImports` per file. */
  namespaceImports?: Map<string, { directives: ImportInfo[]; declared: Map<string, ImportInfo> }>;
  /** Per language, every namespace path some file declares a function or class in, with each of its prefixes (`aliasTarget`). */
  knownNamespaces?: Map<string, Set<string>>;
  /** Whether any file of the run declares a namespace alias (`FileAnalysis.namespaceAliases`). */
  namespaceAliasesSeen?: boolean;
  /** `aliasTarget` per namespace alias. */
  aliasTargets?: Map<NamespaceAliasInfo, string>;
  /** Per file, the namespace-scope aliases of the other files its includes reach, by name (`aliasedQualifier`). */
  includedAliases?: Map<string, Map<string, Array<{ holder: FileAnalysis; alias: NamespaceAliasInfo }>>>;
  callableMembers: Map<string, boolean>;
  /** `importPath` per (importing file, source); the answer reads nothing the run changes. */
  importPath: Map<string, string | null>;
  /** `forwardedDefinition` of a lookup that starts at depth 0 with nothing seen, per (file, name); `definitionIn` is not cached. */
  forwarded?: Map<string, ForwardedDefinition | null>;
  /** The classes that prepend a module (`ClassInfo.mixins` kind `prepend`), by the module name as written. */
  prependedBy?: Map<string, Array<{ file: string; cls: ClassInfo }>>;
  /** `moduleMembers` per (caller file, scope's file, module, name); the arrays are shared, so callers only read them. */
  moduleMembers?: Map<string, Array<{ file: string; def: SymbolDef }>>;
  codeHandlers?: Map<string, Array<{ file: string; handler: string; line: number; loose: boolean }>>;
  codeContracts?: Map<string, Array<{ file: string; symbol: string; line: number }>>;
  methodLeaves?: Map<string, Array<{ file: string; symbol: string; className: string }>>;
  bindingFilesByDir?: Map<string, FileAnalysis[]>;
  globalMembers?: Map<string, Array<{ a: FileAnalysis; g: GlobalMemberDef }>>;
  /** `typeRefFor` per (type, file, sub-project, written type), kept only where the answer did not ask for the namespace scope. */
  typeRef?: Map<string, { typeName: string; typeFile: string } | null>;
  /** `scopedName` per (file, symbol, consumer, name, depth, whether branches are wanted): the point and the branches it pushed. */
  scopedName?: Map<string, { point: InjectionPoint | null; branches: InjectionPoint[] }>;
  /** A file's classes of each name with their methods by name (the first of a method name wins), for `findEnclosingCallable`. */
  classMethodsByName?: Map<string, Map<string, Map<string, FunctionRow>>>;
  /** A file's methods spelled by one name more than once in a class (and its twins), by `Class.method`, in declaration order. */
  methodOverloads?: Map<string, Map<string, FunctionRow[]>>;
  /** `directoryFunction` per (caller file, name); the answers are shared, so callers only read them. */
  directoryFunction?: Map<string, { file: string; def: SymbolDef } | null>;
  /** `accessorTwinLine`: per file, the declaration lines of each property's read and write accessors, by symbol name. */
  accessorTwins?: Map<FileAnalysis, Map<string, { get?: number; set?: number; setObject?: number; lines: number[] }>>;
  /** `ownerPathType` per (from file, sub-project, written path). */
  ownerPathType?: Map<string, { typeName: string; typeFile: string } | null>;
  /** The value-flow host's `classOfType` per (file, written type). */
  classOfType?: Map<string, { file: string; name: string } | null>;
  /** `namespaceHeadMember` of a path of three or more names, per (caller file, path): the member found, or null. */
  namespaceHead?: Map<string, { file: string; symbol: string; line: number } | null>;
  /** Every name some file declares, folded to lower case (`declaredLeafNames`). */
  declaredLeaves?: Set<string>;
  /** `packageFilesOf` before the caller's own file is cut out, per (family, directory); callers only read the arrays. */
  packageDirFiles?: Map<string, string[]>;
  /** The language families in which some file holds a dispatch map (`familyHoldsMaps`; `""` = no family). */
  mapFamilies?: Set<string>;
  /** `FileAnalysis.functions` by name per file path (`functionsNamed`); callers only read the lists. */
  functionsByName?: Map<string, Map<string, FunctionRow[]>>;
  /** `namesakesByPosition` per (file, name). */
  namesakesByPosition?: Map<string, { sorted: FunctionRow[]; maxEnd: number[] }>;
  /** `includedDefinition` per (file, name). */
  includedDefinition?: Map<string, { file: string; def: SymbolDef } | null>;
  /** The files that include a file and define a name (`includedByLinks`), per (file, name). */
  includedBy?: Map<string, Array<{ file: string; symbol: string; line: number }>>;
}

/** Lookup tables built once per buildSymbolLinks run, shared by every call resolution. */
interface LinkContext {
  filePathMap: Map<string, string>;
  /** The run's caches (`LinkMemos`), empty at the start. */
  memos: LinkMemos;
  /** The call whose receiver chain is being typed (`argumentsMisfit` reads the head call written on its line). */
  chainSite?: { file: string; symbol: string; line: number };
  /** While a call's tail reading (`CallInfo.fallbackName`) resolves: the tail's first name, a member the written head states and no local or parameter. */
  tailHead?: string;
  /** The call being resolved: `findEnclosingCallable` of its caller's symbol picks the overload holding this line. */
  callAt?: { symbol: string; line: number };
  /** The simple names of the type aliases the project declares (one nested in a class by its last segment), built on first use by `directCallMisfit`. */
  aliasNames?: Set<string>;
  /** Names of the object-like macros whose body is one bare name, over the project (`FileAnalysis.renamingMacros`). */
  renamingMacroNames?: Set<string>;
  /** The project's classes and their supertypes (`projectTypeHierarchy`), built on first use by `argumentsMisfit`. */
  typeHierarchy?: TypeHierarchy;
  /** `packageTest` per file, filled on first use. */
  packageTestMemo?: Map<string, boolean>;
  /** Files of one declared package (sub-project + language + package), built on first use by `packageScope` languages. */
  samePackageIndex?: Map<string, string[]>;
  /** Files per directory (with trailing `/`), built on first use by `directoryScope` languages. */
  directoryFiles?: Map<string, string[]>;
  /** `FileAnalysis.projectGlobals` by sub-project, language and (folded) name, built on first use. */
  projectGlobalIndex?: Map<string, Array<{ file: string; symbol: string; module?: string; namespace?: string }>>;
  /** Names some project function or method bears, built on first use. */
  callableNames?: Set<string>;
  /** `${family}\0${package}` → the files declaring it (`importsNamePackages`), built on first use. */
  packageFiles?: Map<string, string[]>;
  /** Per file, the files it sees by package (`importsNamePackages`). */
  packageScopeCache?: Map<string, Set<string>>;
  /** Symbol name → the files whose symbols include it, in `symbolIndex` order (built on first use). */
  filesBySymbol?: Map<string, string[]>;
  /** Per file, the files that include it transitively (`textualInclude` languages only), built on first use. */
  includers?: Map<string, string[]>;
  /** The exported programs of a language family by (folded) name, built on the first `entry` call. */
  entryPrograms?: Map<string, Map<string, Array<{ file: string; name: string; line: number }>>>;
  /** Analyzed files by file name, built on first use (`autoloadedFiles`). */
  filesByName?: Map<string, string[]>;
  /**
   * Where a language looks constants up lexically (`lexicalConstants`): each class by the full
   * path it is declared at (`League::Club` for `class Club` in `module League`) → its files and
   * the name each declares it under. Built on first use.
   */
  typePaths?: Map<string, Array<{ file: string; name: string; line?: number }>>;
  /** Every name a segment of a `typePaths` path spells (`League`, `Club`), built on first use. */
  constantNames?: Set<string>;
  /** Analyses by path, built on first use (re-export following). */
  analysisByFile?: Map<string, FileAnalysis>;
  /** Lazy: each file's classes that `use` a module handing over only flagged members (`mixins[].injectedOnly`); most files have none. */
  injectingClasses?: Map<string, ClassInfo[]>;
  /** Whether any file carries a module binding named by a qualified path (`League::SERVICE`); computed on first use. */
  hasQualifiedBindings?: boolean;
  /** Whether any function of the run states `resultHops`, asked once: no other run looks a call's result hops up. */
  hasResultHops?: boolean;
  /** File → the files whose scope it is part of (`ImportInfo.inScope.shared`), built on first use. */
  scopeLibraries?: Map<string, string[]>;
  /** Analyzed files by lowercased stem, built on first use (`declarationExtensions`). */
  filesByStem?: Map<string, string[]>;
  /** Every function-like macro name some analyzed file defines, built on first use: a call of any other name asks nothing further. */
  macroNames?: Set<string>;
  /** Per file, built on first use: the macros its includes reach, by name, one list of definitions per include depth (nearest first). */
  macroReach?: Map<string, Array<Map<string, Array<{ file: string; macro: MacroInfo }>>>>;
  /** Per file, how its callables nest (null: none nests in another), built on first use. */
  nestedScopes?: Map<string, NestedScopes | null>;
  /** What a plugin's import resolver asks of the project, built on first use. */
  importResolve?: ImportResolveContext;
  /** Free functions by language + namespace-qualified name (lowercased), built on first use. */
  namespacedFunctions?: Map<string, Array<{ file: string; def: SymbolDef }>>;
  /** The using-declarations by language + the namespace-qualified name they introduce (`ImportInfo.declaredIn`), built on first use. */
  reexportedNames?: Map<string, ImportInfo[]>;
  symbolIndex: Map<string, Map<string, SymbolDef>>;
  /** Type aliases the files declare, followed for declared receiver types (null: none). */
  typeAliases: TypeAliasIndex | null;
  /** The collection types files declare (`FileAnalysis.collectionTypes`), read for the element a loop, index or receive hands out (null: none). */
  collectionTypes: TypeAliasIndex | null;
  /** Lazy: `${file}\0${class}` → its base class as located from that file (null: none in the project). */
  parentAt?: Map<string, { parentClass: string; parentFile: string } | null>;
  /** `${file}\0${class}` → member → declared type (own + inherited). */
  memberTypes: Map<string, Map<string, InjectionPoint>>;
  /** File-level flattening of `memberTypes`, for calls outside a class body. */
  injectionMap: Map<string, InjectionPoint>;
  /** DI container registrations by service. */
  bindings: Map<string, IndexedBinding[]>;
  /** `${file}\0${class}` → its ClassInfo (kind, base class). */
  classAt: Map<string, ClassInfo>;
  /** Base class → the classes extending it, built on first use (`overrideBelow`). */
  subclasses?: Map<string, Array<{ name: string; file: string }>>;
  /** Class name → every file declaring it (capped), for type-space lookups. */
  classFiles: Map<string, string[]>;
  /** `${qualifier}\0${class}` → the files whose package the qualifier ends and that declare the class (`new B.Ball()`), built on use. */
  packageClassFiles?: Map<string, FileAnalysis[]>;
  /** `${file}\0${symbol}` of extension methods (a parameter `isReceiver`). */
  extensionMethods: Set<string>;
  /** `Class.method` → files defining it (partial classes, Go methods beside their type); folded for case-insensitive languages. */
  qualifiedDefs: Map<string, string[]>;
  /** Lazy per-file lowercase symbol index for case-insensitive languages. */
  foldedSymbols: Map<string, Map<string, SymbolDef>>;
  analyses: FileAnalysis[];
  /** Lazy: top-level function name → definitions (provider functions in bindings). */
  functionsByName?: Map<string, Array<{ file: string; returnType: string | null }>>;
  /** Lazy: facade class name → the files whose top-level functions it names (`FileAnalysis.facadeClass`). */
  facadeFiles?: Map<string, string[]>;
  /** Lazy: extension method name → definitions with their receiver type. */
  extensions?: Map<string, ExtensionDef[]>;
  /** Lazy: extension method name → the extensions on a collection of one element type (`on List<Club>`). */
  collectionExtensions?: Map<string, CollectionExtensionDef[]>;
  /** File → its analysis (built with the context). */
  analysisAt: Map<string, FileAnalysis>;
  /** The simple names of every function or method marked `getter`: a read of any other name runs nothing. */
  getterNames?: Set<string>;
  /** Lazy, per language: what its plugin says the users of a component pick of a record read at run time (`recordChoice`). */
  recordChoices?: Map<string, RecordChoice | null>;
  /**
   * Call sites a plugin states run a held function value (`ValueFlowFact` invoke, `callSiteKey`): the name tiers
   * never resolve them, so a namesake of the callee's name cannot take the call. Absent when no file states facts.
   */
  invokeSites?: Map<string, "suppress" | "same-file">;
  /**
   * The names a class declares a `PropertyInfo.callable` member under (`callableQuestions`) — fields holding a
   * function, unlike `callableNames`, the names functions and methods bear.
   */
  callableFieldNames?: Set<string>;
  /** Lazy: per language and name, the files declaring it a function-type alias or a class (`functionTypeQuestion`). */
  fnTypeDecls?: Map<string, { aliases: string[]; classes: string[] }>;
  /** Lazy: the answers `functionTypeQuestion` gave, `file\0type` → function type or not. */
  fnTypeAnswers?: Map<string, boolean>;
  /** Lazy: per language family, the classes each declared package holds (`judgePlatformFunctionType`'s shadowing and import checks). */
  fnTypePackages?: Map<string, Map<string, Set<string>>>;
  /**
   * Lazy: the map calls `dispatchMapCall` is resolving (`file\0scope\0name`). Two values assigned from each
   * other (`a.value = b.value` in one function, `b.value = a.value` in another) would otherwise send
   * each map call back to the other until the stack runs out.
   */
  mapCallsInFlight?: Set<string>;
  /**
   * Links a resolution produces besides its own: the `reference` edge from a
   * caller to the interface method a redirected/bound call goes through.
   */
  extraLinks: SymbolLink[];
  /** The sink `buildSymbolLinks` was handed for attribute assignments; absent when nobody reads them. */
  attributeWrites?: AttributeWriteSite[];
  interfaceImplMap: Map<string, InterfaceImplInfo>;
  classCatalog: Map<string, ClassCatalogEntry>;
  /** `${projectId}\x00${className}` → {file, count} — for same-project uniqueness
   *  when a class name collides ACROSS projects (e.g. a PHP `ApiConnection` and a
   *  Dart `ApiConnection` in different sub-projects). */
  classByProject: Map<string, { file: string; count: number; files: string[] }>;
  leafCatalog: Map<string, LeafCatalogEntry>;
  dirTailIndex: Map<string, string[]>;
  /** Top-level symbol name → files that define it (in symbolIndex order). Lets
   *  Strategy 4 find the class file by O(1) lookup instead of scanning all files. */
  classNameIndex: Map<string, string[]>;
  /**
   * Classes whose own name is dotted (an Elixir module `PlausibleWeb.OAuth.MetadataController`),
   * by every dotted suffix of that name — what a Phoenix route names its controller by
   * (`OAuth.MetadataController`, under `scope "/", PlausibleWeb`). `classNameIndex` leaves
   * dotted names out, since there a dot means `Class.member`.
   */
  dottedClassSuffixIndex: Map<string, Array<{ file: string; name: string }>>;
  /** A namespaced class's trailing names (`Routes::Fixtures`, `Fixtures` of
   *  `League::Routes::Fixtures`) → the declarations ending that way. Strategy 4's
   *  relative-constant fallback. */
  namespaceSuffixIndex: Map<string, Array<{ file: string; name: string }>>;
  /** filePath → sub-project id, for project-scoped candidate selection. */
  projectOf: Map<string, string>;
  /** Lazy: languages some file of which declares a function in a namespace (`FunctionInfo.namespace`). */
  functionNamespaceLanguages?: Set<string>;
  /** Lazy: sub-projects whose exports are global without an import (`importsBindNames.autoImport`). */
  autoImportProjects?: Set<string>;
  /** filePath → language, for type-space checks on formats without an extension family. */
  languageOf: Map<string, string>;
  /** Lazy per-file cache: files this file's imports resolve to (Strategy 4's
   *  cross-project gate). */
  importedFilesCache: Map<string, Set<string>>;
  /** The project directory a package import names (`import-directories.ts`; Go by its go.mod module path). */
  importDirectory: ImportDirectoryResolver;
  /** The repository's packages by ecosystem (`import-directories.ts` `packageRootsOf`). */
  packageRoots: Map<string, PackageRoot[]>;
  /** The files each file reaches through its imports (`typesOnlyThroughImports`), answered once per file. */
  importReach: ImportReach;
  /** Per sub-project id: the packages its build imports into every file (`SubProject.implicitImports`). */
  implicitImports: Map<string, string[]>;
  /** Per sub-project id: the sub-projects its build declares (`SubProject.references`), closed over what those declare. */
  declaredReferences: Map<string, ReadonlySet<string>>;
  /** Per sub-project id: the `projectWide` imports its files write, built on first use. */
  projectWideImports?: Map<string, string[]>;
  /** Per language: the packages of its ecosystems, built on first use (`importPath`). */
  packagesByLanguage: Map<Language, PackageRoot[]>;
  /** Per package (directory + test flag): the files of the packages its files import (`packageScoped` languages). */
  packageImportsCache: Map<string, Set<string>>;
  /**
   * Sub-projects by the package their manifest declares, keyed per ecosystem
   * the way that ecosystem's `PackageManagerSpec` keys packages
   * (`packageKey`): what an import of a sibling sub-project resolves against,
   * with the same `importKey`/`prefixMatch` rules the dependency inventory
   * uses — `league_db_views_site::SiteView` (Cargo), `@acme/ui/Button` (npm),
   * `code.example.com/league/models/user` (Go), `my_pkg.models` (pypi).
   */
  packageProjects: Map<PackageEcosystem, Array<{ key: string; projectId: string }>>;
  /** Sub-projects an analysis imports by package (see `importedProjectsOf`). */
  importedProjectsCache: Map<string, Set<string>>;
  /** Sub-projects a file's non-path imports name or resolve into (`importedCrateProjectsOf`). */
  crateProjectsCache: Map<string, Set<string>>;
  /** File stems of a sub-project's files, computed once per project. */
  projectStemsCache: Map<string, Set<string>>;
  /** Lazy per-file cache: stems of the files this file's imports resolve to
   *  (Strategy 7's C/C++ header↔impl evidence). */
  importedStemsCache: Map<string, Set<string>>;
}

/** Lowercased basename without extension: `include/User.h` → "user". */
function fileStem(filePath: string): string {
  const base = filePath.slice(filePath.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

/**
 * A language whose package is its directory AND whose imports name package
 * directories (Go): an import loads every file of one directory, and what one
 * file of a package imports is in scope for its siblings' values too.
 */
function packageScoped(language: string): boolean {
  return importsNameDirectories(language) && !!pluginFor(language as Language)?.directoryScope;
}

/**
 * Whether `file` is a test of its package. A package-scoped language (Go) keeps only its own
 * rule (`_test.go`), which no import loads — not a directory name: `modules/test` is a package
 * like any. Elsewhere it is `isTestFile`, which also counts the plugin's own file names and a
 * `tests/` folder. Memoised per file for the run.
 */
function packageTest(ctx: LinkContext, file: string): boolean {
  const memo = (ctx.packageTestMemo ??= new Map());
  let known = memo.get(file);
  if (known === undefined) {
    const language = (ctx.languageOf.get(file) ?? "") as Language;
    const own = testFilePatternsFor(language);
    known = own.length > 0 && packageScoped(language) ? own.some((re) => re.test(file)) : isTestFile(file, language);
    memo.set(file, known);
  }
  return known;
}

/**
 * The top-level functions named `name` that the files sharing a header's stem
 * define (`include/helpers.h` → `src/helpers.cc`): files of its family and
 * sub-project that are no declaration files themselves, never a test. A
 * function its file keeps to itself (`isExported: false`: a C `static`) is
 * invisible to the includer.
 */
function definitionsBeside(
  ctx: LinkContext,
  header: string,
  declarations: readonly string[],
  name: string,
): Array<{ file: string; def: SymbolDef }> {
  if (!ctx.filesByStem) {
    ctx.filesByStem = new Map();
    for (const a of ctx.analyses) {
      const stem = fileStem(a.filePath);
      const list = ctx.filesByStem.get(stem);
      if (list) list.push(a.filePath);
      else ctx.filesByStem.set(stem, [a.filePath]);
    }
  }
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const family = extensionFamily(header);
  const project = ctx.projectOf.get(header);
  const out: Array<{ file: string; def: SymbolDef }> = [];
  const sameStem = ctx.filesByStem.get(fileStem(header)) ?? [];
  const dirOf = (f: string): string => f.slice(0, f.lastIndexOf("/") + 1);
  for (const file of sameStem) {
    if (file === header || declarations.some((ext) => file.endsWith(ext)) || extensionFamily(file) !== family) continue;
    // A body with a declaration file of its own beside it (`other/club.c` and `other/club.h`) defines that one's
    // names, not those of a header of the same name elsewhere.
    if (dirOf(file) !== dirOf(header) && sameStem.some((d) => dirOf(d) === dirOf(file) && declarations.some((ext) => d.endsWith(ext)))) continue;
    if (ctx.projectOf.get(file) !== project || packageTest(ctx, file)) continue;
    const def = symbolIn(ctx, file, name);
    if (!def || def.name.includes(".")) continue;
    // A stub that only extends a class declared elsewhere (an out-of-line constructor) defines no type: the header's class does.
    if (ctx.classAt.get(memberKey(file, def.name))?.extension) continue;
    const fn = ctx.analysisByFile.get(file)?.functions.find((f) => f.name === def.name && f.line === def.line);
    if (fn?.isExported === false) continue;
    out.push({ file, def });
  }
  return out;
}

/** The files of a package an import names: the directory's files of the importer's family, never its tests. */
function packageFilesOf(ctx: LinkContext, dir: string, fromFile: string): readonly string[] {
  ctx.directoryFiles ??= filesByDirectory(ctx.analyses);
  const family = extensionFamily(fromFile);
  // The directory's files of the family that are no tests, once per run; the caller's own file is cut out per call.
  const key = `${family ?? ""}\0${dir}`;
  const memo = (ctx.memos.packageDirFiles ??= new Map<string, string[]>());
  let files: string[] | undefined = memo.get(key);
  if (!files) {
    files = (ctx.directoryFiles.get(dir ? `${dir}/` : "") ?? []).filter((f) => extensionFamily(f) === family && !packageTest(ctx, f));
    memo.set(key, files);
  }
  const slash = fromFile.lastIndexOf("/");
  return (slash < 0 ? "" : fromFile.slice(0, slash)) === dir ? files.filter((f) => f !== fromFile) : files;
}

/** Do two files sit under the same path before their last "/"? (A file with no "/" keeps its name minus one character, as it always has.) */
function sameDirectory(a: string, b: string): boolean {
  return a.slice(0, a.lastIndexOf("/")) === b.slice(0, b.lastIndexOf("/"));
}

/**
 * Whether two files of one directory can share names: not when each states a package clause and the clauses differ
 * (`package club` and `package club_test`, an external test package that reaches its subject only through an import).
 */
function sameDirectoryPackage(a: FileAnalysis | undefined, b: FileAnalysis | undefined): boolean {
  return !a?.packageClause || !b?.packageClause || a.packageClause === b.packageClause;
}

/** Files the analysis's imports resolve to (cached per source file). */
function importedFilesOf(analysis: FileAnalysis, ctx: LinkContext): Set<string> {
  let set = ctx.importedFilesCache.get(analysis.filePath);
  if (!set) {
    if (packageScoped(analysis.language)) {
      set = packageImportsOf(analysis, ctx);
    } else {
      set = new Set();
      for (const imp of analysis.imports) for (const f of importFiles(ctx, imp, analysis.filePath)) if (f !== analysis.filePath) set.add(f);
      // Files its loader finds by the constants it names (Zeitwerk) count as imported.
      const autoload = manifestFor(analysis.language as Language)?.autoloadedFiles;
      if (autoload) for (const f of autoload(analysis, (suffix) => filesEndingWith(ctx, suffix))) if (f !== analysis.filePath) set.add(f);
      forwardThroughBarrels(set, analysis.filePath, ctx);
    }
    ctx.importedFilesCache.set(analysis.filePath, set);
  }
  return set;
}

/**
 * The files one import names: by the language's own module rules where it has
 * them (`resolveImport`: Rust `use crate::graph::{Node, Edge}` → the file
 * declaring each name, through the module's glob re-exports), else by
 * `importPath`.
 */
function importFiles(ctx: LinkContext, imp: ImportInfo, fromFile: string): string[] {
  const language = ctx.languageOf.get(fromFile) as Language | undefined;
  const own = language ? manifestFor(language)?.resolveImport : undefined;
  if (!own) {
    const f = importPath(ctx, imp.source, fromFile);
    return f ? [f] : [];
  }
  const out = new Set<string>();
  for (const spec of imp.specifiers.length > 0 ? imp.specifiers : [undefined]) {
    const f = own(fromFile, imp.source, spec === "*" ? undefined : spec, importResolveContext(ctx));
    if (f && ctx.filePathMap.get(f) === f) out.add(f);
  }
  return [...out];
}

/**
 * The function the framework hands to a parameter named `name` in `analysis` (`parameterInjector`):
 * the caller's own file first, else the nearest file declaring it (a `conftest.py` closer to the caller).
 */
function injectedFunction(ctx: LinkContext, analysis: FileAnalysis, name: string): { file: string; name: string; line: number } | null {
  const injects = manifestFor(analysis.language)?.parameterInjector;
  if (!injects) return null;
  const analysisAt = ctx.analysisAt;
  const hits: Array<{ file: string; name: string; line: number }> = [];
  for (const file of filesDefining(ctx, name)) {
    const fn = analysisAt.get(file)?.functions.find((f) => f.name === name);
    if (fn && injects(fn, file, analysis.filePath)) hits.push({ file, name: fn.name, line: fn.line });
  }
  if (hits.length === 0) return null;
  return hits.find((h) => h.file === analysis.filePath) ?? hits.reduce((a, b) => (b.file.length > a.file.length ? b : a));
}

/** The files whose symbols include `name`, in `symbolIndex` order (an index over every name, built on first use). */
function filesDefining(ctx: LinkContext, name: string): readonly string[] {
  if (!ctx.filesBySymbol) {
    ctx.filesBySymbol = new Map();
    for (const [file, syms] of ctx.symbolIndex) {
      for (const key of syms.keys()) {
        const list = ctx.filesBySymbol.get(key);
        if (list) list.push(file);
        else ctx.filesBySymbol.set(key, [file]);
      }
    }
  }
  return ctx.filesBySymbol.get(name) ?? [];
}

/** Analyzed files whose path is `suffix` or ends with `/suffix` (index by file name, built on first use). */
function filesEndingWith(ctx: LinkContext, suffix: string): readonly string[] {
  if (!ctx.filesByName) {
    ctx.filesByName = new Map();
    for (const a of ctx.analyses) {
      const name = a.filePath.slice(a.filePath.lastIndexOf("/") + 1);
      const list = ctx.filesByName.get(name);
      if (list) list.push(a.filePath);
      else ctx.filesByName.set(name, [a.filePath]);
    }
  }
  const files = ctx.filesByName.get(suffix.slice(suffix.lastIndexOf("/") + 1)) ?? [];
  return suffix.includes("/") ? files.filter((f) => f === suffix || f.endsWith(`/${suffix}`)) : files;
}

/**
 * A file that declares nothing of its own and only imports — a barrel
 * (`export 'operations/table_style.dart';` lines, an `index.ts` of `export *`)
 * — hands on what it loads: its imports join the importer's, three barrels deep.
 */
function forwardThroughBarrels(set: Set<string>, importer: string, ctx: LinkContext): void {
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  let frontier = [...set];
  for (let depth = 0; depth < 3 && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const file of frontier) {
      const barrel = ctx.analysisByFile.get(file);
      if (!barrel || barrel.functions.some((f) => !f.name.startsWith("<")) || barrel.classes.length > 0) continue;
      for (const imp of barrel.imports) {
        for (const f of importFiles(ctx, imp, file)) {
          if (f === importer || set.has(f)) continue;
          set.add(f);
          next.push(f);
        }
      }
    }
    frontier = next;
  }
}

/**
 * The files of every package the analysis's package imports (`packageScoped`):
 * a Go value's type is in scope wherever any file of the package imported it —
 * `t.Owner.Name()` in one file, the `user` import in the file declaring the
 * struct. A production file counts its non-test siblings; a test file adds its own.
 */
function packageImportsOf(analysis: FileAnalysis, ctx: LinkContext): Set<string> {
  const file = analysis.filePath;
  const dir = file.slice(0, Math.max(0, file.lastIndexOf("/")));
  const isTest = packageTest(ctx, file);
  const key = `${dir}\0${isTest ? file : ""}`;
  let set = ctx.packageImportsCache.get(key);
  if (set) return set;
  set = new Set();
  ctx.directoryFiles ??= filesByDirectory(ctx.analyses);
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const family = extensionFamily(file);
  const members = (ctx.directoryFiles.get(dir ? `${dir}/` : "") ?? []).filter(
    (f) => f === file || (extensionFamily(f) === family && !packageTest(ctx, f)),
  );
  for (const member of members) {
    const a = ctx.analysisByFile.get(member);
    if (!a) continue;
    for (const imp of a.imports) {
      const target = ctx.importDirectory(imp.source, member);
      if (target === null || target === dir) continue;
      for (const f of packageFilesOf(ctx, target, member)) set.add(f);
    }
  }
  ctx.packageImportsCache.set(key, set);
  return set;
}

/**
 * Sub-projects the analysis imports by declared package name: an import that
 * resolves to no file of this project but names a sibling sub-project — a
 * Cargo workspace member (`use league_db_views_site::SiteView`), an npm
 * workspace package, a Go module path. None resolve by path, since the name
 * is the manifest's, not the directory's. Kept as project ids, not expanded
 * to the project's files: a shared package imported by thousands of files
 * would otherwise be copied into each importer's set.
 */
function importedProjectsOf(analysis: FileAnalysis, ctx: LinkContext): Set<string> {
  let set = ctx.importedProjectsCache.get(analysis.filePath);
  if (!set) {
    set = new Set();
    if (ctx.packageProjects.size > 0) {
      const byDirectory = packageScoped(analysis.language);
      for (const imp of analysis.imports) {
        if (byDirectory ? ctx.importDirectory(imp.source, analysis.filePath) !== null : importPath(ctx, imp.source, analysis.filePath)) continue;
        const project = packageProjectOf(imp.source, analysis.language, ctx);
        if (project && project !== analysis.projectId) set.add(project);
      }
    }
    ctx.importedProjectsCache.set(analysis.filePath, set);
  }
  return set;
}

/** An import written as a filesystem path (`./Helper`, `../api`, `/abs`), not a package or crate. */
function pathShapedImport(source: string): boolean {
  return source.startsWith(".") || source.startsWith("/") || /^[A-Za-z]:[\\/]/.test(source);
}

/**
 * Sub-projects a file's non-path imports name or resolve into: a Cargo `use league::…`,
 * an npm package, a glob/`pub use` chain that lands in that crate. Path imports
 * (`./Helper`) are not this — they already populate `importedFilesOf`. Used only by
 * Strategy 7's import-blind unique-name, so a file that imports crate A can still
 * unique-name-blind to a candidate in A that the glob did not list, and never to a
 * namesake in a crate it did not import.
 */
function importedCrateProjectsOf(analysis: FileAnalysis, ctx: LinkContext): Set<string> {
  let set = ctx.crateProjectsCache.get(analysis.filePath);
  if (set) return set;
  set = new Set();
  for (const imp of analysis.imports) {
    if (pathShapedImport(imp.source)) continue;
    const named = packageProjectOf(imp.source, analysis.language as Language, ctx);
    if (named) set.add(named);
    for (const f of importFiles(ctx, imp, analysis.filePath)) {
      const project = ctx.projectOf.get(f);
      if (project !== undefined) set.add(project);
    }
  }
  ctx.crateProjectsCache.set(analysis.filePath, set);
  return set;
}

const NO_FILES: ReadonlySet<string> = new Set();

/** The files declaring `pkg` in the language family `family` (`importsNamePackages`; index built on first use). */
function filesOfPackage(ctx: LinkContext, family: string | null, pkg: string): readonly string[] {
  if (!ctx.packageFiles) {
    ctx.packageFiles = new Map();
    for (const a of ctx.analyses) {
      if (!a.packageName || !manifestFor(a.language as Language)?.importsNamePackages) continue;
      const key = `${extensionFamily(a.filePath)}\0${a.packageName}`;
      const list = ctx.packageFiles.get(key);
      if (list) list.push(a.filePath);
      else ctx.packageFiles.set(key, [a.filePath]);
    }
  }
  return ctx.packageFiles.get(`${family}\0${pkg}`) ?? [];
}

/**
 * The files a package import names: the longest leading part that is a
 * declared package, narrowed to its files declaring the member named next
 * (`league.clubs.Club` → the files of `league.clubs` declaring `Club`; all of
 * them when none does — a type alias, a package object's member). Null when
 * no leading part is a package of the project.
 */
function packageImportFiles(ctx: LinkContext, family: string | null, segments: readonly string[]): readonly string[] | null {
  for (let i = segments.length; i > 0; i--) {
    const files = filesOfPackage(ctx, family, segments.slice(0, i).join("."));
    if (files.length === 0) continue;
    if (i === segments.length) return files;
    const member = segments[i]!;
    const declaring = files.filter((f) => ctx.symbolIndex.get(f)?.has(member));
    return declaring.length > 0 ? declaring : files;
  }
  return null;
}

/**
 * What a file sees by package, in a language whose imports name packages
 * (`importsNamePackages`): the files of its own package and of the packages
 * enclosing it, and those each import names — tried as written, then under
 * each enclosing package (a relative `import clubs.Club` inside `league`).
 * A production file never sees a test file this way.
 */
function packageScopeOf(analysis: FileAnalysis, ctx: LinkContext): ReadonlySet<string> {
  if (!manifestFor(analysis.language as Language)?.importsNamePackages) return NO_FILES;
  ctx.packageScopeCache ??= new Map();
  let set = ctx.packageScopeCache.get(analysis.filePath);
  if (set) return set;
  set = new Set();
  const family = extensionFamily(analysis.filePath);
  const isTest = packageTest(ctx, analysis.filePath);
  const own = analysis.packageName?.split(".") ?? [];
  const enclosing = own.map((_, i) => own.slice(0, own.length - i));
  const add = (files: readonly string[]) => {
    for (const f of files) if (f !== analysis.filePath && (isTest || !packageTest(ctx, f))) set!.add(f);
  };
  for (const pkg of enclosing) add(filesOfPackage(ctx, family, pkg.join(".")));
  for (const source of [...analysis.imports.map((i) => i.source), ...projectImportsOf(ctx, analysis)]) {
    const segments = source.split(".").filter(Boolean);
    for (const prefix of [[], ...enclosing]) {
      const files = packageImportFiles(ctx, family, [...prefix, ...segments]);
      if (files) {
        add(files);
        break;
      }
    }
  }
  ctx.packageScopeCache.set(analysis.filePath, set);
  return set;
}

/**
 * What every file of the analysis's sub-project imports without writing it:
 * the `projectWide` imports any of its files declares (C# `global using`) and
 * the build's `implicitImports`.
 */
function projectImportsOf(ctx: LinkContext, analysis: FileAnalysis): readonly string[] {
  if (!ctx.projectWideImports) {
    ctx.projectWideImports = new Map();
    for (const a of ctx.analyses) {
      for (const imp of a.imports) {
        if (!imp.projectWide) continue;
        const list = ctx.projectWideImports.get(a.projectId);
        if (list) list.push(imp.source);
        else ctx.projectWideImports.set(a.projectId, [imp.source]);
      }
    }
  }
  const wide = ctx.projectWideImports.get(analysis.projectId) ?? [];
  const implicit = ctx.implicitImports.get(analysis.projectId) ?? [];
  return implicit.length === 0 ? wide : wide.length === 0 ? implicit : [...wide, ...implicit];
}

/**
 * `nestedPackageLookup` (C#): the file declaring type `typeName` among
 * `files`, as the compiler finds it from `source` — its own package first,
 * then each enclosing one, innermost first (`League.Clubs.Web` sees
 * `League.Clubs`'s types before `League`'s), then the global package and the
 * packages the file and its project import. The first level declaring the
 * name decides: one file, or the parts of one type split across files. Where
 * several imported packages declare it, `member` (the called member) picks the
 * one class that declares it. Null when no level decides — or none of the
 * files in reach — and the caller's other rules apply.
 */
function nestedPackageFile(ctx: LinkContext, source: FileAnalysis, typeName: string, files: readonly string[], member?: string): string | null {
  if (files.length < 2 || !manifestFor(source.language as Language)?.nestedPackageLookup) return null;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const packageOf = (f: string) => ctx.analysisByFile!.get(f)?.packageName ?? "";
  const decide = (hits: string[]): string | null =>
    hits.length === 0 ? null : pickDefinition(typeName, hits, source.filePath, (f, n) => ctx.classAt.get(memberKey(f, n)), (f) => ctx.languageOf.get(f), (f) => includeClosure(ctx, source.filePath).has(f));
  const own = source.packageName?.split(".") ?? [];
  for (let i = own.length; i > 0; i--) {
    const pkg = own.slice(0, i).join(".");
    const hits = files.filter((f) => packageOf(f) === pkg);
    if (hits.length > 0) return decide(hits);
  }
  const global = files.filter((f) => packageOf(f) === "");
  if (global.length > 0) return decide(global);
  const imported = new Set([...source.imports.filter((i) => i.isNamespace).map((i) => i.source), ...projectImportsOf(ctx, source)]);
  const hits = files.filter((f) => imported.has(packageOf(f)));
  if (new Set(hits.map(packageOf)).size === 1) return decide(hits);
  // Several imported packages declare the name: the one class that declares the called member (its bases and parts
  // searched as for any member) is the one meant; none or several leave the call undecided. Out-of-scope files never count.
  if (member && hits.length > 1) {
    const declaring = hits.filter((f) => findMethodInClass(ctx, typeName, f, member, source.filePath) !== null);
    if (declaring.length === 1) return declaring[0]!;
  }
  return null;
}

/** True when the analysis imports `file` — by path, by package, or by the package of the sub-project that holds it. */
function importsFile(analysis: FileAnalysis, file: string, ctx: LinkContext): boolean {
  if (importedFilesOf(analysis, ctx).has(file)) return true;
  if (packageScopeOf(analysis, ctx).has(file)) return true;
  const projects = importedProjectsOf(analysis, ctx);
  if (projects.size === 0) return false;
  const project = ctx.projectOf.get(file);
  return project !== undefined && projects.has(project);
}

/**
 * Whether `head` names a module whose free functions `head.fn()` calls: a name
 * an import binds (`import * as api from "./api"`, `import league.sql as sql`,
 * `from . import fixtures as fx`) — to the target's own file, a package or
 * barrel (`index`, `__init__`, `mod`) standing for it, or a sibling sub-project
 * the file imports by package — or a file loaded at run time where it is used
 * (`const heavy = await import("./post-edit.js")`). Never a builtin global, a
 * parameter, a local, nor an external package.
 */
function moduleReceiver(analysis: FileAnalysis, head: string, targetFile: string, ctx: LinkContext): boolean {
  if (packageScoped(analysis.language)) {
    // A Go import binds its package's name (or its alias): the target must lie in that directory.
    const imp = analysis.imports.find((i) => i.specifiers.includes(head));
    if (!imp) return false;
    const dir = ctx.importDirectory(imp.source, analysis.filePath);
    return dir !== null && targetFile.slice(0, Math.max(0, targetFile.lastIndexOf("/"))) === dir;
  }
  for (const imp of analysis.imports) {
    const resolved = importPath(ctx, imp.source, analysis.filePath);
    // An include binds no name: the header's stem is the only head it can be the module of, never "any head".
    const names = imp.includeStem !== undefined ? [imp.includeStem] : imp.specifiers;
    if (names.length === 0) {
      if (resolved === targetFile) return true;
      continue;
    }
    const binds = names.some((spec) => spec === head || spec.startsWith(head + ".")) || ownValue(imp.aliases, head) !== undefined;
    if (!binds) continue;
    if (!resolved) {
      const project = ctx.projectOf.get(targetFile);
      if (project !== undefined && importedProjectsOf(analysis, ctx).has(project)) return true;
      continue;
    }
    if (resolved === targetFile) return true;
    if (/(?:^|\/)(?:index\.[^/]+|__init__\.pyi?|mod\.rs)$/.test(resolved)) return true;
  }
  return false;
}

/** Whether `head` is the name an import binds to a package no project directory holds (the standard library, a download). */
/** Names some project function or method bears (`LinkContext.callableNames`). */
function projectCallableNames(ctx: LinkContext): Set<string> {
  if (!ctx.callableNames) {
    ctx.callableNames = new Set();
    for (const a of ctx.analyses) {
      for (const f of a.functions ?? []) ctx.callableNames.add(f.name);
      for (const c of a.classes ?? []) {
        for (const m of c.methods ?? []) ctx.callableNames.add(m.name);
        for (const p of c.properties ?? []) if (/^func\b/.test(p.type ?? "")) ctx.callableNames.add(p.name);
      }
    }
  }
  return ctx.callableNames;
}

/**
 * A call chain (`c.Response()`, `httptest.NewRecorder()`) passing through a call no project
 * function, method or function-typed field bears. Right after an imported package the name
 * may also be a project type (`actions_model.RunList(runs)` converts); on a value it is a
 * method, which a type of that name is not.
 */
function callsOutside(segments: readonly string[], analysis: FileAnalysis, ctx: LinkContext): boolean {
  const callable = projectCallableNames(ctx);
  const packageHead = segments.length > 1 && analysis.imports.some((i) => i.specifiers.includes(segments[0]!.trim()));
  return segments.some((segment, i) => {
    const open = segment.indexOf("(");
    if (i === 0 || open <= 0) return false;
    const name = segment.slice(0, open).trim();
    return !callable.has(name) && !(i === 1 && packageHead && ctx.classCatalog.has(name));
  });
}

function headNamesForeignPackage(analysis: FileAnalysis, head: string, ctx: LinkContext): boolean {
  const imp = analysis.imports.find((i) => i.specifiers.includes(head));
  // Decided by the language's package rule only: a trailing-segment guess that finds no directory proves nothing.
  return !!imp && ctx.importDirectory.exact(imp.source, analysis.filePath) === null;
}

/**
 * The project file an import names: by the language's own rules where it has
 * them (`importedFile`: Dart `package:league/x.dart` → that package's
 * `lib/x.dart`, `'x.dart'` beside the importer; the SDK and downloads are no
 * file), else by the generic path rules.
 */
function importPath(ctx: LinkContext, source: string, fromFile: string): string | null {
  const key = `${fromFile}\0${source}`;
  const memo = ctx.memos.importPath;
  const known = memo.get(key);
  if (known !== undefined) return known;
  const found = importPathUncached(ctx, source, fromFile);
  memo.set(key, found);
  return found;
}

/**
 * The file a language whose imports name declared modules (`importsNameDeclarations`: an Elixir module by its whole
 * name) names for a whole-module source, as the import index reads it; null where it names none, and the generic path
 * rules then read the source. A path-spelling language's resolver is not asked here: its import names a module file,
 * and the strategies below choose among that type's declarations across files.
 */
function ownImportFile(ctx: LinkContext, source: string, fromFile: string): string | null {
  const language = ctx.languageOf.get(fromFile) as Language | undefined;
  const manifest = language ? manifestFor(language) : undefined;
  const own = manifest?.importsNameDeclarations ? manifest.resolveImport : undefined;
  const file = own ? own(fromFile, source, undefined, importResolveContext(ctx)) : null;
  return file && ctx.filePathMap.get(file) === file ? file : null;
}

/**
 * Does the file `target`, found by an import's name alone, declare a package the import's `source` does not spell?
 * `relativeTo`: the importer's package, where a path may also be read from one of its enclosing packages (Scala
 * `import Helpers.{trim}` in `package a.b` is `a.b.Helpers`); read so, the path leaves the declared package at a type
 * the target declares, never into a package of the same name below it (`org.rocksdb` in `package a.b` is no `a.b.org`).
 */
function importsOtherPackage(ctx: LinkContext, source: string, target: string, relativeTo?: string | null): boolean {
  const targetAnalysis = analysisByFileOf(ctx).get(target);
  const declared = targetAnalysis?.packageName;
  if (!declared) return false;
  if (source === declared || source.startsWith(`${declared}.`)) return false;
  const enclosing = relativeTo ? relativeTo.split(".") : [];
  return !enclosing.some((_, k) => {
    const path = `${enclosing.slice(0, k + 1).join(".")}.${source}`;
    if (path === declared) return true;
    return path.startsWith(`${declared}.`) && !!targetAnalysis!.classes.some((c) => c.name === path.slice(declared.length + 1).split(".")[0]);
  });
}

function importPathUncached(ctx: LinkContext, source: string, fromFile: string): string | null {
  const language = ctx.languageOf.get(fromFile) as Language | undefined;
  const rule = language ? manifestFor(language)?.importedFile : undefined;
  if (rule) {
    let packages = ctx.packagesByLanguage.get(language!);
    if (!packages) ctx.packagesByLanguage.set(language!, (packages = packageEcosystemsFor(language!).flatMap((e) => ctx.packageRoots.get(e) ?? [])));
    const file = rule(fromFile, source, packages);
    if (file === null) return null;
    if (file !== undefined) return ctx.filePathMap.get(file) === file ? file : null;
  }
  const own = ownImportFile(ctx, source, fromFile);
  if (own) return own;
  const target = resolveTarget(source, fromFile, ctx.filePathMap);
  if (target && !withinImportConfinement(ctx, source, fromFile, target)) return null;
  // Where types live in nested namespaces (`nestedPackageLookup`), a file found by the name of its type is the
  // import's only when the namespace it declares is the one the source names: `using static Fx.Tools.Parts;`
  // never opens the `Parts` of another namespace.
  // Imports that spell the declared package (`importsDeclaredPackages`: Java, Kotlin) hold to the same: `import
  // org.thirdparty.Club;` is no import of the project's `Club.java` of another package.
  if (target && source.includes(".") && language && (manifestFor(language)?.nestedPackageLookup || manifestFor(language)?.importsDeclaredPackages)) {
    // A namespace import whose last segment is also a type's file (`using League.Lineup.Scout;` beside `Scout.cs`)
    // names the namespace itself: the file stays.
    if (importsOtherPackage(ctx, source, target)) return null;
  }
  return target;
}

/**
 * True when the analysis imports nothing the linker can see — by path or by
 * package. Never for a language whose loader states what a file reaches by
 * the constants it names (`autoloadedFiles`): naming none is evidence too.
 */
function importsNothing(analysis: FileAnalysis, ctx: LinkContext): boolean {
  if (manifestFor(analysis.language as Language)?.autoloadedFiles) return false;
  return importedFilesOf(analysis, ctx).size === 0 && importedProjectsOf(analysis, ctx).size === 0 && packageScopeOf(analysis, ctx).size === 0;
}

/**
 * Per ecosystem, the published package name of every sub-project (in the
 * ecosystem's own key form) → its id, so a package import can be followed to
 * the sub-project that is that package.
 */
function buildPackageProjectIndex(subProjects: readonly SubProject[]): Map<PackageEcosystem, Array<{ key: string; projectId: string }>> {
  const index = new Map<PackageEcosystem, Array<{ key: string; projectId: string }>>();
  for (const p of subProjects) {
    if (!p.packageName || !p.packageEcosystem) continue;
    const spec = packageMatchingFor(p.packageEcosystem);
    const key = spec?.packageKey?.(p.packageName) ?? p.packageName.toLowerCase();
    const list = index.get(p.packageEcosystem) ?? [];
    list.push({ key, projectId: p.id });
    index.set(p.packageEcosystem, list);
  }
  return index;
}

/**
 * The sub-project an import source names by declared package: the importer
 * language's ecosystems decide how the source is keyed (`importKey`) and
 * whether a longer path still names the package (`prefixMatch`) — the same
 * rules `dependency-inventory.ts` applies to third-party packages.
 */
function packageProjectOf(source: string, language: Language, ctx: LinkContext): string | null {
  let best: { key: string; projectId: string } | null = null;
  for (const ecosystem of packageEcosystemsFor(language)) {
    const candidates = ctx.packageProjects.get(ecosystem);
    if (!candidates) continue;
    const spec = packageMatchingFor(ecosystem);
    const key = spec?.importKey?.(source) ?? source.toLowerCase();
    if (!key) continue;
    const separator = spec?.prefixMatch?.separator;
    for (const c of candidates) {
      if ((key === c.key || (separator !== undefined && key.startsWith(c.key + separator))) && (!best || c.key.length > best.key.length)) best = c;
    }
  }
  return best?.projectId ?? null;
}

/** Stems of the files the analysis's imports resolve to — by path, or through an imported sub-project (cached). */
function importedStemsOf(analysis: FileAnalysis, ctx: LinkContext): Set<string> {
  let set = ctx.importedStemsCache.get(analysis.filePath);
  if (!set) {
    set = new Set();
    // A package import names a directory, never a file stem.
    if (!packageScoped(analysis.language)) for (const f of importedFilesOf(analysis, ctx)) set.add(fileStem(f));
    for (const project of importedProjectsOf(analysis, ctx)) for (const stem of projectStemsOf(project, ctx)) set.add(stem);
    ctx.importedStemsCache.set(analysis.filePath, set);
  }
  return set;
}

/** Each sub-project's declared references (`SubProject.references`) and, through them, theirs. */
function declaredReferenceClosure(subProjects: readonly SubProject[]): Map<string, ReadonlySet<string>> {
  const direct = new Map(subProjects.filter((p) => p.references?.length).map((p) => [p.id, p.references!.map((r) => r.project)]));
  const out = new Map<string, ReadonlySet<string>>();
  for (const id of direct.keys()) {
    const seen = new Set<string>();
    const queue = [...direct.get(id)!];
    while (queue.length > 0) {
      const next = queue.pop()!;
      if (next === id || seen.has(next)) continue;
      seen.add(next);
      queue.push(...(direct.get(next) ?? []));
    }
    if (seen.size > 0) out.set(id, seen);
  }
  return out;
}

/**
 * Tie-break between same-named definitions in several sub-projects by what the
 * caller's build declares: when exactly ONE of the projects holding `files` is
 * one its sub-project references, that project's files stand; two referenced
 * projects (or none) leave the candidates untouched, and a definition in the
 * caller's own sub-project is never weighed here. Only a ranking among
 * candidates — it never admits a definition the name alone would not.
 */
function declaredReferenceFiles(ctx: LinkContext, projectId: string, files: readonly string[]): readonly string[] {
  const refs = ctx.declaredReferences.get(projectId);
  if (!refs || files.length < 2) return files;
  const projects = new Set(files.map((f) => ctx.projectOf.get(f)));
  if (projects.size < 2) return files;
  const referenced = [...projects].filter((p) => p !== undefined && refs.has(p));
  return referenced.length === 1 ? files.filter((f) => ctx.projectOf.get(f) === referenced[0]) : files;
}

/** The file stems (names without directory or extension) of one sub-project, cached on the context. */
function projectStemsOf(projectId: string, ctx: LinkContext): Set<string> {
  let stems = ctx.projectStemsCache.get(projectId);
  if (!stems) {
    stems = new Set();
    for (const a of ctx.analyses) if (a.projectId === projectId) stems.add(fileStem(a.filePath));
    ctx.projectStemsCache.set(projectId, stems);
  }
  return stems;
}

/**
 * Index every top-level (dot-free) symbol name to the files that define it, in
 * symbolIndex iteration order. Strategy 4 (ClassName.method) uses this to locate
 * the defining file without scanning the whole symbolIndex per call — the order
 * is preserved so the same first-match file wins as the old linear scan.
 */
function buildClassNameIndex(
  symbolIndex: Map<string, Map<string, SymbolDef>>,
): Map<string, string[]> {
  const idx = new Map<string, string[]>();
  for (const [filePath, syms] of symbolIndex) {
    for (const name of syms.keys()) {
      if (name.includes(".")) continue; // qualified members aren't class names
      const arr = idx.get(name);
      if (arr) arr.push(filePath);
      else idx.set(name, [filePath]);
    }
  }
  return idx;
}

/** See `LinkContext.dottedClassSuffixIndex`. */
function buildDottedClassSuffixIndex(analyses: FileAnalysis[]): Map<string, Array<{ file: string; name: string }>> {
  const idx = new Map<string, Array<{ file: string; name: string }>>();
  for (const a of analyses) {
    for (const cls of a.classes) {
      if (!cls.name.includes(".")) continue;
      const segments = cls.name.split(".");
      for (let k = 0; k < segments.length; k++) {
        const suffix = segments.slice(k).join(".");
        const arr = idx.get(suffix);
        if (arr) arr.push({ file: a.filePath, name: cls.name });
        else idx.set(suffix, [{ file: a.filePath, name: cls.name }]);
      }
    }
  }
  return idx;
}

/**
 * The method a route declared at `line` names, when the line lies inside a class
 * that defines a method of that name (the innermost such class): `Class.method`.
 */
/** The innermost function or method whose body holds `line`, as its symbol (`Class.method`, `fn`). */
function callableAtLine(analysis: FileAnalysis, line: number): string | null {
  let best: { symbol: string; span: number } | null = null;
  const consider = (symbol: string, from: number, to: number | undefined) => {
    if (to === undefined || line <= from || line > to) return;
    if (!best || to - from < best.span) best = { symbol, span: to - from };
  };
  for (const fn of analysis.functions) consider(fn.name, fn.line, fn.endLine);
  for (const cls of analysis.classes) for (const m of cls.methods) consider(`${cls.name}.${m.name}`, m.line, m.endLine);
  return best ? (best as { symbol: string }).symbol : null;
}

/**
 * What a call names when it goes through the class a compiler makes of another construct, in the languages of one
 * family: a file's top-level functions through its facade class (`FileAnalysis.facadeClass`), and a class's own
 * members through the holder of an `object` or companion (`classMemberHolders`). The facade must be the one of its
 * name in the caller's family and project; a class that declares a member named like the holder keeps that reading.
 */
function compiledNameMember(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, parts: string[], mkLink: MkLink, line: number): SymbolLink | null {
  const head = parts[0]!;
  const holders = manifestFor(analysis.language as Language)?.classMemberHolders;
  // A class that names its own holder (a Kotlin named companion, `ClassInfo.memberHolder`) is reached through that
  // name alone; the manifest's holders (`Companion`, `INSTANCE`) are for the classes that name none.
  const holds = (f: string): boolean => {
    const own = ctx.classAt.get(memberKey(f, head))?.memberHolder;
    return own ? own === parts[1] : !!holders?.includes(parts[1]!);
  };
  if (parts.length === 3 && ctx.classNameIndex.has(head) && ctx.classNameIndex.get(head)!.some(holds)) {
    const declares = (ctx.classNameIndex.get(head) ?? []).some((f) => ctx.classAt.get(memberKey(f, head))?.properties.some((p) => p.name === parts[1]));
    return declares ? null : classNameMember(ctx, analysis, sourceFile, [head, parts[2]!], mkLink, line);
  }
  if (parts.length !== 2 || ctx.classNameIndex.has(head)) return null;
  if (!ctx.facadeFiles) {
    ctx.facadeFiles = new Map();
    for (const a of ctx.analyses) if (a.facadeClass) (ctx.facadeFiles.get(a.facadeClass) ?? ctx.facadeFiles.set(a.facadeClass, []).get(a.facadeClass)!).push(a.filePath);
  }
  const family = extensionFamily(sourceFile);
  const files = (ctx.facadeFiles.get(head) ?? []).filter((f) => extensionFamily(f) === family);
  const same = files.filter((f) => ctx.projectOf.get(f) === analysis.projectId);
  const candidates = same.length > 0 ? same : files;
  // One `@file:JvmName` shared by the parts of a multifile class: the part that declares the function.
  const hits = candidates.map((f) => ({ f, def: ctx.symbolIndex.get(f)?.get(parts[1]!) })).filter((h) => h.def && !h.def.name.includes("."));
  return hits.length === 1 ? mkLink(hits[0]!.f, hits[0]!.def!.name, hits[0]!.def!.line, "INFERRED", "class-name") : null;
}

/**
 * The files among `candidates` that hold the class `written` names from `analysis` where classes are looked up
 * by namespace (`classNamesByEvidence`): a full name (leading separator) as written; otherwise the name an
 * import binds its first segment to (`use App\Other\Garage;`, an alias, `use App\Other;` + `Other\Garage`),
 * else the file's own namespace's. A class the calling file declares itself is always its own.
 */
function filesNamedByEvidence(ctx: LinkContext, analysis: FileAnalysis, sep: string, written: string, candidates: readonly string[], line = 0): string[] {
  const simple = written.slice(written.lastIndexOf(sep) + 1).toLowerCase();
  const full = evidenceFullName(analysis, sep, written, line);
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  return candidates.filter((f) => {
    if (f === analysis.filePath && !written.includes(sep)) return true;
    const other = ctx.analysisByFile!.get(f);
    return declaresEvidenceName(other, sep, simple, full);
  });
}

/** A class name as the index keys it: a namespaced name (`\App\Other\Garage`) by its last segment. */
function simpleClassName(analysis: FileAnalysis, written: string): string {
  const sep = manifestFor(analysis.language as Language)?.classNamesByEvidence?.separator;
  return sep ? written.slice(written.lastIndexOf(sep) + 1) : written;
}

/**
 * The key of the declaration a constant written `written` at `line` reaches in `filePath`, where that file declares the
 * class name twice (`Garage::Table`, `League::Table`) and the language looks constants up lexically: the written path
 * is looked up under each namespace the caller sits in, innermost first, then at the top level, and the first path some
 * class is declared at decides. Null when the file holds no twin, the language has no lexical lookup, or the path
 * names no declaration of this file or two (a class reopened) — the plain name stands then.
 */
function lexicalTwinKey(ctx: LinkContext, analysis: FileAnalysis, line: number, written: string, filePath: string, className: string): string | null {
  const manifest = manifestFor(analysis.language as Language);
  const lexical = manifest?.lexicalConstants;
  if (!lexical) return manifest?.enclosingTypesFirst ? enclosingTwinKey(ctx, analysis, line, written, filePath, className) : null;
  if (!line || written.split("::").pop() !== className) return null;
  const target = analysisByFileOf(ctx).get(filePath);
  if (!target || !twinClassNames(target.classes)?.has(className)) return null;
  ctx.typePaths ??= buildTypePaths(ctx.analyses);
  const top = written.startsWith("::");
  const path = top ? written.slice(2) : written;
  for (const scope of [...(top ? [] : lexical.nesting(analysis.classes, line)), ""]) {
    const decls = ctx.typePaths.get(scope ? `${scope}::${path}` : path);
    if (!decls?.length) continue;
    const cls = twinAtPath(decls, filePath, className, target.classes);
    return cls ? classKey(cls) : null;
  }
  return null;
}

/**
 * The key of the declaration a bare type name written at `line` of `analysis` reaches in `filePath`, where that file
 * declares the name twice and the language looks a bare type up in the classes around the use first
 * (`enclosingTypesFirst`, C#): the twin nested in each class open at `line`, innermost first, then the one at the top
 * level. The owner paths are the ones the links spell (`ownerIndex`), so a `partial` owner split across files still
 * matches. Null where the file holds no twin, the name is not bare, or the first owner path holding one holds two.
 */
function enclosingTwinKey(ctx: LinkContext, analysis: FileAnalysis, line: number, written: string, filePath: string, className: string): string | null {
  if (written !== className) return null;
  const target = analysisByFileOf(ctx).get(filePath);
  if (!target) return null;
  const memo = (ctx.memos.twinOwnerIndex ??= new Map());
  const twin = enclosingTwin(analysis, line, className, target, (a) => {
    let ix = memo.get(a.filePath);
    if (!ix) memo.set(a.filePath, (ix = ownerIndex(a)));
    return ix;
  });
  return twin ? classKey(twin) : null;
}

/**
 * `enclosingTwinKey`'s lookup without the link context: of the classes `target` declares named `className` (a twin
 * there, else null), the one at the first owner path of the classes open at `line` of `analysis`, innermost first,
 * then the top level. Null when that path holds none or two.
 */
function enclosingTwin(analysis: FileAnalysis, line: number, className: string, target: FileAnalysis, indexOf: (a: FileAnalysis) => OwnerIndex): ClassInfo | null {
  if (!line || !twinClassNames(target.classes)?.has(className)) return null;
  const here = indexOf(analysis);
  const there = indexOf(target);
  const twins = target.classes.filter((c) => c.name === className && !c.synthetic).map((c) => ({ cls: c, path: there.classSymbol(c.name, c.line) }));
  const open = classesOpenAt(analysis.classes, line, true)
    .map((c) => here.classSymbol(c.name, c.line))
    .sort((x, y) => y.split(".").length - x.split(".").length);
  for (const scope of [...open, ""]) {
    const path = scope ? `${scope}.${className}` : className;
    const hits = twins.filter((t) => t.path === path);
    if (hits.length > 0) return hits.length === 1 ? hits[0]!.cls : null;
  }
  return null;
}

/**
 * Strategy 4: `ClassName.method` — a static/class method of a class the
 * project declares (`UserService.find_by_id`), searched across files. Without
 * an explicit import this is at best INFERRED.
 */
function classNameMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  parts: string[],
  mkLink: MkLink,
  line: number,
  /** Set for a path call whose type must be in scope (`pathCallTypesNeedScope`). */
  pathCall?: CallInfo,
  /** Set to true when the owner path names a nested type that holds no such member: no other class is its guess. */
  nestedMiss?: { value: boolean },
  /** The files of the one package a full package path named (`packagePathMember`): the only candidates, whatever the caller imports. */
  pinnedFiles?: readonly string[],
): SymbolLink | null {
  const { symbolIndex, classNameIndex } = ctx;
  const className = parts[0]!;
  let methodName = parts.slice(1).join(".");

  // Files defining this class, PROJECT-SCOPED: same-project candidates win
  // (nearest first); a cross-project class is eligible only when this file
  // actually IMPORTS it. Without the gate, `Application.Run` in every
  // Delphi .dpr resolved into an unrelated project's type-library unit that
  // happens to export a class named Application (Word_97.pas collected 68
  // cross-project dependents that way).
  // Where classes are bound through the file's evidence (`classNamesByEvidence`), a name written with
  // its namespace (`\App\Other\Garage`) is looked up by its last segment and checked against that path below.
  const evidenceSeparator = manifestFor(analysis.language as Language)?.classNamesByEvidence?.separator;
  const writtenName = className;
  const simpleName = simpleClassName(analysis, className);
  let candidateFiles = classNameIndex.get(simpleName);
  const plainLookup = candidateFiles !== undefined;
  let declaredClass = simpleName;
  // `League::Club.find` where constants are looked up lexically: the class declared at that path
  // (`class Club` in `module League`), whatever other class bears its last name.
  const path = lexicalPathRef(ctx, className, sourceFile, analysis.projectId);
  if (path) {
    candidateFiles = [path.typeFile];
    declaredClass = path.typeName;
  }
  // A class an import renames (`use App\Models\Player as Footballer;` … `Footballer::find(1)`):
  // the module's class, never another one that happens to be called `Footballer`.
  // Where types live in nested namespaces (`nestedPackageLookup`), an import whose last segment is the name but
  // which resolves to no type's file is a namespace import (`using League.Models.Scout;`): it binds no name, so
  // `Scout.Clean()` is still the class the lookup below finds (`League.Lineup.Scout`, in scope through its own import).
  const importedRef = importedTypeRef(ctx, className, sourceFile, analysis.projectId);
  const imported = (pinnedFiles || (importedRef && !importedRef.typeFile && manifestFor(analysis.language as Language)?.nestedPackageLookup)) ? null : importedRef;
  if (pinnedFiles) candidateFiles = [...pinnedFiles];
  if (imported) {
    candidateFiles = imported.typeFile ? [imported.typeFile] : undefined;
    declaredClass = imported.typeName;
    if (!candidateFiles) return null;
  }
  // A type alias called on (`using ScoreCalc = League.Scoring.Calc;` … `ScoreCalc.Add(1, 2)`).
  if (!candidateFiles && ctx.typeAliases) {
    const target = dealias(ctx, className, sourceFile);
    if (target !== className && classNameIndex.has(target)) {
      candidateFiles = classNameIndex.get(target);
      declaredClass = target;
    }
  }
  // A namespace written relative to the caller's (`Routes::Fixtures.home`
  // inside `module League`, a Rails `Users::Create` under `Admin`)
  // names the ONE class whose declared name ends that way; two such
  // classes are a lookup the linker cannot decide, so neither is taken.
  if (!candidateFiles) {
    const matches = ctx.namespaceSuffixIndex.get(className);
    if (matches && new Set(matches.map((m) => m.name)).size === 1) {
      candidateFiles = matches.map((m) => m.file);
      declaredClass = matches[0]!.name;
    }
  }
  // A dotted module called by its trailing names (`QueryBuilder.build` for
  // `League.Stats.SQL.QueryBuilder`, aliased through `alias League.Stats.SQL`):
  // the one module ending that way, or the one under a module the file imports.
  if (!candidateFiles) {
    let matches = ctx.dottedClassSuffixIndex.get(className) ?? [];
    if (new Set(matches.map((m) => m.name)).size > 1) {
      const prefixes = analysis.imports.map((i) => i.source + ".");
      matches = matches.filter((m) => prefixes.some((p) => m.name.startsWith(p)));
    }
    if (matches.length > 0 && new Set(matches.map((m) => m.name)).size === 1) {
      candidateFiles = matches.map((m) => m.file);
      declaredClass = matches[0]!.name;
    }
  }
  // `P19LogHelper::P19Logger.log` where the class is declared NESTED —
  // `module P19LogHelper` … `class P19Logger` — under its simple name.
  if (!candidateFiles && className.includes("::")) {
    const segments = className.split("::");
    const inner = segments[segments.length - 1]!;
    const outer = segments[segments.length - 2]!;
    const nested = (classNameIndex.get(inner) ?? []).filter((f) => {
      const o = ctx.classAt.get(memberKey(f, outer));
      const i = ctx.classAt.get(memberKey(f, inner));
      return !!o && !!i && o.line < i.line && i.endLine <= o.endLine;
    });
    if (nested.length > 0) {
      candidateFiles = nested;
      declaredClass = inner;
    }
  }
  // A bare name where the language looks class names up lexically: the class at the first
  // path the caller's nesting gives (`League::Report::Helper`, …, `Helper`) — never another
  // namespace's class of that name, which the language would not find from here.
  const lexical = manifestFor(analysis.language as Language)?.lexicalConstants;
  if (lexical && candidateFiles?.length && declaredClass === className && !className.includes("::")) {
    candidateFiles = lexicallyNamedFiles(ctx, analysis, lexical, className, line, candidateFiles);
    if (candidateFiles.length === 0) return null;
  }
  // A class a namespace-looked-up language finds only where the file says so: its own file, an import naming it,
  // its own namespace or the full name — never a namesake elsewhere, nor a class the namespace does not hold.
  if (evidenceSeparator && candidateFiles?.length && !path && !imported && !pinnedFiles) {
    candidateFiles = filesNamedByEvidence(ctx, analysis, evidenceSeparator, writtenName, candidateFiles, line);
    if (candidateFiles.length === 0) return null;
  }
  // A name the caller binds by an import or `require` is that module, not a class the container registers under the name.
  if (candidateFiles && !imported) {
    // Only a registered candidate can be dropped, so the caller's imports are read only then.
    const own = candidateFiles.filter((f) => !ctx.classAt.get(memberKey(f, declaredClass))?.registered);
    if ((own.length < candidateFiles.length || own.length === 0) && analysis.imports.some((i) => i.specifiers.includes(className) || ownValue(i.aliases, className) !== undefined)) {
      if (own.length === 0) return null;
      candidateFiles = own;
    }
  }
  // A class called by name is one of the caller's own language family: a Swift
  // or Ruby `Coach.train()` never reaches a Python `Coach` (unknown families stay eligible).
  const family = extensionFamily(sourceFile);
  if (candidateFiles && family !== null) {
    candidateFiles = candidateFiles.filter((f) => {
      const other = extensionFamily(f);
      return other === null || other === family;
    });
  }
  // A class name several namespaces declare, in a language whose types live in nested namespaces: the one the
  // compiler finds from here. Where no level of the lookup decides, the call stays unlinked — never the namesake
  // that merely sits nearest. (Parts of one type, split across files of one namespace, are not namesakes.)
  if (candidateFiles && candidateFiles.length > 1 && plainLookup && !path && !imported && !pinnedFiles && manifestFor(analysis.language as Language)?.nestedPackageLookup) {
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    // The index also lists files that merely hold a member of that name (a method `Seed`): they are no class of the
    // name and no namesake of it — where some file declares the class, only those take part.
    const declaring = candidateFiles.filter((f) => ctx.classAt.has(memberKey(f, simpleName)));
    if (declaring.length > 0 && declaring.length < candidateFiles.length) candidateFiles = declaring;
    if (new Set(candidateFiles.map((f) => ctx.analysisByFile!.get(f)?.packageName ?? "")).size > 1) {
      const decided = nestedPackageFile(ctx, analysis, simpleName, candidateFiles, methodName);
      if (!decided) return null;
      candidateFiles = [decided];
    }
  }
  // `Right.Builder.build` through the owner path of a nested type: the class `Builder` declared inside `Right`'s
  // body (line ranges), never a namesake nested in another class. A path no candidate holds keeps the lookup below.
  let nestedRange: Map<string, { line: number; endLine: number; bases: boolean }> | undefined;
  if (candidateFiles?.length && parts.length >= 3 && parts.slice(0, -1).every((p) => /^[A-Z]/.test(p))) {
    const analysisByFile = analysisByFileOf(ctx);
    const found = new Map<string, { line: number; endLine: number; bases: boolean }>();
    for (const f of candidateFiles) {
      const classes = analysisByFile.get(f)?.classes;
      if (!classes) continue;
      const owners = classesAtOwnerPath(classes, declaredClass, parts.slice(1, -1));
      if (owners.length === 1) found.set(f, { line: owners[0]!.line, endLine: owners[0]!.endLine, bases: !!owners[0]!.extends || owners[0]!.implements.length > 0 || !!owners[0]!.mixins?.length });
    }
    let viaName: string | undefined;
    // Not nested in the head's own lines: the class a generated file states under that path (`ImmutableClub.Builder`),
    // or one the owner inherits from its bases (`Derby.Result` declared in `Derby`'s base) — the lookup types use.
    if (found.size === 0) {
      const viaOwner = ownerPathType(ctx, parts.slice(0, -1).join("."), sourceFile, analysis.projectId);
      const nested = viaOwner ? ctx.classAt.get(memberKey(viaOwner.typeFile, viaOwner.typeName)) : undefined;
      if (viaOwner && nested) {
        found.set(viaOwner.typeFile, { line: nested.line, endLine: nested.endLine, bases: !!nested.extends || nested.implements.length > 0 || !!nested.mixins?.length });
        viaName = nested.name;
      }
    }
    if (found.size > 0) {
      candidateFiles = [...found.keys()];
      nestedRange = found;
      declaredClass = viaName ?? parts[parts.length - 2]!;
      methodName = parts[parts.length - 1]!;
    }
  }
  if (candidateFiles?.length) {
    const sameProject = candidateFiles
      .filter((f) => ctx.projectOf.get(f) === analysis.projectId)
      .sort(
        (x, y) =>
          commonPrefixLength(y, sourceFile) - commonPrefixLength(x, sourceFile) ||
          // Two as near: the one this file imports.
          Number(importsFile(analysis, y, ctx)) - Number(importsFile(analysis, x, ctx)),
      );
    const imported = candidateFiles.filter((f) => ctx.projectOf.get(f) !== analysis.projectId && importsFile(analysis, f, ctx));
    // A type whose parts span files (a Rust struct in `source/x.rs`, its `impl`
    // in `impls/x.rs`): the parts beside an imported one, in its sub-project.
    const importedProjects = new Set(imported.filter((f) => typesSpanFiles(ctx.languageOf.get(f))).map((f) => ctx.projectOf.get(f)));
    // Same name in several sub-projects, none the caller's, none imported: the one project its build references.
    const tieBroken = sameProject.length === 0 && imported.length === 0 ? declaredReferenceFiles(ctx, analysis.projectId, candidateFiles) : [];
    let eligible =
      sameProject.length === candidateFiles.length
        ? sameProject
        : [
            ...sameProject,
            ...(tieBroken.length < candidateFiles.length ? tieBroken : []),
            ...imported,
            ...candidateFiles.filter((f) => !imported.includes(f) && ctx.projectOf.get(f) !== analysis.projectId && importedProjects.has(ctx.projectOf.get(f))),
          ];
    if (pathCall) eligible = eligible.filter((f) => pathCallInScope(ctx, analysis, sourceFile, pathCall, declaredClass, f));
    // A name many files declare (a namespace module reopened in each) makes this loop long: the keys are built once.
    const classLevelKey = `${declaredClass}.self.${methodName}`;
    const memberSymbolKey = `${declaredClass}.${methodName}`;
    for (const filePath of eligible) {
      const syms = symbolIndex.get(filePath)!;
      // A bare constant (`Table` inside `module Garage`) in a file that declares the name twice: the declaration the
      // caller's nesting reaches. A path written with `::` was settled by `lexicalPathRef` above.
      const twin = path === undefined ? lexicalTwinKey(ctx, analysis, line, className, filePath, declaredClass) : null;
      // A call on the class itself reaches its class-level method when the
      // language names one apart (Ruby `def self.call` → `X.self.call`).
      const base = twin ?? declaredClass;
      let classDef = twin ? syms.get(`${base}.self.${methodName}`) ?? syms.get(`${base}.${methodName}`) : syms.get(classLevelKey) ?? syms.get(memberSymbolKey);
      if (!classDef) {
        // Bare, only where the name IS a class of that file (a member it lists bare): a local
        // that merely shares a name with some symbol there (`text.count`, `entry.get`) reaches nothing.
        // The bare entry counts only inside the class's own body: a free
        // function beside the class (or another class's member) is not its member. A twin has no bare entry of its own.
        const bare = twin ? undefined : syms.get(methodName);
        const cls = bare ? ctx.classAt.get(memberKey(filePath, declaredClass)) : undefined;
        // A class nested in its body (a Ruby concern's `ClassMethods`) has members of its own.
        if (bare && cls && bare.line >= cls.line && bare.line <= cls.endLine && (memberClassOf(ctx, filePath, bare) ?? cls.name) === cls.name) classDef = bare;
      }
      const within = nestedRange?.get(filePath);
      // The plain key keeps the last of two nested namesakes' members: outside the owner's lines, the member keyed by the twin's own declaration.
      if (within && !(classDef && classDef.line >= within.line && classDef.line <= within.endLine)) {
        const twinKey = `${declaredClass}@L${within.line}`;
        classDef = syms.get(`${twinKey}.self.${methodName}`) ?? syms.get(`${twinKey}.${methodName}`) ?? classDef;
      }
      if (classDef && (!within || (classDef.line >= within.line && classDef.line <= within.endLine))) {
        // A module declared by several files (two applications each with a `club`): the one nearest the caller, and
        // where two are as near, a guess that says so.
        const reach = commonPrefixLength(filePath, sourceFile);
        const tied = !!manifestFor(analysis.language as Language)?.modulesAsReceivers &&
          eligible.some((f) => f !== filePath && commonPrefixLength(f, sourceFile) === reach && symbolIndex.get(f)?.has(memberSymbolKey));
        return mkLink(filePath, classDef.name, classDef.line, tied ? "AMBIGUOUS" : "INFERRED", "class-name");
      }
    }
    // A class-level member the class takes from its base (`Match.find()` on `class Match extends Model`),
    // or from a module it extends (`Club.table` for `extend Standings`).
    // (Not through a nested owner path: the base lookup finds a class by its bare name, which namesakes share.)
    if (!methodName.includes(".") && !nestedRange) {
      // A stub that only extends a class declared elsewhere (a C++ `.ipp` of out-of-line constructors) is no declaration
      // of it: it comes after the file that declares the class, whatever order the candidates sort in.
      for (const filePath of declarationCandidates(ctx.classAt, declaredClass, eligible, "parts-last")) {
        if (!ctx.classAt.has(memberKey(filePath, declaredClass))) continue;
        const inherited = findMethodInClass(ctx, declaredClass, filePath, methodName, undefined, "class");
        if (!inherited) {
          // A facade the class declares no such member on runs the call on what the container yields for it.
          const proxied = staticProxyLink(ctx, analysis, filePath, declaredClass, methodName, mkLink);
          if (proxied) return proxied;
          break;
        }
        const link = mkLink(inherited.file, inherited.symbol, inherited.line, "INFERRED", "inheritance");
        if (!inherited.symbol.startsWith(`${declaredClass}.`)) Object.assign(link, { viaType: declaredClass, viaTypeFile: filePath });
        return link;
      }
      // A static member an extension adds to the class (C# 14 `extension(Car) { public static Car Build() … }`).
      for (const filePath of eligible) {
        if (!ctx.classAt.has(memberKey(filePath, declaredClass))) continue;
        const ext = extensionMethodFor(ctx, analysis, sourceFile, declaredClass, filePath, methodName);
        if (ext) return mkLink(ext.file, ext.symbol, ext.line, "INFERRED", "class-name");
        break;
      }
    }
    // `TfrmPlayers.Create(AOwner)` / `Foo.new` — the language constructs
    // through a class-level call the class does not declare by that name.
    if (isConstructorCall(analysis.language, methodName)) {
      for (const filePath of eligible) {
        const key = (path === undefined ? lexicalTwinKey(ctx, analysis, line, className, filePath, declaredClass) : null) ?? declaredClass;
        const cls = ctx.classAt.get(memberKey(filePath, key));
        if (!cls || isDesignFormat(ctx.languageOf.get(filePath))) continue;
        const ctor = cls.methods.find((m) => isConstructor(m, cls));
        const d = ctor ? symbolIn(ctx, filePath, `${key}.${ctor.name}`) : undefined;
        return mkLink(filePath, d?.name ?? declaredClass, d?.line ?? cls.line, "INFERRED", "constructor");
      }
    }
    // A nested type with bases may hold the member there (the base lookup is not run for it): the ordinary fallbacks stay.
    if (nestedRange && nestedMiss && ![...nestedRange.values()].some((r) => r.bases)) nestedMiss.value = true;
  }
  return null;
}

/**
 * A static call on a class that proxies to the container's instance (`ClassInfo.staticProxyOf`, a Laravel
 * facade): the member of what the registrations bind to its token, or build for its type. A token no
 * registration binds, or one they leave undecided, links nowhere.
 */
function staticProxyLink(
  ctx: LinkContext,
  analysis: FileAnalysis,
  proxyFile: string,
  proxyClass: string,
  method: string,
  mkLink: MkLink,
): SymbolLink | null {
  const proxyDecl = ctx.classAt.get(memberKey(proxyFile, proxyClass));
  let proxy = proxyDecl?.staticProxyOf;
  if (!proxy) return null;
  // `return static::TOKEN;` with the constant declared by a trait the facade uses: its one value is the token.
  if (proxy.constant) {
    const values = new Set<string>();
    // The traits the facade uses, and the facade bases above it (a bounded walk up `extends`).
    const holders = (proxyDecl?.mixins ?? []).map((m) => m.name);
    for (let up: string | null | undefined = proxyDecl?.extends, depth = 0; up && depth < 4; depth++) {
      const name = up.replace(/^\\/, "").split("\\").pop()!;
      holders.push(name);
      up = (ctx.classNameIndex.get(name) ?? []).map((f) => ctx.classAt.get(memberKey(f, name))?.extends).find((e) => !!e);
    }
    for (const holder of holders) {
      for (const file of ctx.classNameIndex.get(holder) ?? []) {
        const value = ownValue(ctx.classAt.get(memberKey(file, holder))?.fieldValues, proxy.constant);
        if (value) values.add(value);
      }
    }
    if (values.size !== 1) return null;
    proxy = { token: [...values][0]! };
  }
  let point: InjectionPoint;
  if (proxy.token) {
    if (!ctx.bindings.has(proxy.token)) return null;
    point = { typeName: "", typeFile: null, qualifier: proxy.token, member: "", consumer: "" };
  } else if (proxy.type) {
    const typeFile = locateClass(ctx, proxy.type, proxyFile, ctx.projectOf.get(proxyFile) ?? analysis.projectId);
    if (!typeFile || typeFile === proxyFile) return null;
    point = { typeName: proxy.type, typeFile, member: "", consumer: "" };
  } else return null;
  const link = linkThroughPoint(ctx, analysis, analysis.filePath, point, method, mkLink);
  return link && link.targetFile !== proxyFile ? link : null;
}

/** The last names of the classes `classes` extend, and of theirs in turn, by name (a bounded walk). */
function inheritanceChainNames(ctx: LinkContext, classes: readonly ClassInfo[]): Set<string> {
  const names = new Set<string>();
  let frontier = classes.map((c) => c.extends).filter((e): e is string => !!e);
  for (let depth = 0; depth < 8 && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const written of frontier) {
      const name = written.replace(/^::/, "").split("::").pop()!;
      if (names.has(name)) continue;
      names.add(name);
      for (const file of ctx.classNameIndex.get(name) ?? []) {
        const base = ctx.classAt.get(memberKey(file, name))?.extends;
        if (base) next.push(base);
      }
    }
    frontier = next;
  }
  return names;
}

/**
 * Of the files declaring a class `className`, those declaring it at the first
 * path a lexical lookup from `line` of the caller tries: each namespace open
 * there, innermost first, then the top level. When none declares it at any of
 * them, the class may still come through the caller's ancestors (a module
 * included into a base): then every file but those declaring it in a
 * namespace the caller names without opening (`League` of a compact
 * `class League::Report`), which the lookup never sees. Empty when none is left.
 */
function lexicallyNamedFiles(
  ctx: LinkContext,
  analysis: FileAnalysis,
  lexical: NonNullable<LanguagePluginManifest["lexicalConstants"]>,
  className: string,
  line: number,
  candidateFiles: readonly string[],
): string[] {
  // A class of the caller's inheritance chain is named by the declaration's `<` (an inherited
  // `before_action` called on the class defining it), whatever the namespaces open here.
  const open = classesOpenAt(analysis.classes, line);
  if (inheritanceChainNames(ctx, open).has(className)) return [...candidateFiles];
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const pathsIn = new Map<string, Set<string>>();
  for (const file of candidateFiles) {
    const classes = ctx.analysisByFile.get(file)?.classes ?? [];
    pathsIn.set(file, new Set(classes.filter((c) => c.name === className).map((c) => lexical.pathOf(c, classes))));
  }
  const nesting = lexical.nesting(analysis.classes, line);
  for (const scope of [...nesting, ""]) {
    const path = scope ? `${scope}::${className}` : className;
    const hits = candidateFiles.filter((f) => pathsIn.get(f)?.has(path));
    if (hits.length > 0) return hits;
  }
  const opened = new Set(nesting);
  const unopened = new Set<string>();
  for (const scope of nesting) {
    const parts = scope.split("::");
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join("::");
      if (!opened.has(prefix)) unopened.add(prefix);
    }
  }
  const namespaceOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("::")));
  return candidateFiles.filter((f) => {
    const paths = [...(pathsIn.get(f) ?? [])];
    return paths.length === 0 || paths.some((p) => !unopened.has(namespaceOf(p)));
  });
}

/**
 * The class a bare call at `line` of `sourceSymbol` runs in, for a lookup of
 * its own members: the class the symbol is a method of (`Club.play`, an
 * out-of-line C++ `Club::play`), the receiver type of an extension function
 * (Kotlin `fun Club.extra()`), else the innermost class whose body holds the
 * line. `""` for a free function; `undefined` when the extension's type is
 * declared elsewhere, which this file cannot judge.
 */
function callerClass(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, line: number): string | undefined {
  const file = analysis.filePath;
  if (!sourceSymbol.startsWith("route:")) {
    for (const dot of [sourceSymbol.lastIndexOf("."), sourceSymbol.indexOf(".")]) {
      if (dot > 0 && ctx.classAt.has(memberKey(file, sourceSymbol.slice(0, dot)))) return sourceSymbol.slice(0, dot);
    }
    const receiver = functionsNamed(ctx, analysis).get(sourceSymbol)?.find((f) => line >= f.line && line <= f.endLine)?.params.find((p) => p.isReceiver);
    if (receiver) {
      const type = receiverTypeName(receiver.type, analysis.language as Language);
      return type && ctx.classAt.has(memberKey(file, type)) ? type : undefined;
    }
  }
  return classesOpenAt(analysis.classes, line)[0]?.name ?? "";
}

/** Whether the caller's own class (or a base in the file) has a property or field named `name` whose declared type is not `name` itself. */
function ownMemberOfOtherType(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, line: number, name: string): boolean {
  const owner = callerClass(ctx, analysis, sourceSymbol, line);
  if (!owner) return false;
  const lang = analysis.language as Language;
  for (const cls of analysis.classes) {
    if (cls.name !== owner || line < cls.line || line > cls.endLine) continue;
    const member = cls.properties?.find((p) => p.name === name);
    if (!member?.type) continue;
    return receiverTypeName(member.type, lang) !== name;
  }
  return false;
}

/**
 * Whether the caller's own callable binds `name` as a parameter or local of another type: where a manifest's
 * `bareMemberReceivers` is set, that binding is the head of a qualified call before a class of the name is
 * (`var Audio = factory.Make(); Audio.Click()` is a call on the local, never on a project class `Audio`). A binding
 * typed as the head itself leaves the call to the class, as for a member.
 */
function localHidesClassHead(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, name: string): boolean {
  if (!pluginFor(analysis.language)?.bareMemberReceivers) return false;
  const fn = findEnclosingCallable(ctx, analysis, sourceSymbol);
  if (!fn) return false;
  const lang = analysis.language as Language;
  const typed = (type: string | null | undefined): boolean => !type || (receiverTypeName(type, lang) || type) !== name;
  return fn.params.some((p) => p.name === name && typed(p.type)) || !!fn.localTypes?.some((l) => l.name === name && typed(l.type)) || !!fn.untypedLocals?.includes(name);
}

/** One callable of a file, placed in the file's nesting of callables. */
interface ScopeNode {
  name: string;
  line: number;
  endLine: number;
  /** The callable whose body holds this one; null at the top level. */
  parent: ScopeNode | null;
  depth: number;
  fn: FunctionInfo;
}

/** How a file's callables nest: each function and method, and the free functions by name. */
interface NestedScopes {
  nodes: ScopeNode[];
  byFunction: Map<FunctionInfo, ScopeNode>;
  functionsByName: Map<string, ScopeNode[]>;
  /** The callables by the leaf of their name (`Club.play` under `play`); built on the first `handsDown` reach. */
  byLeaf?: Map<string, ScopeNode[]>;
  /** The calls of the file by the leaf of the function they run (`calledByLeaf`), built on first use. */
  callsByLeaf?: Map<string, Array<{ fn: FunctionInfo; call: CallInfo; skip: number }>>;
  /** What a helper's declaring chain hands down (`handsDown`), per helper and called name. */
  handsDownReach?: Map<ScopeNode, Map<string, HandedReach>>;
  /** Built on the first `spanningNodes` query. */
  index?: { order: Map<ScopeNode, number>; levels: Map<ScopeNode | null, { sorted: ScopeNode[]; maxEnd: number[] }> };
}

/**
 * The nodes whose span holds `line`, in the order of `scopes.nodes`. A node's span holds its children's, so they
 * are found top-down: per parent, the children sorted by start with a running maximum of their ends, and a
 * query walks back from the last child starting at or before the line only while some end can still reach it.
 * One query costs what it finds plus a binary search, not the file's function count.
 */
function spanningNodes(scopes: NestedScopes, line: number): ScopeNode[] {
  if (!scopes.index) {
    const children = new Map<ScopeNode | null, ScopeNode[]>();
    scopes.nodes.forEach((n) => {
      const list = children.get(n.parent);
      if (list) list.push(n);
      else children.set(n.parent, [n]);
    });
    const levels = new Map<ScopeNode | null, { sorted: ScopeNode[]; maxEnd: number[] }>();
    for (const [parent, list] of children) {
      const sorted = [...list].sort((a, b) => a.line - b.line);
      let max = -Infinity;
      levels.set(parent, { sorted, maxEnd: sorted.map((n) => (max = Math.max(max, n.endLine))) });
    }
    scopes.index = { order: new Map(scopes.nodes.map((n, i) => [n, i])), levels };
  }
  const { order, levels } = scopes.index;
  const found: ScopeNode[] = [];
  const pending: Array<ScopeNode | null> = [null];
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    const level = levels.get(parent);
    if (!level) continue;
    let lo = 0;
    let hi = level.sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (level.sorted[mid]!.line <= line) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo - 1; k >= 0 && level.maxEnd[k]! >= line; k--) {
      const n = level.sorted[k]!;
      if (n.endLine >= line) {
        found.push(n);
        pending.push(n);
      }
    }
  }
  return found.sort((a, b) => order.get(a)! - order.get(b)!);
}

/**
 * The nesting of a file's functions and methods, read from their line spans:
 * sorted by start (outermost first on a tie), each one's parent is the
 * nearest earlier one whose span holds it (by column on a shared line, see
 * `callableNesting`). One-line twins without columns are ordered as the
 * extractor listed them, outer first. Null when nothing nests.
 */
function nestedScopesOf(ctx: LinkContext, analysis: FileAnalysis): NestedScopes | null {
  ctx.nestedScopes ??= new Map();
  const cached = ctx.nestedScopes.get(analysis.filePath);
  if (cached !== undefined) return cached;
  const byFunction = callableNesting(analysis);
  let out: NestedScopes | null = null;
  if ([...byFunction.values()].some((n) => n.parent || n.fn.iifeLocal || n.fn.localTo)) {
    const free = new Set(analysis.functions);
    const functionsByName = new Map<string, ScopeNode[]>();
    for (const n of byFunction.values()) {
      if (!free.has(n.fn)) continue;
      const list = functionsByName.get(n.name);
      if (list) list.push(n);
      else functionsByName.set(n.name, [n]);
    }
    out = { nodes: [...byFunction.values()], byFunction, functionsByName };
  }
  ctx.nestedScopes.set(analysis.filePath, out);
  return out;
}

/**
 * Each function and method of a file, placed in its nesting (see `nestedScopesOf`). Where two spans share a line,
 * their columns (`FunctionInfo.column`/`endColumn`) decide: one that ends before the other starts on that line is
 * its sibling, not its child (a minified file's functions). Without columns a shared line reads as holding.
 */
function callableNesting(analysis: FileAnalysis): Map<FunctionInfo, ScopeNode> {
  const nodes: ScopeNode[] = [];
  const add = (fn: FunctionInfo, name: string) => {
    if (fn.name !== "<setup>" && fn.endLine >= fn.line) nodes.push({ name, line: fn.line, endLine: fn.endLine, parent: null, depth: 0, fn });
  };
  for (const fn of analysis.functions) add(fn, fn.name);
  for (const cls of analysis.classes) for (const m of cls.methods) add(m, `${cls.name}.${m.name}`);
  const order = nodes.map((n, i) => ({ n, i })).sort((a, b) =>
    a.n.line - b.n.line || (a.n.fn.column ?? 0) - (b.n.fn.column ?? 0) || b.n.endLine - a.n.endLine || (b.n.fn.endColumn ?? 0) - (a.n.fn.endColumn ?? 0) || a.i - b.i);
  // An unknown column on a shared line holds, as the lines alone read it.
  const upTo = (x: number | undefined, y: number | undefined): boolean => x === undefined || y === undefined || x <= y;
  const holds = (p: ScopeNode, n: ScopeNode): boolean =>
    (p.line < n.line || (p.line === n.line && upTo(p.fn.column, n.fn.column))) &&
    (n.endLine < p.endLine || (n.endLine === p.endLine && upTo(n.fn.endColumn, p.fn.endColumn)));
  const stack: ScopeNode[] = [];
  for (const { n } of order) {
    while (stack.length > 0 && !holds(stack.at(-1)!, n)) stack.pop();
    const parent = stack.at(-1) ?? null;
    if (parent) {
      n.parent = parent;
      n.depth = parent.depth + 1;
    }
    stack.push(n);
  }
  return new Map(nodes.map((n) => [n.fn, n]));
}

/** Whether a call sits inside a span (`FunctionInfo.localTo`): by column on the span's first and last lines. */
function spanHolds(span: NonNullable<FunctionInfo["localTo"]>, call: CallInfo): boolean {
  if (call.line < span.line || call.line > span.endLine) return false;
  if (call.column === undefined) return true;
  return !(call.line === span.line && call.column < span.column) && !(call.line === span.endLine && call.column >= span.endColumn);
}

/**
 * How many calls from a function declaring an inner helper may lead to the function whose parameter holds it
 * (`nestedDefinition`) where the calls state nothing about their arguments: two, or three when a declarer hands the
 * helper's name on as an argument or attribute. A call whose stated arguments (`ValueFlowFact` `arg`) hand the helper
 * on, or a copy of it, costs none.
 */
const HANDS_DOWN_HOPS = 2;
const HANDS_DOWN_HOPS_NAMED = 3;

/** What the functions a helper's declarers call hand down: the leaf names they reach, and the names that hold the helper per function. */
interface HandedReach {
  reached: Set<string>;
  holders: Map<FunctionInfo, Set<string>>;
  /** Per holder, whether every call of it states another value (`handedOther`). */
  other: Map<FunctionInfo, boolean>;
}

/** The leaf of a callable's name (`Browser.show`, `self:show`, `Club#show` → `show`). */
function leafOfName(s: string): string {
  return s.slice(Math.max(s.lastIndexOf("."), s.lastIndexOf(":"), s.lastIndexOf("#")) + 1);
}

/**
 * A call spelled through the function's own `call` (`run.call(this, x)`): the name of the function it runs, and how many
 * leading arguments are no formal's (the receiver). `apply` hands its arguments as one list and states none.
 */
function throughCall(name: string): { name: string; skip: number } | null {
  if (name.endsWith(".call") && name.length > 5) return { name: name.slice(0, -5), skip: 1 };
  return name.endsWith(".apply") && name.length > 6 ? null : { name, skip: 0 };
}

/** The names `fn` holds a value under once `held` does: a plain copy of one is another. */
function growHolders(fn: FunctionInfo, held: Set<string>): boolean {
  let grew = false;
  for (let changed = true; changed;) {
    changed = false;
    for (const f of fn.valueFlow ?? []) {
      if (f.kind !== "copy" || f.from.member !== undefined || f.from.module || f.to.member !== undefined || f.to.module || !held.has(f.from.name) || held.has(f.to.name)) continue;
      held.add(f.to.name);
      changed = grew = true;
    }
  }
  return grew;
}

type ArgFact = Extract<ValueFlowFact, { kind: "arg" }>;
const argFactsOf = new WeakMap<FunctionInfo, Map<string, ArgFact[]>>();

/** The `arg` facts a function states for its call `c` (`ValueFlowFact`), indexed once per function by line and call name (`valueFlow` is final before linking, so the index never goes stale). */
function argumentFacts(fn: FunctionInfo, c: CallInfo): readonly ArgFact[] {
  let byCall = argFactsOf.get(fn);
  if (!byCall) {
    byCall = new Map();
    for (const f of fn.valueFlow ?? []) {
      if (f.kind !== "arg" || f.name !== undefined) continue;
      const key = `${f.line}\0${f.call}`;
      const list = byCall.get(key);
      if (list) list.push(f);
      else byCall.set(key, [f]);
    }
    argFactsOf.set(fn, byCall);
  }
  return byCall.get(`${c.line}\0${c.name}`) ?? [];
}

/** The cell `fn`'s facts state at argument `index` of its call `c`, undefined where no fact does (a spread, a literal, an expression the plugin does not follow). */
function statedArgument(fn: FunctionInfo, c: CallInfo, index: number): ValueCell | undefined {
  return argumentFacts(fn, c).find((f) => f.index === index)?.from;
}

/**
 * What the declarers of a helper hand down, by value flow where the calls state their arguments. From each function that
 * declares the helper (`from`) the search follows the calls its holders make: a call whose stated argument is a name holding
 * the helper (the helper itself, or a copy of it) hands it to that formal of the callee at no cost, however far, and the
 * formal holds it there too; any other call costs one hop, of `limit`. `reached`: the leaf names a call within reach names.
 */
function handedReach(scopes: NestedScopes, from: readonly FunctionInfo[], helper: string, limit: number): HandedReach {
  const reached = new Set<string>();
  const holders = new Map<FunctionInfo, Set<string>>();
  const best = new Map<FunctionInfo, number>();
  const byLeaf = (scopes.byLeaf ??= new Map());
  if (byLeaf.size === 0) {
    for (const s of scopes.nodes) {
      const list = byLeaf.get(leafOfName(s.name));
      if (list) list.push(s);
      else byLeaf.set(leafOfName(s.name), [s]);
    }
  }
  // Items wait in the bucket of the hop count they were found at; one found again with more formals holding the helper
  // is walked again at its own count, in the bucket being walked.
  const buckets: Array<Array<{ fn: FunctionInfo; hops: number }>> = Array.from({ length: limit + 1 }, () => []);
  for (const d of from) {
    holders.set(d, new Set([helper]));
    best.set(d, 0);
    buckets[0]!.push({ fn: d, hops: 0 });
  }
  for (let level = 0; level <= limit; level++) {
    const bucket = buckets[level]!;
    for (let at = 0; at < bucket.length; at++) {
      const { fn, hops } = bucket[at]!;
      if (best.get(fn)! < hops) continue;
      const held = holders.get(fn)!;
      growHolders(fn, held);
      for (const c of fn.calls) {
        const through = throughCall(c.name);
        if (!through) continue;
        const leaf = leafOfName(through.name);
        const candidates = byLeaf.get(leaf) ?? [];
        // The formals this call hands the helper to: a stated argument that is a name holding it.
        const formals: Array<{ fn: FunctionInfo; name: string }> = [];
        for (const f of argumentFacts(fn, c)) {
          if (f.from.member !== undefined || !held.has(f.from.name)) continue;
          const index = f.index - through.skip;
          if (index < 0) continue;
          for (const node of candidates) {
            const formal = node.fn.params[index];
            if (formal && !formal.variadic && /^[\w$]+$/.test(formal.name)) formals.push({ fn: node.fn, name: formal.name });
          }
        }
        const cost = hops + (formals.length > 0 ? 0 : 1);
        if (cost > limit) continue;
        reached.add(leaf);
        for (const node of candidates) {
          const names = holders.get(node.fn) ?? holders.set(node.fn, new Set()).get(node.fn)!;
          let grew = false;
          for (const f of formals) if (f.fn === node.fn && !names.has(f.name)) (names.add(f.name), (grew = true));
          const known = best.get(node.fn) ?? Infinity;
          if (!grew && known <= cost) continue;
          const at = Math.min(known, cost);
          best.set(node.fn, at);
          buckets[Math.max(at, level)]!.push({ fn: node.fn, hops: at });
        }
      }
    }
  }
  return { reached, holders, other: new Map() };
}

/**
 * The function a bare call names where functions nest in its file: one
 * declared inside the caller (the shallowest), else the one in the innermost
 * scope enclosing the caller — its own siblings, then its parents', then the
 * top level. An inner function shadows an import of its name; another
 * function's inner helper is out of reach — unless only one exists and the
 * caller is handed it (INFERRED). Undefined when nesting does not
 * bear on the name (nothing of that name nests); null when every function of
 * that name is out of the caller's reach and the file declares no class of
 * that name (a class goes on to the later lookup) (or, for an imported name, when none
 * nested is in reach: the import stands).
 */
function nestedDefinition(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceSymbol: string,
  call: CallInfo,
): { node: ScopeNode; confidence: Confidence } | null | undefined {
  const scopes = nestedScopesOf(ctx, analysis);
  // A function value bound by a block (`FunctionInfo.blockScope`) is read only from inside that block.
  const named = scopes?.functionsByName.get(call.name);
  // A function declared in an anonymous function's body (`FunctionInfo.localTo`) is that body's name alone.
  // A function a callable of the file holds by its span is placed by that (an identical twin listed first is no holder).
  const held = (c: ScopeNode): boolean => c.parent !== null && !(c.parent.line === c.line && c.parent.endLine === c.endLine);
  const reachable = (c: ScopeNode): boolean => held(c) || !c.fn.localTo || spanHolds(c.fn.localTo, call);
  const candidates = named?.filter((c) => (!c.fn.blockScope || (c.fn.blockScope.line <= call.line && call.line <= c.fn.blockScope.endLine)) && reachable(c));
  // Every one of the name is such a body's, and the call is outside them all: no function of the file is meant —
  // unless the file also declares a class of that name, which the lookup that follows still reads.
  if (named && candidates?.length === 0 && named.every((c) => !reachable(c) && c.fn.localTo)) {
    return analysis.classes.some((c) => c.name === call.name) ? undefined : null;
  }
  if (!scopes || !candidates?.some((c) => c.parent)) {
    // Every nested one is a block's, out of reach of this site: the top-level function of the name is what it calls.
    const free = named && candidates && call.kind !== "cross-file" && !call.boundLocally ? candidates.filter((c) => !c.parent) : [];
    // One an anonymous function's body holds the call in (`FunctionInfo.localTo`) is the nearer binding of the name.
    const near = free.filter((c) => c.fn.localTo);
    const pick = near.length > 0 ? near : candidates && named && candidates.length < named.length ? free : [];
    return pick.length > 0 ? { node: pick[pick.length - 1]!, confidence: "EXTRACTED" } : undefined;
  }
  // The caller: the callable of that symbol whose span holds the call, innermost first — or, for
  // a callback that is no symbol of its own (`useEffect(() => …)`), the innermost callable holding it.
  let caller: ScopeNode | null = null;
  let around: ScopeNode | null = null;
  // On a line it shares with others, a callable holds the call only between its columns (a minified file).
  const col = call.column;
  const holds = (n: ScopeNode): boolean =>
    col === undefined ||
    ((n.line < call.line || n.fn.column === undefined || n.fn.column <= col) && (call.line < n.endLine || n.fn.endColumn === undefined || col < n.fn.endColumn));
  for (const n of spanningNodes(scopes, call.line)) {
    if (!holds(n)) continue;
    if (n.name === sourceSymbol && (!caller || n.depth > caller.depth)) caller = n;
    if (!around || n.depth > around.depth) around = n;
  }
  caller ??= around;
  const ancestors = new Set<ScopeNode>();
  for (let a = caller?.parent ?? null; a; a = a.parent) ancestors.add(a);
  const within = (c: ScopeNode, scope: ScopeNode): boolean => {
    for (let p = c.parent; p; p = p.parent) if (p === scope) return true;
    return false;
  };
  const inside = caller ? candidates.filter((c) => within(c, caller)) : [];
  if (inside.length > 0) return { node: inside.reduce((a, b) => (b.depth < a.depth ? b : a)), confidence: "EXTRACTED" };
  const imported = call.kind === "cross-file";
  // A name the caller binds itself (`CallInfo.boundLocally`) is never the top-level function of that name.
  const visible = candidates.filter((c) => (c.parent === null ? !imported && !call.boundLocally : ancestors.has(c.parent)));
  if (visible.length > 0) {
    // A call inside one of them is that one's own name (a recursion, or a function handing itself on): where scopes the
    // plugin does not place give several namesakes, the callable holding the call is the one it names.
    const own = visible.length > 1 ? visible.filter((c) => c.line <= call.line && call.line <= c.endLine && holds(c)) : [];
    if (own.length > 0) return { node: own.reduce((a, b) => (b.depth >= a.depth ? b : a)), confidence: "EXTRACTED" };
    // Two of one scope (a redeclaration): the later, as the symbol index keeps it.
    return { node: visible.reduce((a, b) => (b.depth >= a.depth ? b : a)), confidence: "EXTRACTED" };
  }
  if (imported) return undefined;
  // One function listed twice (a Vue SFC's script read for both the component and its setup) is still one.
  const one = candidates.every((c) => c.line === candidates[0]!.line && c.endLine === candidates[0]!.endLine);
  // The ONE inner helper of that name, when the caller can hold it: a parameter of its name is handed
  // it (`def _identify(doc, issue)` called with the `issue` its caller declares, a `{ toggle }` prop),
  // or the caller calls the function declaring it, which hands it back (`const { fetchPage } = useClubPages()`).
  if (one && caller) {
    let factory = candidates[0]!;
    while (factory.parent) factory = factory.parent;
    const scopes = [caller, ...ancestors];
    const handed = (n: ScopeNode): boolean =>
      n.fn.params.some((p) => p.name === call.name || (p.name.match(/[A-Za-z_$][\w$]*/g) ?? ([] as string[])).includes(call.name));
    // A parameter hands the helper down when a function declaring the helper reaches the holder, through the file's own functions,
    // by the holder's leaf name (`Browser.show` is called `self:show(…)`; `<Keybind handler={handler} />` reaches the `useKeybind`
    // that `Keybind` calls): by the arguments the calls state where they do (`handedReach`: a call whose argument holds the helper
    // hands it on at no cost, `run.call(this, x)` included), else within two calls, three when a declarer writes the helper's name
    // as an argument or attribute (`addListener(obj, type, handler)` reaches `startPointer`, which calls `handlePointer`). A holder
    // every call of which states another value at that formal is handed none of it (`finish(n, other)`). A parameter the declaring
    // chain never reaches is its own value (`_build` calls its callback but never hands it on), and a holder further away is no
    // evidence (`menu` reaches `toggle` reaches `note(index)`, which hands the helper nothing).
    const handedFrom = (): HandedReach => {
      const fileScopes = nestedScopesOf(ctx, analysis)!;
      const perHelper = (fileScopes.handsDownReach ??= new Map());
      let byName = perHelper.get(candidates[0]!);
      if (!byName) perHelper.set(candidates[0]!, (byName = new Map()));
      const known = byName.get(call.name);
      if (known) return known;
      const declarers: FunctionInfo[] = [];
      let handedOn = false;
      for (let d = candidates[0]!.parent; d; d = d.parent) {
        declarers.push(d.fn);
        handedOn ||= d.fn.calls.some((c) => c.name === call.name && (c.passed === "argument" || c.passed === "attribute"));
      }
      const reach = handedReach(fileScopes, declarers, call.name, handedOn ? HANDS_DOWN_HOPS_NAMED : HANDS_DOWN_HOPS);
      byName.set(call.name, reach);
      return reach;
    };
    /** Whether every call of the holder `n` in the file states, at the formal named like the call, a plain name that is not the helper. */
    const handedOther = (n: ScopeNode, reach: HandedReach): boolean => {
      const known = reach.other.get(n.fn);
      if (known !== undefined) return known;
      const index = n.fn.params.findIndex((p) => p.name === call.name);
      const fileScopes = nestedScopesOf(ctx, analysis)!;
      if (!fileScopes.callsByLeaf) {
        fileScopes.callsByLeaf = new Map();
        for (const m of fileScopes.nodes) {
          for (const c of m.fn.calls) {
            const through = throughCall(c.name);
            if (!through) continue;
            const leaf = leafOfName(through.name);
            const list = fileScopes.callsByLeaf.get(leaf);
            if (list) list.push({ fn: m.fn, call: c, skip: through.skip });
            else fileScopes.callsByLeaf.set(leaf, [{ fn: m.fn, call: c, skip: through.skip }]);
          }
        }
      }
      const sites = fileScopes.callsByLeaf.get(leafOfName(n.name)) ?? [];
      const result = index >= 0 && sites.length > 0 && sites.every((site) => {
        const given = statedArgument(site.fn, site.call, index + site.skip);
        // Nothing stated, a member, a one-use cell: the call may hand the helper on. A local made by a call or a `bind` (no copy
        // of another name, not a parameter) may be the helper in another shape: it is no evidence of another value.
        return !!given && given.member === undefined && !given.module && !given.name.startsWith("<") && given.name !== call.name && !reach.holders.get(site.fn)?.has(given.name)
          && (site.fn.params.some((p) => p.name === given.name) || (site.fn.valueFlow ?? []).some((f) => f.kind === "copy" && f.to.name === given.name && f.to.member === undefined));
      });
      reach.other.set(n.fn, result);
      return result;
    };
    const handsDown = (n: ScopeNode): boolean => {
      if (!handed(n)) return false;
      const reach = handedFrom();
      return reach.holders.get(n.fn)?.has(call.name) === true || (reach.reached.has(leafOfName(n.name)) && !handedOther(n, reach));
    };
    if (scopes.some((n) => handsDown(n) || n.fn.calls.some((c) => c.name === factory.name))) return { node: candidates[0]!, confidence: "INFERRED" };
  }
  // A call in a template handler's pseudo-function (`<CollapsedBar@open@660>`, or a `<setup>` call the template wrote) reaching the ONE inner function of that name: a template using what its component's `setup()` returns
  // (`@open="revealBench"`). Module code cannot reach it otherwise — nor can the `<setup>` of a plain script.
  if (one && callsFromTemplate(call, sourceSymbol, caller)) return { node: candidates[0]!, confidence: "INFERRED" };
  return null;
}

/**
 * Whether a call is written by a template: from a top-level handler pseudo-function (a `<…@…>` name, `<Comp@open@660>`) or a
 * `<setup>` call the plugin marked as a template's (`CallInfo.fromTemplate`) — never the script's own top-level call.
 * (A function handed a parameter of the called name is the earlier rule's.)
 */
function callsFromTemplate(call: CallInfo, sourceSymbol: string, caller: ScopeNode | null): boolean {
  if (!sourceSymbol.startsWith("<") || caller?.parent) return false;
  // A script's own top-level call is none: only the calls the plugin marked (`CallInfo.fromTemplate`) are a template's.
  return sourceSymbol.includes("@") || (sourceSymbol === "<setup>" && call.fromTemplate === true);
}

/**
 * The class a bare call names where a class may be declared inside a function
 * (`lexicalCallScope`): the one declared in the innermost function enclosing
 * the call, else — for a name no import binds — the file's top-level class of
 * that name. Undefined when no class of that name is declared in a function
 * (nothing to decide here), or when only an import is in reach (the import
 * stands); null when every class of that name is another function's.
 */
function localClassDefinition(ctx: LinkContext, analysis: FileAnalysis, call: CallInfo): ClassInfo | null | undefined {
  const named = analysis.classes.filter((c) => c.name === call.name);
  if (named.length === 0) return undefined;
  const scopes = [...(nestedScopesOf(ctx, analysis)?.nodes ?? callableNesting(analysis).values())];
  // The innermost callable holding a class: a function whose body declares it, never its own method.
  const ownerOf = (c: ClassInfo): ScopeNode | null => {
    let owner: ScopeNode | null = null;
    for (const n of scopes) {
      if (c.methods.includes(n.fn) || n.line > c.line || c.endLine > n.endLine || (n.line === c.line && n.endLine === c.endLine)) continue;
      if (!owner || n.depth > owner.depth) owner = n;
    }
    return owner;
  };
  const owned = named.map((c) => ({ c, owner: ownerOf(c) }));
  if (!owned.some((o) => o.owner)) return undefined;
  // In reach: declared in a function whose span holds the call — the caller or one enclosing it.
  const holding = owned.filter((o) => o.owner && o.owner.line <= call.line && call.line <= o.owner.endLine);
  if (holding.length > 0) return holding.reduce((a, b) => (b.owner!.depth > a.owner!.depth || (b.owner!.depth === a.owner!.depth && b.c.line > a.c.line) ? b : a)).c;
  if (call.kind === "cross-file") return undefined;
  const top = owned.filter((o) => !o.owner);
  if (top.length > 0) return top[top.length - 1]!.c;
  // No top-level class of that name: a top-level function of it still answers, another function's class never.
  const def = symbolIn(ctx, analysis.filePath, call.name);
  return def && !named.some((c) => c.line === def.line) ? undefined : null;
}

/** The class of `file` that `def` (an entry of its symbol index) is a method of, or null for a free function. */
function memberClassOf(ctx: LinkContext, file: string, def: SymbolDef): string | null {
  for (const dot of [def.name.lastIndexOf("."), def.name.indexOf(".")]) {
    if (dot <= 0) continue;
    const cls = ctx.classAt.get(memberKey(file, def.name.slice(0, dot)));
    if (cls && cls.methods.some((m) => m.line === def.line)) return cls.name;
  }
  return null;
}

/** A destructuring pattern as written (`{ boost }`, `{ tune: boost }`, `[first, ...rest]`) binds `name`. */
function bindsName(pattern: string, name: string): boolean {
  return new RegExp(`(?:^|[{\\[,]|:|\\.\\.\\.)\\s*${escapeRegex(name)}\\s*(?:$|[}\\],=])`).test(pattern);
}

function enclosingMethod(analysis: FileAnalysis, line: number, name: string): { symbol: string; line: number } | null {
  let best: { symbol: string; line: number; span: number } | null = null;
  for (const cls of analysis.classes) {
    if (line < cls.line || line > cls.endLine) continue;
    const method = cls.methods.find((m) => m.name === name);
    const span = cls.endLine - cls.line;
    if (method && (!best || span < best.span)) best = { symbol: `${cls.name}.${method.name}`, line: method.line, span };
  }
  return best && { symbol: best.symbol, line: best.line };
}

/**
 * A route handler written `Owner.Sub.action` whose owner is a dotted module
 * name: the method `action` of the ONE class (in the route's sub-project
 * first) whose dotted name ends in `Owner.Sub`. `resolveCallToDefinition`
 * reads a dotted name as receiver + member and never sees the module.
 */
function resolveDottedOwnerHandler(
  sourceFile: string,
  sourceSymbol: string,
  handler: string,
  line: number,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null {
  const m = /^([A-Z]\w*(?:\.[A-Z]\w*)*)\.([a-z_]\w*[?!]?)$/.exec(handler);
  if (!m) return null;
  const [, owner, method] = m;
  const candidates = ctx.dottedClassSuffixIndex.get(owner!) ?? [];
  if (candidates.length === 0) return null;
  const hits: Array<{ file: string; def: SymbolDef }> = [];
  for (const c of candidates) {
    const def = ctx.symbolIndex.get(c.file)?.get(`${c.name}.${method}`);
    if (def) hits.push({ file: c.file, def });
  }
  if (hits.length === 0) return null;
  const sameProject = hits.filter((h) => ctx.projectOf.get(h.file) === analysis.projectId);
  const chosen = sameProject.length === 1 ? sameProject[0]! : hits.length === 1 ? hits[0]! : null;
  if (!chosen) return null;
  return {
    sourceFile,
    sourceSymbol,
    sourceLine: line,
    callName: handler,
    targetFile: chosen.file,
    targetSymbol: chosen.def.name,
    targetLine: chosen.def.line,
    confidence: "INFERRED",
    strategy: "class-name",
    relation: relationForStrategy("class-name"),
  };
}

/**
 * A route handler named through the function registering it — its receiver, a parameter or a
 * field of either (`s.clubs.List` inside `func (s *Server) Routes(e *echo.Echo)`, `h.List` with
 * `h := NewClubHandler(store)` above it): the reference resolved as a call written in that
 * function, where those names have their declared types. The route keeps the link.
 */
function resolveRegistrarHandler(
  sourceFile: string,
  sourceSymbol: string,
  handler: string,
  line: number,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null {
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(handler)) return null;
  // The innermost function or method spanning the registration.
  let registrar: string | null = null;
  let span = Infinity;
  const callables: Array<[string, { line: number; endLine: number }]> = [
    ...analysis.functions.map((f): [string, FunctionInfo] => [f.name, f]),
    ...analysis.classes.flatMap((c) => c.methods.map((m): [string, FunctionInfo] => [`${c.name}.${m.name}`, m])),
  ];
  for (const [symbol, fn] of callables) {
    if (fn.line <= line && line <= fn.endLine && fn.endLine - fn.line < span) [registrar, span] = [symbol, fn.endLine - fn.line];
  }
  if (registrar === null) return null;
  const link = resolveCallToDefinition(sourceFile, registrar, { name: handler, kind: "internal", target: null, line }, analysis, ctx, true);
  // A leaf name guessed across the project says nothing the registrar's names did not.
  if (!link || link.strategy === "unique-global" || link.strategy === "unique-global-blind") return null;
  return { ...link, sourceSymbol };
}

/**
 * A middleware a route names (`RouteInfo.middlewareCalls`), resolved as a handler is. A bare or dotted name the file's
 * own import binds (`const { loadClub } = require("./auth")`, `import * as auth from "./auth"`) is a call into that
 * import when the plain reading finds nothing.
 */
function resolveMiddlewareName(
  file: string,
  sourceSymbol: string,
  name: string,
  line: number,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null {
  const plain = resolveCallToDefinition(file, sourceSymbol, { name, kind: "internal", target: null, line }, analysis, ctx, true);
  const head = name.split(".")[0]!;
  const bound = analysis.imports.find((i) => !i.isType && i.specifiers.includes(head));
  if (!bound) return plain;
  // The import states where the name comes from: a leaf name guessed across the project (`express.json` → some `json`) says less.
  const viaImport = resolveCallToDefinition(file, sourceSymbol, { name, kind: "cross-file", target: bound.source, line }, analysis, ctx, true);
  if (viaImport) return viaImport;
  return plain && plain.strategy !== "unique-global" && plain.strategy !== "unique-global-blind" ? plain : null;
}

/** See `LinkContext.namespaceSuffixIndex`. */
function buildNamespaceSuffixIndex(
  symbolIndex: Map<string, Map<string, SymbolDef>>,
): Map<string, Array<{ file: string; name: string }>> {
  const idx = new Map<string, Array<{ file: string; name: string }>>();
  for (const [filePath, syms] of symbolIndex) {
    for (const name of syms.keys()) {
      if (name.includes(".") || !name.includes("::")) continue;
      const segments = name.split("::");
      for (let k = 1; k < segments.length; k++) {
        const suffix = segments.slice(k).join("::");
        const arr = idx.get(suffix);
        if (arr) arr.push({ file: filePath, name });
        else idx.set(suffix, [{ file: filePath, name }]);
      }
    }
  }
  return idx;
}

/**
 * Build an inheritance map: className → { parentClass, parentFile }
 * Used to resolve inherited method calls.
 */
/**
 * The base class `className` (declared in `classFile`) extends, located the way
 * a type it names is (`locateClass`: its own import, sub-project, then a
 * definition unique in its type space) — never a same-named class of another
 * language family.
 */
function parentClassOf(ctx: LinkContext, className: string, classFile: string): { parentClass: string; parentFile: string } | null {
  const key = memberKey(classFile, className);
  const cache = (ctx.parentAt ??= new Map());
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const cls = ctx.classAt.get(key);
  // `Base<T>` / `Base[T]` names the class `Base`.
  const parent = cls?.extends ? bareClassName(cls.extends) : "";
  const parentFile = parent && parent !== className
    ? locateClass(ctx, parent, classFile, ctx.projectOf.get(classFile) ?? "root") ?? onlyConcrete(ctx, parent, cls?.kind === "interface", classFile)
    : null;
  const out = parentFile ? { parentClass: parent, parentFile } : null;
  cache.set(key, out);
  return out;
}

/**
 * What an injected member (constructor param, property, inherited field)
 * declares: its normalized type, the project file defining that type when
 * there is one, and the DI token/key it is injected by.
 */
interface InjectionPoint {
  /** Declared type, normalized by `receiverTypeName` (`Arc<dyn Repo>` → Repo); "" when injected by key alone. */
  typeName: string;
  /** File defining `typeName` — the definition closest to the consumer. Null when it is not a project class. */
  typeFile: string | null;
  /** DI token/key (`@Inject(TOKEN)`, `@Qualifier("x")`). */
  qualifier?: string;
  /** The type as written, generic arguments kept (`IRepository<TModel>`). */
  written?: string;
  /** The member's own name (Spring's by-name fallback matches it against bean names). */
  member: string;
  /** The class the member belongs to (contextual bindings key on it). */
  consumer: string;
  /**
   * False for an ordinary method parameter — its value is whatever the caller
   * passes, so container registrations do not decide it. Fields, constructor
   * parameters, container lookups and framework-injected parameters
   * (`ParamInfo.injected` / a qualifier) leave it unset.
   */
  container?: boolean;
  /**
   * The value answers the class's class-level methods first: a query of the class
   * (`selfTypedMembers.queries`, an ActiveRecord relation: `Club.where(…).by_rank`), or what a
   * class-level method returning `self` gives (a scope). Absent for an instance.
   */
  classSide?: true;
  /** One of several candidates a run-time choice picks between (a conditional initializer's arm, a union's member). */
  choice?: true;
}

/**
 * Per-class member types: `${file}\0${class}` → member name → injection
 * point. A class's own constructor params and properties win; fields of base
 * classes are pulled down (the CQRS base-handler pattern stores the injected
 * `_repository` on `BaseCommandHandler<T,R>`), never overwriting.
 */
function buildMemberTypes(
  analyses: FileAnalysis[],
  typeAliases: TypeAliasIndex | null = null,
  /** Where a package import leads (`packageQualifiedType`), so a field typed `squadRepo.Repository` is that package's. */
  importDirectory?: ImportDirectoryResolver,
  /** `typesOnlyThroughImports`: the files each file reaches through its imports. */
  importReach?: ImportReach,
): Map<string, Map<string, InjectionPoint>> {
  // Every definition of a class name (a name can recur across services/features).
  const classToFiles = new Map<string, string[]>();
  const declAt = new Map<string, FileAnalysis["classes"][number]>();
  const languageOfFile = new Map(analyses.map((a) => [a.filePath, a.language as string]));
  // Where a type spans the files of a directory (Go: a stub per file holding methods), one directory is one
  // definition: a name past the cap still keeps a candidate for each directory declaring it, so the consumer's own
  // directory is never crowded out by a namesake whose methods fill many files.
  // The file kept for each directory is the first one met; past the cap, a declaration met later takes the place of a
  // stand-in kept there (`memberSpanOnly`: a file that only attaches methods), so the directory's candidate is the type,
  // never its stub (`currency.go` of methods sorts before `subscription.go` declaring the struct).
  const candidateDirs = new Map<string, Map<string, string>>();
  for (const a of analyses) {
    const fileDir = a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1);
    for (const cls of a.classes) {
      let arr = classToFiles.get(cls.name);
      if (!arr) classToFiles.set(cls.name, (arr = []));
      if (arr.length < CLASS_CANDIDATE_CAP * 8 && typesSpanFiles(a.language)) {
        let dirs = candidateDirs.get(cls.name);
        if (!dirs) candidateDirs.set(cls.name, (dirs = new Map()));
        const kept = dirs.get(fileDir);
        if (kept === undefined) {
          if (arr.length >= CLASS_CANDIDATE_CAP && !arr.includes(a.filePath)) arr.push(a.filePath);
          dirs.set(fileDir, a.filePath);
        } else if (arr.length >= CLASS_CANDIDATE_CAP && !cls.memberSpanOnly && kept !== a.filePath && declAt.get(memberKey(kept, cls.name))?.memberSpanOnly) {
          const at = arr.indexOf(kept);
          if (at >= 0) arr[at] = a.filePath;
          dirs.set(fileDir, a.filePath);
        }
      }
      if (arr.length < CLASS_CANDIDATE_CAP && !arr.includes(a.filePath)) arr.push(a.filePath);
      declAt.set(memberKey(a.filePath, cls.name), cls);
    }
  }

  // A duplicated class name (microservice repos: a LicenseService per
  // service/feature) resolves to the definition closest to the CONSUMING file
  // by shared directory prefix; ambiguous ties resolve to nothing.
  // The consumer's own import of the type comes first: two same-named classes
  // in sibling namespaces (`Auth\AuthenticationService`, `Subsonic\…`) tie on
  // directory distance, and the `use` statement says which one is meant.
  const analysisOf = new Map(analyses.map((a) => [a.filePath, a]));
  const ownerIndexes = new Map<string, OwnerIndex>();
  const companionMembers = new Map<string, Map<string, InjectionPoint>>();
  let pathMap: Map<string, string> | null = null;
  // The files a file reaches through its includes, transitively (itself included), once per file.
  const closures = new Map<string, Set<string>>();
  const closureOf = (file: string): Set<string> => {
    let seen = closures.get(file);
    if (seen) return seen;
    pathMap ??= buildFilePathMap(analyses);
    seen = new Set<string>([file]);
    const queue = [file];
    while (queue.length > 0 && seen.size < 4000) {
      const at = queue.shift()!;
      for (const imp of analysisOf.get(at)?.imports ?? []) {
        const f = resolveTarget(imp.source, at, pathMap);
        if (f && !seen.has(f)) { seen.add(f); queue.push(f); }
      }
    }
    closures.set(file, seen);
    return seen;
  };
  // Where an import's path is confined to the importer's own unit (`importConfinement`), a declaration outside it is no answer.
  let resolveCtx: ImportResolveContext | undefined;
  const inConfinement = (source: string, consumerFile: string, file: string, name: string): boolean => {
    const plugin = pluginFor(languageOfFile.get(consumerFile) as Language);
    if (!plugin?.importConfinement) return true;
    resolveCtx ??= buildImportResolveContext(analyses, new Set(languageOfFile.keys()));
    const dir = plugin.importConfinement(consumerFile, source, resolveCtx);
    if (dir === null || dir === "" || file.startsWith(`${dir}/`)) return true;
    // A module of the unit that re-exports the name from elsewhere (`pub use other::{Garage, …};`) is the language's own answer.
    return plugin.resolveImport?.(consumerFile, source, name, resolveCtx) === file;
  };
  // A type the consumer's own import names through a confined path lives inside it, never in a namesake outside.
  const confinedAway = (typeName: string, consumerFile: string, file: string): boolean =>
    !!pluginFor(languageOfFile.get(consumerFile) as Language)?.importConfinement && (analysisOf.get(consumerFile)?.imports ?? []).some((imp) =>
      (imp.specifiers.includes(typeName) || Object.values(imp.aliases ?? {}).includes(typeName)) && !inConfinement(imp.source, consumerFile, file, typeName));
  const importedDecl = (typeName: string, consumerFile: string): string | null => {
    if ((classToFiles.get(typeName)?.length ?? 0) < 2) return null;
    // An import renaming the type (`import { Engine as Motor }`, `import Lathe from`) names its module too.
    const imps = analysisOf.get(consumerFile)?.imports.filter((i) => i.specifiers.includes(typeName) || i.source.split(/[\\/.:]+/).pop() === typeName
      || Object.values(i.aliases ?? {}).includes(typeName) || i.isDefault) ?? [];
    for (const imp of imps) {
      pathMap ??= buildFilePathMap(analyses);
      const f = resolveTarget(imp.source, consumerFile, pathMap);
      if (f && declAt.has(memberKey(f, typeName)) && inConfinement(imp.source, consumerFile, f, typeName)) return f;
    }
    // Where an import puts a whole unit in scope without naming what it uses (`uses Garage`), the one
    // imported file declaring the type is the one meant — as `typeFileFor` reads a parameter's type.
    const consumer = analysisOf.get(consumerFile);
    if (consumer && pluginFor(consumer.language as Language)?.importsShareScope) {
      pathMap ??= buildFilePathMap(analyses);
      const declaring = new Set<string>();
      for (const imp of consumer.imports) {
        const f = resolveTarget(imp.source, consumerFile, pathMap);
        if (f && f !== consumerFile && declAt.has(memberKey(f, typeName))) declaring.add(f);
      }
      if (declaring.size === 1) return [...declaring][0]!;
      // Through further includes (`port.h` including `port_impl.h`): the one declaration the include closure reaches.
      if (declaring.size === 0) {
        const reached = [...closureOf(consumerFile)].filter((f) => f !== consumerFile && declAt.has(memberKey(f, typeName)));
        if (reached.length === 1) return reached[0]!;
      }
    }
    return null;
  };
  // Only a declaration in the consumer's own type space: a Java field typed
  // `Club` never means a TypeScript `Club`.
  const inSpace = (files: readonly string[], consumerFile: string): string[] => {
    const lang = languageOfFile.get(consumerFile) ?? "";
    return files.filter((f) => sameTypeSpace(consumerFile, lang, f, languageOfFile.get(f) ?? ""));
  };
  // The module's own name for a type an import renames (`importRename`, here before the link context exists).
  const renamedType = (a: FileAnalysis, typeName: string | null): string | null => {
    if (!typeName) return typeName;
    for (const imp of a.imports) {
      if (!defaultBinding(imp, typeName)) {
        const exported = ownValue(imp.aliases, typeName);
        if (exported) return exported;
        continue;
      }
      pathMap ??= buildFilePathMap(analyses);
      const target = resolveTarget(imp.source, a.filePath, pathMap);
      const own = target ? analysisOf.get(target)?.exports.find((e) => e.kind === "default")?.sourceName : undefined;
      if (own) return own;
    }
    return aliasedType(a, typeName);
  };
  // The type's name means its declaration, not a part that only extends it (as `typeFileFor` reads it).
  const declaredFirst = (typeName: string, fs: string[]): string[] => declarationCandidates(declAt, typeName, fs, "all");
  let pathEnv: LexicalPathEnv | null = null;
  const lexicalEnv = (): LexicalPathEnv => (pathEnv ??= {
    typePaths: buildTypePaths(analyses),
    analysisOf: (f) => analysisOf.get(f),
    languageOf: (f) => languageOfFile.get(f),
    projectOf: (f) => analysisOf.get(f)?.projectId,
    declOf: (f, n) => declAt.get(memberKey(f, n)),
  });
  // A single-type import of a library class means that class, never a project namesake.
  const libraryImport = libraryImportLookup((f, n) => declAt.has(memberKey(f, n)), (n) => classToFiles.get(n) ?? [], (f) => analysisOf.get(f), importReach);
  const importedLibraryAt = (typeName: string, consumerFile: string): boolean => {
    const consumer = analysisOf.get(consumerFile);
    return !!consumer && libraryImport(consumer, typeName);
  };
  // A class inside an anonymous namespace (`fileLocal`) is its own file's: the consumer's own one stands, another file's never.
  const fileOf = (typeName: string, consumerFile: string, skipOwnLocal = false): string | null =>
    importedLibraryAt(typeName, consumerFile) ? null :
    (!skipOwnLocal && declAt.get(memberKey(consumerFile, typeName))?.fileLocal ? consumerFile : null) ??
    importedDecl(typeName, consumerFile) ??
    // The consumer's own declaration of the name (a class nested in its object, beside a namesake of another file) is the
    // type its name means there, as `typeFileForInner` reads it; not where one type spans files (partial classes, Go).
    (!skipOwnLocal && declAt.get(memberKey(consumerFile, typeName)) && !declAt.get(memberKey(consumerFile, typeName))!.extension && !typesSpanFiles(languageOfFile.get(consumerFile)) ? consumerFile : null) ??
    pickDefinition(typeName, declaredFirst(typeName, inSpace((classToFiles.get(typeName) ?? []).filter((f) => !confinedAway(typeName, consumerFile, f) && ((f === consumerFile && !(skipOwnLocal && declAt.get(memberKey(f, typeName))?.fileLocal)) || !declAt.get(memberKey(f, typeName))?.fileLocal || closureOf(consumerFile).has(f))), consumerFile)), consumerFile, (f, n) => declAt.get(memberKey(f, n)), (f) => languageOfFile.get(f), (f) => closureOf(consumerFile).has(f));

  // One type declared across several files of a directory — a Go struct
  // whose methods sit in sibling files (each file carries a stub class with
  // the methods it declares), a C# partial class — shares its members.
  const partners = new Map<string, Array<{ a: FileAnalysis; cls: FileAnalysis["classes"][number] }>>();
  for (const a of analyses) {
    if (!typesSpanFiles(a.language)) continue;
    const dir = a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1);
    for (const cls of a.classes) {
      const key = `${dir}\0${cls.name}`;
      let list = partners.get(key);
      if (!list) partners.set(key, (list = []));
      list.push({ a, cls });
    }
  }

  let filesInDir: Map<string, string[]> | undefined;
  const out = new Map<string, Map<string, InjectionPoint>>();
  for (const a of analyses) {
    const dir = a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1);
    for (const cls of a.classes) {
      const members = new Map<string, InjectionPoint>();
      const add = (
        rawName: string,
        type: string | null,
        qualifier: string | undefined,
        overwrite: boolean,
        declaredIn = a.filePath,
        /** The file whose imports the written type is read against: the one declaring the member (a part's sibling). */
        importer: FileAnalysis = a,
        /** The namespace path the type is written through (`PropertyInfo.typePath`), where the plugin states one. */
        typePath?: string,
        /** The class whose body writes the type (a base's, a part's): where a bare name is looked up from. */
        declaring?: ClassInfo,
      ): void => {
        const name = nameKey(a.language, rawName);
        if (!overwrite && members.has(name)) return;
        const written = renamedType(a, receiverTypeName(type, a.language, true));
        const via: { file?: string; written?: string } = {};
        const bare = written ? followTypeAlias(typeAliases, written, a.filePath, (n, near) => inSpace(classToFiles.get(n) ?? [], near).length > 0, via) : written;
        // Where a type's parts are its directory's (Go), an alias of a package-written type (`type Lineups = squad.Lineup[Kind]`)
        // is read as that type written in the alias's file, whose imports name the package.
        const aliasWritten = bare !== written && via.file && partsInDirectoryOf(a.language) ? packageWrittenAlias(via, bare) : null;
        if (aliasWritten && analysisOf.has(via.file!)) {
          type = aliasWritten;
          importer = analysisOf.get(via.file!)!;
        }
        // `Crew* crew_;` in `Garage`, whose `Garage::Crew` another file declares: the nested class (see `nestedTypeRef`).
        const typeNameWritten = bare ? nestedMemberType(cls.name, bare, declaredIn, (n) => inSpace(classToFiles.get(n) ?? [], a.filePath)) ?? bare : bare;
        // A member injected by key alone (dry-auto_inject `Import["repo"]`,
        // Swift `@Injected(\.repo) var repo`) has no declared type — its
        // registration decides everything.
        if (!typeNameWritten && !qualifier) return;
        // `Right.Builder` (`ownerPathTypes`): the class nested in `Right`'s file, or none — never a namesake's.
        const ownedIn = typeNameWritten?.includes(".") && manifestFor(a.language)?.ownerPathTypes
          ? ownerPathIn(typeNameWritten, { fileOf: (n) => fileOf(n, a.filePath), filesNamed: (n) => inSpace(classToFiles.get(n) ?? [], a.filePath), classesOf: (f) => analysisOf.get(f)?.classes }, 0, namespacedOwnerPath(a.language))
          : undefined;
        const owned = ownedIn === null && namespacedOwnerPath(a.language) ? undefined : ownedIn;
        // A namespace-qualified type no class owner bears out (`Example.League.Club`) is read by its leaf, as before.
        const typeName = ownedIn === null && namespacedOwnerPath(a.language) && typeNameWritten ? typeNameWritten.slice(typeNameWritten.lastIndexOf(".") + 1) : typeNameWritten;
        // `League::Club` where constants are looked up lexically: the class at that path (as declared), or none.
        const path = typeName?.includes("::") ? lexicalPathIn(lexicalEnv(), typeName, declaredIn, a.projectId) : undefined;
        const inPackage = path === undefined && owned === undefined && typeName && importDirectory && type
          ? packageQualifiedType(importDirectory, importer, type, typeName, (dir) => (filesInDir ??= filesByDirectory(analyses)).get(dir) ?? [], (f) => declAt.has(memberKey(f, typeName)))
          : undefined;
        const point: InjectionPoint = {
          typeName: path ? path.typeName : owned ? owned.typeName : typeName ?? "",
          typeFile: owned !== undefined ? owned?.typeFile ?? null : path !== undefined ? path?.typeFile ?? null : inPackage?.length ? pickDefinition(typeName!, declaredFirst(typeName!, inPackage), a.filePath, (f, n) => declAt.get(memberKey(f, n)), (f) => languageOfFile.get(f), (f) => closureOf(a.filePath).has(f))
            : typeName ? fileOf(typeName, a.filePath) : null,
          member: rawName,
          consumer: cls.name,
        };
        // `LeagueCore::Valve`, read as a nested class path: no class bears that name, but `Valve` is declared in
        // the namespace `LeagueCore` — the one such file (its declaration, not a part), else the one the includes reach.
        if (!point.typeFile && path === undefined && typeName?.includes("::") && !classToFiles.has(typeName)) {
          const cut = typeName.lastIndexOf("::");
          const leaf = typeName.slice(cut + 2);
          const qualifier = typeName.slice(0, cut);
          const inNamespace = declaredFirst(leaf, inSpace((classToFiles.get(leaf) ?? []).filter((f) => {
            const decl = declAt.get(memberKey(f, leaf));
            return !!decl?.namespace && !decl.fileLocal && (decl.namespace === qualifier || decl.namespace.endsWith(`::${qualifier}`));
          }), a.filePath));
          const seen = closureOf(a.filePath);
          const reached = inNamespace.length === 1 ? inNamespace : inNamespace.filter((f) => seen.has(f));
          if (reached.length === 1) {
            point.typeName = leaf;
            point.typeFile = reached[0]!;
          }
        }
        // `other::Valve` beside the file's own anonymous-namespace `Valve`: not that class.
        if (point.typeFile && type && declaredInOtherNamespace({ typeName: point.typeName, typeFile: point.typeFile }, type, point.typeName, a.language, (n) => classToFiles.has(n), (f, n) => declAt.get(memberKey(f, n)))) {
          const other = fileOf(point.typeName, a.filePath, true);
          point.typeFile = other && other !== a.filePath ? other : null;
        }
        // A type written through a namespace path is the class declared in exactly that namespace, never a namesake's.
        const sep = typePath ? manifestFor(importer.language)?.classNamesByEvidence?.separator : undefined;
        if (sep && typePath && typeName && point.typeName === typeName) {
          const candidates = inSpace(classToFiles.get(typeName) ?? [], a.filePath);
          if (candidates.length > 0) {
            const named = filesByTypePath(importer, sep, typePath, candidates, (f) => analysisOf.get(f));
            point.typeFile = named.length === 1 ? named[0]! : named.length === 0 ? null : point.typeFile;
          }
        }
        // A type written through its package or namespace (`league.Scout`) is the class declared there, never a namesake's.
        // A library namespace clears a namesake guess; a file the import directory already named (`clubs.Controller`) stays.
        if (type && typeName && point.typeName === typeName) {
          const named = packageQualifiedFile(type, typeName, (n) => inSpace(classToFiles.get(n) ?? [], a.filePath), (f) => analysisOf.get(f), importer);
          if (named) point.typeFile = named;
          else if (named === null && !inPackage?.length) point.typeFile = null;
        }
        // A bare type inside an owner that nests a class of that name, in a file declaring the name twice
        // (`enclosingTypesFirst`, C#): the twin the member's class reaches, never the one the file declares last.
        if (point.typeFile && typeName && point.typeName === typeName && !typeName.includes(".") && manifestFor(a.language)?.enclosingTypesFirst) {
          const target = analysisOf.get(point.typeFile);
          const scope = declaring ?? (importer === a ? cls : importer.classes.find((c) => c.name === cls.name));
          const twin = target && scope ? enclosingTwin(importer, scope.line, typeName, target, (f) => {
            let ix = ownerIndexes.get(f.filePath);
            if (!ix) ownerIndexes.set(f.filePath, (ix = ownerIndex(f)));
            return ix;
          }) : null;
          if (twin) point.typeName = classKey(twin);
        }
        if (qualifier) point.qualifier = qualifier;
        if (type && type.includes("<")) point.written = type;
        members.set(name, point);
      };
      for (const m of cls.methods) {
        if (!isConstructor(m, cls)) continue;
        for (const p of m.params) add(p.name, p.type, p.qualifier, true, undefined, undefined, p.typePath);
      }
      // A field a plugin typed by a library factory's convention (`factory`: `Type.of(…)` builds a `Type`) is that type only
      // while no project class carries the name: a project companion's own `of` may build anything.
      const factoryOfProject = (prop: PropertyInfo): boolean => hasMarker(prop, "factory") && !!prop.type && classToFiles.has(prop.type.replace(/[<[].*$/s, ""));
      for (const prop of cls.properties) if (!factoryOfProject(prop)) add(prop.name, prop.type, prop.qualifier, true, undefined, undefined, prop.typePath);
      for (const partner of partners.get(`${dir}\0${cls.name}`) ?? []) {
        if (partner.cls === cls || partner.a.language !== a.language || partner.cls.fileLocal || cls.fileLocal) continue;
        for (const prop of partner.cls.properties) if (!factoryOfProject(prop)) add(prop.name, prop.type, prop.qualifier, false, a.filePath, partner.a, undefined, partner.cls);
      }
      // A part that only extends a class declared elsewhere (C++ bodies in a `.cc`, the class in its header):
      // the declaration's fields are the part's own — the one declaration of that name in the sub-project.
      if (cls.extension && typesSpanFiles(a.language)) {
        const decls = declarationCandidates(declAt, cls.name, inSpace(classToFiles.get(cls.name) ?? [], a.filePath), "declared").filter((f) =>
          f !== a.filePath && analysisOf.get(f)?.projectId === a.projectId);
        const decl = decls.length === 1 ? declAt.get(memberKey(decls[0]!, cls.name)) : undefined;
        for (const prop of decl?.properties ?? []) add(prop.name, prop.type, prop.qualifier, false, decls[0], analysisOf.get(decls[0]!) ?? a, undefined, decl);
      }

      // Base classes as located from the class that names them (its import,
      // its directory, its type space) — never a same-named class elsewhere.
      const seen = new Set<string>([memberKey(a.filePath, cls.name)]);
      let base = renamedType(a, bareClassName(cls.extends));
      let baseFile = base ? fileOf(base, a.filePath) : null;
      let child: FileAnalysis["classes"][number] | null = cls;
      while (base && baseFile && !seen.has(memberKey(baseFile, base))) {
        seen.add(memberKey(baseFile, base));
        const baseCls = declAt.get(memberKey(baseFile, base))!;
        for (const prop of baseCls.properties) {
          // A type the subclass hands its base is written in the subclass's file; the base's own, in the base's.
          const handed = child ? handedType(child, baseCls, prop.name) : null;
          add(prop.name, handed ?? prop.type, prop.qualifier, false, a.filePath, handed ? a : analysisOf.get(baseFile) ?? a, undefined, handed ? cls : baseCls);
        }
        const from: string = baseFile;
        base = renamedType(analysisOf.get(from)!, bareClassName(baseCls.extends));
        baseFile = base ? fileOf(base, from) : null;
        child = null;
      }
      // A class and its companion object (`companionPairs`) are one type: the members of the earlier declaration inside the
      // same enclosing class stay, and a name the two declare differently decides nothing.
      if (companionPairs(a.language) && twinClassNames(a.classes)?.has(cls.name)) {
        const pairKey = `${memberKey(a.filePath, cls.name)}\0${enclosingClassLine(a.classes, cls)}`;
        const prior = companionMembers.get(pairKey);
        // Each declaration keeps its own members under its twin key: a bare read inside the object or the class
        // (`consumer` is the twin key) types a name the two declare differently by its own declaration.
        out.set(memberKey(a.filePath, classKey(cls)), new Map(members));
        if (prior) {
          for (const [n, point] of prior) {
            const own = members.get(n);
            if (!own) members.set(n, point);
            else if (own.typeName !== point.typeName || own.typeFile !== point.typeFile) members.delete(n);
          }
        }
        companionMembers.set(pairKey, members);
        // A merge left empty must not keep the earlier declaration's map.
        if (prior && members.size === 0) out.delete(memberKey(a.filePath, cls.name));
      }
      if (members.size > 0) out.set(memberKey(a.filePath, cls.name), members);
    }
  }

  // A computed member typed by the chain it returns (a Python `@property` returning
  // `self.repos.injury_reports`): the chain walked over the members typed above,
  // a few rounds so a chain through another computed member resolves too.
  const computed = analyses.flatMap((a) => a.classes.flatMap((cls) => cls.properties
    .filter((p) => p.from && !p.type)
    .map((prop) => ({ a, cls, prop }))));
  // Top-level functions by name → the classes their declared return type names (`fn()` heads).
  let returning: Map<string, Array<{ file: string; type: string }>> | null = null;
  const returnedClass = (fn: string, near: string): { name: string; file: string } | null => {
    if (!returning) {
      returning = new Map();
      for (const x of analyses) {
        for (const f of x.functions) {
          const type = receiverTypeName(f.returnType, x.language);
          if (type) (returning.get(f.name) ?? returning.set(f.name, []).get(f.name)!).push({ file: x.filePath, type });
        }
      }
    }
    const defs = (returning.get(fn) ?? []).filter((d) => sameTypeSpace(near, languageOfFile.get(near) ?? "", d.file, languageOfFile.get(d.file) ?? ""));
    if (defs.length !== 1) return null;
    const file = fileOf(defs[0]!.type, defs[0]!.file);
    return file ? { name: defs[0]!.type, file } : null;
  };
  const computedAt = new Set<string>();
  for (let round = 0; round < 3 && computed.length > 0; round++) {
    let progressed = false;
    for (const { a, cls, prop } of computed) {
      const key = memberKey(a.filePath, cls.name);
      const name = nameKey(a.language, prop.name);
      if (out.get(key)?.has(name)) continue;
      const segs = prop.from!.split(".");
      // A chain on a function's result (`get_repositories().tactics`): starts at the class it returns.
      const fnHead = /^(\w+)\(\)$/.exec(segs[0]!)?.[1];
      let cur: InjectionPoint | null;
      if (fnHead) {
        const returned = returnedClass(fnHead, a.filePath);
        if (!returned) continue;
        cur = { typeName: returned.name, typeFile: returned.file, member: "", consumer: cls.name };
      } else if (SELF_HEADS.has(segs[0]!)) {
        cur = { typeName: cls.name, typeFile: a.filePath, member: "", consumer: cls.name };
      } else {
        // A chain on a constructor parameter (`self.items = repos.shopping_items` in `__init__`): starts at
        // the parameter's type, which the members above already hold.
        cur = segs.length > 1 ? out.get(key)?.get(nameKey(a.language, segs[0]!)) ?? null : null;
        if (!cur || !cls.methods.some((m) => isConstructor(m, cls) && m.params.some((x) => x.name === segs[0]))) continue;
      }
      for (const seg of segs.slice(1)) {
        if (!cur?.typeFile) break;
        cur = out.get(memberKey(cur.typeFile, cur.typeName))?.get(nameKey(languageOfFile.get(cur.typeFile), seg)) ?? null;
      }
      if (!cur?.typeFile || !cur.typeName) continue;
      if (!out.has(key)) out.set(key, new Map());
      out.get(key)!.set(name, { typeName: cur.typeName, typeFile: cur.typeFile, member: prop.name, consumer: cls.name });
      computedAt.add(key);
      progressed = true;
    }
    if (!progressed) break;
  }
  // A computed member is its subclasses' too (`self.group_tactics` set in a base `__init__`).
  if (computedAt.size > 0) {
    for (const a of analyses) {
      for (const cls of a.classes) {
        const seen = new Set<string>([memberKey(a.filePath, cls.name)]);
        let base = bareClassName(cls.extends);
        let baseFile = base ? fileOf(base, a.filePath) : null;
        while (base && baseFile && !seen.has(memberKey(baseFile, base))) {
          const baseKey = memberKey(baseFile, base);
          seen.add(baseKey);
          if (computedAt.has(baseKey)) {
            const own = out.get(memberKey(a.filePath, cls.name)) ?? new Map<string, InjectionPoint>();
            for (const [n, point] of out.get(baseKey)!) if (!own.has(n)) own.set(n, { ...point, consumer: cls.name });
            out.set(memberKey(a.filePath, cls.name), own);
          }
          const baseCls = declAt.get(baseKey);
          base = bareClassName(baseCls?.extends);
          baseFile = base ? fileOf(base, baseFile) : null;
        }
      }
    }
  }
  return out;
}

/**
 * The type a subclass hands its base for a field the base sets from its
 * constructor: `BaseHandler(IRepository<T> repository) { _repository = repository; }`
 * and `MatchHandler(IMatchRepository matches) : base(matches)` make the
 * subclass's `_repository` an `IMatchRepository`. Null when any step is unstated.
 */
function handedType(child: ClassInfo, base: ClassInfo, field: string): string | null {
  const hole = (v: string | undefined): string | null => (v ? /^\$\{(\w+)\}$/.exec(v)?.[1] ?? null : null);
  const param = hole(ownValue(base.fieldValues, field));
  if (!param || !child.superArgs) return null;
  const index = base.methods.find((m) => isConstructor(m, base) && m.params.some((p) => p.name === param))?.params.findIndex((p) => p.name === param) ?? -1;
  const passed = index >= 0 ? hole(child.superArgs[index]) : null;
  if (!passed) return null;
  const ctor = child.methods.find((m) => isConstructor(m, child) && m.params.some((p) => p.name === passed));
  return ctor?.params.find((p) => p.name === passed)?.type ?? null;
}

/**
 * The type an alias import names (`using LocalClubs = League.Interfaces.IClubRepository;`,
 * Kotlin `import league.ClubRepository as Clubs`): the qualified source's last
 * segment, when the file imports the name as an alias of a type.
 */
function aliasedType(a: FileAnalysis, typeName: string | null): string | null {
  if (!typeName) return typeName;
  const imp = a.imports.find((i) => !i.isNamespace && i.specifiers.length === 1 && i.specifiers[0] === typeName && /^[\w.]+\.[A-Z]\w*$/.test(i.source));
  return imp ? imp.source.slice(imp.source.lastIndexOf(".") + 1) : typeName;
}

/** Key of a class within a file: `file\0className`. */
function memberKey(file: string, className: string): string {
  return `${file}\0${className}`;
}

/** A type as written → its bare class name: generics and namespace qualifiers dropped. */
function bareClassName(t: string | null | undefined): string {
  // `Base<T>`, and Python's `Base[T]` (`RepositoryGeneric[Schema, Model]`).
  return (t ?? "").replace(/[<[].*$/, "").trim().split(".").pop() ?? "";
}

/**
 * File-level injection map, for calls made outside any class body (a
 * top-level function in a file that declares the class): `file::name` and
 * `file::this.name` → the member of whichever class in the file declares it.
 */
function buildInjectionMap(
  analyses: FileAnalysis[],
  memberTypes: Map<string, Map<string, InjectionPoint>>,
): Map<string, InjectionPoint> {
  const map = new Map<string, InjectionPoint>();
  for (const a of analyses) {
    for (const cls of a.classes) {
      const members = memberTypes.get(memberKey(a.filePath, cls.name));
      if (!members) continue;
      for (const [name, point] of members) {
        map.set(`${a.filePath}::${name}`, point);
        map.set(`${a.filePath}::this.${name}`, point);
      }
    }
  }
  return map;
}

/** A `DiBinding` with where it was registered. */
interface IndexedBinding {
  binding: DiBinding;
  file: string;
  projectId: string;
  isTest: boolean;
}

/** Container registrations project-wide, by the service (type or token) they answer. */
function buildBindingIndex(analyses: FileAnalysis[]): Map<string, IndexedBinding[]> {
  const index = new Map<string, IndexedBinding[]>();
  let decls: Map<string, Array<{ a: FileAnalysis; cls: ClassInfo }>> | null = null;
  const add = (binding: DiBinding, a: FileAnalysis, isTest: boolean): void => {
    let list = index.get(binding.service);
    if (!list) index.set(binding.service, (list = []));
    list.push({ binding, file: a.filePath, projectId: a.projectId, isTest });
  };
  for (const a of analyses) {
    if (!a.diBindings || a.diBindings.length === 0) continue;
    const isTest = isTestFile(a.filePath, a.language) || inFixtureFolder(a.filePath, a.language);
    for (const binding of a.diBindings) {
      if (binding.allInterfaces) {
        decls ??= indexClassDecls(analyses);
        for (const service of declaredInterfaces(binding.implementation, a, decls, binding.abstractBases === true)) add({ ...binding, service }, a, isTest);
        continue;
      }
      add(binding, a, isTest);
    }
  }
  return index;
}

/** Every class name → each declaration of it with the file analysis it lives in. */
function indexClassDecls(analyses: FileAnalysis[]): Map<string, Array<{ a: FileAnalysis; cls: ClassInfo }>> {
  const out = new Map<string, Array<{ a: FileAnalysis; cls: ClassInfo }>>();
  for (const a of analyses) {
    for (const cls of a.classes) {
      let list = out.get(cls.name);
      if (!list) out.set(cls.name, (list = []));
      list.push({ a, cls });
    }
  }
  return out;
}

/**
 * The project interfaces class `name` implements, as the registering file
 * `reg` sees it: its definition in the same type space (the registering
 * sub-project first), every part of it when it is split across one directory
 * — and, as a container registers a class under every interface it has, the
 * ones its project base classes and base interfaces declare. A name defined in
 * several places, or a supertype outside the project (an external
 * `IDisposable`), contributes nothing.
 */
function declaredInterfaces(
  name: string,
  reg: FileAnalysis,
  decls: Map<string, Array<{ a: FileAnalysis; cls: ClassInfo }>>,
  abstractBases = false,
  seen = new Set<string>(),
): string[] {
  const inSpace = (d: { a: FileAnalysis }) => sameTypeSpace(reg.filePath, reg.language, d.a.filePath, d.a.language);
  const out = new Set<string>();
  seen.add(name);
  const cands = (decls.get(name) ?? []).filter(inSpace);
  const own = cands.filter((d) => d.a.projectId === reg.projectId);
  const pool = own.length > 0 ? own : cands;
  if (pool.length === 0 || new Set(pool.map((d) => d.a.filePath.slice(0, d.a.filePath.lastIndexOf("/") + 1))).size !== 1) return [];
  for (const d of pool) {
    for (const sup of declaredSupertypes(d.cls, d.a)) {
      const base = bareSupertypeName(sup);
      if (seen.has(base)) continue;
      if ((decls.get(base) ?? []).some((x) => (x.cls.kind === "interface" || (abstractBases && x.cls.abstract)) && inSpace(x))) out.add(base);
      if (seen.size < MAX_BASE_DEPTH * 4) for (const inherited of declaredInterfaces(base, reg, decls, abstractBases, seen)) out.add(inherited);
    }
  }
  return [...out];
}

/**
 * Build an interface→implementations map, one entry per interface DEFINITION
 * (keyed `${file}\0${name}` — two packages may each define an `IAppService`,
 * and their implementations must not be pooled). Used to route calls made
 * through an interface-typed dependency to the concrete implementing class
 * (when there's a single one) or to fan out trace edges from the interface
 * to all implementations (when there are many). `interfacesNamed` looks
 * entries up by name.
 */
export function buildInterfaceImplMap(
  analyses: FileAnalysis[],
): Map<string, InterfaceImplInfo> {
  const map = new Map<string, InterfaceImplInfo>();

  // Seed entries for every interface we know about.
  for (const a of analyses) {
    for (const cls of a.classes) {
      if (cls.kind === "interface") {
        const entry: InterfaceImplInfo = {
          interfaceName: cls.name,
          interfaceFile: a.filePath,
          methods: cls.methods.map((m) => ({ name: m.name, line: m.line, arity: m.params.length, sig: signatureOf(m) })),
          impls: [],
        };
        if (cls.structural) entry.structural = true;
        map.set(memberKey(a.filePath, cls.name), entry);
      }
    }
  }
  const byName = interfacesNamed(map);
  const languageOf = new Map(analyses.map((a) => [a.filePath, a.language as string]));

  // A structural interface built from others (Go `type CObject interface { web.CRUDable;
  // web.Permissions }`, a Protocol over Protocols) has their methods too — when every one
  // it names is a structural interface of the analysis; otherwise its method set is not
  // all known, and matching part of it would accept types that do not satisfy it.
  const embedsOf = new Map<InterfaceImplInfo, string[]>();
  for (const a of analyses) {
    for (const cls of a.classes) {
      const entry = cls.kind === "interface" && cls.structural && cls.embeds?.length ? map.get(memberKey(a.filePath, cls.name)) : undefined;
      if (entry) embedsOf.set(entry, cls.embeds!.map(bareSupertypeName));
    }
  }
  const flattened = new Set<InterfaceImplInfo>();
  const flatten = (entry: InterfaceImplInfo, stack: Set<InterfaceImplInfo>): boolean => {
    const embeds = embedsOf.get(entry);
    if (!embeds || flattened.has(entry)) return entry.structural === true;
    if (stack.has(entry)) return false;
    stack.add(entry);
    const lang = languageOf.get(entry.interfaceFile) ?? "";
    for (const name of embeds) {
      const defs = (byName.get(name) ?? []).filter((d) => d !== entry && sameTypeSpace(entry.interfaceFile, lang, d.interfaceFile, languageOf.get(d.interfaceFile) ?? ""));
      const def = defs.length === 1 ? defs[0]! : null;
      if (!def || !def.structural || !flatten(def, stack)) {
        delete entry.structural;
        stack.delete(entry);
        return false;
      }
      for (const m of def.methods) if (!entry.methods.some((x) => x.name === m.name)) entry.methods.push({ ...m, inherited: true });
    }
    stack.delete(entry);
    flattened.add(entry);
    return true;
  };
  for (const entry of embedsOf.keys()) flatten(entry, new Set());

  // A defined type written over an interface (Go `type Referee Whistle[Match]`) has that interface's method set: it is an
  // interface of the same methods, never a method-less type that stands beside a struct of its name. One over a struct or
  // a basic type, or over a name the analysis cannot place, is none. Over another defined type, once that one is placed.
  for (let round = 0; round < 3; round++) {
    let placed = false;
    for (const a of analyses) {
      for (const cls of a.classes) {
        if (cls.kind !== "type" || !cls.definedOver) continue;
        const key = memberKey(a.filePath, cls.name);
        if (map.has(key)) continue;
        const lang = a.language as string;
        const defs = (byName.get(cls.definedOver) ?? []).filter((d) => d.structural && d.methods.length > 0 && sameTypeSpace(a.filePath, lang, d.interfaceFile, languageOf.get(d.interfaceFile) ?? ""));
        const def = closestByDir(defs, a.filePath, (d) => d.interfaceFile);
        if (!def) continue;
        const entry: InterfaceImplInfo = { interfaceName: cls.name, interfaceFile: a.filePath, structural: true, methods: def.methods.map((m) => ({ ...m, inherited: true as const })), impls: [], over: { name: def.interfaceName, file: def.interfaceFile } };
        map.set(key, entry);
        const named = byName.get(cls.name);
        if (named) named.push(entry);
        else byName.set(cls.name, [entry]);
        placed = true;
      }
    }
    if (!placed) break;
  }

  // The definition an implementing class means by a name: the only one, or
  // (same type space) the one closest to the implementing file. A tie attaches
  // it nowhere rather than to the wrong interface.
  const definitionFor = (name: string, implFile: string): InterfaceImplInfo | null => {
    const implLang = languageOf.get(implFile) ?? "";
    let defs = (byName.get(name) ?? []).filter((d) =>
      sameTypeSpace(implFile, implLang, d.interfaceFile, languageOf.get(d.interfaceFile) ?? ""),
    );
    if (defs.length <= 1) return defs[0] ?? null;
    // The implementing file's own interface, then one in its own language
    // (a Kotlin class beside a Java interface of the same name means its own).
    const own = defs.find((d) => d.interfaceFile === implFile);
    if (own) return own;
    const sameLang = defs.filter((d) => languageOf.get(d.interfaceFile) === implLang);
    if (sameLang.length > 0) defs = sameLang;
    if (defs.length === 1) return defs[0]!;
    return closestByDir(defs, implFile, (d) => d.interfaceFile);
  };

  // Attach implementing classes. Inspect both `implements` and `extends`:
  // some languages (notably C#) can't syntactically distinguish a class base
  // from an interface base, so an interface may appear as `extends` here.
  const methodsOf = (cls: FileAnalysis["classes"][number]) => {
    const methods = new Map<string, { name: string; line: number }>();
    for (const m of cls.methods) methods.set(m.name, { name: m.name, line: m.line });
    return methods;
  };
  for (const a of analyses) {
    for (const cls of a.classes) {
      if (cls.kind === "interface") {
        const sub = map.get(memberKey(a.filePath, cls.name));
        for (const ifaceName of declaredSupertypes(cls, a)) {
          const entry = definitionFor(bareSupertypeName(ifaceName), a.filePath);
          if (entry && sub && entry !== sub) (entry.extendedBy ??= []).push(sub);
        }
        continue;
      }
      for (const ifaceName of declaredSupertypes(cls, a)) {
        const entry = definitionFor(bareSupertypeName(ifaceName), a.filePath);
        if (!entry) continue;
        entry.impls.push({ className: cls.name, classFile: a.filePath, methods: methodsOf(cls) });
      }
    }
  }

  // A structural interface (every Go interface, a Python Protocol) is never
  // named by the types satisfying it: a type implements it by having every
  // one of its methods. Same type space only, and the interface must declare
  // at least one method (an empty interface is satisfied by everything). A
  // type's method set spans the files of its package (Go methods sit beside
  // their struct in any file of the directory), so it is gathered per
  // directory + name.
  const structuralIfaces = [...map.values()].filter((e) => e.structural && e.methods.length > 0);
  if (structuralIfaces.length > 0) {
    const methodSets = new Map<string, {
      name: string; file: string; dir: string; methods: Map<string, { name: string; line: number }>; arity: Map<string, number>;
      sigs: Map<string, MethodSignature>;
    }>();
    // Types some file uses by address: only they carry pointer-receiver methods (a language with receiver kinds).
    const addressed = new Set<string>();
    for (const a of analyses) {
      for (const t of a.addressedTypes ?? []) addressed.add(t);
      // A type embedded in another passes its methods on, through the embedding's own receiver kind: keep them all.
      for (const cls of a.classes) for (const e of cls.embeds ?? []) addressed.add(bareSupertypeName(e));
    }
    for (const a of analyses) {
      const byKind = pluginFor(a.language as Language)?.structuralMatch?.receiverKinds === true;
      // A type's method set spans its directory only where types span files (Go).
      const scope = typesSpanFiles(a.language) ? a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1) : a.filePath;
      for (const cls of a.classes) {
        if (cls.kind === "interface") continue;
        const key = `${scope}\0${cls.name}`;
        let set = methodSets.get(key);
        if (!set) methodSets.set(key, (set = { name: cls.name, file: a.filePath, dir: dirOf(a.filePath), methods: new Map(), arity: new Map(), sigs: new Map() }));
        for (const m of cls.methods) {
          if (set.methods.has(m.name)) continue;
          if (byKind && m.pointerReceiver && !addressed.has(cls.name)) continue;
          set.methods.set(m.name, { name: m.name, line: m.line });
          set.arity.set(m.name, m.params.length);
          set.sigs.set(m.name, signatureOf(m));
        }
      }
    }
    // Promoted methods: a struct embedding an interface or another struct has their
    // methods too (`web.CRUDable` in `ProjectUser` gives it `ReadOne`), two levels deep.
    const embedsAt = new Map<string, { file: string; embeds: string[] }>();
    for (const a of analyses) {
      const scope = typesSpanFiles(a.language) ? a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1) : a.filePath;
      for (const cls of a.classes) {
        if (cls.kind !== "interface" && cls.embeds?.length) embedsAt.set(`${scope}\0${cls.name}`, { file: a.filePath, embeds: cls.embeds });
      }
    }
    for (let round = 0; round < 2 && embedsAt.size > 0; round++) {
      for (const [key, { file, embeds }] of embedsAt) {
        const set = methodSets.get(key);
        if (!set) continue;
        const lang = languageOf.get(file) ?? "";
        for (const name of embeds) {
          const ifaces = (byName.get(name) ?? []).filter((d) => sameTypeSpace(file, lang, d.interfaceFile, languageOf.get(d.interfaceFile) ?? ""));
          const structs = [...methodSets.entries()].filter(([k, s]) => s.name === name && k !== key && sameTypeSpace(file, lang, s.file, languageOf.get(s.file) ?? ""));
          const promoted = ifaces.length === 1
            ? ifaces[0]!.methods.map((m) => ({ name: m.name, line: m.line, arity: m.arity, sig: m.sig }))
            : structs.length === 1 ? [...structs[0]![1].methods.values()].map((m) => ({ ...m, arity: structs[0]![1].arity.get(m.name), sig: structs[0]![1].sigs.get(m.name) })) : [];
          for (const m of promoted) {
            if (set.methods.has(m.name)) continue;
            set.methods.set(m.name, { name: m.name, line: m.line });
            if (m.arity !== undefined) set.arity.set(m.name, m.arity);
            if (m.sig) set.sigs.set(m.name, m.sig);
          }
        }
      }
    }
    for (const entry of structuralIfaces) {
      const ifaceLang = languageOf.get(entry.interfaceFile) ?? "";
      // Beyond name and parameter count some languages demand identical
      // signatures and package-private methods (Go).
      const match = pluginFor(ifaceLang as Language)?.structuralMatch;
      const ifaceDir = dirOf(entry.interfaceFile);
      for (const set of methodSets.values()) {
        if (set.methods.size === 0) continue;
        if (!sameTypeSpace(entry.interfaceFile, ifaceLang, set.file, languageOf.get(set.file) ?? "")) continue;
        // Name AND parameter count: an HTTP handler's `GetByID(c)` is not a
        // repository's `GetByID(ctx, id)`.
        const samePackage = !match || ifaceDir === set.dir;
        if (!entry.methods.every((m) => set.methods.has(m.name) && (m.arity === undefined || set.arity.get(m.name) === m.arity)
          && (!match || !m.sig || signaturesCompatible(match, m.sig, set.sigs.get(m.name)))
          && (samePackage || !match!.packagePrivate(m.name)))) continue;
        if (entry.impls.some((im) => im.className === set.name && im.classFile === set.file)) continue;
        entry.impls.push({ className: set.name, classFile: set.file, methods: set.methods });
      }
    }
  }

  return map;
}

/** A method's parameter and result types as written, one entry per parameter; `null` where unstated. */
interface MethodSignature { params: (string | null)[]; result: string | null }

function signatureOf(m: { params: { type: string | null }[]; returnType: string | null }): MethodSignature {
  return { params: m.params.map((p) => p.type), result: m.returnType };
}

const dirOf = (file: string): string => file.slice(0, file.lastIndexOf("/") + 1);

/** Equal wherever both sides state a type: unknown on either side decides nothing. */
function signaturesCompatible(match: StructuralMatch, want: MethodSignature, have: MethodSignature | undefined): boolean {
  if (!have) return true;
  const differs = (a: string | null, b: string | null, result = false): boolean => {
    const x = match.typeKey(a, result), y = match.typeKey(b, result);
    return x !== null && y !== null && x !== y;
  };
  if (want.params.some((t, i) => differs(t, have.params[i] ?? null))) return false;
  return !differs(want.result, have.result, true);
}

/** An interface and every interface extending it, at any depth, itself first. */
function interfaceFamily(iface: InterfaceImplInfo): InterfaceImplInfo[] {
  if (!iface.extendedBy?.length) return [iface];
  const family = [iface];
  const seen = new Set(family);
  for (let i = 0; i < family.length; i++) {
    for (const sub of family[i]!.extendedBy ?? []) if (!seen.has(sub)) { seen.add(sub); family.push(sub); }
  }
  return family;
}

/** Implementations once each: a class implementing an interface and one extending it is listed under both. */
function uniqueImpls(impls: InterfaceImplInfo["impls"]): InterfaceImplInfo["impls"] {
  const seen = new Set<string>();
  return impls.filter((im) => {
    const key = `${im.classFile}\0${im.className}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Interface definitions grouped by name. */
export function interfacesNamed(map: Map<string, InterfaceImplInfo>): Map<string, InterfaceImplInfo[]> {
  const byName = new Map<string, InterfaceImplInfo[]>();
  for (const entry of map.values()) {
    let list = byName.get(entry.interfaceName);
    if (!list) byName.set(entry.interfaceName, (list = []));
    list.push(entry);
  }
  return byName;
}

/** One interface definition and the classes implementing it. */
export interface InterfaceImplInfo {
  interfaceName: string;
  interfaceFile: string;
  /** Satisfied structurally (see `ClassInfo.structural`). */
  structural?: boolean;
  /**
   * `arity`: declared parameter count, which a structural implementation must match;
   * `inherited`: an embedded interface's method, declared there.
   */
  methods: { name: string; line: number; arity?: number; sig?: MethodSignature; inherited?: true }[];
  impls: {
    className: string;
    classFile: string;
    methods: Map<string, { name: string; line: number }>;
  }[];
  /** The interfaces that extend this one (`ISeriesService : IProviderService`): their implementations are its too. */
  extendedBy?: InterfaceImplInfo[];
  /** A defined type written over an interface (`ClassInfo.definedOver`): the interface whose method set it states. */
  over?: { name: string; file: string };
}

/**
 * Keys (`file\0symbol`) of every function and method declared with a receiver
 * parameter — Go methods, Kotlin/C# extension functions — under both the
 * bare and the `Class.method` spelling the symbol index uses.
 */
function buildExtensionMethods(analyses: FileAnalysis[]): Set<string> {
  const out = new Set<string>();
  for (const a of analyses) {
    for (const fn of a.functions) if (fn.params.some((p) => p.isReceiver)) out.add(`${a.filePath}\0${fn.name}`);
    for (const cls of a.classes) {
      for (const m of cls.methods) {
        if (!m.params.some((p) => p.isReceiver)) continue;
        // The symbol index keys a method by both spellings (see buildSymbolIndex).
        out.add(`${a.filePath}\0${cls.name}.${m.name}`);
        out.add(`${a.filePath}\0${m.name}`);
      }
    }
  }
  return out;
}

/** Upper bound on files kept per class name in `classFiles`. */
const CLASS_FILES_CAP = 32;

/** A supertype's own name as written (`Base<T>`, `pkg.Base`, `App\Base`, `Base(metaclass=M)` → `Base`). */
function writtenTypeLeaf(t: string): string {
  return t.replace(/[<[(].*$/s, "").trim().split(/\.|::|\\/).pop() ?? "";
}

/** Every class name → the files declaring it, capped at `CLASS_FILES_CAP`. */
function buildClassFiles(analyses: FileAnalysis[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const a of analyses) {
    for (const cls of a.classes) {
      let list = out.get(cls.name);
      if (!list) out.set(cls.name, (list = []));
      if (list.length < CLASS_FILES_CAP && !list.includes(a.filePath)) list.push(a.filePath);
    }
  }
  return out;
}

/** `file\0className` → the class declaration, for direct member lookups. */
function buildClassAt(analyses: FileAnalysis[]): Map<string, ClassInfo> {
  const twinned = analyses.filter((a) => twinClassNames(a.classes));
  const at = twinned.length > 0 ? new TwinKeyedMap<ClassInfo>() : new Map<string, ClassInfo>();
  for (const a of analyses) {
    for (const cls of a.classes) at.set(memberKey(a.filePath, cls.name), cls);
  }
  if (at instanceof TwinKeyedMap) {
    for (const a of twinned) for (const cls of a.classes) if (twinClassNames(a.classes)!.has(cls.name)) at.twin.set(memberKey(a.filePath, classKey(cls)), cls);
  }
  return at;
}

/** Whether the enclosing callable has a parameter or a typed local of that name, hiding an import. */
function shadowedLocally(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, name: string): boolean {
  const fn = findEnclosingCallable(ctx, analysis, sourceSymbol);
  return !!fn && (fn.params.some((p) => p.name === name) || !!fn.localTypes?.some((l) => l.name === name));
}

/** `shadowedLocally`, or a field of the caller's class (its own or an ancestor's) of that name: the head of a written package path is then a member, not a package. */
function shadowedByScope(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, name: string): boolean {
  if (shadowedLocally(ctx, analysis, sourceSymbol, name)) return true;
  const dot = sourceSymbol.indexOf(".");
  const cls = dot > 0 && !sourceSymbol.startsWith("route:") ? ctx.classAt.get(memberKey(analysis.filePath, sourceSymbol.slice(0, dot))) : undefined;
  return !!cls && (cls.properties.some((p) => p.name === name) || inheritedFieldType(ctx, cls, analysis.filePath, name) !== undefined);
}

/** Resolutions that guess by name alone: a name handed on (`passes`) never takes one. */
const GUESSING_STRATEGIES: ReadonlySet<SymbolLinkStrategy> = new Set(["unique-global", "unique-global-blind", "type-argument"]);

/**
 * The value-flow pass: the solver in value-flow.ts, fed the facts plugins state, with the linker's own name
 * resolution (no guessing), type lookup and import resolution behind it.
 */
function valueFlowLinks(links: readonly SymbolLink[], ctx: LinkContext): SymbolLink[] {
  if (!ctx.invokeSites) return [];
  const analysisAt = ctx.analysisAt;
  const NAME = /^[\w$]+$/;
  const classOfTypeUncached = (file: string, type: string): { file: string; name: string } | null => {
    const language = ctx.languageOf.get(file) as Language | undefined;
    // An elaborated type (`const struct club_ops *`) names its class once the keywords are off.
    const name = language ? receiverTypeName(type.replace(/\b(?:struct|union|enum|class|const|volatile)\s+/g, ""), language) : null;
    if (!name) return null;
    const project = ctx.projectOf.get(file) ?? "root";
    const located = locateClass(ctx, name, file, project);
    if (located && (ctx.classAt.get(memberKey(located, name))?.properties.length ?? 0) > 0) return { file: located, name };
    // A typedef of a struct (`typedef struct club_ops club_ops_t`) names the class it stands for.
    const whole = located ? name : dealias(ctx, name, file);
    const target = !located && whole !== name ? locateClass(ctx, whole, file, project) : null;
    if (target) return { file: target, name: whole };
    return located ? { file: located, name } : null;
  };
  // The overload each call means is picked later, on the finished links; the solver binds a call's arguments to the
  // formals of that overload only, so it reads copies on which the pick has been made.
  // Only the calls into a name the file declares more than once are copied and picked; the rest are read as they are.
  const overloadedTargets = new Set<string>();
  if (hasValueFlowFacts(ctx.analyses)) {
    for (const a of ctx.analyses) {
      const seen = new Set<string>();
      const note = (symbol: string): void => { if (seen.has(symbol)) overloadedTargets.add(`${a.filePath}\0${symbol}`); else seen.add(symbol); };
      for (const f of a.functions) note(f.name);
      for (const c of a.classes) for (const m of c.methods) note(`${c.name}.${m.name}`);
    }
  }
  let picked: readonly SymbolLink[] = links;
  if (overloadedTargets.size > 0) {
    const copies: SymbolLink[] = [];
    picked = links.map((l) => {
      if (!overloadedTargets.has(`${l.targetFile}\0${l.targetSymbol}`)) return l;
      const copy = { ...l };
      copies.push(copy);
      return copy;
    });
    for (const l of pickOverloads(copies, ctx.analyses, analysisAt, ctx)) markOverloadLink(l);
  }
  return solveValueFlow({
    analyses: ctx.analyses,
    links: picked,
    resolveSeed(file, symbol, name, line) {
      const analysis = analysisAt.get(file);
      if (!analysis) return null;
      // A held in-place function (`<toast.action@17>`) is the file's own function of that name.
      const own = analysis.functions.find((f) => f.name === name);
      if (own && name.startsWith("<")) return { file, symbol: own.name, line: own.line };
      // A function nested in the seeding one (`def make(): def _handler(): …; return _handler`) is that one, never a
      // namesake nested in another function of the file.
      const host = NAME.test(name) ? findEnclosingCallable(ctx, analysis, symbol) : null;
      if (host) {
        const nested = analysis.functions.filter((f) => f.name === name && f.line > host.line && f.endLine <= host.endLine);
        if (nested.length === 1) return { file, symbol: nested[0]!.name, line: nested[0]!.line };
      }
      const head = name.split(/[.:]/)[0]!;
      let call: CallInfo = { name, kind: "internal", target: null, line, passed: "argument" };
      const imported = NAME.test(head) ? analysis.imports.find((i) => !i.isType && !i.executes && (i.specifiers.includes(head) || ownValue(i.aliases, head) !== undefined)) : undefined;
      if (imported) call = { ...call, kind: "cross-file", target: imported.source };
      const link = resolvePassedName(file, symbol, call, analysis, ctx);
      return link ? { file: link.targetFile, symbol: link.targetSymbol, line: link.targetLine } : null;
    },
    classOfType(file, type) {
      // Asked for every cell and invoke a type holds: one answer per (file, type) a run.
      const memo = (ctx.memos.classOfType ??= new Map());
      const key = `${file}\0${type}`;
      if (memo.has(key)) return memo.get(key)!;
      const found = classOfTypeUncached(file, type);
      memo.set(key, found);
      return found;
    },
    parentOf(file, name) {
      const parent = parentClassOf(ctx, name, file);
      return parent ? { file: parent.parentFile, name: parent.parentClass } : null;
    },
    classAt: (file, name) => ctx.classAt.get(memberKey(file, name)),
    importedBinding(file, name) {
      const analysis = analysisAt.get(file);
      // An include states no binding (`ImportInfo.includeStem`): `#include "club_ops.h"` never hides a struct `club_ops` the header declares.
      const imp = analysis?.imports.find((i) => !i.isType && !i.executes && (ownValue(i.aliases, name) !== undefined || i.specifiers.includes(name)));
      if (!analysis || !imp) return null;
      const files = importFiles(ctx, imp, file);
      if (files.length !== 1) return null;
      return { file: files[0]!, name: ownValue(imp.aliases, name) ?? name, namespace: imp.isNamespace === true };
    },
    sharedModuleFiles(file) {
      const language = ctx.languageOf.get(file);
      if (!language || !pluginFor(language as Language)?.directoryNamesShared) return [];
      const slash = file.lastIndexOf("/");
      const self = analysisAt.get(file);
      return packageFilesOf(ctx, slash < 0 ? "" : file.slice(0, slash), file).filter((f) => sameDirectoryPackage(self, analysisAt.get(f)));
    },
    ...callableQuestions(ctx),
    isTest: (file) => testFileAt(ctx, file),
  });
}

/** Both host questions behind a conditional `invoke`, for the invoke-site pass. */
function callableQuestions(ctx: LinkContext): CallableQuestions {
  // The names a class declares a callable member under, once per run: only a call of one is asked about.
  if (!ctx.callableFieldNames) {
    ctx.callableFieldNames = new Set();
    for (const a of ctx.analyses) for (const c of a.classes) for (const p of c.properties ?? []) if (p.callable) ctx.callableFieldNames.add(p.name);
  }
  return { isFunctionType: functionTypeQuestion(ctx), isCallableMember: callableMemberQuestion(ctx), callableFieldNames: ctx.callableFieldNames };
}

/**
 * The host question behind `fieldInvokes`: a call through a field another file's class may declare callable is answered
 * from the receiver as the linker types it (`receiverDeclaredType`; `this` is the class the scope is
 * written in) and the class `locateClass` finds from the caller's file — own import and sub-project first — then its
 * bases by the linker's own `parentClassOf`, three hops: a `PropertyInfo.callable` member of that class. A method
 * of the name, a data field, and a namesake class of another sub-project never answer yes.
 */
function callableMemberQuestion(ctx: LinkContext): CallableMemberQuestion {
  // Per link run, not per closure: the invoke sites and the solver each build a question and ask the same ones.
  const members = ctx.memos.callableMembers;
  return (q) => {
    const key = `${q.file}\0${q.symbol}\0${q.receiver}\0${q.member}`;
    const known = members.get(key);
    if (known !== undefined) return known;
    const answer = callableMember(ctx, q);
    members.set(key, answer);
    return answer;
  };
}

function callableMember(ctx: LinkContext, q: Parameters<CallableMemberQuestion>[0]): boolean {
  const analysis = ctx.analysisAt.get(q.file);
  if (!analysis) return false;
  const dot = q.symbol.indexOf(".");
  const written = q.receiver === "this"
    ? dot > 0 ? q.symbol.slice(0, dot) : findEnclosingCallable(ctx, analysis, q.symbol)?.enclosingClass
    : /^\w+$/.test(q.receiver) ? receiverDeclaredType(ctx, analysis, q.symbol, q.receiver) : null;
  const name = written ? receiverTypeName(written, analysis.language) : null;
  let file = name ? locateClass(ctx, name, q.file, ctx.projectOf.get(q.file) ?? "root") : null;
  let cls = name;
  for (let hops = 0; file && cls && hops <= 3; hops++) {
    if (ctx.classAt.get(memberKey(file, cls))?.properties.some((p) => p.name === q.member && p.callable)) return true;
    const parent = parentClassOf(ctx, cls, file);
    file = parent?.parentFile ?? null;
    cls = parent?.parentClass ?? null;
  }
  return false;
}

/**
 * The one question for a type name a plugin cannot judge in its file (`invoke.ifFnType`: a Dart `typedef` or a Swift
 * `typealias` of a function type another file declares): is it a function type there? The name means what the
 * nearest scope that declares it says, never a pool across files or sub-projects — the file's own declarations, then
 * the files it imports (through barrels) and, where imports name directory packages, the packages it imports, then its own sub-project (a module whose files see each other), then the
 * sub-projects it imports as packages, then those its build declares it references. A scope declaring the name as an alias only is a function type; as a class
 * only, a class; both, or neither anywhere, no answer is claimed (never a function type).
 */
function functionTypeQuestion(ctx: LinkContext): FunctionTypeQuestion {
  return (file, type) => {
    const answers = (ctx.fnTypeAnswers ??= new Map());
    const key = `${file}\0${type}`;
    const known = answers.get(key);
    if (known !== undefined) return known;
    const answer = judgeFunctionType(ctx, file, type);
    answers.set(key, answer);
    return answer;
  };
}

/** The function-type declarations of a name: per language, but one pool where a header declares for the files including it (a `.h` read as C++ beside the `.c`). */
function fnTypeKey(language: string | undefined, name: string): string {
  return declaredInHeaders(language) ? `\0${name}` : `${language}\0${name}`;
}

function judgeFunctionType(ctx: LinkContext, file: string, type: string): boolean {
  // `Callback<T>?` and a prefixed `k.Callback` name the declaration `Callback`.
  const name = type.trim().replace(/\?$/, "").replace(/<[\s\S]*$/, "").split(".").pop()!;
  if (!/^[\w$]+$/.test(name)) return false;
  const language = ctx.languageOf.get(file);
  if (!language) return false;
  const platform = manifestFor(language as Language)?.platformFunctionTypes;
  if (platform?.names.includes(name)) {
    const own = ctx.analysisAt.get(file);
    return own ? judgePlatformFunctionType(ctx, own, name, platform, !type.includes(".")) : false;
  }
  if (!ctx.fnTypeDecls) {
    // Only names some file declares as a function-type alias matter: a class is indexed by such a name, never every class.
    const decls = (ctx.fnTypeDecls = new Map());
    for (const a of ctx.analyses) {
      for (const n of a.functionTypeAliases ?? []) {
        const key = fnTypeKey(a.language, n);
        let decl = decls.get(key);
        if (!decl) decls.set(key, (decl = { aliases: [], classes: [] }));
        decl.aliases.push(a.filePath);
      }
    }
    if (decls.size > 0) for (const a of ctx.analyses) for (const c of a.classes) decls.get(fnTypeKey(a.language, c.name))?.classes.push(a.filePath);
  }
  const decl = ctx.fnTypeDecls.get(fnTypeKey(language, name));
  if (!decl || decl.aliases.length === 0) return false;
  const analysis = ctx.analysisAt.get(file);
  if (!analysis) return false;
  const decide = (inScope: (f: string) => boolean): boolean | undefined => {
    const alias = decl.aliases.some(inScope);
    const cls = decl.classes.some(inScope);
    return alias || cls ? alias && !cls : undefined;
  };
  // Where includes share scope, a typedef is seen through the whole include closure — and nowhere else: a namesake in a
  // header the file never reaches is no answer, whatever sub-project it sits in.
  if (declaredInHeaders(language)) {
    const seen = includeClosure(ctx, file);
    return decide((f) => f === file) ?? decide((f) => seen.has(f)) ?? false;
  }
  const imported = importedFilesOf(analysis, ctx);
  const project = ctx.projectOf.get(file);
  const importedProjects = importedProjectsOf(analysis, ctx);
  // The sub-projects its build declares (a .NET `ProjectReference`): their types are in scope with no import line.
  const references = project === undefined ? undefined : ctx.declaredReferences.get(project);
  // Where imports name packages that are directories (a Swift module, a SwiftPM target), the packages it imports; its own package is the sub-project's business. A namespace spanning projects (C#) is no such scope.
  const manifest = manifestFor(language as Language);
  const seenByPackage = manifest?.importsNamePackages && manifest.directoryScope ? packageScopeOf(analysis, ctx) : undefined;
  return decide((f) => f === file)
    ?? decide((f) => imported.has(f))
    ?? (seenByPackage === undefined ? undefined : decide((f) => seenByPackage.has(f) && ctx.analysisAt.get(f)?.packageName !== analysis.packageName))
    ?? (project === undefined ? undefined : decide((f) => ctx.projectOf.get(f) === project))
    ?? decide((f) => importedProjects.has(ctx.projectOf.get(f) ?? ""))
    ?? (references === undefined ? undefined : decide((f) => references.has(ctx.projectOf.get(f) ?? "")))
    ?? false;
}

/**
 * A bare platform function-type name (`Consumer`, `Supplier`; the manifest's `platformFunctionTypes`) written in a file:
 * the platform's unless the project's own class of that name is the nearer reading. Judged as the language's scoping
 * does: a name the platform brings in unasked (`implicit`) is the platform's; a class the file declares is the
 * project's; a single-type import names the platform's unless the project declares that class in the package it
 * names; with no such import, the on-demand imports of a package the project does not declare bring the platform's in
 * — unless a class of the file's own package has that name, which an on-demand import never shadows.
 */
function judgePlatformFunctionType(ctx: LinkContext, file: FileAnalysis, name: string, platform: { implicit: readonly string[] }, bare: boolean): boolean {
  if (!bare || platform.implicit.includes(name)) return true;
  if (file.classes.some((c) => c.name === name)) return false;
  // One index per language family: Java and Kotlin files share packages and see each other's classes.
  const family = manifestFor(file.language as Language)?.family ?? file.language;
  const packages = ((ctx.fnTypePackages ??= new Map()).get(family) ?? (() => {
    const held = new Map<string, Set<string>>();
    for (const a of ctx.analyses) {
      if (!a.packageName || (manifestFor(a.language as Language)?.family ?? a.language) !== family) continue;
      let classes = held.get(a.packageName);
      if (!classes) held.set(a.packageName, (classes = new Set()));
      for (const c of a.classes) classes.add(c.name);
    }
    ctx.fnTypePackages!.set(family, held);
    return held;
  })());
  const explicit = file.imports.find((i) => !i.isNamespace && !i.executes && i.specifiers.includes(name) && !ownValue(i.aliases, name) && i.source.endsWith(`.${name}`));
  if (explicit) return !packages.get(explicit.source.slice(0, -name.length - 1))?.has(name);
  if (file.packageName && packages.get(file.packageName)?.has(name)) return false;
  return file.imports.some((i) => i.isNamespace && !i.inScope && !packages.has(i.source));
}

/**
 * A local of the file initialised by an imported factory's call (`const warmup = makeWarmup({ async run() {…} })`) whose
 * literal holds methods — the file's functions `warmup.run` — and which has no function of its own: the factory it was
 * made by and the module that factory is imported from. Null for any other name.
 */
function localFactoryBinding(analysis: FileAnalysis, sourceSymbol: string, name: string): { factory: string; source: string } | null {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const names = functionNameIndex(analysis);
  if (!names.prefixes.has(name) || names.names.has(name)) return null;
  const scopes = [analysis.functions.find((f) => f.name === sourceSymbol), analysis.functions.find((f) => f.name === "<setup>")];
  const held = scopes.flatMap((f) => f?.localTypes ?? []).filter((l) => l.name === name && !l.type && l.from);
  const factory = held.length === 1 ? /^([A-Za-z_$][\w$]*)\(/.exec(held[0]!.from!)?.[1] : undefined;
  const source = factory ? importOfFactory(analysis, factory) : undefined;
  return factory && source ? { factory, source } : null;
}

/** The module a factory function is imported from (a value import, not a type or a bare side-effect one), or undefined. */
function importOfFactory(analysis: FileAnalysis, factory: string): string | undefined {
  return analysis.imports.find((i) => !i.isType && !i.executes && i.specifiers.includes(factory))?.source;
}

const functionNameIndexes = new WeakMap<FileAnalysis, { count: number; names: Set<string>; prefixes: Set<string> }>();

/** A file's function names, and the `<name>` of every dotted one (`warmup.run` → `warmup`), built once per analysis. */
function functionNameIndex(analysis: FileAnalysis): { count: number; names: Set<string>; prefixes: Set<string> } {
  let index = functionNameIndexes.get(analysis);
  if (!index || index.count !== analysis.functions.length) {
    index = { count: analysis.functions.length, names: new Set(), prefixes: new Set() };
    for (const f of analysis.functions) {
      index.names.add(f.name);
      for (let dot = f.name.indexOf("."); dot >= 0; dot = f.name.indexOf(".", dot + 1)) index.prefixes.add(f.name.slice(0, dot));
    }
    functionNameIndexes.set(analysis, index);
  }
  return index;
}

/**
 * The link of a call made as the factory's (`via`) rather than as written: a binding of an imported factory's result whose
 * literal holds methods is the factory's result, not a function of its own. Null unless it resolves as `factory-via`.
 */
function viaFactoryLink(resolve: (call: CallInfo) => SymbolLink | null, call: CallInfo, factory: string, source: string): SymbolLink | null {
  const link = resolve({ ...call, kind: "cross-file", target: source, via: factory });
  return link?.strategy === "factory-via" ? link : null;
}

/**
 * A name handed on (`register(onSave)`, `onClick={saveClub}`) links as `passes`, and only
 * when it resolved without guessing to something that can run: a function, a method or a
 * class (a component). A value — an imported constant array, a module object — is no edge.
 */
function resolvePassedName(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
  depth = 0,
): SymbolLink | null {
  const { passed: _passed, returnedAs: _returnedAs, ...asCall } = call;
  let link = resolveCallToDefinition(sourceFile, sourceSymbol, asCall, analysis, ctx);
  // A binding of an imported factory's result whose literal holds methods (`const warmup = makeWarmup({ async run() {…} })`,
  // functions `warmup.run`): the name handed on is still the factory's result, as it is when the literal holds none.
  const bound = !link && call.kind === "internal" && !call.member ? localFactoryBinding(analysis, sourceSymbol, call.name) : null;
  if (bound) {
    link = viaFactoryLink((c) => resolveCallToDefinition(sourceFile, sourceSymbol, c, analysis, ctx), asCall, bound.factory, bound.source) ?? link;
  }
  if (!link || (link.strategy && GUESSING_STRATEGIES.has(link.strategy))) return null;
  const analysisAt = ctx.analysisAt;
  if (link.strategy === "factory-via") {
    // `const m = useUpdateMutation(); save(m)`: the factory's whole result handed on — what it built.
    if (call.member === undefined) return call.name.includes(".") ? null : { ...link, relation: "passes" };
    // `const { latest } = useClubActions(); onClick={latest}`: the factory's module declares no
    // `latest`, so the name stands for what the factory returns under that key
    // (`return { latest: loadLatest }`). A value it returns (`players`, `token`), or a member read
    // of one (`data.page`), is no function it hands back, and draws no edge.
    if (call.name.includes(".") || depth >= 3) return null;
    const factory = analysisAt.get(link.targetFile);
    const key = call.member;
    const returned = factory && findEnclosingCallable(ctx, factory, link.targetSymbol)?.calls.find((c) => c.passed === "return" && c.returnedAs === key);
    if (!factory) return null;
    if (!returned) {
      // Handed back through a sub-factory's result the factory spreads (`return { ...crud }`).
      const spread = spreadMember(ctx, factory, link.targetSymbol, key, depth + 1);
      return spread && { sourceFile, sourceSymbol, sourceLine: call.line, callName: call.name, targetFile: spread.file, targetSymbol: spread.symbol, targetLine: spread.line, confidence: "INFERRED", strategy: "factory-via", relation: "passes" };
    }
    const inner = resolvePassedName(link.targetFile, link.targetSymbol, returned, factory, ctx, depth + 1);
    return inner && { ...inner, sourceFile, sourceSymbol, sourceLine: call.line, callName: call.name, confidence: "INFERRED", strategy: "factory-via" };
  }
  if (link.relation !== "calls" && link.relation !== "instantiates" && link.relation !== "dispatch") return null;
  const target = analysisAt.get(link.targetFile);
  if (!target || !isCallableSymbol(target, link.targetSymbol)) return null;
  return { ...link, relation: "passes" };
}

/** Whether a file is a test file or a test double's (`isTestSupport`), by its language. */
function testFileAt(ctx: LinkContext, file: string): boolean {
  return isTestSupport(file, (ctx.languageOf.get(file) ?? "") as Language);
}

/** A factory the project declares whose returned object literal the source states (`FunctionInfo.returnedMembers`). */
interface StatedFactory {
  file: string;
  def: SymbolDef;
  analysis: FileAnalysis;
  members: NonNullable<FunctionInfo["returnedMembers"]>;
}

function statedFactoryOf(ctx: LinkContext, symbolIndex: Map<string, Map<string, SymbolDef>>, targetFile: string, via: string): StatedFactory | null {
  let file = targetFile;
  let def = symbolIndex.get(file)?.get(via);
  // A barrel forwarding the factory: the factory is where the re-export leads.
  if (!def || def.reexport) {
    const fwd = forwardedDefinition(ctx, file, via, 0, new Set());
    if (!fwd) return null;
    file = fwd.file;
    def = fwd.def;
  }
  const analysis = ctx.analysisAt.get(file);
  const fn = analysis?.functions.find((f) => f.name === def!.name && f.line === def!.line);
  if (!analysis || !fn?.returnedMembers || fn.returnedSpreads?.length) return null;
  return { file, def, analysis, members: fn.returnedMembers };
}

/**
 * The factory whose result a module exports under the name a call's head is bound to (`ExportInfo.factoryOf`): the
 * default export when the head is a default import (or the barrel's definition was the module's default), else the
 * named export of the head's own name. Undefined when the head is no binding of that module or the export is no
 * factory result.
 */
function exportedFactoryOf(ctx: LinkContext, targetFile: string, head: string, boundName: string | undefined, asDefault: boolean): string | undefined {
  const target = ctx.analysisAt.get(targetFile);
  if (!target?.exports.some((e) => e.factoryOf)) return undefined;
  const matches = target.exports.filter((e) => (asDefault ? e.kind === "default" : e.name === (boundName ?? head)) && e.factoryOf);
  return matches.length === 1 ? matches[0]!.factoryOf : undefined;
}

/**
 * The nested function a call on a stated factory's result names: the member's local function (`refresh`),
 * a method of the object literal it is (`actions.refresh`), or `"factory"` for a member written in place
 * (its calls are the factory's own). Undefined where the factory returns no such function — a plain value
 * (`items.toReversed()`), an unknown key. `"open"` where the member is one the literal cannot describe, which
 * leaves the call to the unstated-factory reading.
 */
function statedFactoryMember(factory: StatedFactory, parts: readonly string[], headMember: string | undefined, bare: string | undefined): string | "factory" | "open" | undefined {
  const find = (key: string) => factory.members.find((m) => m.key === key);
  const named = (m: StatedFactory["members"][number], method: string | undefined): string | "factory" | "open" | undefined => {
    // Another object's member handed on, or an object that spreads one: the literal does not say what it holds.
    if (m.kind === "open") return "open";
    if (method === undefined) return m.kind === "function" ? m.local ?? m.key : m.kind === "inline" || m.kind === "outer" ? "factory" : undefined;
    return m.kind === "object" ? `${m.local ?? m.key}.${method}` : undefined;
  };
  if (bare !== undefined) {
    const m = find(bare);
    return m ? named(m, undefined) : undefined;
  }
  // `actions.refresh()` on `const { actions } = useClubs()` (or renamed: `headMember`), the receiver being that member.
  const own = find(headMember ?? parts[0]!);
  if (own) return parts.length === 2 ? named(own, parts[1]) : undefined;
  // `club.actions.refresh()` / `club.load()` on the whole result.
  const m = find(parts[1] ?? "");
  if (!m) return undefined;
  if (parts.length === 2) return named(m, undefined);
  return parts.length === 3 ? named(m, parts[2]) : undefined;
}

/**
 * The function a factory hands back under `member` through the result of a sub-factory it spreads
 * (`const crud = useSquadCrud(); return { ...crud }`): the sub-factory is what the spread local's
 * initializer calls (`localTypes[].from`), resolved like any call of the factory, and the member is
 * the function it returns under that key, or its own nested function of that name — followed through
 * the sub-factory's own spreads. Two spreads handing back the name decide nothing.
 */
function spreadMember(
  ctx: LinkContext,
  factory: FileAnalysis,
  factorySymbol: string,
  member: string,
  depth: number,
): { file: string; symbol: string; line: number } | null {
  const fn = findEnclosingCallable(ctx, factory, factorySymbol);
  if (!fn?.returnedSpreads?.length || depth > 3) return null;
  const analysisAt = ctx.analysisAt;
  const found = new Map<string, { file: string; symbol: string; line: number }>();
  for (const local of fn.returnedSpreads) {
    const inits = (fn.localTypes ?? []).filter((l) => l.name === local);
    const callee = inits.length === 1 && !inits[0]!.type ? /^([A-Za-z_$][\w$]*)\(\)$/.exec(inits[0]!.from ?? "")?.[1] : undefined;
    const call = callee ? fn.calls.find((c) => c.name === callee && !c.passed) : undefined;
    const sub = call ? resolveCallToDefinition(factory.filePath, factorySymbol, call, factory, ctx) : null;
    if (!sub || (sub.strategy && GUESSING_STRATEGIES.has(sub.strategy))) continue;
    const subAt = analysisAt.get(sub.targetFile);
    const subFn = subAt ? findEnclosingCallable(ctx, subAt, sub.targetSymbol) : null;
    if (!subAt || !subFn) continue;
    const returned = subFn.calls.find((c) => c.passed === "return" && c.returnedAs === member);
    const link = returned ? resolvePassedName(sub.targetFile, sub.targetSymbol, returned, subAt, ctx, depth + 1) : null;
    const nested = link ? null : subAt.functions.filter((f) => f.name === member && f.line > subFn.line && f.endLine <= subFn.endLine);
    const hit = link
      ? { file: link.targetFile, symbol: link.targetSymbol, line: link.targetLine }
      : nested?.length === 1 ? { file: sub.targetFile, symbol: nested[0]!.name, line: nested[0]!.line }
      : spreadMember(ctx, subAt, sub.targetSymbol, member, depth + 1);
    if (hit) found.set(`${hit.file}\0${hit.symbol}`, hit);
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/**
 * A call through a dispatch map: `ACTIONS.save` (one key), `ACTIONS[]` (a key known only at run time), or
 * `items[].run` (a member of whichever object of a declared array, `CallInfo.returnedAs` `items[].run`).
 */
const MAP_CALL = /^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*)|\[\](?:\.([A-Za-z_$][\w$]*))?)$/;
/**
 * A call through a member path of a holder (`header.column.toggleSorting`): joined only to an entry held under exactly
 * that path in the caller's own file (`returnedAs: "header.column.toggleSorting"`), never to an imported map.
 */
const DEEP_MEMBER_CALL = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)$/;
/** The holder a map entry's `returnedAs` names: `ACTIONS` of `ACTIONS.save`, `items` of `items[].run`. */
const holderOf = (returnedAs: string): string => /^[^.[]*/.exec(returnedAs)![0];

/** The names each file binds to dispatch maps, in any of its scopes (read once per file). */
const MAP_HOLDERS = new WeakMap<FileAnalysis, ReadonlySet<string>>();
function mapHoldersOf(analysis: FileAnalysis): ReadonlySet<string> {
  let holders = MAP_HOLDERS.get(analysis);
  if (holders) return holders;
  const found = new Set<string>();
  const scan = (calls: readonly CallInfo[]) => {
    for (const c of calls) {
      if (c.passed !== "property" || !c.returnedAs) continue;
      const holder = holderOf(c.returnedAs);
      // A field's value (`this.editClubDialog = …`) is the class's, read by its own pass.
      if (holder && holder !== "this" && holder.length < c.returnedAs.length) found.add(holder);
    }
  };
  for (const fn of analysis.functions) scan(fn.calls);
  for (const cls of analysis.classes) for (const m of cls.methods) scan(m.calls);
  MAP_HOLDERS.set(analysis, (holders = found));
  return holders;
}

/**
 * Whether some file of `fromFile`'s language family holds a dispatch map (`mapHoldersOf`), the families built once
 * per run. An import resolves within its importer's family, so a map another file holds is in one of these; a file
 * of no family (HTML) asks whether any file holds one.
 */
function familyHoldsMaps(ctx: LinkContext, fromFile: string): boolean {
  const families = (ctx.memos.mapFamilies ??= new Set(ctx.analyses.filter((a) => mapHoldersOf(a).size > 0).map((a) => extensionFamily(a.filePath) ?? "")));
  const family = extensionFamily(fromFile);
  return family === null ? families.size > 0 : families.has(family);
}

/**
 * A call through a dispatch map the caller's scope declares (`CallInfo.passed: "property"`):
 * `ACTIONS.save()` calls the function the map holds under `save`, as stated (EXTRACTED when that
 * value resolves so); `ACTIONS[kind]()` may call any of the map's functions, and `items[].run()`
 * the `run` of any object of a declared array, one INFERRED link each (all but the first through
 * `ctx.extraLinks`). The map is the caller's own, else its module's top level — unless the caller
 * binds the name itself —, else, for one key, the module object's member as the file's other
 * functions assign it at run time (`dialog.callback = deleteClubs`), INFERRED. Values that are no
 * function draw no edge. Undefined when the call is not one through a map.
 */
function dispatchMapCall(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null | undefined {
  const own = mapHoldersOf(analysis);
  const simple = MAP_CALL.exec(call.name);
  if (simple) {
    // Where no file of the caller's family holds a map, an imported one cannot exist either (its holder is the exporter's own).
    if (!own.has(simple[1]!) && !familyHoldsMaps(ctx, sourceFile)) return undefined;
  } else if (!DEEP_MEMBER_CALL.test(call.name) || !own.has(call.name.slice(0, call.name.indexOf(".")))) return undefined;
  // A map entry whose value leads back to the call being resolved names no function: it draws no edge.
  const inFlight = (ctx.mapCallsInFlight ??= new Set());
  const key = `${sourceFile}\0${sourceSymbol}\0${call.name}`;
  if (inFlight.has(key)) return null;
  inFlight.add(key);
  try {
    return dispatchMapCallOnce(sourceFile, sourceSymbol, call, analysis, ctx);
  } finally {
    inFlight.delete(key);
  }
}

function dispatchMapCallOnce(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null | undefined {
  const m = MAP_CALL.exec(call.name) ?? DEEP_MEMBER_CALL.exec(call.name)!;
  if (!mapHoldersOf(analysis).has(m[1]!)) return importedDispatchMapCall(sourceFile, sourceSymbol, call, m[1]!, m[2] ?? (m[3] !== undefined ? `[].${m[3]}` : undefined), analysis, ctx);
  const [, holder, key, element] = m;
  // `ACTIONS.save` names one key; `items[].run` the member of every object of the array; `ACTIONS[]` any key.
  const named = key !== undefined ? `${holder}.${key}` : element !== undefined ? `${holder}[].${element}` : undefined;
  // A member path (`header.column.toggleSorting`) names only what a library runs from a derived local.
  const deep = !MAP_CALL.test(call.name);
  const held = (calls: readonly CallInfo[] | undefined) =>
    (calls ?? []).filter((c) => c.passed === "property" && (!deep || c.libraryOption) && (named !== undefined ? c.returnedAs === named : c.returnedAs?.startsWith(`${holder}.`)));
  const caller = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const bindsHolder = sourceSymbol !== "<setup>" && (caller?.params.some((p) => p.name === holder || (/^[{[]/.test(p.name) && bindsName(p.name, holder!))) || caller?.localTypes?.some((l) => l.name === holder));
  let scoped: Array<{ scope: string; entry: CallInfo }> = held(caller?.calls).map((entry) => ({ scope: sourceSymbol, entry }));
  if (scoped.length === 0) {
    if (bindsHolder) return undefined;
    scoped = held(analysis.functions.find((f) => f.name === "<setup>")?.calls).map((entry) => ({ scope: "<setup>", entry }));
  }
  // A module object's member another function assigns at run time (`dialog.callback = deleteClubs` in
  // `openDialog`): whichever of the file's assignments ran last — each a candidate.
  let assigned = false;
  if (scoped.length === 0 && key !== undefined) {
    for (const fn of analysis.functions) if (fn.name !== "<setup>" && fn.name !== sourceSymbol) for (const entry of held(fn.calls)) scoped.push({ scope: fn.name, entry });
    for (const cls of analysis.classes) for (const fn of cls.methods) for (const entry of held(fn.calls)) scoped.push({ scope: `${cls.name}.${fn.name}`, entry });
    assigned = scoped.length > 0;
  }
  if (scoped.length === 0) return undefined;
  const out: SymbolLink[] = [];
  for (const { scope, entry } of scoped) {
    const link = resolvePassedName(sourceFile, scope, entry, analysis, ctx);
    if (!link || out.some((o) => o.targetFile === link.targetFile && o.targetSymbol === link.targetSymbol)) continue;
    out.push({
      ...link,
      sourceSymbol,
      sourceLine: call.line,
      callName: call.name,
      // A callback the library runs from the holder's method (`CallInfo.libraryOption`): the library's documented behaviour, never the source's.
      confidence: key !== undefined && !assigned && !entry.libraryOption ? link.confidence : "INFERRED",
      strategy: entry.libraryOption ? "dispatch:library-option" : "dispatch:object-map",
      relation: "dispatch",
    });
  }
  if (out.length === 0) return null;
  ctx.extraLinks.push(...out.slice(1));
  return out[0]!;
}

/** A call on a record of call results read at a key known only at run time: `stores[].actions.createOne`. */
const RECORD_CALL = /^([A-Za-z_$][\w$]*)\[\](?:\.(.+))?$/;
/** The calls `recordCall` makes up, one per entry: resolved as made through the entry's module, never as a record call again. */
const RECORD_ENTRY_CALLS = new WeakSet<CallInfo>();
/** The callee of a call chain as `localTypes[].from` spells one (`useClubStore()`, `league.useClubs(slug)`): its name. */
const FACTORY_CALL = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(/;

/**
 * A call on a record of call results the plugin states (`localTypes` `stores[]`, one entry per call:
 * `const stores = { [Kind.Club]: useClubStore(), [Kind.Player]: usePlayerStore() }`), at a key known only at
 * run time — `stores[props.kind].actions.createOne()` (named `stores[].actions.createOne`), or a call on a local
 * holding a member read off it (`const actions = stores[props.kind].actions`, `localTypes[].from`
 * `stores[].actions`). Whichever entry the key picks: the call is resolved once per entry as it would be on a
 * local initialized by that entry's call, one INFERRED link each (all but the first through `ctx.extraLinks`);
 * an entry resolved only by a guess draws nothing. The record is the caller's own,
 * else that of a function around it, else its module's top level — unless the caller binds the name itself.
 * Undefined when the call is not one on such a record.
 */
function recordCall(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null | undefined {
  if (RECORD_ENTRY_CALLS.has(call)) return undefined;
  const caller = findEnclosingCallable(ctx, analysis, sourceSymbol);
  // The scopes the caller sees, innermost first: its own, those of the functions around it, the module's.
  let scopesMemo: Array<NonNullable<typeof caller>> | undefined;
  const scopesOf = () => scopesMemo ??= [caller, ...analysis.functions.filter((f) => caller && f !== caller && f.name !== "<setup>" && f.line <= caller.line && f.endLine >= caller.endLine).sort((a, b) => b.line - a.line), analysis.functions.find((f) => f.name === "<setup>")]
    .filter((f, i, all): f is NonNullable<typeof f> => !!f && all.indexOf(f) === i);
  const localsNamed = (name: string) => {
    for (const s of scopesOf()) {
      const own = (s.localTypes ?? []).filter((l) => l.name === name);
      if (own.length > 0) return own;
      if (s !== caller && s.params.some((p) => p.name === name)) return [];
    }
    return [];
  };
  let name = call.name;
  let indexOrigin = call.indexOrigin;
  if (!RECORD_CALL.test(name)) {
    if (!name.includes(".")) return undefined;
    // `actions.createOne()` on `const actions = stores[props.kind].actions`.
    const head = name.slice(0, name.indexOf("."));
    if (caller?.params.some((p) => p.name === head)) return undefined;
    const held = localsNamed(head);
    if (held.length !== 1 || held[0]!.type || !held[0]!.from || !RECORD_CALL.test(held[0]!.from)) return undefined;
    name = `${held[0]!.from}${name.slice(head.length)}`;
    indexOrigin ??= held[0]!.indexOrigin;
  }
  const [, holder, rest] = RECORD_CALL.exec(name)!;
  if (!rest || caller?.params.some((p) => p.name === holder)) return undefined;
  const entries = localsNamed(`${holder}[]`).filter((l) => !l.type && l.from);
  if (entries.length === 0) return undefined;
  // The key is a value the component's users bind (a prop): the entries they pick, each kept to its binding sites.
  let chosen: Map<string, Array<{ file: string; line: number }>> | null = null;
  if (indexOrigin && entries.every((e) => e.key)) {
    const recordChoices = (ctx.recordChoices ??= new Map());
    if (!recordChoices.has(analysis.language)) recordChoices.set(analysis.language, pluginFor(analysis.language)?.recordChoice?.(ctx.analyses) ?? null);
    chosen = recordChoices.get(analysis.language)?.(sourceFile, indexOrigin, entries.map((e) => e.key!)) ?? null;
  }
  const out: SymbolLink[] = [];
  for (const entry of entries) {
    if (chosen && !chosen.has(entry.key!)) continue;
    // As a call on a local the entry's call initialized: `stores[].actions.createOne` made through `useClubStore`'s module.
    const factory = FACTORY_CALL.exec(entry.from!)?.[1];
    const head = factory?.split(".")[0];
    const imported = head ? analysis.imports.find((i) => !i.isType && !i.executes && (i.specifiers.includes(head) || ownValue(i.aliases, head) !== undefined)) : undefined;
    if (!factory || !imported) continue;
    const synth: CallInfo = { name: `${holder}[].${rest}`, kind: "cross-file", target: imported.source, line: call.line, confidence: "INFERRED", ...(factory === head ? { via: factory } : {}) };
    RECORD_ENTRY_CALLS.add(synth);
    const link = resolveCallToDefinition(sourceFile, sourceSymbol, synth, analysis, ctx);
    if (!link || (link.strategy && GUESSING_STRATEGIES.has(link.strategy))) continue;
    const same = out.find((o) => o.targetFile === link.targetFile && o.targetSymbol === link.targetSymbol);
    if (same) {
      // Two keys held the same store: the sites that bound either are its usages.
      const more = chosen?.get(entry.key!)?.filter((u) => !same.viaUsage?.some((v) => v.file === u.file && v.line === u.line));
      if (same.viaUsage && more?.length) same.viaUsage = [...same.viaUsage, ...more];
      continue;
    }
    // The factory standing in for a member it could not name stays one, as on a local: `handedClientLinks`
    // replaces it with the member of the client the factory hands its helper (`useStore("club", api.clubs)`).
    const viaFactory = link.strategy === "factory-via";
    const usage = chosen?.get(entry.key!);
    out.push({ ...link, sourceSymbol, sourceLine: call.line, callName: call.name, confidence: "INFERRED", ...(usage?.length ? { viaUsage: usage } : {}), ...(viaFactory ? {} : { strategy: "dispatch:object-map" as const, relation: "dispatch" as const }) });
  }
  if (out.length === 0) return null;
  ctx.extraLinks.push(...out.slice(1));
  return out[0]!;
}

/**
 * A call through a dispatch map another file declares (`import { ACTIONS } from "./actions"`;
 * `ACTIONS.save(club)`, `ACTIONS[kind](club)`): the import names the exporting file (followed through
 * re-exports and renames), whose top level holds the map — read as `dispatchMapCall` reads a local one.
 * Undefined unless the name is imported by the caller's file, is not shadowed by a parameter or local
 * of the caller, and the exporting file holds a map under it.
 */
function importedDispatchMapCall(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  local: string,
  key: string | undefined,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null | undefined {
  const caller = findEnclosingCallable(ctx, analysis, sourceSymbol);
  if (caller?.params.some((p) => p.name === local || (/^[{[]/.test(p.name) && bindsName(p.name, local))) || caller?.localTypes?.some((l) => l.name === local)) return undefined;
  const found = importedDefinition(ctx, sourceFile, local, 0, new Set());
  if (!found || found.namespace) return undefined;
  const holder = found.def.name;
  const owner = ctx.analysisAt.get(found.file) ?? ctx.analyses.find((a) => a.filePath === found.file);
  if (!owner || !mapHoldersOf(owner).has(holder)) return undefined;
  let entries = (owner.functions.find((f) => f.name === "<setup>")?.calls ?? []).filter((c) => c.passed === "property" && (c.returnedAs?.startsWith(`${holder}.`) || c.returnedAs?.startsWith(`${holder}[].`)));
  // `ACTIONS.save` (key `save`) or `items[].run` (key `[].run`); with no key, any of the map's own keys.
  if (key !== undefined) entries = entries.filter((e) => e.returnedAs === (key.startsWith("[]") ? `${holder}${key}` : `${holder}.${key}`));
  else entries = entries.filter((e) => e.returnedAs?.startsWith(`${holder}.`));
  const out: SymbolLink[] = [];
  for (const entry of entries) {
    const link = resolvePassedName(owner.filePath, "<setup>", entry, owner, ctx);
    if (!link || out.some((o) => o.targetFile === link.targetFile && o.targetSymbol === link.targetSymbol)) continue;
    out.push({
      ...link,
      sourceFile,
      sourceSymbol,
      sourceLine: call.line,
      callName: call.name,
      confidence: key !== undefined && !key.startsWith("[]") && !entry.libraryOption ? link.confidence : "INFERRED",
      strategy: entry.libraryOption ? "dispatch:library-option" : "dispatch:object-map",
      relation: "dispatch",
    });
  }
  // No named function under that key: the member may be one the object literal defines inline
  // (`export const Helper = { isOpen: () => … }`), which the ordinary member lookup resolves.
  if (out.length === 0) return undefined;
  ctx.extraLinks.push(...out.slice(1));
  return out[0]!;
}

/**
 * A name read without parentheses (`CallInfo.read`: Pascal `N := ACar.Shine`, `N + Points`) runs what it
 * names only when that is a routine: linked when it resolves without guessing to a function or method — or a
 * property's read accessor, which the symbol index answers for the property — as `calls` when it returns a
 * value and needs no argument, as `passes` otherwise (a method pointer: `OnClick := btnSaveClick`,
 * `List.Sort(CompareClubs)`), and to a construction (`TCar.Create`). A field, a variable or a class read
 * draws no edge.
 */
function resolveReadName(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null {
  const getter = call.read === "getter";
  if (getter) {
    if (!ctx.getterNames) {
      ctx.getterNames = new Set();
      for (const a of ctx.analyses) {
        for (const f of a.functions) if (f.getter) ctx.getterNames.add(f.name.slice(f.name.lastIndexOf(".") + 1));
        for (const c of a.classes) for (const m of c.methods) if (m.getter) ctx.getterNames.add(m.name);
      }
    }
    if (!ctx.getterNames.has(call.name.slice(call.name.lastIndexOf(".") + 1))) return null;
  }
  const { read: _read, ...asCall } = call;
  const link = resolveCallToDefinition(sourceFile, sourceSymbol, asCall, analysis, ctx);
  if (!link || (link.strategy && GUESSING_STRATEGIES.has(link.strategy))) return null;
  if (link.relation === "instantiates" && !getter) return link;
  if (link.relation !== "calls") return null;
  const target = ctx.analysisAt.get(link.targetFile);
  const routine = target && routineAt(target, link.targetSymbol);
  // A declared getter runs on the read; a method, a field or a class of that name is a value.
  if (getter) return routine?.getter ? link : null;
  if (!routine) return null;
  // A property's accessor runs on the read, an indexed one (`property FrontRow index 1 read GetRow`) with its index.
  const leaf = (s: string) => s.slice(s.lastIndexOf(".") + 1).toLowerCase();
  if (leaf(call.name) !== leaf(link.targetSymbol)) return link;
  // Read without its arguments a routine cannot run: one that needs some is handed on (`List.Sort(CompareClubs)`).
  const needsArguments = routine.params.some((p) => p.defaultValue === null && !p.optional && !p.variadic && !p.isReceiver);
  return routine.returnType && !needsArguments ? link : { ...link, relation: "passes" };
}

/**
 * A bare name called inside `with Club do Save;` (`CallInfo.withSubjects`): the language looks the name up in the
 * subject first, so when a subject's DECLARED type has the member, that member is what runs. A subject whose type is
 * unknown, or has no such member, decides nothing: the name goes on as a bare call (a routine of the unit, a method
 * of the enclosing class). Only a link the receiver's type states counts — never a guess by the member's name.
 */
function resolveWithSubjectMember(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null {
  const { withSubjects, ...bare } = call;
  for (const subject of withSubjects ?? []) {
    const link = resolveCallToDefinition(sourceFile, sourceSymbol, { ...bare, name: `${subject}.${call.name}`, receiverType: undefined }, analysis, ctx);
    if (!link || !link.targetSymbol.includes(".") || (link.strategy && GUESSING_STRATEGIES.has(link.strategy))) continue;
    return { ...link, callName: call.name };
  }
  return null;
}

/** The function or method (`Class.method`) `symbol` names in the file; null for a class or anything else. */
function routineAt(analysis: FileAnalysis, symbol: string): FunctionInfo | null {
  const fn = analysis.functions.find((f) => f.name === symbol);
  if (fn) return fn;
  const dot = symbol.indexOf(".");
  if (dot <= 0) return null;
  const cls = analysis.classes.find((c) => c.name === symbol.slice(0, dot));
  return cls?.methods.find((m) => m.name === symbol.slice(dot + 1)) ?? null;
}

/**
 * Whether `symbol` names a function, a method (`Class.method`) or a class the file declares — or the
 * module's own default export, which is what a component file is (`mount(ClubCard)` on `ClubCard.vue`).
 */
function isCallableSymbol(analysis: FileAnalysis, symbol: string): boolean {
  if (symbol === "default") return analysis.exports.some((e) => e.name === "default");
  if (analysis.functions.some((f) => f.name === symbol)) return true;
  for (const cls of analysis.classes) {
    if (cls.name === symbol) return true;
    if (symbol.startsWith(`${cls.name}.`) && cls.methods.some((m) => `${cls.name}.${m.name}` === symbol)) return true;
  }
  return false;
}

/**
 * Try to resolve a single call to its definition site.
 * Returns a SymbolLink if resolution succeeds, null otherwise.
 */
/**
 * `resolveCallUnscoped`, with a link into a same-named class of the caller's own file settled by scope (where names
 * are lexical): a function may declare `class Club` beside the file's top-level `Club`, and a member looked up by
 * the class NAME finds the later one. The call site's own scope decides — the class its function declares, else the
 * top-level one — and a member the chosen class lacks is no link (it was the namesake's).
 */
const PLAIN_LEAF = /^[A-Za-z_$][\w$]*$/;

/** The plain identifier after the last dot written outside brackets (`b.HasOne("X").ToTable` → `ToTable`); null when none or when it is no plain name. */
function dottedLeaf(name: string): string | null {
  let depth = 0;
  for (let i = name.length - 1; i > 0; i--) {
    const ch = name[i]!;
    if (ch === ")" || ch === "]" || ch === "}") depth++;
    else if (ch === "(" || ch === "[" || ch === "{") { if (--depth < 0) return null; }
    else if (ch === "." && depth === 0) {
      const leaf = name.slice(i + 1);
      return PLAIN_LEAF.test(leaf) ? leaf : null;
    }
  }
  return null;
}

/**
 * Every name a file of the run declares or binds, folded to lower case: the names of functions, methods, classes,
 * properties, events, aliases, exports, imports and bindings, the segments of every symbol, the mixin renames, the
 * constructor names. A call whose last name is none of them reaches no project definition by that name.
 */
function declaredLeafNames(ctx: LinkContext): Set<string> {
  let names = ctx.memos.declaredLeaves;
  if (names) return names;
  names = new Set(["new", ...CTOR_NAMES].map((n) => n.toLowerCase()));
  // The same written name comes back for every class that declares it: fold and split it once.
  const written = new Set<string>();
  const add = (name: string | undefined): void => {
    if (!name || written.has(name)) return;
    written.add(name);
    const lower = name.toLowerCase();
    names!.add(lower);
    if (/[.:\\/#]/.test(lower)) for (const part of lower.split(/[.:\\/#]+/)) if (part) names!.add(part);
  };
  for (const syms of ctx.symbolIndex.values()) for (const [name, def] of syms) { add(name); add(def.name); }
  for (const a of ctx.analyses) {
    const plugin = pluginFor(a.language as Language);
    for (const n of plugin?.constructorNames ?? []) add(n);
    for (const n of plugin?.constructorCalls ?? []) add(n);
    for (const f of a.functions) { add(f.name); for (const m of f.returnedMembers ?? []) add(m.key); }
    for (const alias of a.nameAliases ?? []) { add(alias.name); add(alias.target); }
    for (const e of a.exports) add(e.name);
    for (const i of a.imports) {
      for (const spec of i.specifiers) add(spec);
      for (const [local, exported] of Object.entries(i.aliases ?? {})) { add(local); add(exported); }
    }
    for (const b of a.moduleBindings ?? []) add(b.name);
    for (const c of a.classes) {
      add(c.name);
      for (const m of c.methods) { add(m.name); for (const r of m.returnedMembers ?? []) add(r.key); }
      for (const p of c.properties) add(p.name);
      for (const e of c.events ?? []) add(e);
      for (const mixin of c.mixins ?? []) for (const [called, own] of Object.entries(mixin.aliases ?? {})) { add(called); add(own); }
    }
  }
  ctx.memos.declaredLeaves = names;
  return names;
}

/**
 * A dotted call of an internal name (`b.ToTable(…)`, a chain `b.HasOne(…).ToTable(…)`) whose last name no file of the run declares: no strategy has a
 * definition to land on, so resolving it only walks its receiver. A call that is read, passed, a construction, a
 * syntax form, a literal's value or carries an alternative or fallback name is resolved by the rules that read those,
 * and a dispatch-map key or a record entry (asked before this) is no declared name.
 */
function namesNothingDeclared(ctx: LinkContext, call: CallInfo): boolean {
  if (call.kind !== "internal" || call.passed || call.read || call.withSubjects || call.mapMember || call.syntax || call.fallbackName || call.fallbackTrait
    || call.alternative || call.via || call.construction || call.moduleMember || call.boundLocally) return false;
  // A type argument written in the name (`Set<Club>().Add`) is a reference to that type, whatever the member is.
  if (call.name.includes("<")) return false;
  const leaf = dottedLeaf(call.name);
  return leaf !== null && !declaredLeafNames(ctx).has(leaf.toLowerCase());
}

/** The member the caller's own type declares for the trait `call.fallbackTrait` names, other than the caller itself. */
function traitImplOnCallerType(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink | null {
  const leaf = dottedLeaf(call.name.replace(/::/g, "."));
  const owner = callerClass(ctx, analysis, sourceSymbol, call.line);
  if (!leaf || !owner || !ctx.classAt.has(memberKey(sourceFile, owner))) return null;
  // The impl of the named trait (`impl FromRequestParts<S> for Club` is the impl of `FromRequestParts`), never the
  // caller's own definition: the same-named member whose body holds the call (a type has one per trait).
  const methods = ctx.classAt.get(memberKey(sourceFile, owner))?.methods ?? [];
  const hit = methods.find((m) => m.name === leaf && m.traitImpl !== undefined && bareSupertypeName(m.traitImpl) === call.fallbackTrait
    && !(`${owner}.${m.name}` === sourceSymbol && call.line >= m.line && call.line <= m.endLine));
  if (!hit) return null;
  return {
    sourceFile,
    sourceSymbol,
    sourceLine: call.line,
    callName: call.name,
    targetFile: sourceFile,
    targetSymbol: `${owner}.${leaf}`,
    targetLine: hit.line,
    confidence: "INFERRED",
    strategy: "direct",
    relation: relationForStrategy("direct"),
    viaType: owner,
    viaTypeFile: sourceFile,
  };
}

function resolveCallToDefinition(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
  reference = false,
): SymbolLink | null {
  // Every lookup of the caller's callable below sees the overload holding the call.
  const outer = ctx.callAt;
  ctx.callAt = { symbol: sourceSymbol, line: call.line };
  try {
    return resolveCallAt(sourceFile, sourceSymbol, call, analysis, ctx, reference);
  } finally {
    ctx.callAt = outer;
  }
}

function resolveCallAt(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
  reference = false,
): SymbolLink | null {
  // A call on a local a project factory made (`CallInfo.via`) keeps its factory link beside the value-flow one.
  const invoke = !call.passed && !call.via ? ctx.invokeSites?.get(callSiteKey(sourceFile, sourceSymbol, call.line, call.name)) : undefined;
  if (invoke === "suppress") return null;
  let link = resolveCallUnscoped(sourceFile, sourceSymbol, call, analysis, ctx, reference);
  // A path named from a local whose type nothing states (`input.ColorOrder.Valid` off `input := m.meta.Input`) is
  // resolved as the scan names it when its head types nothing (`CallInfo.fallbackName`).
  if (!link && call.fallbackName) {
    const { fallbackName, fallbackReceiverType, ...rest } = call;
    // The tail of a longer written path (`exp.IsCondition` of `desc.exp.IsCondition`): its first name is a member of what the
    // head names, so a local or parameter of that name, bound elsewhere in the function, is not what it reads. Where that
    // reading finds nothing sure, the one through the binding stays the guess it was.
    const tailed = { ...rest, name: fallbackName, ...(fallbackReceiverType ? { receiverType: fallbackReceiverType } : {}) };
    const tail = fallbackName.includes(".") && call.name.endsWith(`.${fallbackName}`) ? fallbackName.slice(0, fallbackName.indexOf(".")) : undefined;
    const outer = ctx.tailHead;
    ctx.tailHead = tail;
    try {
      link = resolveCallUnscoped(sourceFile, sourceSymbol, tailed, analysis, ctx, reference);
      if (tail && (!link || link.confidence === "AMBIGUOUS")) {
        ctx.tailHead = undefined;
        const bound = resolveCallUnscoped(sourceFile, sourceSymbol, tailed, analysis, ctx, reference);
        if (bound && (!link || bound.confidence !== "AMBIGUOUS")) link = bound;
      }
    } finally {
      ctx.tailHead = outer;
    }
    if (link) link = { ...link, callName: call.name };
  }
  // `<Self as Ranked>::rank(self)` with `Ranked` no project trait: the caller's own type's impl of that trait.
  if (!link && call.fallbackTrait) link = traitImplOnCallerType(sourceFile, sourceSymbol, call, analysis, ctx);
  // A binding of a factory's result keeps its factory link: the function values its literal holds (`warmup.run`) are what
  // the factory runs, not what a call of the binding invokes.
  if (invoke === "same-file" && link && link.targetFile !== sourceFile && link.strategy !== "factory-via") return null;
  if (!link || link.targetFile !== sourceFile || !call.line || !pluginFor(analysis.language)?.lexicalCallScope) return link;
  const dot = link.targetSymbol.indexOf(".");
  if (dot <= 0) return link;
  const className = link.targetSymbol.slice(0, dot);
  if (analysis.classes.filter((c) => c.name === className).length < 2) return link;
  const chosen = localClassDefinition(ctx, analysis, { name: className, kind: "internal", target: null, line: call.line });
  if (!chosen || (link.targetLine >= chosen.line && link.targetLine <= chosen.endLine)) return link;
  const member = link.targetSymbol.slice(dot + 1);
  const method = chosen.methods.find((m) => m.name === member);
  return method ? { ...link, targetLine: method.line } : null;
}

/** Whether a link's target is a function declared at global scope: in no class and in no namespace. */
function declaredGlobally(ctx: LinkContext, link: SymbolLink): boolean {
  if (link.targetSymbol.includes(".") || link.targetSymbol.includes("::")) return false;
  const target = analysisByFileOf(ctx).get(link.targetFile);
  const fn = target?.functions.find((f) => f.line === link.targetLine && !f.name.includes("."));
  if (!fn) return false;
  return !(fn.namespace ?? target!.declaredNamespace);
}

/**
 * A bare row spelled through a function verb (`CallInfo.throughVerb`: `rpc.call(kickoff, hit)`) reads as a call of the
 * function `rpc`. Where no function of that name stands (the link is null or names an object that only holds methods),
 * the call is the method of that name: `rpc.call` or `rpc.apply`, taken when exactly one of the two is defined.
 */
function verbReceiverMember(sourceFile: string, sourceSymbol: string, call: CallInfo, link: SymbolLink | null, analysis: FileAnalysis, ctx: LinkContext, reference: boolean): SymbolLink | null {
  if (link) {
    const target = analysisByFileOf(ctx).get(link.targetFile);
    if (!target || target.functions.some((f) => f.name === link.targetSymbol && f.line === link.targetLine)) return link;
    if (link.targetSymbol !== call.name) return link;
  }
  const { throughVerb, ...rest } = call;
  // The object is a project value only where the file declares it or imports the name: a local variable of that name
  // (`const handler = makeIt()`) is no namesake object of another file.
  const boundByImport = analysis.imports.some((i) => i.specifiers.some((n) => n === call.name || n.endsWith(` as ${call.name}`)));
  const members: SymbolLink[] = [];
  for (const verb of ["call", "apply"]) {
    const found = resolveCallToDefinitionBody(sourceFile, sourceSymbol, { ...rest, name: `${call.name}.${verb}` }, analysis, ctx, reference);
    if (found && found.targetSymbol === `${call.name}.${verb}` && (found.targetFile === sourceFile || boundByImport)) members.push({ ...found, callName: call.name });
  }
  return members.length === 1 ? members[0]! : link;
}

function resolveCallUnscoped(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
  /** A name that REFERS to a callable (a route's handler), not a call written in a body. */
  reference = false,
): SymbolLink | null {
  let link = resolveCallToDefinitionBody(sourceFile, sourceSymbol, call, analysis, ctx, reference);
  // A struct literal (`User{...}`) only ever builds a type: a function or method of that name (the enclosing
  // `Client.User()` itself) is no target. The class lookup a `new` takes is asked instead, or nothing links.
  if (link && call.construction === "literal" && link.strategy !== "constructor") {
    const asNew = resolveCallToDefinitionBody(sourceFile, sourceSymbol, { ...call, name: `new ${call.name.replace(/::/g, ".")}` }, analysis, ctx, reference);
    link = asNew && asNew.strategy === "constructor" ? { ...asNew, callName: call.name } : null;
  }
  // `::bind(…)` names the global namespace's function: a class or namespace member of that name (the enclosing one) is no target.
  if (link && call.globalScope && !declaredGlobally(ctx, link)) link = null;
  if (link && call.jump) link = { ...link, jump: true };
  // A member chain run through `.call` / `.apply` (`CallInfo.throughVerb`) names a value whose owner the site does not
  // state: no namesake by leaf alone, and, below the factory's own member (`result.value`), no factory that merely built
  // its head.
  if (link && call.throughVerb && call.name.includes(".") && (link.strategy === "unique-global" || link.strategy === "unique-global-blind" || (link.strategy === "factory-via" && call.name.split(".").length > 2))) link = null;
  if (call.throughVerb && !call.name.includes(".")) link = verbReceiverMember(sourceFile, sourceSymbol, call, link, analysis, ctx, reference);
  if (link) {
    const line = accessorTwinLine(ctx, link.targetFile, link.targetSymbol, link.targetLine, call);
    if (line !== link.targetLine) link = { ...link, targetLine: line };
  }
  // One of several values a descriptor holds under a key (`CallInfo.alternative`): whichever strategy found it, never surer than a guess.
  return link && call.alternative && link.confidence !== "AMBIGUOUS" ? { ...link, confidence: "AMBIGUOUS" } : link;
}

/**
 * A call of a name bound by an import that names a member of a type another language declares
 * (`foreignImportTarget`): the member, where a file of that language in the project declares the type. Names of
 * that language compare as it does (`caseInsensitiveNames`); two files declaring the type leave the call unlinked.
 */
function foreignImportMember(ctx: LinkContext, analysis: FileAnalysis, source: string, mkLink: MkLink): { link: SymbolLink | null } | null {
  const target = pluginFor(analysis.language)?.foreignImportTarget?.(source);
  if (!target) return null;
  // The import names no file: a type that is missing or declared twice leaves the call unlinked, never read as a path.
  return { link: foreignMemberLink(ctx, target, mkLink) };
}

function foreignMemberLink(ctx: LinkContext, target: { language: Language; type: string; member: string }, mkLink: MkLink): SymbolLink | null {
  const fold = pluginFor(target.language)?.caseInsensitiveNames === true;
  const same = (a: string, b: string) => (fold ? a.toLowerCase() === b.toLowerCase() : a === b);
  const files: Array<{ file: string; type: string }> = [];
  const exact = ctx.classNameIndex.get(target.type);
  for (const [name, declaring] of exact && !fold ? [[target.type, exact] as const] : ctx.classNameIndex) {
    if (!same(name, target.type)) continue;
    for (const file of declaring) if (ctx.languageOf.get(file) === target.language) files.push({ file, type: name });
  }
  if (files.length !== 1) return null;
  const { file, type } = files[0]!;
  const defs = ctx.symbolIndex.get(file);
  if (!defs) return null;
  for (const [symbol, def] of defs) {
    if (symbol.startsWith(`${type}.`) && same(symbol.slice(type.length + 1), target.member)) return mkLink(file, symbol, def.line, "EXTRACTED", "import-file");
  }
  return null;
}

function resolveCallToDefinitionBody(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
  reference = false,
): SymbolLink | null {
  if (call.entry) return resolveEntryCall(sourceFile, sourceSymbol, call, analysis, ctx);
  if (call.passed) return resolvePassedName(sourceFile, sourceSymbol, call, analysis, ctx);
  if (call.read) return resolveReadName(sourceFile, sourceSymbol, call, analysis, ctx);
  if (call.withSubjects && !reference) {
    const viaSubject = resolveWithSubjectMember(sourceFile, sourceSymbol, call, analysis, ctx);
    if (viaSubject) return viaSubject;
  }
  const mapped = reference ? undefined : dispatchMapCall(sourceFile, sourceSymbol, call, analysis, ctx);
  if (mapped !== undefined) return mapped;
  const recorded = reference ? undefined : recordCall(sourceFile, sourceSymbol, call, analysis, ctx);
  if (recorded !== undefined) return recorded;
  // A noise-named key off an imported name that is no dispatch map (`ClubAPI.filter` on an imported
  // `new ClubAPI()`) resolves as any member call would, but never by a name-only guess: an imported
  // array's `.map` must not reach some project function `map`.
  if (call.mapMember) {
    const { mapMember: _mapMember, ...plain } = call;
    const link = resolveCallToDefinition(sourceFile, sourceSymbol, plain, analysis, ctx, reference);
    return link && !(link.strategy && GUESSING_STRATEGIES.has(link.strategy)) ? link : null;
  }
  // A name a `use` imports, called or subscripted alike (`CallInfo.mayBeElement`): a routine the importer's module defines, never a guess by name.
  if (call.mayBeElement) {
    const { mayBeElement: _mayBeElement, ...plain } = call;
    const link = resolveCallToDefinition(sourceFile, sourceSymbol, plain, analysis, ctx, reference);
    return link && link.relation === "calls" && !(link.strategy && GUESSING_STRATEGIES.has(link.strategy)) ? link : null;
  }
  // An operator, an index or an attribute assignment (`CallInfo.syntax`): a member the receiver's own type gives, never a guess by name.
  if (call.syntax) {
    const { syntax: _syntax, ...plain } = call;
    const link = resolveCallToDefinition(sourceFile, sourceSymbol, plain, analysis, ctx, reference);
    if (link && !(link.strategy && GUESSING_STRATEGIES.has(link.strategy))) return link;
    if (!reference) recordAttributeWrite(sourceFile, sourceSymbol, call, analysis, ctx);
    return null;
  }
  const { filePathMap, symbolIndex, classCatalog, leafCatalog, classNameIndex } = ctx;

  // Split once: "userStore.fetchUsers" → head "userStore", leaf "fetchUsers"
  const parts = call.name.split(".");
  const isQualified = parts.length > 1;
  // `Shape::Kind::make()` names an associated item of a type, which no import or module path binds.
  if (isQualified && !reference && isAssociatedTypePath(ctx, analysis, call)) return null;
  // `crate::Util::tune()` where `Util` is no type but a module file of the project: a function of that module.
  const throughModule = isQualified && !reference ? capitalizedModuleCall(ctx, analysis, call) : null;
  if (throughModule) return resolveCallToDefinition(sourceFile, sourceSymbol, throughModule, analysis, ctx, reference);
  const leafName = parts[parts.length - 1]!;
  // Where members need `this.`/`self.`/`$this->` (JS/TS, Python, PHP), a bare
  // call in a body is a function — `redirect()` in a PHP controller is the
  // helper, never the controller's own `redirect` method.
  const bareIsFunction = !isQualified && !reference && pluginFor(analysis.language)?.explicitSelfMembers === true;

  const mkLink: MkLink = (
    linkTargetFile: string,
    targetSymbol: string,
    targetLine: number,
    confidence: Confidence,
    strategy: SymbolLinkStrategy,
  ): SymbolLink => {
    const link: SymbolLink = {
      sourceFile,
      sourceSymbol,
      sourceLine: call.line,
      callName: call.name,
      targetFile: linkTargetFile,
      targetSymbol,
      targetLine,
      confidence,
      strategy,
      relation: relationForStrategy(strategy),
      ...(call.column !== undefined ? { sourceColumn: call.column } : {}),
    };
    // A name a route refers to (a class-based view) is the class, not a construction. The construction reads the
    // target as the class's key; the link then spells the class (a twin's key `Table@L12.build` is `Table.build`, its line says which).
    const made = reference ? link : constructionLink(link, call, ctx);
    return made.targetSymbol.includes("@L") ? { ...made, targetSymbol: plainSymbol(made.targetSymbol) } : made;
  };
  // A local bound to a module (`mod = load_backend()` where that function returns an imported module,
  // `m = importlib.import_module("other")`): the call is that module's own top-level function.
  const viaModuleLocal = parts.length === 2 && !reference ? moduleLocalCall(ctx, analysis, sourceFile, sourceSymbol, parts[0]!, leafName, mkLink) : null;
  if (viaModuleLocal) return viaModuleLocal;
  if (!reference && namesNothingDeclared(ctx, call)) return null;
  const throughDeclaredType = (): SymbolLink | null =>
    isQualified ? resolveThroughDeclaredType(sourceFile, sourceSymbol, call, analysis, ctx, parts, leafName, mkLink) : null;

  // API and database calls are classified by their NAME (`userRepo.save()`,
  // `apiClient.get()`), which cannot tell an ORM or HTTP client from the
  // project's own class. They reach project code only through a DECLARED
  // receiver: an injected `userRepo` whose class defines `save` makes the call
  // a call into the project, and the access is attributed inside it.
  // So does a call on a class the project declares (`ClubStore.save(…)`, a static method): the
  // class's own or inherited member, whatever its name says.
  if (call.kind === "api-call" || call.kind === "database") {
    // `super.create(o)` in a subclass override: the method name made it look like an HTTP or
    // database call, but its receiver is the parent class — the project's own when it declares
    // the member (the inherited call then carries the request), else the name-based reading stays.
    if (parts.length === 2 && SUPER_HEADS.has(parts[0]!.replace(/\(.*\)$/, ""))) {
      const viaParent = resolveCallToDefinition(sourceFile, sourceSymbol, { ...call, kind: "internal" }, analysis, ctx, reference);
      if (viaParent?.strategy === "inheritance") return viaParent;
    }
    return throughDeclaredType() ?? (parts.length === 2 && !cutNameNamesNoType(analysis, call) && ctx.classNameIndex.has(simpleClassName(analysis, parts[0]!)) ? classNameMember(ctx, analysis, sourceFile, parts, mkLink, call.line) : null);
  }

  let targetFile: string | null;

  // `function run(open) { open(); }` beside `import { startJournal as open }`: the
  // parameter is what the body calls, never the import it shadows.
  // So is a destructured one (`function k({ boost })`).
  if (!isQualified && !reference && call.kind === "cross-file"
    && findEnclosingCallable(ctx, analysis, sourceSymbol)?.params.some((p) => p.name === call.name || (/^[{[]/.test(p.name) && bindsName(p.name, call.name)))) return null;
  // A function declared inside the caller, or inside one enclosing it, is what a bare
  // name calls — before the file's top-level namesake or an import of that name.
  const bareName = !isQualified && !reference && (call.kind === "internal" || call.kind === "cross-file");
  /** The link to a function nested in the file; its column says which of two namesakes of one line (a minified file). */
  const nestedLink = (node: ScopeNode, confidence: Confidence): SymbolLink => {
    const link = mkLink(sourceFile, node.name, node.line, confidence, "direct");
    return node.fn.column === undefined ? link : { ...link, targetColumn: node.fn.column };
  };
  const nested = bareName ? nestedDefinition(ctx, analysis, sourceSymbol, call) : undefined;
  if (bareName && pluginFor(analysis.language)?.lexicalCallScope) {
    // Where names are lexical, the caller's own declarations come first — a class or function
    // its body declares —, then its parameters, then what the scopes around it declare.
    const caller = callableHolding(ctx, analysis, sourceSymbol, call);
    const inCaller = (line: number, endLine: number) => !!caller && caller.line < line && endLine <= caller.endLine;
    const local = localClassDefinition(ctx, analysis, call);
    if (local && inCaller(local.line, local.endLine)) return mkLink(sourceFile, local.name, local.line, "EXTRACTED", "direct");
    if (nested && nested.confidence === "EXTRACTED" && inCaller(nested.node.line, nested.node.endLine)) {
      return nestedLink(nested.node, nested.confidence);
    }
    // `def build(Club): return Club()` — the parameter, unless it is handed an inner helper of its name
    // or the function the framework injects under that name (a pytest fixture).
    if (call.kind === "internal" && caller?.params.some((p) => p.name === call.name || (/^[{[]/.test(p.name) && bindsName(p.name, call.name)))) {
      if (nested && nested.confidence === "INFERRED") return nestedLink(nested.node, nested.confidence);
      const injected = injectedFunction(ctx, analysis, call.name);
      return injected ? mkLink(injected.file, injected.name, injected.line, injected.file === sourceFile ? "EXTRACTED" : "INFERRED", "direct") : null;
    }
    if (local) return mkLink(sourceFile, local.name, local.line, "EXTRACTED", "direct");
    if (local === null) return null;
  }
  if (nested) return nestedLink(nested.node, nested.confidence);
  // A variable the caller binds itself (`sprint = len`, `for sprint in …`) is called, not a function.
  if (call.boundLocally && !isQualified && !reference) return null;

  // A bare name an import binds as a member of a module or type (`import static
  // a.Scores.tally`, Kotlin `import a.Config.limit`): that member, before the
  // import's own path is read as a file.
  // A name another import of the file binds (`import { formatDate } from "./dates"` beside a mixin's in-scope
  // members) is that import's, never a namesake the scope holds.
  const boundElsewhere = !!call.target && analysis.imports.some((i) => i.source === call.target && !i.inScope);
  if (!isQualified && !reference && call.kind === "cross-file" && !boundElsewhere) {
    const hit = inScopeMember(ctx, analysis, call.name);
    if (hit) return mkLink(hit.file, hit.def.name, hit.def.line, hit.named ? "EXTRACTED" : "INFERRED", "import-file");
  }

  if (call.kind === "cross-file" && call.target) {
    // An import naming a member of another language's type (an LWC's Apex method): that member, never a file.
    // A member of the imported function value (`getClubs.emit(…)`, a test double's `mockResolvedValue`) is no call of it.
    const foreign = isQualified ? null : foreignImportMember(ctx, analysis, call.target, mkLink);
    if (foreign) return foreign.link;
    // Resolve import source to actual file path — by the language's own module rules when it has them (`crate::util`,
    // and `importedFile`: a Node built-in is never the project's `assert.js`).
    const ownResolver = pluginFor(analysis.language)?.resolveImport;
    targetFile = ownResolver ? ownResolver(sourceFile, call.target, call.moduleMember ? call.member : leafName, importResolveContext(ctx)) : importPath(ctx, call.target, sourceFile);
    // A name a dotted import gives may be a module of its own (`from league.api import deps` →
    // `deps.get_club()`, `from league import scoring as sc` → `sc.tally()`): the package's file
    // of that name, when the package's entry lacks the call.
    const moduleImport = parts.length === 2 && !call.target.includes("/") && !(targetFile && symbolIndex.get(targetFile)?.has(call.name))
      ? analysis.imports.find((i) => i.source === call.target && !i.isType && i.specifiers.includes(parts[0]!))
      : undefined;
    if (moduleImport && !shadowedLocally(ctx, analysis, sourceSymbol, parts[0]!)) {
      const moduleName = ownValue(moduleImport.aliases, parts[0]!) ?? parts[0]!;
      const subSource = `${call.target}${call.target.endsWith(".") ? "" : "."}${moduleName}`;
      const sub = ownResolver ? ownResolver(sourceFile, subSource, leafName, importResolveContext(ctx)) : resolveTarget(subSource, sourceFile, filePathMap);
      // Only a file that IS that module — named so, or the entry of a directory named so — never one a re-export leads to.
      const isModule = !!sub && (sub.slice(sub.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "") === moduleName || sub.split("/").at(-2) === moduleName);
      const subDef = isModule && sub !== sourceFile && sub !== targetFile ? symbolIndex.get(sub!)?.get(leafName) : undefined;
      // The module's own top-level name — a method of a class in it is no `module.name`.
      if (subDef && subDef.name === leafName) return mkLink(sub!, subDef.name, subDef.line, "INFERRED", "import-file");
      // A module that stands for another (`sys.modules[__name__] = real_club`) forwards its members to it.
      ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
      if (isModule && !subDef && sub !== sourceFile && sub !== targetFile && ctx.analysisByFile?.get(sub!)?.exports.some((e) => e.kind === "re-export" && e.name === "*")) {
        const fwd = forwardedDefinition(ctx, sub!, leafName, 0, new Set());
        if (fwd && !fwd.namespace && fwd.def.name === leafName) return mkLink(fwd.file, fwd.def.name, fwd.def.line, "INFERRED", "import-file");
      }
    }
    // `import league` … `league._make.s()`: the dotted name walks the package's modules down to the
    // one defining, aliasing (`s = attrs`) or forwarding the called name.
    if (parts.length >= 3 && !call.target.includes("/")) {
      const hit = dottedModuleMember(ctx, analysis, sourceFile, sourceSymbol, call, parts, targetFile);
      const cls = hit && ctx.classAt.get(memberKey(hit.file, hit.def.name));
      if (cls) {
        const ctor = ownConstructor(cls, ctx.languageOf.get(hit!.file), /^new\s/i.test(call.name));
        return mkLink(hit!.file, ctor ? `${cls.name}.${ctor.name}` : cls.name, ctor?.line ?? cls.line, "INFERRED", "constructor");
      }
      if (hit) return mkLink(hit.file, hit.def.name, hit.def.line, "EXTRACTED", "direct");
    }
    // An import naming a module by its DECLARED name rather than a path
    // (Elixir `alias MyApp.Accounts.User`): `User.get(…)` is that module's.
    const nestedLookup = !!manifestFor(analysis.language as Language)?.nestedPackageLookup;
    if (!targetFile) {
      // `use function App\Support\money;` — the import names a function, not a file.
      const fn = !isQualified && call.target.includes("\\") ? namespacedFunction(ctx, analysis, [call.target.replace(/^\\/, "")]) : null;
      if (fn) return mkLink(fn.file, fn.def.name, fn.def.line, "EXTRACTED", "direct");
      const hit = declaredModuleMember(ctx, analysis, call.target, parts, mkLink)
        ?? packagedTypeMember(ctx, analysis, call.target, parts, mkLink) ?? aliasedNamespaceMember(ctx, analysis, call.target, parts, mkLink)
        ?? throughDeclaredType()
        ?? (parts.length === 2 ? aliasedClassMember(ctx, analysis, parts[0]!, leafName, mkLink) : null)
        // Where types live in nested namespaces (`nestedPackageLookup`), the call's `target` is the first import whose last
        // segment is the head — a NAMESPACE (`using League.Models.Scout;`) that is no type's file. The head is then the
        // class the compiler's lookup finds (`using League.Services.Lineup;` brings `Scout` in), as for a call with no target.
        ?? (nestedLookup ? namespaceHeadMember(ctx, analysis, parts, mkLink, call.line) : null);
      if (hit || !nestedLookup || !isQualified) return hit;
      // A qualified call whose import names no file goes on with the name rules below (class by name, type argument, …)
      // like a call without a target — never into a file it merely shares a name with.
      targetFile = sourceFile;
    }
  } else if (call.kind === "internal") {
    // Internal calls resolve within the same file
    targetFile = sourceFile;
  } else {
    return null;
  }

  // Look up the symbol in the target file
  const fileSymbols = symbolIndex.get(targetFile);
  if (!fileSymbols) return throughDeclaredType();

  // Try exact call name first. For unqualified calls, fall back to the leaf name —
  // this resolves cases like route handlers that reference a method by bare name.
  // For qualified calls, we deliberately DON'T fall back to leaf-name lookup here:
  // a qualified call like `_http.PostAsync` should only resolve when the prefix
  // is known (via injection tracking, inheritance, or ClassName.method patterns).
  // Same-file leaf matching for qualified calls causes false self-links.
  // Case folds only on a callable's own name — never on a receiver
  // (`handler.render` is not `Handler.render`).
  // `import { addPlayer as signPlayer }`: the call names the local alias, the module defines the export.
  // `const { remove: removeCar } = useGarage()`: the call names the local, the factory's module defines the member.
  const exported = !isQualified && call.kind === "cross-file" ? ownValue(analysis.imports.find((i) => ownValue(i.aliases, call.name))?.aliases, call.name) ?? call.member : undefined;
  // A receiver the call site rebinds (`function run(cache) { cache.get(k) }`) is no namesake object's member.
  // An imported name is the target file's top-level declaration, never a nested namesake; a factory result's member may be nested.
  const imported = targetFile !== sourceFile && call.member === undefined;
  let def = isQualified
    ? (call.receiverRebound && targetFile === sourceFile ? undefined : fileSymbols.get(call.name))
    : imported ? memberSymbolIn(ctx, targetFile, exported ?? call.name, true) : symbolIn(ctx, targetFile, exported ?? call.name);
  // `const { kickoff } = useMatch()`: the member of the factory the call destructures from, never a namesake nested in another factory of the file.
  if (!isQualified && call.kind === "cross-file" && call.member !== undefined && call.via && targetFile !== sourceFile) {
    const own = factoryMemberDef(ctx, targetFile, call.via, exported ?? call.name);
    if (own) def = own;
  }
  // `use crate::util::pitch::helper` into `mod pitch { fn helper }` of a file that also has a `helper`: the function
  // the path names, which the plugin gave the module's path.
  if (!isQualified && !reference && call.kind === "cross-file" && call.target && !call.moduleMember) {
    const itemName = importedItemNameIn(ctx, analysis, sourceFile, call.target, exported ?? call.name, targetFile);
    const viaPath = itemName ? symbolIn(ctx, targetFile, itemName) : undefined;
    if (viaPath) def = viaPath;
  }
  if (bareIsFunction && def?.name.includes(".")) def = undefined;
  // `next(it)` over a library iterator beside a project `Boot* next(Boot*)`: the call is another function's (a library's).
  if (def && !isQualified && !reference && call.argKinds?.length && directCallMisfit(ctx, analysis, sourceFile, sourceSymbol, call, targetFile, def)) return null;
  // `Color.Darken()` in a class with a member `Shade Color`: the member is the receiver, not a class `Color`.
  if (def && isQualified && targetFile === sourceFile && parts.length === 2 && pluginFor(analysis.language)?.bareMemberReceivers
    && ownMemberOfOtherType(ctx, analysis, sourceSymbol, call.line, parts[0]!)) def = undefined;
  // Two same-named members in one file where one is declared inside another function (a local object's `actions.get`
  // beside a module object's): the index holds one of them. The caller sees the declarations whose enclosing
  // functions all enclose the call; of those the innermost is its member, two alike are no answer.
  // A bare constant that names one of two classes of the file (`Table.make` inside `module Garage`, which also holds
  // `League::Table`): the member of the declaration the caller's nesting reaches; none it lacks (never the other twin's).
  if (def && isQualified && targetFile === sourceFile && parts.length === 2 && !call.receiverRebound && !parts[0]!.includes("::")) {
    const key = lexicalTwinKey(ctx, analysis, call.line, parts[0]!, sourceFile, parts[0]!);
    if (key) {
      def = fileSymbols.get(`${key}.self.${parts[1]}`) ?? fileSymbols.get(`${key}.${parts[1]}`);
      // What the twin lacks is its own ancestors' (a base, an included or extended module), never the plain name's:
      // that key holds the other twin. Nothing there links nothing.
      if (!def) {
        const hit = findMethodInClass(ctx, key, sourceFile, parts[1]!, sourceFile, "class");
        return hit ? Object.assign(mkLink(hit.file, hit.symbol, hit.line, "INFERRED", "inheritance"), { viaType: parts[0]!, viaTypeFile: sourceFile }) : null;
      }
    }
  }
  if (def && isQualified && targetFile === sourceFile && !call.receiverRebound) {
    const twins = analysis.functions.filter((f) => f.name === call.name);
    const enclosing = (f: { line: number; endLine: number }) => analysis.functions.filter((o) => o.line < f.line && f.endLine <= o.endLine);
    if (twins.length > 1 && twins.some((t) => enclosing(t).length > 0)) {
      const seen = twins.filter((t) => enclosing(t).every((o) => o.line <= call.line && call.line <= o.endLine));
      const depth = (t: { line: number; endLine: number }) => enclosing(t).length;
      const best = Math.max(0, ...seen.map(depth));
      const top = seen.filter((t) => depth(t) === best);
      def = top.length === 1 ? { ...def, line: top[0]!.line, endLine: top[0]!.endLine } : undefined;
    }
  }
  // `store::kick()` names the module's own item — never `impl Db { fn kick(&self) }` of that module.
  if (call.moduleMember) {
    if (def && memberClassOf(ctx, targetFile, def) !== null) def = undefined;
    if (!def) return null;
  }
  // Which strategy found `def`. The default path at the bottom is reached from
  // two places — this plain lookup and Strategy 3's suffix match — and they were
  // previously distinguishable only by `linkConfidence`, which is a different
  // question. Whoever sets `def` sets this.
  let defStrategy: SymbolLinkStrategy = "direct";
  // The bare name several classes of the target file declare (so the file has no bare entry for it).
  const severalHere = !isQualified && !reference && severalDeclared(symbolIndex, targetFile, leafName);
  if (!def && !isQualified && !bareIsFunction) {
    def = symbolIn(ctx, targetFile, leafName);
    // Several classes of the file declare the name (so it has no bare entry) and a language lets a free function's body be
    // another class's member: the one declaring class the caller's own test suite (`FunctionInfo.testCase.path`) states is it.
    if (!def && severalHere && call.kind === "internal" && targetFile === sourceFile
      && pluginFor(analysis.language)?.bareCallsHideReceivers) {
      const suite = new Set(findEnclosingCallable(ctx, analysis, sourceSymbol)?.testCase?.path ?? []);
      const named = analysis.classes.filter((c) => suite.has(c.name) && c.methods.some((m) => m.name === leafName && !m.isConstructor));
      if (named.length === 1) def = symbolIn(ctx, sourceFile, `${named[0]!.name}.${leafName}`);
    }
  }
  // Every function of that name is another function's inner helper, out of the caller's reach.
  if (nested === null && def && memberClassOf(ctx, targetFile, def) === null) def = undefined;
  // A bare name where members need no `this.` is the caller's own class's
  // member, then its bases' — never whichever class of the file declares it
  // first — and never another class's from a free function.
  // A bare or `self.` call in a method of the class object runs on the class (Ruby `def self.x`).
  const callerSide = (): "instance" | "class" => (findEnclosingCallable(ctx, analysis, sourceSymbol)?.classLevel ? "class" : "instance");
  const ownerClass = !isQualified && !reference && !bareIsFunction && call.kind === "internal" && targetFile === sourceFile
    ? callerClass(ctx, analysis, sourceSymbol, call.line)
    : undefined;
  // A free function of the name does not hide the member in a language whose implicit receiver comes first.
  // Two classes of one name in the file (`Left.Builder` / `Right.Builder`): look the member up under the twin's
  // declaration key (`Builder@L9.build`), so a bare call in `Right.Builder.both` reaches that twin's `build` and not
  // the first or last twin the plain `Builder.build` key holds.
  const twinOwner = ownerClass
    ? (() => {
        const twins = analysis.classes.filter((c) => c.name === ownerClass);
        if (twins.length <= 1 || twins.every((c) => c.partial)) return undefined;
        return twins.find((c) => c.line <= call.line && call.line <= c.endLine);
      })()
    : undefined;
  if (twinOwner) {
    const twinDef = symbolIn(ctx, sourceFile, `${classKey(twinOwner)}.${leafName}`);
    if (twinDef) def = twinDef;
    else if (def && memberClassOf(ctx, sourceFile, def) !== null) {
      const other = ctx.classAt.get(memberKey(sourceFile, memberClassOf(ctx, sourceFile, def)!));
      if (!other || call.line < other.line || call.line > other.endLine || pluginFor(analysis.language)?.nestedClassesShareNothing) {
        if (pluginFor(analysis.language)?.bareCallsHideReceivers) return mkLink(sourceFile, def.name, def.line, "INFERRED", "direct");
        def = undefined;
      }
    }
  } else {
    const memberFirst = !!ownerClass && !!def && memberClassOf(ctx, sourceFile, def) === null && pluginFor(analysis.language)?.bareMembersHideFunctions === true
      && findMethodInClass(ctx, ownerClass!, sourceFile, leafName, undefined, callerSide()) !== null;
    if (ownerClass !== undefined && (!def || memberClassOf(ctx, sourceFile, def) !== null || memberFirst)) {
      const hit = findMethodInClass(ctx, ownerClass, sourceFile, leafName, undefined, callerSide());
      if (hit && hit.file === sourceFile && hit.symbol.startsWith(`${ownerClass}.`)) {
        if (def?.name !== hit.symbol || def?.line !== hit.line) def = symbolIn(ctx, sourceFile, hit.symbol);
      } else if (hit) {
        return Object.assign(mkLink(hit.file, hit.symbol, hit.line, "INFERRED", "inheritance"), { viaType: ownerClass, viaTypeFile: sourceFile });
      } else if (def) {
        // Another class's member is in reach only from a class it encloses (a Java inner class) —
        // or, where the extractor drops receivers (`p->kick()`), as a guess.
        const other = ctx.classAt.get(memberKey(sourceFile, memberClassOf(ctx, sourceFile, def)!));
        if (!other || call.line < other.line || call.line > other.endLine || pluginFor(analysis.language)?.nestedClassesShareNothing) {
          if (pluginFor(analysis.language)?.bareCallsHideReceivers) return mkLink(sourceFile, def.name, def.line, "INFERRED", "direct");
          def = undefined;
        }
      }
    }
  }
  // A bare call in a nested class whose name several classes of the file declare (so no bare entry holds it): the member of the
  // innermost enclosing class that has one, where the language lets an inner class see its owners' members.
  if (!def && ownerClass && severalHere
    && !pluginFor(analysis.language)?.nestedClassesShareNothing) {
    const around = classesOpenAt(analysis.classes, call.line).filter((c) => c.name !== ownerClass);
    for (const outer of around) {
      const hit = findMethodInClass(ctx, outer.name, sourceFile, leafName, undefined, callerSide());
      if (hit) return mkLink(hit.file, hit.symbol, hit.line, "INFERRED", hit.file === sourceFile && hit.symbol.startsWith(`${outer.name}.`) ? "direct" : "inheritance");
    }
  }
  // A bare call whose name several classes of its own file declare, and nothing above named one of them: it is no member
  // call of any of them, and no function of another file takes it (a namespaced free function of that name elsewhere is
  // what the call writes only when this file has no member of the name).
  if (!def && severalHere && call.kind === "internal" && targetFile === sourceFile) return null;
  // `s = attrs` … `s()` in the same module: the function the alias names.
  if ((!def || def.reexport) && call.kind === "internal" && !isQualified) {
    const aliased = aliasedDefinition(ctx, targetFile, call.name, 0, new Set());
    const cls = aliased && ctx.classAt.get(memberKey(aliased.file, aliased.def.name));
    if (cls) {
      const ctor = ownConstructor(cls, ctx.languageOf.get(aliased.file), /^new\s/i.test(call.name));
      return mkLink(aliased.file, ctor ? `${cls.name}.${ctor.name}` : cls.name, ctor?.line ?? cls.line, "INFERRED", "constructor");
    }
    if (aliased && !aliased.namespace) {
      targetFile = aliased.file;
      def = aliased.def;
    }
  }
  // A barrel / package `__init__` that forwards the name (`export * from
  // "./x"`, `from .x import *`, `from .impl import Service`): the definition
  // is where the re-export leads. A named re-export stays the target only
  // when it leads nowhere in the project (a third-party package).
  // `import pump from "./tyre"` binds the module's DEFAULT export, whatever
  // the module calls it (`export default inflate`), so it leads there too.
  // The name the receiver has where it is defined, when that is not its local name.
  let boundName: string | undefined;
  let boundDefault = false;
  if (call.kind === "cross-file" && parts.length <= 2) {
    const head = parts[0]!;
    const defaultImport = analysis.imports.some((i) => i.source === call.target && defaultBinding(i, head));
    const viaDefault = defaultImport ? defaultDefinition(ctx, targetFile, 0, new Set()) : null;
    // `import * as utils from "./utils"; utils.format()` — the member by its own name.
    const viaNamespace = isQualified && analysis.imports.some((i) => i.isNamespace && i.specifiers.includes(head));
    // A default the module names like the binding (`import Club from "./club"`) is the plain lookup's.
    const sameDef = !!def && !!viaDefault && viaDefault.file === targetFile && viaDefault.def.name === def.name;
    const fwd = viaDefault && !sameDef && (viaDefault.def.name !== "default" || !def || def.reexport) ? viaDefault
      : !def || def.reexport ? forwardedDefinition(ctx, targetFile, isQualified && !viaNamespace ? head : exported ?? leafName, 0, new Set())
      : null;
    // `export * as paintShop from "./spray"; paintShop.sprayCar()` — the member of the module it names.
    const member = !fwd || !isQualified || viaNamespace ? undefined
      : fwd.namespace ? definitionIn(ctx, fwd.file, leafName, 0, new Set())
      : (() => {
        const d = symbolIn(ctx, fwd.file, `${head}.${leafName}`) ?? (fwd.def.name !== head ? symbolIn(ctx, fwd.file, `${fwd.def.name}.${leafName}`) : undefined);
        return d ? { file: fwd.file, def: d } : undefined;
      })();
    if (fwd && (!isQualified || viaNamespace || member) && !(fwd.namespace && !member)) {
      // A forwarded CLASS called by name is constructed (Strategy 5's link).
      const cls = member ? undefined : ctx.classAt.get(memberKey(fwd.file, fwd.def.name));
      if (cls) {
        const ctor = ownConstructor(cls, ctx.languageOf.get(fwd.file), /^new\s/i.test(call.name));
        return mkLink(fwd.file, ctor ? `${cls.name}.${ctor.name}` : cls.name, ctor?.line ?? cls.line, "INFERRED", "constructor");
      }
      targetFile = member?.file ?? fwd.file;
      def = member?.def ?? fwd.def;
    } else if (fwd && isQualified && !fwd.namespace) {
      // `clubApi.getClubs()` where the barrel forwards `clubApi` from the module
      // defining it: the member is looked up there, as for a direct import.
      targetFile = fwd.file;
      def = undefined;
      if (fwd.def.name !== head) boundName = fwd.def.name;
      boundDefault = fwd.def.name === "default";
    }
  }

  // `self.foo` / `Self.foo` / `this.foo` — a direct call on the current
  // instance: strip the receiver and look up the leaf in the current file.
  // Restricted to a TWO-segment receiver (`this.foo`, exactly head + leaf): a
  // longer chain like `this.service.foo` is a call THROUGH a field, where `foo`
  // must resolve on the field's type (Strategy 2), NOT on a same-named method of
  // the current class — controllers that delegate to an identically-named
  // service method (`this.service.studentPostStandardDocumentFile`) were
  // self-linking and dead-ending instead of reaching the service.
  if (!def && isQualified && call.kind === "internal" && targetFile === sourceFile && parts.length === 2) {
    const head = parts[0]!;
    if (head === "self" || head === "Self" || head === "this" || head === "cls" || head === "static" || /^(?:me|myclass)$/i.test(head)) {
      // The ENCLOSING class's own member, else the one its bases provide —
      // not whichever class of the file happens to define the name first.
      const dot = sourceSymbol.indexOf(".");
      const consumer = dot > 0 && !sourceSymbol.startsWith("route:") ? sourceSymbol.slice(0, dot) : "";
      const hit = consumer && ctx.classAt.has(memberKey(sourceFile, consumer)) ? findMethodInClass(ctx, consumer, sourceFile, leafName, undefined, callerSide()) : null;
      if (hit && (hit.file !== sourceFile || !hit.symbol.startsWith(`${consumer}.`))) {
        return Object.assign(mkLink(hit.file, hit.symbol, hit.line, "INFERRED", "inheritance"), { viaType: consumer, viaTypeFile: sourceFile });
      }
      def = hit ? symbolIn(ctx, sourceFile, hit.symbol) : memberSymbolIn(ctx, targetFile, leafName);
      // Several classes of the file declare the name, so no bare entry holds it: the caller's own class (the one around
      // the call, or the one a constructor function names) and its bases are the receiver's.
      if (!def && !(consumer && ctx.classAt.has(memberKey(sourceFile, consumer))) && severalDeclared(symbolIndex, targetFile, leafName)) {
        const owner = ctx.classAt.has(memberKey(sourceFile, sourceSymbol)) ? sourceSymbol : callerClass(ctx, analysis, sourceSymbol, call.line);
        const own = owner && ctx.classAt.has(memberKey(sourceFile, owner)) ? findMethodInClass(ctx, owner, sourceFile, leafName, undefined, callerSide()) : null;
        if (own) {
          return Object.assign(mkLink(own.file, own.symbol, own.line, "INFERRED", own.file === sourceFile && own.symbol.startsWith(`${owner}.`) ? "direct" : "inheritance"), { viaType: owner, viaTypeFile: sourceFile });
        }
      }
      // No class around the caller (an options-object component's method): `this` is the object the file's own
      // functions and the modules its imports put in scope make up (a Vue mixin's methods, `mixins: [stadiumActions]`).
      if (!def && !consumer && head === "this") {
        const scoped = inScopeMember(ctx, analysis, leafName);
        if (scoped) return mkLink(scoped.file, scoped.def.name, scoped.def.line, "INFERRED", "import-file");
      }
    }
  }

  // ── Strategy 1a: a bare `super` / `super(…)` ──
  // Re-dispatches the ENCLOSING method to the base class (Ruby/Crystal
  // `super`); inside a constructor it is the base class's constructor
  // (Java/JS/TS `super(…)`). Never anything else.
  // A `super(…)` that is only the receiver of a member call on the same line
  // (Python `super().save()`) is resolved through that member call instead.
  if (!def && call.kind === "internal" && call.name === "super") {
    const asReceiver = findEnclosingCallable(ctx, analysis, sourceSymbol)?.calls
      .some((c) => c.line === call.line && /^super\s*(?:\([^]*\))?\s*\./.test(c.name));
    return asReceiver ? null : superTarget(ctx, analysis, sourceFile, sourceSymbol, mkLink);
  }

  // ── Strategy 1: Inheritance resolution ──
  // If not found in current file and call is internal, walk up the class hierarchy.
  // Inherited methods are not explicitly named at the call site — INFERRED.
  // Only for a call on the instance itself — `foo()`, `this.foo()`,
  // `super.foo()`: `this.repo.find()` calls the FIELD's `find`, and a base
  // class's own `find` must not capture it (Strategy 2 follows the field).
  const onSelf = (!isQualified && !bareIsFunction) || (parts.length === 2 && (SELF_HEADS.has(parts[0]!) || SUPER_HEADS.has(parts[0]!.replace(/\(.*\)$/, ""))));
  if (!def && call.kind === "internal" && onSelf) {
    // A bare call walks the caller's own class only; a free function has none.
    // So does `self.x()` / `super().x()` in a method: its class's bases, never another class's of the file
    // (a `super().partial_update()` reached a sibling class's override through an unrelated mixin's base).
    const walked = ownerClass ?? (isQualified ? callerClass(ctx, analysis, sourceSymbol, call.line) || undefined : undefined);
    const currentClasses = walked === undefined ? analysis.classes : analysis.classes.filter((c) => c.name === walked);
    for (const cls of currentClasses) {
      // What the class's own lookup (C3 order where bases are several) finds: a bare match in a base's file stands
      // only when it is that member, or a member of the base itself.
      let resolved: ReturnType<typeof findMethodInClass> | undefined;
      const resolvedHere = () => (resolved ??= findMethodInClass(ctx, cls.name, sourceFile, leafName));
      // The supertypes the chain's classes name as written (`class ModelTestCase(TestCase)`): a bare match in a base's
      // file stands for one of those, even where several classes of the name keep `parentClassOf` from choosing.
      const chain: Array<ClassInfo | undefined> = [cls];
      const named = (owner: string) => chain.some((c) => c && [c.extends, ...(c.implements ?? [])].some((t) => !!t && writtenTypeLeaf(t) === owner));
      let parentInfo = parentClassOf(ctx, cls.name, sourceFile);
      const visited = new Set<string>();
      while (parentInfo && !visited.has(memberKey(parentInfo.parentFile, parentInfo.parentClass))) {
        visited.add(memberKey(parentInfo.parentFile, parentInfo.parentClass));
        const parentSymbols = symbolIndex.get(parentInfo.parentFile);
        if (parentSymbols) {
          // The base's own member — never another class's of the base's file (`class Coach : Staff` beside
          // `class Scout { void Report() }`: `Report()` in Coach is no inherited call).
          const bare = memberSymbolIn(ctx, parentInfo.parentFile, leafName);
          const bareOwner = bare ? memberClassOf(ctx, parentInfo.parentFile, bare) : null;
          chain.push(ctx.classAt.get(memberKey(parentInfo.parentFile, parentInfo.parentClass)));
          const foreign = bare && bareOwner !== null && bareOwner !== parentInfo.parentClass && !named(bareOwner);
          const reached = foreign ? resolvedHere() : null;
          const parentDef = (bare && (!foreign || (reached?.file === parentInfo.parentFile && reached.symbol === bare.name)) ? bare : undefined)
            ?? symbolIn(ctx, parentInfo.parentFile, `${parentInfo.parentClass}.${leafName}`);
          if (parentDef) {
            // A property the base reads through an accessor the caller's class overrides: that override.
            const own = accessorOverride(ctx, parentDef.name, leafName, cls.name, sourceFile);
            const link = own
              ? mkLink(own.file, own.symbol, own.line, "INFERRED", "inheritance")
              : mkLink(parentInfo.parentFile, parentDef.name, parentDef.line, "INFERRED", "inheritance");
            // Called on the enclosing class's own instance: say which (see `SymbolLink.viaType`).
            // (`super.x()` is on the parent, not on the class's own instance.)
            if (sourceSymbol.startsWith(`${cls.name}.`) && !(parts.length === 2 && SUPER_HEADS.has(parts[0]!.replace(/\(.*\)$/, "")))) Object.assign(link, { viaType: cls.name, viaTypeFile: sourceFile });
            return link;
          }
        }
        // Walk further up the chain
        parentInfo = parentClassOf(ctx, parentInfo.parentClass, parentInfo.parentFile);
      }
    }
    // A method the class takes from a module/trait it mixes in (Ruby
    // `include Helper`, PHP `use Trait`, a default interface method). Where
    // members need `this.`/`self.`, a bare name is never one of them.
    const mixed = isQualified || !pluginFor(analysis.language)?.explicitSelfMembers
      ? mixinMember(ctx, analysis, sourceFile, sourceSymbol, leafName, callerSide())
      : null;
    if (mixed) {
      const link = mkLink(mixed.file, mixed.symbol, mixed.line, "INFERRED", "inheritance");
      // Called on the caller's own instance: its class is the receiver (see `SymbolLink.viaType`).
      const own = sourceSymbol.slice(0, sourceSymbol.indexOf("."));
      if (!mixed.symbol.startsWith(`${own}.`)) Object.assign(link, { viaType: own, viaTypeFile: sourceFile });
      return link;
    }
    // In a method whose class and bases do not declare it: a type's member an import puts in scope by
    // bare name (C# `using static League.Rules`, Java `import static …`), as the compiler looks next.
    // A whole module in scope (a Dart import, a Go dot import) keeps the steps below.
    if (!isQualified && !reference && ownerClass) {
      const hit = inScopeMember(ctx, analysis, call.name, true);
      if (hit && memberClassOf(ctx, hit.file, hit.def) !== null) return mkLink(hit.file, hit.def.name, hit.def.line, hit.named ? "EXTRACTED" : "INFERRED", "import-file");
    }
  }

  // ── Strategy 2: through the receiver's declared type ──
  // `this.authService.authenticate()`, `repo.find()`, `app(Mailer::class)->send()`
  // — resolved via the receiver's declared field/param/local type (and the DI
  // container registrations that bind it), not via an import of the method.
  if (!def && isQualified) {
    const link = throughDeclaredType();
    if (link) {
      // A builder chain typed hop by hop (`Club.builder().name(x).city(y)`) that lands on the member the
      // qualified name alone states (Strategy 3) is as certain as that: the chain only confirms it. A target
      // only the chain found keeps INFERRED.
      // A chain headed by a full package path the declarations bear out (`com.example.league.Fixtures.Kickoff.open().time()`)
      // names its class as written: that class's file stands in for the import's.
      const writtenFile = link.confidence === "INFERRED" && link.strategy === "injection" && call.name.includes(")") && !(call.kind === "cross-file" && targetFile)
        ? packagePathChainFile(ctx, analysis, parts, shadowedLocally(ctx, analysis, sourceSymbol, parts[0]!))
        : null;
      const confirmFile = call.kind === "cross-file" && targetFile ? targetFile : writtenFile;
      if (link.confidence === "INFERRED" && link.strategy === "injection" && confirmFile && call.name.includes(")")) {
        const states = symbolIndex.get(confirmFile);
        if (states) {
          for (let i = 1; i < parts.length; i++) {
            const suffixDef = states.get(parts.slice(i).join(".")) ?? states.get(leafName);
            // No bare entry names the leaf (two classes of the file declare it, as a nested builder's `build` does): the
            // class the call's written path ends in is the declarer, as the deep-qualified tier below reads it.
            const declarer = !suffixDef && i === parts.length - 1 && parts.length > 2 && severalDeclared(symbolIndex, confirmFile, leafName) ? declarerUnderWrittenPath(ctx, confirmFile, states, parts, leafName) : undefined;
            const found = suffixDef ?? declarer;
            if (!found) continue;
            if (confirmFile === link.targetFile && found.name === link.targetSymbol
              && !receiverTypeRefuses(ctx, analysis, sourceFile, sourceSymbol, call, leafName, { file: confirmFile, symbol: found.name })) {
              return { ...link, confidence: "EXTRACTED", strategy: "deep-qualified", relation: relationForStrategy("deep-qualified") };
            }
            break;
          }
        }
      }
      return link;
    }
  }

  // ── Strategy 3: Deep qualified call resolution ──
  // For calls like "prisma.user.findMany" where "prisma" is imported from another file
  if (!def && call.kind === "cross-file" && isQualified && targetFile) {
    const targetSymbols = symbolIndex.get(targetFile);
    if (targetSymbols) {
      // Try matching any suffix of the qualified name
      // The target file was found from the head's name (`club.league.relegated?` beside `from league.club import
      // Club`), not from a binding the file imports: a class member found by the leaf alone is evidenced by the
      // first segment only, while the method is called on the last.
      const headGuessed = parts.length > 2 && !analysis.imports.some((imp) => imp.specifiers.includes(parts[0]!) || defaultBinding(imp, parts[0]!));
      // The class path's own member (see below), looked up once: it does not depend on the suffix.
      let ownedMember: SymbolDef | null | undefined;
      for (let i = 1; i < parts.length; i++) {
        const suffix = parts.slice(i).join(".");
        const bySuffix = targetSymbols.get(suffix);
        const suffixDef = bySuffix ?? targetSymbols.get(leafName);
        // The call writes a class path whose last class owns the member (`League.Club.Kit.builder()`, Lombok's
        // `Kit.builder`): that member is the answer, never the bare entry of a namesake (`Club.builder`) another
        // class of the file, even one around it, owns.
        if (!bySuffix && suffixDef && parts.length > 2 && !headGuessed) {
          if (ownedMember === undefined) ownedMember = declarerUnderWrittenPath(ctx, targetFile, targetSymbols, parts, leafName, true) ?? null;
          // The bare entry already names that class's member (another overload of it): which overload is not this rule's to pick.
          if (ownedMember && ownedMember.name.replace(/\(.*$/, "") !== suffixDef.name.replace(/\(.*$/, "")
            && !receiverTypeRefuses(ctx, analysis, sourceFile, sourceSymbol, call, leafName, { file: targetFile, symbol: ownedMember.name })) {
            def = ownedMember;
            defStrategy = "deep-qualified";
            break;
          }
        }
        if (suffixDef && suffixDef.name.includes(".") && (
          (headGuessed && (!bySuffix || i === parts.length - 1)) ||
          receiverTypeRefuses(ctx, analysis, sourceFile, sourceSymbol, call, leafName, { file: targetFile, symbol: suffixDef.name })
        )) break;
        // No bare entry names the leaf (two classes of the file declare it): the call's written class path (`Garage.instance().park()`,
        // `League.Club.builder().name(n).build()`) names the declarer, the one class lying directly under that path.
        if (!suffixDef && i === parts.length - 1 && parts.length > 2 && severalDeclared(symbolIndex, targetFile, leafName)) {
          const own = declarerUnderWrittenPath(ctx, targetFile, targetSymbols, parts, leafName);
          if (own) {
            def = own;
            defStrategy = "deep-qualified";
            break;
          }
        }
        if (suffixDef) {
          // A name the file only imports and passes on (`from .staleness import compute_staleness`): its definition.
          const fwd = suffixDef.reexport && suffixDef.name === leafName ? forwardedDefinition(ctx, targetFile, leafName, 0, new Set()) : null;
          if (fwd && !fwd.namespace) targetFile = fwd.file;
          def = fwd && !fwd.namespace ? fwd.def : suffixDef;
          // A class name the file declares twice (`Cup.Club`, `Cup.Kit.Club`): the member of the twin the written path
          // names, not the last twin's the plain `Club.make` key holds nor the first twin's the bare `make` entry holds.
          if (!fwd && suffixDef.name.includes(".")) {
            const twin = twinUnderWrittenPath(ctx, targetFile, targetSymbols, parts, leafName);
            if (twin && twin.name === suffixDef.name) def = twin;
          }
          defStrategy = "deep-qualified";
          break;
        }
      }
    }
  }

  // ── Strategy 3a: an imported class/instance's inherited member ──
  // `MonitorsAPI.update(id)` where './monitors' declares `class MonitorsAPI
  // extends ApiClient` (and exports its instance) without its own `update`:
  // the member is the base class's.
  // The binding may name the module's exported instance rather than its class:
  // `import AgentAPI from './agents'` where './agents' ends `export default new Agents()`.
  const instanceClass = (): string | undefined => {
    const bound = boundName ?? parts[0]!;
    if (!targetFile || ctx.classAt.has(memberKey(targetFile, bound))) return bound;
    if (!boundDefault && !analysis.imports.some((i) => defaultBinding(i, parts[0]!))) return undefined;
    const target = ctx.analysisAt.get(targetFile);
    const cls = target?.exports.find((e) => e.kind === "default")?.instanceOf;
    return cls && ctx.classAt.has(memberKey(targetFile, cls)) ? cls : undefined;
  };
  const headClass = !def && call.kind === "cross-file" && isQualified && parts.length === 2 && targetFile ? instanceClass() : undefined;
  if (headClass) {
    const inherited = findMethodInClass(ctx, headClass, targetFile!, leafName);
    if (inherited) {
      const link = mkLink(inherited.file, inherited.symbol, inherited.line, "INFERRED", "inheritance");
      if (!inherited.symbol.startsWith(`${headClass}.`)) Object.assign(link, { viaType: headClass, viaTypeFile: targetFile });
      return link;
    }
  }

  // ── Strategy 3b: factory fallback via the binding's provenance ──
  // The member doesn't exist in the target module — the receiver is a
  // library-made object (`const m = useAddLicenseMutation(...)` then
  // `m.mutateAsync(...)`: mutateAsync is tanstack's, not the project's). The
  // classifier recorded WHICH factory made the receiver (CallInfo.via); the
  // factory's definition is where the meaningful project code sits (its
  // mutationFn closure calls the service), so the trace routes through it.
  // A stdlib-shaped leaf (`name.startsWith`, `items.includes`) says the
  // receiver is a plain value the factory RETURNED — a string, an array — not
  // a library object standing in for the factory's own code; the factory call
  // is already linked where it is made.
  // A factory whose returned object the source states (`returnedMembers`): the call names one of its members
  // or nothing — never the factory, never a builtin that merely shares a member's name on a plain value.
  // A receiver that is the binding of a module's exported factory result (`import Gateway from "./gateway"`, the module
  // ends `export default new Proxy(ClubApi(), …)`) is a factory's result too: the member the call names, or nothing.
  const exportedVia = !def && !call.via && call.kind === "cross-file" && isQualified && parts.length === 2 && targetFile ? exportedFactoryOf(ctx, targetFile, parts[0]!, boundName, boundDefault || analysis.imports.some((i) => i.source === call.target && defaultBinding(i, parts[0]!))) : undefined;
  const statedFactory = !def && call.kind === "cross-file" && (call.via ?? exportedVia) && targetFile ? statedFactoryOf(ctx, symbolIndex, targetFile, (call.via ?? exportedVia)!) : null;
  const statedMember = statedFactory ? statedFactoryMember(statedFactory, parts, call.headMember, !isQualified ? exported ?? call.name : undefined) : undefined;
  if (statedFactory && statedMember !== "open") {
    const member = statedMember;
    if (member === "factory") {
      // A member the module's exported object holds, written in the literal the factory returns: the plugin states it
      // as a function of its own (`ClubApi.closeClub`), and the call lands there — never on the factory, whose other
      // members' requests are not this member's. A literal it did not split links nothing.
      if (exportedVia && !call.via) {
        const own = statedFactory.analysis.functions.filter((f) => f.name === `${statedFactory.def.name}.${parts[1]}` && f.line >= statedFactory.def.line && f.endLine <= statedFactory.def.endLine);
        return own.length === 1 ? mkLink(statedFactory.file, own[0]!.name, own[0]!.line, "INFERRED", "direct") : null;
      }
      return mkLink(statedFactory.file, statedFactory.def.name, statedFactory.def.line, "INFERRED", "factory-via");
    }
    if (member) {
      const at = statedFactory.analysis.functions.filter((f) => f.name === member && f.line > statedFactory.def.line && f.endLine <= statedFactory.def.endLine);
      if (at.length === 1) return mkLink(statedFactory.file, at[0]!.name, at[0]!.line, "INFERRED", "direct");
    } else if (isQualified) {
      // A member holding another factory's result or a construction (`clubs: useClubApi()`): the call is on
      // that value's class — `clubs.getAll()` on `const { clubs } = useLeague()`, or `league.clubs.getAll()`.
      const own = statedFactory.members.some((m) => m.key === (call.headMember ?? parts[0]));
      const held = own ? (parts.length === 2 ? call.headMember ?? parts[0]! : undefined) : parts.length === 3 ? parts[1]! : undefined;
      const dot = sourceSymbol.lastIndexOf(".");
      const consumer = dot > 0 && !sourceSymbol.startsWith("route:") ? sourceSymbol.slice(0, dot) : "";
      const point = held ? returnedMemberPoint(ctx, statedFactory.file, statedFactory.def, held, consumer) : null;
      const link = point ? linkThroughPoint(ctx, analysis, sourceFile, point, leafName, mkLink) : null;
      if (link) return link;
    }
  } else if (
    !def && call.kind === "cross-file" && call.via && targetFile &&
    !BUILTIN_MEMBERS_BY_LANGUAGE.get(analysis.language)?.has(leafName)
  ) {
    const viaDef = symbolIndex.get(targetFile)?.get(call.via);
    // A barrel forwarding the factory (`export * from "./use-club-store"`,
    // `export { useClubStore } from …`): the factory is where the re-export
    // leads, not the barrel's line.
    const fwd = !viaDef || viaDef.reexport ? forwardedDefinition(ctx, targetFile, call.via, 0, new Set()) : null;
    // What the factory returns is often its own nested function (`const { fetchPage } = useClubs()`
    // through a barrel, `clubs.fetchPage()`): that function, not the factory.
    const member = !isQualified ? exported ?? call.name : parts.length === 2 ? leafName : null;
    const factory = fwd ? { file: fwd.file, def: fwd.def } : viaDef ? { file: targetFile, def: viaDef } : null;
    if (member && factory) {
      const inner = ctx.analysisAt.get(factory.file)?.functions
        .filter((f) => f.name === member && f.line > factory.def.line && f.endLine <= factory.def.endLine);
      if (inner?.length === 1) return mkLink(factory.file, inner[0]!.name, inner[0]!.line, "INFERRED", "direct");
      const factoryAt = ctx.analysisAt.get(factory.file);
      const spread = factoryAt ? spreadMember(ctx, factoryAt, factory.def.name, member, 0) : null;
      if (spread) return mkLink(spread.file, spread.symbol, spread.line, "INFERRED", "direct");
    }
    // A construction is no factory: `const league: League = new League(); league.promoteClub()` names a member
    // the class lacks, so the call links nothing — never the class itself.
    if (factory && !ctx.classAt.has(memberKey(factory.file, factory.def.name))) {
      return mkLink(factory.file, factory.def.name, factory.def.line, "INFERRED", "factory-via");
    }
  }

  // ── Strategy 3d: a member reached through the names another language's compiler gives a class ──
  // `ClubsKt.rank(…)` (a Kotlin file's top-level function), `Referee.INSTANCE.whistle()`, `Club.Companion.build()`.
  if (!def && isQualified) {
    const link = compiledNameMember(ctx, analysis, sourceFile, parts, mkLink, call.line);
    if (link) return link;
  }

  // ── Strategy 3c: a call on a module written out by its declared name ──
  // `MyApp.Accounts.User.get(…)`: the longest dotted prefix some file declares
  // as a module/class is the receiver.
  if (!def && isQualified && parts.length >= 3) {
    for (let k = parts.length - 1; k >= 2; k--) {
      const link = declaredModuleMember(ctx, analysis, parts.slice(0, k).join("."), [parts.slice(0, k).join("."), ...parts.slice(k)], mkLink);
      if (link) return link;
    }
  }

  // ── Strategy 4: ClassName.method resolution for static/class methods ──
  // For calls like "UserService.find_by_id" — searches all files for the class.
  // Without an explicit import this is at best INFERRED.
  // A name that keeps only the last names of a longer path (`CallInfo.receiverCut`: `s.Controller.Delete` read as
  // `Controller.Delete`) names no class — its first name is a field or a value, and a namesake class is a guess.
  if (!def && isQualified && !cutNameNamesNoType(analysis, call) && !(parts.length === 2 && localHidesClassHead(ctx, analysis, sourceSymbol, parts[0]!)) &&
    // A value a library's type made (`file, err := os.Create(p); file.Close()`) is no project class named like its variable,
    // unless a function returning that library type builds the class (`func (r *Render) Init() io.WriteCloser { return &processor{} }`).
    !receiverFromLibrary(ctx, analysis, sourceFile, sourceSymbol, call, parts[parts.length - 2])) {
    const nestedMiss = { value: false };
    const link = classNameMember(ctx, analysis, sourceFile, parts, mkLink, call.line, isPathCall(analysis, call) ? call : undefined, nestedMiss);
    if (link) return link;
    // The owner path names a nested type that has no such member: a namesake's member is no guess for it.
    if (nestedMiss.value) return null;
    // `Lineup.Scout.IsHomeKit()` written through the tail of the class's namespace, which the caller's own namespace completes.
    if (parts.length >= 3 && manifestFor(analysis.language as Language)?.nestedPackageLookup && !shadowedLocally(ctx, analysis, sourceSymbol, parts[0]!)) {
      const viaNamespace = namespaceHeadMember(ctx, analysis, parts, mkLink, call.line);
      if (viaNamespace) return viaNamespace;
    }
    // `com.example.league.Fixtures.Kickoff.open()` written through its full package path.
    if (parts.length >= 3 && !shadowedLocally(ctx, analysis, sourceSymbol, parts[0]!)) {
      const viaPackage = packagePathMember(ctx, analysis, parts, mkLink, call.line, shadowedByScope(ctx, analysis, sourceSymbol, parts[0]!));
      if (viaPackage) return viaPackage;
    }
  }

  // `new league::Player(…)`: a construction that carries the namespace path it is written through (`CallInfo.receiverType`)
  // is that namespace's class, never a namesake's the bare name would find; a path no declaration bears out is nobody's.
  if (!def && !isQualified && call.receiverType && !call.receiverQualifier) {
    const written = call.receiverType.trim().replace(/^::/, "");
    if (isNamespacePath(written) && written.split("::").pop() === call.name) {
      const ref = namespacedTypeRef(ctx, written, sourceFile, () => namespaceScope(ctx, analysis, sourceSymbol));
      if (ref === null) {
        // No declaration at that path is nobody's; one that exists but is split over files (a header and its body file) is read as before.
        const qualifier = written.split("::").slice(0, -1).join("::");
        const exists = (ctx.classFiles.get(call.name) ?? []).some((f) => {
          const ns = ctx.classAt.get(memberKey(f, call.name))?.namespace;
          return ns === qualifier || !!ns?.endsWith(`::${qualifier}`);
        });
        if (!exists) return null;
      }
      const cls = ref ? ctx.classAt.get(memberKey(ref.typeFile, ref.typeName)) : undefined;
      // Where the name is one class (no namesake in another namespace) the name's own resolution below is right already.
      const namesakes = !!ref && (ref.typeName.includes("::") || new Set((ctx.classFiles.get(call.name) ?? []).map((f) => ctx.classAt.get(memberKey(f, call.name))?.namespace ?? "")).size > 1);
      if (ref && cls && namesakes) {
        // The constructor's definition as a call on a member finds it (a header declares, a body file defines), else the class's own.
        const defined = findMethodInClass(ctx, ref.typeName, ref.typeFile, call.name, sourceFile);
        if (defined) return mkLink(defined.file, defined.symbol, defined.line, "INFERRED", "constructor");
        const ctor = ownConstructor(cls, ctx.languageOf.get(ref.typeFile), true);
        // A class with no constructor to name (the body file is no namespace's the header writes): the name's own resolution below.
        if (ctor) return mkLink(ref.typeFile, `${ref.typeName}.${ctor.name}`, ctor.line, "INFERRED", "constructor");
      }
    }
  }

  // ── Strategy 5: Constructor resolution ──
  // `new User` (TS/C#/Java), `New User` (VB) — and VB-style bare `UserEditForm(...)`
  // — where the class lives in another file. Same-namespace languages need no
  // import at the call site, so resolve via the (unique) global class name.
  if (!def && isQualified && !call.name.includes("(") && pluginFor(analysis.language as Language)?.nestedTypePaths) {
    // `new Table::Iterator(3)`, read as `Table.Iterator`: the class nested in `Table`, constructed.
    let path = dealias(ctx, parts.join("::"), sourceFile);
    // Where the path is written with a dot a module may lead it (`Club.League.Table`): the longest tail some class is declared at.
    if (pluginFor(analysis.language as Language)?.nestedTypeSeparator === ".") {
      while (!ctx.classFiles.has(path) && path.includes("::")) path = path.slice(path.indexOf("::") + 2);
    }
    const ref = ctx.classFiles.has(path) ? typeRefFor(ctx, path, sourceFile, analysis.projectId) : null;
    const cls = ref ? ctx.classAt.get(memberKey(ref.typeFile, ref.typeName)) : undefined;
    if (ref && cls) {
      const ctor = cls.methods.find((m) => isConstructor(m, cls));
      const own = ctor ? null : findMethodInClass(ctx, ref.typeName, ref.typeFile, path.split("::").pop()!, sourceFile);
      const target = ctor ? { file: ref.typeFile, symbol: `${ref.typeName}.${ctor.name}`, line: ctor.line } : own ?? { file: ref.typeFile, symbol: ref.typeName, line: cls.line };
      return mkLink(target.file, target.symbol, target.line, "INFERRED", "constructor");
    }
  }
  if (!def) {
    // `new App\Invoice` qualifies with PHP's `\` as `new a.b.C` does with `.`.
    // Type arguments name no class (`new Models.Box<int>`).
    // A struct literal (`Club{...}`, `Club { ... }`) names its type the same way, a path written with `::` as one with `.`.
    const literal = call.construction === "literal";
      const dottedSegs = isQualified && /^[\w.]+$/.test(call.name) ? call.name.split(".") : null;
      const ctorMatch = call.name.match(/^[Nn]ew\s+\\?([\w.\\]+)(?:<.*>)?$/s)
      ?? (literal && /^[\w.:]+$/.test(call.name) ? [call.name, call.name.replace(/::/g, ".")] : null)
      // A package path whose last name is a type (`com.example.league.Scout()`) is a construction the way `new` is.
      // Every qualifier segment is a package name (lowercase): a value chain (`c.Venue.Rating.IsCaptain()`)
      // has a lowercase head too, but its later names are types or fields, not a package path.
      // Two segments (`p.Drill`) are a receiver and a member, not a package path.
      ?? (dottedSegs && dottedSegs.length >= 3 && dottedSegs.slice(0, -1).every((s) => /^[a-z][\w]*$/.test(s)) && /^[A-Z]/.test(dottedSegs[dottedSegs.length - 1]!)
        ? [call.name, call.name] : null);
    const className = ctorMatch
      ? ctorMatch[1]!.split(/[.\\]/).pop()!
      : !isQualified
        ? call.name
        : null;
    // `new B.Foo()` where `A.Foo` and `B.Foo` exist: the namespace written decides, never the caller's own.
    const qualifier = ctorMatch ? ctorMatch[1]!.split(/[.\\]/).slice(0, -1).join(".") : "";
    // `new Right.Builder()` (`ownerPathTypes`): the class nested in `Right`, or nothing — never a namesake's.
    const ownerPath = ctorMatch && !literal && manifestFor(analysis.language as Language)?.ownerPathTypes ? ownerTypePath(ctorMatch[1]!) : null;
    const ownerRef = ownerPath ? ownerPathType(ctx, ownerPath, sourceFile, analysis.projectId) : null;
    // A namespace-qualified construction no class owner bears out (`Example.League.Club`) is read as before.
    if (ownerPath && (ownerRef || !namespacedOwnerPath(analysis.language))) {
      const ref = ownerRef;
      const cls = ref ? ctx.classAt.get(memberKey(ref.typeFile, ref.typeName)) : undefined;
      if (!ref || !cls) return null;
      const ctor = ownConstructor(cls, ctx.languageOf.get(ref.typeFile), true);
      return mkLink(ref.typeFile, ctor ? `${ref.typeName}.${ctor.name}` : ref.typeName, ctor?.line ?? cls.line, "INFERRED", "constructor");
    }
    if (qualifier && className) {
      const memoKey = `${qualifier}\0${className}`;
      const memo = (ctx.packageClassFiles ??= new Map<string, FileAnalysis[]>());
      let inPackage = memo.get(memoKey);
      if (!inPackage) {
        inPackage = ctx.analyses.filter((f) => {
          const ns = f.packageName ?? f.declaredNamespace;
          return !!ns && (ns === qualifier || ns.endsWith(`.${qualifier}`)) && f.classes.some((c) => c.name === className);
        });
        memo.set(memoKey, inPackage);
      }
      if (inPackage.length === 1) {
        const cls = inPackage[0]!.classes.find((c) => c.name === className)!;
        const ctor = ownConstructor(cls, inPackage[0]!.language, !literal);
        // The path written from the root, whole, is the package that file declares: as certain as an import (a language that completes
        // a path from the caller's namespaces, or a head a local shadows, keeps the guess).
        const written = !manifestFor(analysis.language as Language)?.nestedPackageLookup && (inPackage[0]!.packageName ?? inPackage[0]!.declaredNamespace) === qualifier
          && !shadowedByScope(ctx, analysis, sourceSymbol, qualifier.split(".")[0]!);
        return mkLink(inPackage[0]!.filePath, ctor ? `${className}.${ctor.name}` : className, ctor?.line ?? cls.line, written ? "EXTRACTED" : "INFERRED", "constructor");
      }
      ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
      const pkgImp = analysis.imports.find((i) => !i.isType && (i.specifiers.includes(qualifier) || i.includeStem === qualifier));
      if (pkgImp && packageScoped(analysis.language)) {
        const exactDir = ctx.importDirectory.exact(pkgImp.source, sourceFile);
        const dir = exactDir === undefined ? ctx.importDirectory(pkgImp.source, sourceFile) : exactDir;
        if (dir) {
          const hits = packageFilesOf(ctx, dir, sourceFile).filter((f) => ctx.classAt.has(memberKey(f, className)));
          if (hits.length === 1) {
            const cls = ctx.classAt.get(memberKey(hits[0]!, className))!;
            const ctor = ownConstructor(cls, ctx.languageOf.get(hits[0]!), !literal);
            return mkLink(hits[0]!, ctor ? `${className}.${ctor.name}` : className, ctor?.line ?? cls.line, "INFERRED", "constructor");
          }
        }
        if (exactDir === null) return null;
      } else if (inPackage.length === 0 && !qualifierMayBeNestedOrAlias(qualifier, className, (n) => nameableClassFiles(ctx, n, sourceFile), (f) => ctx.analysisByFile!.get(f), analysis)) {
        // A library namespace (`System.Threading.Timer`, `com.example.lib.Scout()`) is not a project class of that name.
        return null;
      }
    }
    // A single-type import of a class no project file declares binds the name to that library class (`new Club(…)`,
    // `Club(…)`): the construction links no project namesake (a type argument it carries still links, Strategy 8).
    const libraryConstruction = !!className && !qualifier && !literal && importedLibraryClassIn(ctx, analysis, className);
    // `new Garage(4)` beside `class Garage` (or inside it): the calling file's own class, by name alone.
    // A file declaring the name twice: the declaration the caller's nesting reaches (`lexicalTwinKey`), not the last one.
    const ownTwin = ctorMatch && className && !(literal && qualifier) ? lexicalTwinKey(ctx, analysis, call.line, className, sourceFile, className) : null;
    const own = ctorMatch && className && !(literal && qualifier) ? ctx.classAt.get(memberKey(sourceFile, ownTwin ?? className)) : undefined;
    if (own) {
      const ctor = ownConstructor(own, analysis.language, !!ctorMatch && !literal);
      return mkLink(sourceFile, ctor ? `${className}.${ctor.name}` : className!, ctor?.line ?? own.line, "EXTRACTED", "constructor");
    }
    // A class an import renames (`new Footballer()` for `use App\Models\Player as Footballer`,
    // Kotlin `Fixer()` for `import garage.Mechanic as Fixer`): the module's class, or nothing.
    const imported = className && !(literal && qualifier) && !libraryConstruction ? importedTypeRef(ctx, className, sourceFile, analysis.projectId) : undefined;
    if (imported) {
      const cls = imported.typeFile ? ctx.classAt.get(memberKey(imported.typeFile, imported.typeName)) : undefined;
      if (!cls) return null;
      const ctor = ownConstructor(cls, ctx.languageOf.get(imported.typeFile!), !!ctorMatch && !literal);
      return mkLink(imported.typeFile!, ctor ? `${imported.typeName}.${ctor.name}` : imported.typeName, ctor?.line ?? cls.line, "INFERRED", "constructor");
    }
    // A bare call whose own package directory declares a function of that name is that function's (6c), never a
    // same-named type elsewhere: a conversion written through its import (`txt.Bool(x)`) is qualified and keeps the type.
    const ownPackageFunction = !isQualified && !ctorMatch && !literal && call.kind === "internal" && !!pluginFor(analysis.language)?.directoryScope
      && ownDirectoryFunction(ctx, analysis, sourceFile, call.name);
    if (className && !(literal && qualifier) && !ownPackageFunction && !libraryConstruction) {
      // `new Lap(…)` inside `LapLog`, which nests `LapLog::Lap`.
      const dot = sourceSymbol.indexOf(".");
      const nested = dot > 0 && !sourceSymbol.startsWith("route:") ? nestedTypeRef(ctx, sourceSymbol.slice(0, dot), className, sourceFile, false) : null;
      const nestedCls = nested ? ctx.classAt.get(memberKey(nested.typeFile, nested.typeName)) : undefined;
      if (nested && nestedCls) {
        const ctor = ownConstructor(nestedCls, ctx.languageOf.get(nested.typeFile), !!ctorMatch && !literal);
        return mkLink(nested.typeFile, ctor ? `${nested.typeName}.${ctor.name}` : nested.typeName, ctor?.line ?? nestedCls.line, "INFERRED", "constructor");
      }
      const entry = classEntryFor(classCatalog.get(className), sourceFile);
      // A name declared in several namespaces: the one the caller's namespace and usings reach.
      if (entry && entry.count > 1 && (manifestFor(analysis.language as Language)?.nestedPackageLookup || manifestFor(analysis.language as Language)?.importsDeclaredPackages)) {
        const file = typeFileFor(ctx, className, sourceFile, analysis.projectId);
        const cls = file ? ctx.classAt.get(memberKey(file, className)) : undefined;
        if (file && cls) {
          const ctor = ownConstructor(cls, ctx.languageOf.get(file), !!ctorMatch && !literal);
          return mkLink(file, ctor ? `${className}.${ctor.name}` : className, ctor?.line ?? cls.line, "INFERRED", "constructor");
        }
      }
      // A constructor of a globally-unique type is unambiguous even across
      // sub-projects (`new GetRoleHoldersQuery()` in Api → its record in
      // Application), so allow cross-project resolution here.
      if (entry && isSafeHeuristicTarget(entry, sourceFile, analysis.projectId, { allowCrossProject: true }) && !unboundAcrossModules(ctx, analysis, className, entry.file)) {
        return mkLink(
          entry.file,
          literal ? className : entry.ctorSymbol ?? className,
          literal ? entry.classLine : entry.ctorLine ?? entry.classLine,
          "INFERRED",
          "constructor",
        );
      }
    }
  }

  // ── Strategy 6: Package-qualified call through an imported module ──
  // `repository.NewUserRepository()` (Go): the head is an import alias whose
  // source names a package DIRECTORY rather than a file — find the one file in
  // that package defining the called symbol.
  if (!def && isQualified) {
    const head = parts[0]!;
    // An include names its header's stem as the qualifier of what the header declares (`utility::trim` through `utility.h`).
    let imp = analysis.imports.find((i) => !i.isType && (i.specifiers.includes(head) || i.includeStem === head));
    if (!imp) {
      const full = injectedAlias(ctx, analysis, head, call.line);
      if (full) imp = { source: full, specifiers: [head], isDefault: false, isNamespace: false, isType: false, line: 0 };
    }
    // The one directory the import names, when the language's package rule
    // decides it (a Go import by its go.mod module path): the symbol is that
    // package's, or no project file's — the standard library, a download.
    const exactDir = imp && packageScoped(analysis.language) ? ctx.importDirectory.exact(imp.source, sourceFile) : undefined;
    if (imp && exactDir !== undefined) {
      if (exactDir !== null) {
        // The package's one declaration of the name; where a type's method shares it, the package-level one (`pkg.Name` names
        // no method).
        const hits: Array<{ file: string; def: SymbolDef }> = [];
        for (const filePath of packageFilesOf(ctx, exactDir, sourceFile)) {
          const d = symbolIndex.get(filePath)?.get(leafName);
          if (d) hits.push({ file: filePath, def: d });
        }
        const topLevel = hits.filter((h) => !h.def.name.includes("."));
        // A member written after a call's `)` (`pkg.Builder().Create`) belongs to that call's result: a package-level
        // function of the name is never it, only a type's method can be.
        const afterCall = parts.slice(1, -1).some((p) => p.endsWith("()"));
        // A type declared in one file and given methods in others leaves a stand-in class in each of those
        // (`memberSpanOnly`): the file that declares it is the one `pkg.Name(x)` (a conversion) names.
        const twoPart = call.name.split(".").length === 2;
        const declaring = twoPart && topLevel.length > 1 && !afterCall ? topLevel.filter((h) => !ctx.classAt.get(memberKey(h.file, h.def.name))?.memberSpanOnly) : [];
        const found = hits.length === 1 ? (afterCall && topLevel.length === 1 ? undefined : hits[0])
          : topLevel.length === 1 && twoPart ? topLevel[0]
          : declaring.length === 1 && topLevel.every((h) => ctx.classAt.has(memberKey(h.file, h.def.name))) ? declaring[0] : undefined;
        if (found) return mkLink(found.file, found.def.name, found.def.line, "INFERRED", "import-dir");
      }
    } else if (imp) {
      const impFile = importPath(ctx, imp.source, sourceFile);
      if (impFile && impFile !== sourceFile) {
        // Import maps to a single file (TS namespace import, Python module)
        const syms = symbolIndex.get(impFile);
        const d = syms?.get(parts.slice(1).join(".")) ?? syms?.get(leafName)
          ?? (syms && severalDeclared(symbolIndex, impFile, leafName) ? declarerUnderWrittenPath(ctx, impFile, syms, parts, leafName) : undefined);
        if (d) {
          return mkLink(impFile, d.name, d.line, "INFERRED", "import-file");
        }
        // The module lacks the member, but one it `use`s defines it for its users (Elixir `__using__`).
        const injected = injectedMember(ctx, impFile, [imp.source, parts.slice(0, -1).join("."), head], leafName);
        if (injected) return mkLink(injected.file, injected.symbol, injected.line, "INFERRED", "import-file");
      } else if (!impFile) {
        // Import names a directory/package — candidates come from the dir-tail
        // index so this stays a lookup, not an all-files scan per call.
        const tail = imp.source.split("/").pop()!.split(".").pop()!;
        let found: { file: string; def: SymbolDef } | null = null;
        let count = 0;
        for (const filePath of ctx.dirTailIndex.get(tail) ?? []) {
          if (filePath === sourceFile) continue;
          const d = symbolIndex.get(filePath)?.get(leafName);
          if (d) {
            count++;
            if (count > 1) break;
            found = { file: filePath, def: d };
          }
        }
        if (count === 1 && found) {
          return mkLink(found.file, found.def.name, found.def.line, "INFERRED", "import-dir");
        }
      }
    }
  }

  // ── Strategy 6a: a function by its namespace-qualified name ──
  // PHP looks `money()` up in the file's own namespace, then the global one;
  // `\App\money()` is absolute and `Sub\money()` relative to the namespace.
  if (!def && !isQualified && call.kind === "internal" && (analysis.declaredNamespace || call.name.includes("\\"))) {
    // A free function of a later namespace in a file opening several states its own (`FunctionInfo.namespace`).
    const ns = findEnclosingCallable(ctx, analysis, sourceSymbol)?.namespace ?? analysis.declaredNamespace;
    const name = call.name;
    const candidates = name.startsWith("\\")
      ? [name.slice(1)]
      : name.includes("\\")
        ? [ns ? `${ns}\\${name}` : name]
        : ns ? [`${ns}\\${name}`, name] : [name];
    const fn = namespacedFunction(ctx, analysis, candidates);
    if (fn && !(fn.file === sourceFile && fn.def.name === sourceSymbol)) {
      return mkLink(fn.file, fn.def.name, fn.def.line, fn.file === sourceFile ? "EXTRACTED" : "INFERRED", "direct");
    }
  }

  // ── Strategy 6a′: a function named through its namespace (C++ `league::util::to_hex(x)`) ──
  if (!def && call.kind === "internal" && hasFunctionNamespaces(ctx, analysis.language)) {
    const fn = functionThroughNamespace(ctx, analysis, sourceSymbol, call, leafName, isQualified);
    if (fn && !(fn.file === sourceFile && fn.def.name === sourceSymbol)) {
      return mkLink(fn.file, fn.def.name, fn.def.line, fn.file === sourceFile ? "EXTRACTED" : "INFERRED", "direct");
    }
    const built = isQualified ? constructionThroughAlias(ctx, analysis, sourceSymbol, call, leafName) : null;
    if (built) return mkLink(built.file, built.symbol, built.line, "INFERRED", "constructor");
  }

  // ── Strategy 6b: a bare call into a file whose import shares its scope ──
  // Dot-sourcing / `Import-Module` (PowerShell), `source` (Bash) put the other
  // file's top-level functions in scope without naming them: `Write-Log "x"`
  // after `. ./lib/Common.ps1` is Common's `Write-Log`. Only for languages
  // that say so (`importsShareScope`) — a JS or Python module's names are in
  // scope only when imported by name — or by a wildcard (`from .jobs import *`),
  // which brings in what the module exports. Exactly one imported file may define it.
  const sharesScope = importsShareScope(analysis.language);
  // A textual include (`textualInclude`, COBOL `COPY`) puts the whole include closure's text in the file: its names are
  // the file's own. Exactly one file of the closure may define the name; two copied books defining it leave it unlinked.
  if (!def && !isQualified && !reference && call.kind === "internal" && textualInclude(analysis.language)) {
    const hit = includedDefinition(ctx, sourceFile, call.name);
    return hit ? mkLink(hit.file, hit.def.name, hit.def.line, "INFERRED", "import-file") : null;
  }
  if (!def && !isQualified && call.kind === "internal" && (sharesScope || analysis.imports.some(isWildcardImport))) {
    const hits = new Map<string, SymbolDef>();
    const declarations = sharesScope ? pluginFor(analysis.language)?.declarationExtensions : undefined;
    for (const imp of analysis.imports) {
      // A script it RUNS shares no names with it.
      if (imp.executes) continue;
      const wildcard = isWildcardImport(imp);
      if (!sharesScope && !wildcard) continue;
      // A language with module rules of its own (`use crate::util::pitch::*`) resolves a glob by them — not a
      // `self`/`super` path, which names the module holding the `use`, an inline block this pass cannot see.
      const ownResolver = wildcard && !sharesScope && !/^(?:self|super)(?:::|$)/.test(imp.source) ? pluginFor(analysis.language)?.resolveImport : undefined;
      const impFile = importPath(ctx, imp.source, sourceFile) ?? (ownResolver ? ownResolver(sourceFile, imp.source, undefined, importResolveContext(ctx)) : null);
      if (!impFile || impFile === sourceFile || hits.has(impFile)) continue;
      // A header declares what its same-stem files define (`helpers.h` → `helpers.cc`).
      if (declarations?.some((ext) => impFile.endsWith(ext))) {
        for (const body of definitionsBeside(ctx, impFile, declarations, call.name)) if (body.file !== sourceFile) hits.set(body.file, body.def);
      }
      // `use crate::util::pitch::*` into an inline module: the function a namesake in the file forced to carry its path.
      const inlineName = wildcard && !sharesScope ? importedItemNameIn(ctx, analysis, sourceFile, imp.source, call.name, impFile) : null;
      const d = (inlineName ? symbolIn(ctx, impFile, inlineName) : undefined) ?? symbolIn(ctx, impFile, call.name);
      if (!d && wildcard && !sharesScope) {
        // `from app.hub import *` where hub itself only star-imports `app.club`: the definition is where the chain ends.
        const through = starChainDefinition(ctx, impFile, call.name, 0, new Set([sourceFile]));
        if (through && !hits.has(through.file)) hits.set(through.file, through.def);
        continue;
      }
      if (!d || d.name.includes(".")) continue;
      if (wildcard && !sharesScope) {
        ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
        if (!starForwards(ctx.analysisByFile.get(impFile), inlineName && d.name === inlineName ? call.name : d.name)) continue;
      }
      hits.set(impFile, d);
    }
    if (hits.size === 1) {
      const [[file, d]] = [...hits];
      if (call.argKinds?.length && directCallMisfit(ctx, analysis, sourceFile, sourceSymbol, call, file!, d!)) return null;
      return mkLink(file!, d!.name, d!.line, "INFERRED", "import-file");
    }
  }

  // ── Strategy 6c: a bare call into the caller's package directory ──
  // Go's package is its directory: `normalizeEmbedding(e)` in embeddings.go is
  // the function embedding.go declares, no import involved. The compiler
  // forbids a second declaration, so one non-test hit is the definition.
  if (!def && !isQualified && call.kind === "internal" && pluginFor(analysis.language)?.directoryScope) {
    const hit = directoryFunction(ctx, analysis, sourceFile, call.name);
    if (hit) return mkLink(hit.file, hit.def.name, hit.def.line, "EXTRACTED", "direct");
  }

  // ── Strategy 6d: a bare call an import puts in scope by name ──
  // Go `import . "x/util"` then `Helper(1)`, Elixir `import League.Rules` then
  // `offside(x)`, a Dart import or `part` (`ImportInfo.inScope`). After the
  // caller's own package: Go's unexported namesake there is the one it means.
  if (!def && !isQualified && !reference && call.kind === "internal") {
    const hit = inScopeMember(ctx, analysis, call.name);
    if (hit) return mkLink(hit.file, hit.def.name, hit.def.line, hit.named ? "EXTRACTED" : "INFERRED", "import-file");
    // A bare `Match(3)` under a single-type or brace import (`import a.b.Match`) in a file with no wildcard import: the class
    // the import names, as the in-scope step links it beside a wildcard.
    const bound = boundImportClass(ctx, analysis, call.name);
    if (bound) return mkLink(bound.file, bound.def.name, bound.def.line, "EXTRACTED", "import-file");
  }

  // ── Strategy 6d2: a procedure the project's global scope holds ──
  // A VB6 standard module's `Public Sub LogIt` and a VB.NET `Module`'s member are callable from any file of the
  // project, bare or through the module's name (`FileAnalysis.projectGlobals`), when no scope of the caller answers.
  if (!def && !reference && !call.withMember && call.kind === "internal" && analysis.projectId !== undefined) {
    const hit = projectGlobalMember(ctx, analysis, sourceSymbol, isQualified ? (parts.length === 2 ? parts[0]!.trim() : null) : "", leafName, call.line);
    if (hit) return mkLink(hit.file, hit.symbol, hit.line, "INFERRED", "direct");
  }

  // ── Strategy 6e: a bare call of a function-like macro (`#define for_each_club(c, l) …`) ──
  // After every real function: a macro is only what a call falls back on when no function of the name is in scope,
  // and only through the file itself or the headers it includes (`importsShareScope`) — never by name project-wide.
  if (!def && !isQualified && !reference && call.kind === "internal") {
    const hit = macroDefinition(ctx, analysis, sourceFile, call.name);
    if (hit) return mkLink(hit.file, call.name, hit.macro.line, hit.file === sourceFile ? "EXTRACTED" : "INFERRED", hit.file === sourceFile ? "direct" : "import-file");
  }

  // ── Strategy 7: Unique global definition (heuristic) ──
  // Qualified internal call whose receiver type we can't track
  // (`parser.tokenize()`): if exactly one file in the whole project defines the
  // leaf, link it. Uniqueness is the guard — on large projects common names are
  // never unique. Note stdlib-shaped names (ALL_BUILTIN_MEMBERS) never qualify,
  // however unique the app-side definition.
  if (!def && call.kind === "internal" && isQualified) {
    // Trimmed: multiline chains leave whitespace in extracted call names.
    const head = parts[0]!.trim();
    // Plain identifier receivers only (`processor.run`, `tracker?.done`) — an
    // indexed/call receiver (`signatures[0].getReturnType`) yields an element
    // of unknown type, where a unique-name match is usually coincidence.
    const isPlainReceiver = /^[\w$]+\??$/.test(head);
    if (isPlainReceiver && head !== "this" && head !== "self" && head !== "Self" && !ALL_BUILTIN_MEMBERS.has(leafName) && !manifestFor(analysis.language as Language)?.untypedReceiverMembers?.includes(leafName)) {
      const entry = leafEntryFor(leafCatalog.get(leafName), sourceFile, analysis.language);
      // An imported crate/project can unique-name-blind to a candidate it holds
      // (`use league::*` still reaches a method the glob did not list). Same-project
      // crateOk is only for languages that bind through crate paths (`pathCallTypesNeedScope`:
      // Rust): a Dart/C#/JS file that imports one sibling must not open every unique
      // namesake in the sub-project. A directory-scoped language's module is one project
      // the same way (`packageScoped`).
      const crateOk = !!entry && importedCrateProjectsOf(analysis, ctx).has(entry.projectId)
        && (entry.projectId !== analysis.projectId || !!manifestFor(analysis.language as Language)?.pathCallTypesNeedScope);
      if (entry && isSafeHeuristicTarget(entry, sourceFile, analysis.projectId, { allowCrossProject: crateOk }) &&
        // A method of a class inside an anonymous namespace is its file's own: no other file reaches it by name.
        !(entry.def.name.includes(".") && ctx.classAt.get(memberKey(entry.file, entry.def.name.split(".")[0]!))?.fileLocal) &&
        // A private method is its class's own (and its companion's, in its file): another file's call of the name is coincidence
        // — unless that file declares the class too (a C# partial class).
        !(entry.def.privateMember && entry.def.name.includes(".") && !ctx.classAt.has(memberKey(sourceFile, entry.def.name.split(".")[0]!)))) {
        // Receiver-type contradiction veto: when the receiver's DECLARED type
        // is known (typed local / parameter / field) and names neither the
        // candidate's class nor its file, the unique-name match is coincidence
        // — `existing.setStartDate()` on an `Account` local must not bind
        // `SponsorEntity.setStartDate` however unique that setter is. (If the
        // declared type HAD resolved to a file defining the method, Strategy 2
        // would have linked it before reaching here.)
        // The call's own statement of its receiver (`Printexc.to_string` on
        // the OCaml module `Printexc`, a container lookup) counts first.
        // A builtin one (`String`) normalizes to nothing, and contradicts any
        // app class all the more: it is kept as written.
        // The head's declared type is the receiver's only when the method is called on the head. On a chain
        // (`club.league.relegate`) the receiver is what the chain types to: a library type contradicts any
        // project member, while a project type that lacks the member does not — a Dart `extension … on` it, read
        // as a class of its own, may serve it. A chain the linker cannot type keeps the head's type as before.
        const chainType = parts.length > 2 && !call.receiverType ? chainReceiverType(ctx, analysis, sourceFile, sourceSymbol, call) : null;
        const declared = (call.receiverType ? receiverTypeName(call.receiverType, analysis.language) || call.receiverType : null)
          ?? (chainType ? (chainType.project ? null : chainType.name) : receiverCutName(analysis, call) ? null : receiverDeclaredType(ctx, analysis, sourceSymbol, head.replace(/\?$/, ""), parts.length > 2));
        // A receiver declared with a library's or the language's own type (`absl::string_view`, `String`) names no
        // class the typed strategies read: the project's unique method of the leaf is a namesake.
        const libraryDeclared = declared === null && parts.length === 2 && !call.receiverType && !receiverCutName(analysis, call) &&
          !!receiverDeclaredLibrary(ctx, analysis, sourceSymbol, head.replace(/\?$/, ""), call);
        const tgtClass = entry.def.name.includes(".") ? entry.def.name.split(".")[0]! : null;
        const declEntry = declared ? classEntryFor(classCatalog.get(declared), sourceFile) : undefined;
        // An extension method is called on a type that does not declare it
        // (`footer.AddStaticRowElement()` → a static `this BandBase band`
        // method): the receiver's type cannot contradict it.
        // A call on a class the project declares (`ClubMailer.with(…)`) is that class's: another class's
        // method of the name is coincidence (a member the class has would have linked by class name).
        // Only the class the method is called on: `PlayerService.instance.sync()` is called on what `instance` holds, which
        // an extension of another name may serve.
        const headEntry = /^[A-Z]/.test(head) ? classEntryFor(classCatalog.get(head), sourceFile) : undefined;
        const classHead = !!headEntry && parts.length === 2 && extensionFamily(headEntry.file) === extensionFamily(sourceFile) && !shadowedLocally(ctx, analysis, sourceSymbol, head);
        // A capitalized two-part call whose head is no project class (`MaterialApp.router`, `HttpClient.get`)
        // is a library type: a unique project method of the leaf is coincidence.
        const libraryClassHead = !headEntry && /^[A-Z]/.test(head) && parts.length === 2 && !shadowedLocally(ctx, analysis, sourceSymbol, head);
        // Where a capitalized name is a constant looked up lexically (`lexicalConstants`: Ruby `I18n.t`),
        // one no class or module of the project spells is a library's: its methods are never a project
        // method of the same name.
        const foreignConstant = !headEntry && /^[A-Z]/.test(head) && !!manifestFor(analysis.language as Language)?.lexicalConstants &&
          !projectConstantNames(ctx).has(head) && !shadowedLocally(ctx, analysis, sourceSymbol, head);
        // Where classes bind only through the file's evidence (`classNamesByEvidence`), a class head that
        // Strategy 4 refused is not found again by its method's name being unique.
        // A module written as a lowercase receiver that no class of the project is (`modulesAsReceivers`) is a
        // library's: its functions are never a project function of the same leaf.
        const foreignModule = !!manifestFor(analysis.language as Language)?.modulesAsReceivers && parts.length === 2 &&
          !classEntryFor(classCatalog.get(head), sourceFile);
        const evidenceRefused = classHead && !!manifestFor(analysis.language as Language)?.classNamesByEvidence;
        // A receiver declared as the library class a single-type import names (`import org.thirdparty.Club;`) is no
        // project class of that simple name, whatever unique member the project's namesake declares.
        const importedLibraryType = !!declared && importedLibraryClassIn(ctx, analysis, declared);
        // A class written through a namespace or package that is no project's (`System.IO.File.Exists`) is that
        // library's, never the project's namesake `File`. A head that is a value (a local, a parameter, or a receiver
        // with a declared type) is no namespace: `x.Player.Transfer` keeps the type its property is named after.
        const qualifiedAway = !!tgtClass && parts.length >= 3 && parts[parts.length - 2] === tgtClass && !parts.some((p) => p.includes("(")) &&
          declared === null && !shadowedLocally(ctx, analysis, sourceSymbol, head) &&
          qualifiedElsewhere(ctx, entry.file, parts.slice(0, -1).join("."), tgtClass, sourceFile, analysis);
        const contradicted = foreignModule || (libraryDeclared && !ctx.extensionMethods.has(`${entry.file}\0${entry.def.name}`)) || evidenceRefused || libraryClassHead || importedLibraryType || qualifiedAway || (classHead && head !== tgtClass && !ctx.extensionMethods.has(`${entry.file}\0${entry.def.name}`)) ||
          declared !== null && declared !== tgtClass &&
          !(declEntry && declEntry.count === 1 && declEntry.file === entry.file) &&
          !ctx.extensionMethods.has(`${entry.file}\0${entry.def.name}`);

        // Evidence gate: uniqueness alone still magnets every stdlib-shaped
        // leaf in the repo onto the one app definition (`x.stream().toList()`
        // → the sole app-defined `toList`; `ex.getMessage()` → some enum's
        // `getMessage`), poisoning blast radius and the component graph with
        // fully-connected phantom fan-in. Require the target file to be
        // plausibly in scope: imported by this file, or in the same directory
        // (same package/module — needs no import in Java/Kotlin/Go). Files
        // whose imports resolve to nothing local keep the old behavior:
        // import-blind ecosystems (CodeIgniter PHP autoloading) carry no
        // evidence either way, so the gate would only destroy recall there.
        // A non-path import of the candidate's crate/project is the same for this
        // guess: a glob or re-export that did not name the candidate still reaches
        // that crate, and a namesake in a crate the file did not import is not taken.
        // Same-stem imports count as evidence too: C/C++ includes name
        // `User.h` while the method body lives in `User.cpp`.
        const sameDir = sameDirectory(entry.file, sourceFile);
        // The disjunction below used to be one condition emitting one link.
        // Its two halves are not equally trustworthy: `evidenced` has a reason
        // to believe the target (same directory, or the file is actually
        // imported), while the import-blind branch has only the absence of
        // contrary evidence. They are split here so the artifact can tell them
        // apart and `lsp:compare` can judge them separately — the weaker branch
        // is the obvious first candidate to drop if it turns out to cost more
        // in conflicts than it earns in recall.
        // Where locals carry no declared type, the receiver's own name may state
        // its class, or end it (`match_report.close!` → `MatchReport`,
        // `api.addScore` on a `ScoreApi`). The receiver is the segment right before
        // the method: in `club.league.relegated?` it is `league`, and `club` names
        // nothing about the value `relegated?` is called on.
        const receiverName = receiverSegment(parts[parts.length - 2]!.replace(/\(.*$/s, ""));
        const namedType = tgtClass && /^[\w$]+$/.test(receiverName) ? manifestFor(analysis.language as Language)?.typeNamedByReceiver?.(receiverName) : null;
        const evidenced =
          sameDir ||
          importsFile(analysis, entry.file, ctx) ||
          importedStemsOf(analysis, ctx).has(fileStem(entry.file)) ||
          (!!namedType && tgtClass!.split(/::|\./).pop()!.endsWith(namedType));
        // A free function is reached through a receiver only when the receiver
        // is its module: `Math.round`, `monkeypatch.setattr` or a `path` local's
        // `read_bytes` never call the project's `round` / `setattr` / `read_bytes`.
        // A receiver that is itself a call's result (`time.Unix().In`) has a type
        // only its declared return could say; Strategy 2 followed that and failed,
        // so a match by name alone needs the target to be in scope.
        const callReceiver = parts.slice(1, -1).some((p) => p.includes("("));
        // Where a package-level function is no member of any value (`packageScoped`), the leaf after a call's `)`
        // (`club.Make().Create`) is a member of that result: a function of the package is never it.
        const freeTargetVetoed = tgtClass === null && (!moduleReceiver(analysis, head.replace(/\?$/, ""), entry.file, ctx) || (callReceiver && packageScoped(analysis.language)));
        // An element read (Swift: `app.buttons[0].tap`) has the type of the declared element, which the typed
        // strategies read: a match by the method's name alone is never taken for it.
        const elementRead = !!call.receiverIsElement;
        // A receiver that is a package no project directory holds (`strings.Cut`,
        // `builder.Select().From` on an imported query builder): its values are
        // that package's types, never a project method of the same name.
        const foreignPackage = packageScoped(analysis.language) && headNamesForeignPackage(analysis, head.replace(/\?$/, ""), ctx);
        // Where a method belongs to its package, a value another module made is never a project
        // value: a chain through a call no project file defines (`c.Response().Header` on a web
        // framework's context), or a local initialized by a foreign package's function or by
        // such a call (`rec := httptest.NewRecorder()`, `resp := (*c).Response()`).
        const foreignValue = packageScoped(analysis.language) && (
          callsOutside(parts.slice(0, -1), analysis, ctx) ||
          (findEnclosingCallable(ctx, analysis, sourceSymbol)?.localTypes ?? []).some((l) => {
            const from = l.name === head ? l.from?.split(".") : undefined;
            return !!from && from.length > 1 &&
              ((from.length === 2 && headNamesForeignPackage(analysis, from[0]!, ctx)) || callsOutside(from, analysis, ctx));
          }));
        // A receiver the plugin says is bound to a value of no stated type (a block parameter) has no
        // type for the name to match: the only definition of the leaf is coincidence — unless the
        // parameter is named exactly for the target's class (`|match_report|` → `MatchReport`).
        const untypedReceiver = !(namedType && tgtClass!.split(/::|\./).pop() === namedType) &&
          !!findEnclosingCallable(ctx, analysis, sourceSymbol)?.untypedLocals?.includes(head.replace(/\?$/, ""));
        // A lowercase receiver nothing types links by name only where the file shows the target's class.
        const blindToClass = !!manifestFor(analysis.language as Language)?.untypedReceiverNeedsClassInSight && !!tgtClass && declared === null &&
          !call.receiverType && parts.length === 2 && /^[a-z_$]/.test(head) && !classInSight(ctx, analysis, tgtClass, entry.file, receiverName) &&
          // A receiver named for the class (`clubFixture` of a `ClubFixture`) states its type.
          !(namesClass(tgtClass.split(/::|\./).pop()!, receiverName));
        // A path call's type no import or written path reaches (`pathCallTypesNeedScope`) is a namesake or a guess.
        const outOfScope = !!tgtClass && isPathCall(analysis, call) && !pathCallInScope(ctx, analysis, sourceFile, call, tgtClass, entry.file);
        if (!elementRead && !untypedReceiver && !blindToClass && !outOfScope && !contradicted && !foreignConstant && !freeTargetVetoed && !foreignPackage && !foreignValue && (evidenced || (!callReceiver && (importsNothing(analysis, ctx) || crateOk))) &&
          // A receiver the linker types (a local typed by its initializer, a chain through declared
          // members) that does not declare the member: never another class's member of the name.
          !(tgtClass && receiverTypeRefuses(ctx, analysis, sourceFile, sourceSymbol, call, leafName, { file: entry.file, symbol: entry.def.name })) &&
          // A receiver whose chain passes through a library's type (`in.AsOf.Truncate()` on a `time.Time` field): no project
          // member of the name is its.
          !receiverFromLibrary(ctx, analysis, sourceFile, sourceSymbol, call, tgtClass ?? undefined)) {
          return mkLink(
            entry.file,
            entry.def.name,
            entry.def.line,
            "AMBIGUOUS",
            evidenced ? "unique-global" : "unique-global-blind",
          );
        }
      }
    }
  }

  // ── Strategy 8: Generic type-argument reference ──
  // A call carrying a generic type argument references that type:
  // `_context.Set<Entities.Account>()`, `modelBuilder.Entity<Entities.Account>()`,
  // `mapper.Map<AccountDto>(…)`, `new BulkImportResult<ExternalKey>(…)`. The
  // dependency is on the type argument's definition — exactly what LSP resolves
  // these call sites to. The arg's namespace qualifier (`Entities.Account`)
  // disambiguates same-named types (entity vs. EF-scaffold duplicate) by
  // matching its segments against the candidate file's path.
  if (!def) {
    const tm = call.name.match(/<\s*([A-Za-z_][\w.]*)/);
    if (tm) {
      const arg = tm[1]!;
      const typeName = arg.slice(arg.lastIndexOf(".") + 1);
      const entry = classEntryFor(classCatalog.get(typeName), sourceFile);
      // `count === 1` (globally unique class) is the guard. When several files
      // define the type (a Domain entity AND its EF-scaffold duplicate), the
      // correct binding depends on real type resolution / which `using` is in
      // scope — guessing produces false edges, so leave those to the LSP layer.
      // A bare type argument a single-type import brings in from a library (`List` under `import java.util.List`) is that
      // library's class, never a project namesake.
      const libraryArgument = arg === typeName && importedLibraryClassIn(ctx, analysis, typeName);
      if (entry && !libraryArgument && isSafeHeuristicTarget(entry, sourceFile, analysis.projectId, { allowCrossProject: true }) && !unboundAcrossModules(ctx, analysis, typeName, entry.file)) {
        return mkLink(entry.file, entry.ctorSymbol ?? typeName, entry.ctorLine ?? entry.classLine, "INFERRED", "type-argument");
      }
    }
  }

  // A module's own binding of a factory's result (`export const warmup = makeWarmup({ async run() {…} })`), called by that
  // name: the export is no function, and the `warmup.run` members of its literal do not make it one — the call reaches
  // the factory, as it does when the literal has no members.
  if (def && call.kind === "internal" && !reference && !call.name.includes(".") && targetFile === sourceFile && !call.via) {
    const factoryName = analysis.exports.find((e) => e.name === def!.name && e.factoryOf && e.line === def!.line)?.factoryOf;
    const source = factoryName ? importOfFactory(analysis, factoryName) : undefined;
    if (factoryName && source && !functionNameIndex(analysis).names.has(def.name) && !ctx.classAt.has(memberKey(sourceFile, def.name))) {
      const viaFactory = viaFactoryLink((c) => resolveCallToDefinitionBody(sourceFile, sourceSymbol, c, analysis, ctx, reference), call, factoryName, source);
      if (viaFactory) return viaFactory;
    }
  }
  // The same for a binding the module does not export (`const warmup = makeWarmup({…}); … warmup()`).
  if (!def && call.kind === "internal" && !reference && !call.name.includes(".") && targetFile === sourceFile && !call.via && !call.member) {
    const bound = localFactoryBinding(analysis, sourceSymbol, call.name);
    const viaFactory = bound && viaFactoryLink((c) => resolveCallToDefinitionBody(sourceFile, sourceSymbol, c, analysis, ctx, reference), call, bound.factory, bound.source);
    if (viaFactory) return viaFactory;
  }
  if (!def) return null;

  // Default path: a definition matched by exact name in the resolved target file.
  // For cross-file calls the confidence inherits from the call's import-side classification;
  // for same-file internal calls the symbol is directly visible — EXTRACTED.
  const linkConfidence: Confidence | undefined =
    call.kind === "cross-file"
      ? call.confidence
      : (call.kind === "internal" ? "EXTRACTED" : undefined);

  const link: SymbolLink = {
    sourceFile,
    sourceSymbol,
    sourceLine: call.line,
    callName: call.name,
    targetFile,
    targetSymbol: def.name,
    targetLine: def.line,
    strategy: defStrategy,
    relation: relationForStrategy(defStrategy),
  };
  if (linkConfidence) link.confidence = linkConfidence;
  // A bare name where members need no `self.`, called in a class with an ancestor or mixin the project does not
  // declare: that ancestor may define it, so a definition found outside the class is a guess.
  if (link.confidence === "EXTRACTED" && !isQualified && !reference && !pluginFor(analysis.language)?.explicitSelfMembers) {
    const owner = callerClass(ctx, analysis, sourceSymbol, call.line);
    // The class's own member, and a class constructed by its name, are what they are whatever the ancestors hold.
    const own = targetFile === sourceFile && (def.name.startsWith(`${owner}.`) || memberClassOf(ctx, targetFile, def) === owner);
    if (owner && !own && !ctx.classAt.has(memberKey(targetFile, def.name)) && unseenAncestor(ctx, owner, sourceFile)) {
      link.confidence = "INFERRED";
    }
  }
  // Several trait impls share the bare name: file order picked one; the call cannot tell them apart.
  if (def.traitAmbiguous) link.confidence = "AMBIGUOUS";
  return reference ? link : constructionLink(link, call, ctx);
}

/** Whether a class, its bases or the modules they mix in name one the project does not declare (`class X < UnseenBase`). */
function unseenAncestor(ctx: LinkContext, className: string, classFile: string, seen = new Set<string>()): boolean {
  const key = memberKey(classFile, className);
  if (seen.has(key) || seen.size > MAX_BASE_DEPTH * 4) return false;
  seen.add(key);
  const cls = ctx.classAt.get(key);
  if (!cls) return false;
  const project = ctx.projectOf.get(classFile) ?? "root";
  const supertypes = [cls.extends, ...(cls.mixins ?? []).filter((m) => m.kind !== "extend" && !m.injectedOnly).map((m) => m.name)];
  for (const written of supertypes) {
    const name = bareClassName(written);
    if (!name) continue;
    const file = locateClass(ctx, name, classFile, project);
    if (!file || unseenAncestor(ctx, declaredTypeName(ctx, file, name), file, seen)) return true;
  }
  return false;
}

type MkLink = (
  targetFile: string,
  targetSymbol: string,
  targetLine: number,
  confidence: Confidence,
  strategy: SymbolLinkStrategy,
) => SymbolLink;

/** Receiver heads that name the parent class's implementation (`super.foo()`, PHP `parent::foo()`, C# `base.Foo()`). */
const SUPER_HEADS: ReadonlySet<string> = new Set(["super", "parent", "base", "MyBase"]);

/**
 * A call whose name keeps only the last names of a path of values (`CallInfo.receiverCut`) in a language whose
 * paths of values never name a type (`valuePathsNameNoType`): the name guess has no class to find in it.
 */
function cutNameNamesNoType(analysis: FileAnalysis, call: CallInfo): boolean {
  return !!call.receiverCut && !!manifestFor(analysis.language as Language)?.valuePathsNameNoType;
}

/**
 * The call names only the last names of its receiver (`items[0].league.markTable(` read as `league.markTable`), in a
 * language whose names otherwise spell the receiver from its head: the first name is then no binding the caller has —
 * not its field, module binding, local or parameter of that name — and nothing types the receiver.
 */
function receiverCutName(analysis: FileAnalysis, call: CallInfo): boolean {
  return !!call.receiverCut && !!pluginFor(analysis.language)?.callPathsFromHead;
}

/**
 * DECLARED type of `head` as visible from `sourceSymbol`: a typed local of the
 * enclosing callable, one of its parameters, or a property of the enclosing
 * class. Null when nothing declares it — dynamic receivers stay heuristic.
 */
function receiverDeclaredType(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceSymbol: string,
  head: string,
  /** The call goes through fields or calls off the head (`a.b.m()`), not straight to a method of it (`a.m()`). */
  chained = false,
): string | null {
  const lang = analysis.language;
  /** Prefer a written namespace path (`lib::Twin`) over the bare leaf so unique-global cannot match a namesake. */
  const asDeclared = (type: string | null | undefined): string | null => {
    if (!type) return null;
    const bare = receiverTypeName(type, lang);
    const path = bare ? writtenTypePath(type, bare, lang) : null;
    if (path) return path;
    if (bare && type.includes(".")) {
      const dotted = new RegExp(`(?:^|[^\\w.])((?:[A-Za-z_]\\w*\\.)+${escapeRegex(bare)})(?![\\w.])`).exec(type)?.[1];
      if (dotted) return dotted;
    }
    return bare;
  };
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  if (callable) {
    const local = callable.localTypes?.find((l) => l.name === head);
    // A soft local types the calls on it, but never vetoes the name guess a chain off it falls back to.
    if (local) return local.soft && chained ? null : asDeclared(local.typePath ?? local.type);
    const param = callable.params?.find((p) => p.name === head);
    if (param?.type) return asDeclared(param.typePath ?? param.type);
  }
  const dot = sourceSymbol.indexOf(".");
  if (dot > 0) {
    const cls = analysis.classes.find((c) => c.name === sourceSymbol.slice(0, dot));
    const prop = cls?.properties?.find((p) => p.name === head);
    if (prop?.type) return asDeclared(prop.type);
  }
  return null;
}

/** Declared types that stand for any value (a dynamic or inferred receiver): never a library's type. */
const DYNAMIC_TYPES: ReadonlySet<string> = new Set(["any", "Any", "unknown", "object", "Object", "this", "Self", "self", "var", "auto", "dynamic", "id", "nullptr", "null", "undefined", "void", "Void", "None", "nil"]);

/** The simple names of the type aliases the project declares, built once per run. */
function aliasNameSet(ctx: LinkContext): Set<string> {
  return (ctx.aliasNames ??= new Set(ctx.analyses.flatMap((a) => (a.typeAliases ?? []).map((t) => t.name.split(/::|\./).pop()!))));
}

/**
 * The leaf of the type `head` is DECLARED with where that type is a library's or the language's own: a builtin
 * the plugin lists (`String`, `string_view`) that no project class, alias or typedef spells. Such a receiver
 * dispatches to that type, so a project method of the called name is a namesake, never its.
 */
function receiverDeclaredLibrary(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, head: string, call: CallInfo): string | null {
  // Of several overloads of the caller's name, the one whose span holds the call declares the head; none that does, no fact.
  const dotAt = sourceSymbol.indexOf(".");
  const named = functionsNamed(ctx, analysis).get(sourceSymbol);
  const spelled: FunctionRow[] = named ?? (dotAt > 0
    ? analysis.classes.filter((c) => c.name === sourceSymbol.slice(0, dotAt)).flatMap((c) => c.methods ?? []).filter((m) => m.name === sourceSymbol.slice(dotAt + 1))
    : []);
  const holding = spelled.length > 1 ? spelled.filter((f) => f.line <= call.line && call.line <= f.endLine) : spelled;
  if (holding.length !== 1) return null;
  const callable = holding[0]!;
  let raw: string | undefined;
  const local = callable?.localTypes?.find((l) => l.name === head);
  if (local) raw = local.soft ? undefined : local.type;
  else {
    const param = callable?.params?.find((p) => p.name === head);
    if (param) raw = param.typeAsWritten ?? param.type ?? undefined;
    else {
      const dot = sourceSymbol.indexOf(".");
      raw = dot > 0 ? analysis.classes.find((c) => c.name === sourceSymbol.slice(0, dot))?.properties?.find((p) => p.name === head)?.type ?? undefined : undefined;
    }
  }
  if (!raw || receiverTypeName(raw, analysis.language)) return null;
  const leaf = raw.replace(/<.*$/s, "").replace(/\b(?:const|volatile|mutable|static|constexpr|struct|class|typename)\b/g, "").replace(/[&*?!\s]+/g, "").split(/::|\./).pop() ?? "";
  if (!/^[A-Za-z_$][\w$]*$/.test(leaf) || DYNAMIC_TYPES.has(leaf) || !isBuiltinType(leaf, analysis.language as Language)) return null;
  if (ctx.classCatalog.has(leaf)) return null;
  const aliases = aliasNameSet(ctx);
  return aliases.has(leaf) ? null : leaf;
}

type FunctionRow = FileAnalysis["functions"][number];
/**
 * The file's functions by name, in list order: one lookup per call, not a scan. Built on first use per file
 * and kept for the run: the linker never edits `functions` (the edits that touch it all run before linking).
 */
function functionsNamed(ctx: LinkContext, analysis: FileAnalysis): Map<string, FunctionRow[]> {
  const memo = (ctx.memos.functionsByName ??= new Map());
  let by = memo.get(analysis.filePath);
  if (!by) {
    by = new Map<string, FunctionRow[]>();
    for (const f of analysis.functions) {
      const list = by.get(f.name);
      if (list) list.push(f);
      else by.set(f.name, [f]);
    }
    memo.set(analysis.filePath, by);
  }
  return by;
}

/**
 * The callable of `sourceSymbol` the call sits in: of several functions spelling one name (a minified file's `i`), the one whose
 * span holds the call (by column on a shared line), else the first, as `findEnclosingCallable`.
 */
function callableHolding(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, call: CallInfo): FunctionRow | null {
  const named = functionsNamed(ctx, analysis).get(sourceSymbol);
  if (named && named.length > 1) {
    const { sorted, maxEnd } = namesakesByPosition(ctx, analysis, sourceSymbol, named);
    const col = call.column;
    // The last namesake starting at or before the call, then back until one holds it; no earlier one can once
    // the furthest end so far lies before the call (a flat run of minified namesakes stops at once).
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]!.line <= call.line) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0 && maxEnd[i]! >= call.line; i--) {
      const f = sorted[i]!;
      const holds = (f.line < call.line || col === undefined || f.column === undefined || f.column <= col)
        && (call.line < f.endLine || col === undefined || f.endColumn === undefined || col < f.endColumn) && call.line <= f.endLine;
      if (holds) return f;
    }
  }
  return findEnclosingCallable(ctx, analysis, sourceSymbol);
}

/** The namesakes of one function name ordered by start (line, column; list order on a tie), with the furthest end line up to each. */
function namesakesByPosition(
  ctx: LinkContext,
  analysis: FileAnalysis,
  name: string,
  named: FunctionRow[],
): { sorted: FunctionRow[]; maxEnd: number[] } {
  const memo = (ctx.memos.namesakesByPosition ??= new Map<string, { sorted: FunctionRow[]; maxEnd: number[] }>());
  const key = `${analysis.filePath}\0${name}`;
  let hit = memo.get(key);
  if (!hit) {
    const sorted = named
      .map((f, i) => ({ f, i }))
      .sort((x, y) => x.f.line - y.f.line || (x.f.column ?? 0) - (y.f.column ?? 0) || x.i - y.i)
      .map((x) => x.f);
    const maxEnd: number[] = [];
    let m = 0;
    for (const f of sorted) maxEnd.push((m = Math.max(m, f.endLine)));
    hit = { sorted, maxEnd };
    memo.set(key, hit);
  }
  return hit;
}

/** The FunctionInfo for `sourceSymbol` — a top-level function or a `Class.method`; of overloads, the one holding `line` when given. */
function findEnclosingCallable(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceSymbol: string,
  line = ctx.callAt?.symbol === sourceSymbol ? ctx.callAt.line : undefined,
): FileAnalysis["functions"][number] | null {
  const fn = functionsNamed(ctx, analysis).get(sourceSymbol)?.[0];
  if (fn) return fn;
  const dot = sourceSymbol.indexOf(".");
  if (dot > 0) {
    const method = classMethodsNamed(ctx, analysis).get(sourceSymbol.slice(0, dot))?.get(sourceSymbol.slice(dot + 1));
    if (method) {
      if (line !== undefined && (line < method.line || line > method.endLine)) {
        const own = methodOverloads(ctx, analysis).get(sourceSymbol)?.find((m) => m.line <= line && line <= m.endLine);
        if (own) return own;
      }
      return method;
    }
  }
  return null;
}

/** The methods of one `Class.method` spelling declared more than once (overloads; a class and its companion), built once per file. */
function methodOverloads(ctx: LinkContext, analysis: FileAnalysis): Map<string, FunctionRow[]> {
  const memo = (ctx.memos.methodOverloads ??= new Map());
  let by = memo.get(analysis.filePath);
  if (!by) {
    by = new Map();
    const seen = new Map<string, FunctionRow[]>();
    for (const c of analysis.classes) {
      for (const m of c.methods) {
        const key = `${c.name}.${m.name}`;
        const list = seen.get(key);
        if (list) list.push(m);
        else seen.set(key, [m]);
      }
    }
    for (const [k, v] of seen) if (v.length > 1) by.set(k, v);
    memo.set(analysis.filePath, by);
  }
  return by;
}

/**
 * The file's classes by name, each with its methods by name (the first of a name; the twins of a class name, such
 * as a class and its companion object, add the methods only they declare): one lookup per call instead of a scan of every method of the class — a class of
 * thousands of methods made each call cost the class. Built on first use per file; the linker never edits
 * `classes` or their methods.
 */
function classMethodsNamed(ctx: LinkContext, analysis: FileAnalysis): Map<string, Map<string, FunctionRow>> {
  const memo = (ctx.memos.classMethodsByName ??= new Map());
  let by = memo.get(analysis.filePath);
  if (!by) {
    by = new Map();
    for (const c of analysis.classes) {
      // A twin of the name (a class and its companion object, a partial class's other part) adds the methods only it declares.
      let methods = by.get(c.name);
      if (!methods) by.set(c.name, (methods = new Map<string, FunctionRow>()));
      for (const m of c.methods) if (!methods.has(m.name)) methods.set(m.name, m);
    }
    memo.set(analysis.filePath, by);
  }
  return by;
}

/**
 * What a call written through a whole-module import reaches when its dotted name walks further modules
 * (`import league` … `league.cup.draw.pick()`, `import league._make` … `league._make.s()`): the called
 * name as the last module the path names defines, aliases or forwards it. Null when the path is not
 * modules down to one name (a class member, a value's attribute) — other strategies read those.
 */
function dottedModuleMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  parts: string[],
  entry: string | null,
): ForwardedDefinition | null {
  // The binding the call is written on: the package (`league`) or the module path imported whole.
  const bound = analysis.imports
    .flatMap((i) => i.source === call.target && i.isNamespace && !i.isType ? i.specifiers.filter((s) => call.name.startsWith(`${s}.`)) : [])
    .sort((a, b) => b.length - a.length)[0];
  if (!bound || shadowedLocally(ctx, analysis, sourceSymbol, bound.split(".")[0]!)) return null;
  const rest = parts.slice(bound.split(".").length);
  const leaf = rest[rest.length - 1];
  if (!leaf) return null;
  let module = entry;
  if (rest.length > 1) {
    const source = `${call.target}${call.target!.endsWith(".") ? "" : "."}${rest.slice(0, -1).join(".")}`;
    const ownResolver = pluginFor(analysis.language)?.resolveImport;
    const sub = ownResolver ? ownResolver(sourceFile, source, leaf, importResolveContext(ctx)) : resolveTarget(source, sourceFile, ctx.filePathMap);
    // Only a file that IS that module — named so, or the entry of a directory named so.
    const name = rest[rest.length - 2]!;
    if (!sub || sub === sourceFile || !(sub.slice(sub.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "") === name || sub.split("/").at(-2) === name)) return null;
    module = sub;
  }
  if (!module || module === sourceFile) return null;
  const hit = definitionIn(ctx, module, leaf, 0, new Set());
  return hit && !hit.namespace ? hit : null;
}

/** Longest chain of re-exports followed to a definition. */
const MAX_REEXPORT_DEPTH = 5;

/**
 * The top-level definition of `name` that `file` forwards through its
 * re-exports (`export { x } from "./x"`, `export * from "./x"`, Python
 * `from .x import *`), followed through further barrels. Two re-exports
 * leading to different definitions decide nothing.
 */
function forwardedDefinition(
  ctx: LinkContext,
  file: string,
  name: string,
  depth: number,
  seen: Set<string>,
): ForwardedDefinition | null {
  // A lookup that starts here with nothing seen is a function of (file, name): every caller hands a fresh set and drops it.
  if (depth !== 0 || seen.size !== 0) return forwardedDefinitionUncached(ctx, file, name, depth, seen);
  const memo = (ctx.memos.forwarded ??= new Map());
  const key = `${file}\0${name}`;
  const known = memo.get(key);
  if (known !== undefined) return known;
  const found = forwardedDefinitionUncached(ctx, file, name, depth, seen);
  memo.set(key, found);
  return found;
}

function forwardedDefinitionUncached(
  ctx: LinkContext,
  file: string,
  name: string,
  depth: number,
  seen: Set<string>,
): ForwardedDefinition | null {
  if (depth > MAX_REEXPORT_DEPTH || seen.has(file)) return null;
  seen.add(file);
  const aliased = aliasedDefinition(ctx, file, name, depth, seen);
  if (aliased) return aliased;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const exports = ctx.analysisByFile.get(file)?.exports ?? [];
  let found: ForwardedDefinition | null = null;
  for (const e of exports) {
    // `export *` never carries a module's default export.
    if (e.kind !== "re-export" || (e.name !== name && e.name !== "*") || (e.name === "*" && name === "default")) continue;
    const inner = e.name === "*" ? name : e.sourceName ?? name;
    let hit: ForwardedDefinition | null;
    if (!e.source) {
      // `import { fitPads } from "./pads"; export { fitPads };` — the name is the import's.
      if (e.name === "*") continue;
      // `export { Club as Squad }`: the module's own declaration, not the export row that renames it.
      const own = e.sourceName ? symbolIn(ctx, file, inner) : undefined;
      hit = own && own.name === inner && !own.reexport ? { file, def: own } : importedDefinition(ctx, file, inner, depth + 1, seen);
    } else {
      const target = resolveTarget(e.source, file, ctx.filePathMap);
      if (!target || target === file) continue;
      // `export * as paintShop from "./spray"` — the name stands for the whole module.
      if (inner === "*") hit = { file: target, def: { name: "*", line: e.line, endLine: e.line }, namespace: true };
      // `export * from` / `from m import *` forwards what the target EXPORTS: not a
      // Python `_private` name, nor one its `__all__` leaves out. A module that
      // declares no exports at all (CommonJS) still forwards its definitions.
      else hit = definitionIn(ctx, target, inner, depth + 1, seen, e.name !== "*" || starForwards(ctx.analysisByFile.get(target), inner));
    }
    if (!hit) continue;
    if (found && (found.file !== hit.file || found.def.name !== hit.def.name)) return null;
    found = hit;
  }
  return found;
}

/**
 * What a module-level alias names (`s = attributes = attrs`, `export const
 * club = attrs`): the definition in its own file, or the one it imports. Two
 * bindings of the name to different targets decide nothing.
 */
function aliasedDefinition(ctx: LinkContext, file: string, name: string, depth: number, seen: Set<string>): ForwardedDefinition | null {
  if (depth > MAX_REEXPORT_DEPTH) return null;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const aliases = ctx.analysisByFile.get(file)?.nameAliases?.filter((a) => a.name === name);
  if (!aliases?.length || aliases.some((a) => a.target !== aliases[0]!.target)) return null;
  const target = aliases[0]!.target;
  if (target === name) return null;
  const own = symbolIn(ctx, file, target);
  const found = own && own.name === target && !own.reexport ? { file, def: own }
    : importedDefinition(ctx, file, target, depth + 1, seen) ?? aliasedDefinition(ctx, file, target, depth + 1, seen);
  // An alias of a value (`DATA_VERSION = CACHE_VERSION`) stays the value's own name.
  return found && (found.namespace || callableAt(ctx, found.file, found.def.name)) ? found : null;
}

/** Whether `file` defines `name` as a function or class. */
function callableAt(ctx: LinkContext, file: string, name: string): boolean {
  return ctx.classAt.has(memberKey(file, name)) || !!ctx.analysisByFile?.get(file)?.functions.some((f) => f.name === name);
}

/** A definition a re-export leads to; `namespace` when the name stands for a whole module (`export * as ns from`). */
type ForwardedDefinition = { file: string; def: SymbolDef; namespace?: true };

/**
 * `name` as `file` defines or forwards it: its own definition, else where its
 * re-exports lead, else — when they lead nowhere in the project (a
 * third-party package) — its own re-export row. `default` is the module's
 * default export, by whatever name the module gives it.
 */
function definitionIn(
  ctx: LinkContext,
  file: string,
  name: string,
  depth: number,
  seen: Set<string>,
  forwards = true,
): ForwardedDefinition | null {
  if (name === "default") return forwards ? defaultDefinition(ctx, file, depth, seen) : null;
  const d = symbolIn(ctx, file, name);
  if (forwards && d && d.name === name && !d.reexport) return { file, def: d };
  return forwardedDefinition(ctx, file, name, depth, seen) ?? (forwards && d?.reexport && d.name === name ? { file, def: d } : null);
}

/**
 * What a module's default export names: the definition behind
 * `export default inflate` / `export default function inflate`, followed
 * through an import (`import x from "./y"; export default x`) or a re-export
 * (`export { default } from "./x"`, `export { inflate as default } from`) —
 * else the `default` export row itself (an object literal, an anonymous value).
 */
function defaultDefinition(ctx: LinkContext, file: string, depth: number, seen: Set<string>): ForwardedDefinition | null {
  if (depth > MAX_REEXPORT_DEPTH) return null;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const row = ctx.analysisByFile.get(file)?.exports.find((e) => e.kind === "default");
  if (!row) return forwardedDefinition(ctx, file, "default", depth, seen);
  if (row.sourceName) {
    const own = symbolIn(ctx, file, row.sourceName);
    if (own && own.name === row.sourceName && !own.reexport) return { file, def: own };
    const imported = importedDefinition(ctx, file, row.sourceName, depth + 1, seen);
    if (imported) return imported;
  }
  const self = symbolIn(ctx, file, "default");
  return self ? { file, def: self } : null;
}

/**
 * The definition a name `file` IMPORTS stands for (`import { fitPads } from
 * "./pads"`, `import pads from "./pads"`, `import * as pads from "./pads"`),
 * followed through the imported module's own re-exports.
 */
function importedDefinition(ctx: LinkContext, file: string, local: string, depth: number, seen: Set<string>): ForwardedDefinition | null {
  if (depth > MAX_REEXPORT_DEPTH) return null;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const imp = ctx.analysisByFile.get(file)?.imports.find((i) => !i.isType && i.specifiers.includes(local));
  if (!imp) return null;
  const target = resolveTarget(imp.source, file, ctx.filePathMap);
  if (!target || target === file) return null;
  if (imp.isNamespace) return { file: target, def: { name: "*", line: imp.line, endLine: imp.line }, namespace: true };
  return definitionIn(ctx, target, defaultBinding(imp, local) ? "default" : ownValue(imp.aliases, local) ?? local, depth, seen);
}

/**
 * Whether `local` is the default binding of an import (`import pump from "./tyre"`, `import pump, { x } from`,
 * `import { default as pump }`, `const { default: pump } = require("./tyre")`).
 */
function defaultBinding(imp: { isDefault: boolean; specifiers: readonly string[]; aliases?: Record<string, string> }, local: string): boolean {
  return (imp.isDefault && imp.specifiers[0] === local) || ownValue(imp.aliases, local) === "default";
}

/**
 * The one free function a namespace-qualified name (`App\Support\money`)
 * names, among files of the caller's language that declare namespaces —
 * candidates tried in order, the first that names any decides; two
 * definitions of one name decide nothing.
 */
function namespacedFunction(
  ctx: LinkContext,
  analysis: FileAnalysis,
  candidates: readonly string[],
  /** Where a candidate has no definition, a using-declaration introducing it counts (nearest candidate first, as the compiler looks up). */
  withReexports = false,
): { file: string; def: SymbolDef } | null {
  if (!ctx.namespacedFunctions) {
    const index = new Map<string, Array<{ file: string; def: SymbolDef }>>();
    const languages = new Set(ctx.analyses.filter((a) => a.declaredNamespace || a.functions.some((f) => f.namespace)).map((a) => a.language));
    for (const a of ctx.analyses) {
      if (!languages.has(a.language)) continue;
      const symbols = ctx.symbolIndex.get(a.filePath);
      for (const fn of a.functions) {
        if (fn.name === "<setup>" || fn.name.includes(".")) continue;
        // A function the language keeps to its file (C `static`) is not reached from another by its name.
        if (fn.namespace && fn.isExported === false) continue;
        const def = symbols?.get(fn.name);
        if (!def) continue;
        const ns = fn.namespace ?? a.declaredNamespace;
        const key = `${a.language}\0${namespaceKey(ns ? `${ns}\\${fn.name}` : fn.name, a.language)}`;
        // The symbol index holds one definition per name: a namesake in another namespace of the same file is this one's own lines.
        const own = fn.namespace && def.line !== fn.line ? { ...def, line: fn.line, endLine: fn.endLine } : def;
        const list = index.get(key);
        if (list) list.push({ file: a.filePath, def: own });
        else index.set(key, [{ file: a.filePath, def: own }]);
      }
    }
    ctx.namespacedFunctions = index;
  }
  for (const c of candidates) {
    const key = `${analysis.language}\0${namespaceKey(c, analysis.language)}`;
    const hits = ctx.namespacedFunctions.get(key);
    if (hits) return hits.length === 1 ? hits[0]! : oneFileOverloads(ctx, hits);
    if (withReexports) {
      const through = reexportedFunction(ctx, analysis, key);
      if (through !== undefined) return through;
    }
  }
  return null;
}

/**
 * Several definitions of one namespace-qualified name in ONE file are its overloads (`convert(const Card&)`,
 * `convert(int)`): the name is that file's, and the overload pass picks the body by the call's arguments
 * (`pickOverloads`), as for a name an import reaches. The symbol index's own entry stands for them. Definitions in
 * two files decide nothing (null).
 */
function oneFileOverloads(ctx: LinkContext, hits: ReadonlyArray<{ file: string; def: SymbolDef }>): { file: string; def: SymbolDef } | null {
  const file = hits[0]!.file;
  if (hits.some((h) => h.file !== file)) return null;
  const indexed = ctx.symbolIndex.get(file)?.get(hits[0]!.def.name);
  return hits.find((h) => h.def === indexed) ?? hits[0]!;
}

/**
 * A function a using-declaration re-exports under a namespace (`ImportInfo.declaredIn`): `using detail::rank;` in
 * `namespace league` makes `league::rank` the definition `league::detail::rank`. `candidateKey` is one qualified name a
 * call may mean, as `namespacedFunction` keys it; `undefined` when no declaration introduces it. The declaration's own target is read from its
 * namespace outwards, once (a using-declaration of a using-declaration stays unfollowed). A declaration whose target
 * no file defines, or whose targets differ, names nothing (`null`).
 */
function reexportedFunction(
  ctx: LinkContext,
  analysis: FileAnalysis,
  /** The candidate's `${language}\0${namespaceKey}` key, as `namespacedFunction` spelled it. */
  candidateKey: string,
): { file: string; def: SymbolDef } | null | undefined {
  if (!ctx.reexportedNames) {
    const index = new Map<string, ImportInfo[]>();
    for (const a of ctx.analyses) {
      for (const i of a.imports) {
        const leaf = i.specifiers[0];
        if (!i.declaredIn || i.specifiers.length !== 1 || leaf === undefined) continue;
        const key = `${a.language}\0${namespaceKey(`${i.declaredIn}::${leaf}`, a.language)}`;
        const list = index.get(key);
        if (list) list.push(i);
        else index.set(key, [i]);
      }
    }
    ctx.reexportedNames = index;
  }
  const declarations = ctx.reexportedNames.get(candidateKey);
  if (!declarations) return undefined;
  const found = new Map<string, { file: string; def: SymbolDef }>();
  for (const d of declarations) {
    const hit = usingTarget(ctx, analysis, d);
    if (hit) found.set(`${hit.file}\0${hit.def.line}`, hit);
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/** The function a using-declaration with a `declaredIn` names: its path read from that namespace outwards (a rooted one as written), once. */
function usingTarget(ctx: LinkContext, analysis: FileAnalysis, d: ImportInfo): { file: string; def: SymbolDef } | null {
  const memo = (ctx.memos.usingTargets ??= new Map<ImportInfo, { file: string; def: SymbolDef } | null>());
  const known = memo.get(d);
  if (known !== undefined) return known;
  const source = d.source.replace(/^::/, "");
  const found = namespacedFunction(ctx, analysis, d.source.startsWith("::") ? [source] : outwardNames(d.declaredIn!, source));
  memo.set(d, found);
  return found;
}

/** `path` looked up from namespace `ns` outwards, as the compiler does: `a::b::path`, `a::path`, `path`. */
function outwardNames(ns: string | undefined, path: string): string[] {
  const out: string[] = [];
  const segs = ns ? ns.split("::") : [];
  for (let k = segs.length; k >= 0; k--) out.push([...segs.slice(0, k), path].join("::"));
  return out;
}

/**
 * A call's qualifier whose first segment is a namespace alias the call sees (`FileAnalysis.namespaceAliases`), with
 * that segment replaced by the namespace the alias names: `fixtures::detail` → `club::league_internal::fixtures::detail`. The
 * caller's own file first — the latest alias declared before the call, one in a block only up to the block's end, one
 * in a namespace only for code inside it — else one at namespace scope of a file its includes reach
 * (`importsShareScope`). `depth` is how many namespaces enclose the alias (Infinity in a block: nothing hides it).
 * Undefined when the head is no alias there; null when the included ones name different namespaces.
 */
function aliasedQualifier(
  ctx: LinkContext,
  analysis: FileAnalysis,
  call: CallInfo,
  path: string,
  callerNs: string | undefined,
): { path: string; depth: number } | null | undefined {
  if (!(ctx.memos.namespaceAliasesSeen ??= ctx.analyses.some((a) => a.namespaceAliases !== undefined))) return undefined;
  const head = path.split("::")[0]!;
  const seenFrom = (a: NamespaceAliasInfo): boolean =>
    a.name === head && (a.endLine !== undefined || !a.declaredIn || (!!callerNs && (callerNs === a.declaredIn || callerNs.startsWith(`${a.declaredIn}::`))));
  const rewrite = (holder: FileAnalysis, a: NamespaceAliasInfo) => ({
    path: aliasTarget(ctx, holder.language, a) + path.slice(head.length),
    depth: a.endLine !== undefined ? Infinity : a.declaredIn ? a.declaredIn.split("::").length : 0,
  });
  let own: NamespaceAliasInfo | undefined;
  for (const a of analysis.namespaceAliases ?? []) {
    if (!seenFrom(a) || a.line > call.line || (a.endLine !== undefined && call.line > a.endLine)) continue;
    if (!own || a.line > own.line) own = a;
  }
  if (own) return rewrite(analysis, own);
  const included = includedAliases(ctx, analysis).get(head)?.filter((h) => seenFrom(h.alias));
  if (!included || included.length === 0) return undefined;
  const answers = new Map(included.map((h) => [aliasTarget(ctx, h.holder.language, h.alias), h]));
  return answers.size === 1 ? rewrite(included[0]!.holder, included[0]!.alias) : null;
}

/** The namespace-scope aliases of the other files `analysis`'s includes reach, by name; empty where imports share no scope. */
function includedAliases(ctx: LinkContext, analysis: FileAnalysis): Map<string, Array<{ holder: FileAnalysis; alias: NamespaceAliasInfo }>> {
  const memo = (ctx.memos.includedAliases ??= new Map());
  const known = memo.get(analysis.filePath);
  if (known) return known;
  const out = new Map<string, Array<{ holder: FileAnalysis; alias: NamespaceAliasInfo }>>();
  if (manifestFor(analysis.language as Language)?.importsShareScope) {
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    for (const file of includeClosure(ctx, analysis.filePath)) {
      const holder = file === analysis.filePath ? undefined : ctx.analysisByFile.get(file);
      if (!holder?.namespaceAliases || holder.language !== analysis.language) continue;
      for (const alias of holder.namespaceAliases) {
        if (alias.endLine !== undefined) continue;
        const list = out.get(alias.name);
        if (list) list.push({ holder, alias });
        else out.set(alias.name, [{ holder, alias }]);
      }
    }
  }
  memo.set(analysis.filePath, out);
  return out;
}

/**
 * The namespace an alias names, qualified: its target read from the namespace the alias is declared in outwards
 * (`namespace standings = table::detail;` inside `league` is `league::table::detail` when the project declares
 * that), the first path some file declares a function or class under; a rooted target as written; else as written.
 */
function aliasTarget(ctx: LinkContext, language: string, alias: NamespaceAliasInfo): string {
  const memo = (ctx.memos.aliasTargets ??= new Map());
  const known = memo.get(alias);
  if (known !== undefined) return known;
  let target = alias.target.replace(/^::/, "");
  if (!alias.target.startsWith("::") && alias.declaredIn) {
    const declared = knownNamespaces(ctx, language);
    target = outwardNames(alias.declaredIn, target).find((n) => declared.has(n)) ?? target;
  }
  memo.set(alias, target);
  return target;
}

/** Every namespace path some `language` file declares a function or class in, with each of its prefixes. */
function knownNamespaces(ctx: LinkContext, language: string): Set<string> {
  const memo = (ctx.memos.knownNamespaces ??= new Map());
  const known = memo.get(language);
  if (known) return known;
  const out = new Set<string>();
  const add = (ns: string | undefined): void => {
    if (!ns || out.has(ns)) return;
    const segs = ns.split("::");
    for (let k = 1; k <= segs.length; k++) out.add(segs.slice(0, k).join("::"));
  };
  for (const a of ctx.analyses) {
    if (a.language !== language) continue;
    for (const f of a.functions) add(f.namespace ?? f.scopeNamespace);
    for (const c of a.classes) add(c.namespace);
  }
  memo.set(language, out);
  return out;
}

/**
 * The imports whose names a file's code sees: its own and, where an import puts the imported file's names in scope
 * (`importsShareScope` — a C++ `#include`), those of every header it includes, so `using namespace League;` in a
 * shared header applies to the files including it.
 */
function visibleImports(ctx: LinkContext, analysis: FileAnalysis): readonly ImportInfo[] {
  if (!manifestFor(analysis.language as Language)?.importsShareScope) return analysis.imports;
  const memo = (ctx.memos.visibleImports ??= new Map());
  const known = memo.get(analysis.filePath);
  if (known) return known;
  const closure = includeClosure(ctx, analysis.filePath);
  let out: readonly ImportInfo[] = analysis.imports;
  if (closure.size >= 2) {
    const all = [...analysis.imports];
    for (const file of closure) {
      const included = file === analysis.filePath ? undefined : ctx.analysisByFile?.get(file);
      if (included && included.language === analysis.language) all.push(...included.imports);
    }
    out = all;
  }
  memo.set(analysis.filePath, out);
  return out;
}

/** The namespace directives (`using namespace a::b;`) and the one-name declarations (`using ::a::f;`, by name) among a file's visible imports. */
function namespaceImports(ctx: LinkContext, analysis: FileAnalysis): { directives: ImportInfo[]; declared: Map<string, ImportInfo> } {
  const memo = (ctx.memos.namespaceImports ??= new Map());
  const known = memo.get(analysis.filePath);
  if (known) return known;
  const directives: ImportInfo[] = [];
  const declared = new Map<string, ImportInfo>();
  for (const i of visibleImports(ctx, analysis)) {
    if (NAMESPACE_PATH.test(i.source) && (i.source.includes("::") || i.specifiers.join() === i.source)) directives.push(i);
    const leaf = i.specifiers.length === 1 ? i.specifiers[0]! : undefined;
    if (leaf === undefined || declared.has(leaf)) continue;
    const path = i.source.replace(/^::/, "");
    if (path.endsWith(`::${leaf}`) && path.split("::").length > 1) declared.set(leaf, i);
  }
  const out = { directives, declared };
  memo.set(analysis.filePath, out);
  return out;
}

/** Is `path` (`std::vector`) inside a namespace the language's library owns (`LanguagePluginManifest.libraryNamespaces`)? */
function inLibraryNamespace(language: string | undefined, path: string): boolean {
  const owned = language ? manifestFor(language as Language)?.libraryNamespaces : undefined;
  return !!owned && owned.some((ns) => path === ns || path.startsWith(`${ns}::`));
}

/** `league`, `league::util`: a namespace path as a C++ qualifier or `using namespace` directive writes it. */
const NAMESPACE_PATH = /^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$/;

/** Does any `language` file declare a function in a namespace of its own (`FunctionInfo.namespace`)? */
function hasFunctionNamespaces(ctx: LinkContext, language: string): boolean {
  ctx.functionNamespaceLanguages ??= new Set(ctx.analyses.filter((a) => a.functions.some((f) => f.namespace)).map((a) => a.language));
  return ctx.functionNamespaceLanguages.has(language);
}

/** A namespace-qualified name as the index keys it: `\` and `::` alike, case folded only where the language's names ignore case (PHP). */
function namespaceKey(name: string, language: string): string {
  const key = name.replace(/::/g, "\\");
  const manifest = manifestFor(language as Language);
  return manifest?.caseInsensitiveCallables || manifest?.caseInsensitiveNames ? key.toLowerCase() : key;
}

/**
 * A free function a call names through its namespace — `league::util::to_hex(x)` (the call's receiver type is the
 * path), or a bare `to_hex(x)` after `using namespace league::util;` — joined on the namespace each definition
 * declares (`FunctionInfo.namespace`). A qualified name is looked up from the caller's own namespace outwards, as
 * the compiler does. Only functions some file declares in a namespace are candidates, so a library's (`std::`) never
 * meets project code.
 */
function functionThroughNamespace(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceSymbol: string,
  call: CallInfo,
  leafName: string,
  isQualified: boolean,
): { file: string; def: SymbolDef } | null {
  const callerNs = callerNamespace(ctx, analysis, sourceSymbol);
  const outward = (path: string): string[] => outwardNames(callerNs, path);
  if (isQualified) {
    const path = call.receiverType?.trim().replace(/^::/, "");
    if (!path || !NAMESPACE_PATH.test(path) || call.name !== `${path.split("::").at(-1)}.${leafName}`) return null;
    // A library namespace (`std`) is no project namespace: the caller's scope never makes its names a project function's.
    if (inLibraryNamespace(analysis.language, path)) return null;
    const qualified = outward(`${path}::${leafName}`);
    // `fixtures::rank(c)` after `namespace fixtures = club::league_internal::fixtures;` is read in that one namespace (a namespace
    // nested in the caller's own, inside the alias's scope, still hides the alias, as the compiler looks up).
    const aliased = aliasedQualifier(ctx, analysis, call, path, callerNs);
    if (aliased === null) return null;
    if (aliased) {
      if (inLibraryNamespace(analysis.language, aliased.path)) return null;
      // `qualified` runs from the caller's namespace (depth length − 1) out to the global one (depth 0).
      const hiding = qualified.slice(0, Math.max(0, qualified.length - 1 - aliased.depth));
      return namespacedFunction(ctx, analysis, [...hiding, `${aliased.path}::${leafName}`], true);
    }
    // `using league::club;` then `club::dup(fd)`: the head names what the declaration introduces, so the path also
    // runs from the declaration's own path (last, as the nearer scopes look first).
    const [head, ...rest] = path.split("::");
    const headDeclared = namespaceImports(ctx, analysis).declared.get(head!);
    if (headDeclared && !headDeclared.declaredIn) qualified.push([headDeclared.source.replace(/^::/, ""), ...rest, leafName].join("::"));
    return namespacedFunction(ctx, analysis, qualified, true);
  }
  // `using namespace league::util;`: an import naming a namespace, not a file.
  const { directives, declared } = namespaceImports(ctx, analysis);
  // `using ::lib::Name;` names the one function the bare call means: the enclosing namespaces are not searched for it.
  const declaredImport = declared.get(leafName);
  if (declaredImport) return declaredImport.declaredIn ? usingTarget(ctx, analysis, declaredImport) : namespacedFunction(ctx, analysis, [declaredImport.source.replace(/^::/, "")]);
  const candidates = [...(callerNs ? outward(leafName).slice(0, -1) : []), ...directives.map((d) => `${d.source}::${leafName}`)];
  return candidates.length > 0 ? namespacedFunction(ctx, analysis, candidates, true) : null;
}

/** The named namespace a caller's code sits in (an anonymous namespace's enclosing one), else the file's first. */
function callerNamespace(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string): string | undefined {
  const callerFn = findEnclosingCallable(ctx, analysis, sourceSymbol);
  return callerFn?.namespace ?? callerFn?.scopeNamespace ?? analysis.functions.find((f) => f.namespace)?.namespace;
}

/**
 * `fixtures::card(c)` after `namespace fixtures = club::league_internal::fixtures;`: a qualified call whose qualifier is a
 * namespace alias and whose last name is a class of the namespace the alias names constructs that class — its
 * constructor's definition, else the class's own constructor, else the class (one declaring none, as a bare
 * construction links it). Null when the alias names no such class.
 */
function constructionThroughAlias(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceSymbol: string,
  call: CallInfo,
  leafName: string,
): { file: string; symbol: string; line: number } | null {
  const path = call.receiverType?.trim().replace(/^::/, "");
  if (!path || !NAMESPACE_PATH.test(path) || call.name !== `${path.split("::").at(-1)}.${leafName}`) return null;
  const aliased = aliasedQualifier(ctx, analysis, call, path, callerNamespace(ctx, analysis, sourceSymbol));
  if (!aliased || inLibraryNamespace(analysis.language, aliased.path)) return null;
  const ref = namespacedTypeRef(ctx, `${aliased.path}::${leafName}`, analysis.filePath, () => namespaceScope(ctx, analysis, sourceSymbol));
  const cls = ref ? ctx.classAt.get(memberKey(ref.typeFile, ref.typeName)) : undefined;
  if (!ref || !cls) return null;
  const defined = findMethodInClass(ctx, ref.typeName, ref.typeFile, leafName, analysis.filePath);
  if (defined) return defined;
  const ctor = ownConstructor(cls, ctx.languageOf.get(ref.typeFile), true);
  return ctor ? { file: ref.typeFile, symbol: `${ref.typeName}.${ctor.name}`, line: ctor.line } : { file: ref.typeFile, symbol: ref.typeName, line: cls.line };
}

/** `from m import *` — every exported name, none spelled out. */
function isWildcardImport(imp: { isNamespace: boolean; specifiers: readonly string[] }): boolean {
  return imp.isNamespace && imp.specifiers.length === 0;
}

/** Longest chain of star imports followed to the file that defines a name. */
const MAX_STAR_CHAIN = 3;

/**
 * The ONE definition of `name` behind the star imports of `file` (`from app.club import *` in a hub that declares
 * nothing itself), followed up to {@link MAX_STAR_CHAIN} hops; null when none or several files define it.
 */
function starChainDefinition(ctx: LinkContext, file: string, name: string, depth: number, seen: Set<string>): { file: string; def: SymbolDef } | null {
  if (depth >= MAX_STAR_CHAIN || seen.has(file)) return null;
  seen.add(file);
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const analysis = ctx.analysisByFile.get(file);
  if (!analysis) return null;
  const found = new Map<string, { file: string; def: SymbolDef }>();
  for (const imp of analysis.imports) {
    if (!isWildcardImport(imp) || imp.executes) continue;
    const next = importPath(ctx, imp.source, file);
    if (!next || next === file) continue;
    const d = symbolIn(ctx, next, name);
    if (d) {
      if (!d.name.includes(".") && starForwards(ctx.analysisByFile.get(next), d.name)) found.set(next, { file: next, def: d });
      continue;
    }
    const deeper = starChainDefinition(ctx, next, name, depth + 1, seen);
    if (deeper) found.set(deeper.file, deeper);
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/** Whether a star re-export of `file` carries `name`: one of its own exports, or anything when it declares none. */
function starForwards(target: FileAnalysis | undefined, name: string): boolean {
  const own = (target?.exports ?? []).filter((x) => x.kind !== "re-export");
  return own.length === 0 || own.some((x) => x.name === name);
}

/**
 * `Head.member` where `Head` stands for the module/class DECLARED as `module`
 * (exactly that name — `MyApp.Accounts.User`) by one file of the caller's
 * type space, its own sub-project first.
 */
function declaredModuleMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  module: string,
  parts: string[],
  mkLink: MkLink,
): SymbolLink | null {
  if (parts.length !== 2 || !module.includes(".")) return null;
  const files = (ctx.classFiles.get(module) ?? []).filter((f) =>
    sameTypeSpace(analysis.filePath, analysis.language, f, ctx.languageOf.get(f) ?? ""),
  );
  const own = files.filter((f) => ctx.projectOf.get(f) === analysis.projectId);
  const pool = own.length > 0 ? own : files;
  if (pool.length !== 1) return null;
  const hit = findMethodInClass(ctx, module, pool[0]!, receiverSegment(parts[1]!));
  return hit ? mkLink(hit.file, hit.symbol, hit.line, "EXTRACTED", "import-file") : null;
}

/**
 * The files declaring the type a package-qualified name names (`a.Clock`):
 * its last segment, declared in a directory whose path ends with the
 * package's (`…/a/`), whatever the file is called — a Kotlin `object Clock`
 * may live in `Timing.kt`. The caller's own sub-project first.
 */
function packagedTypeFiles(ctx: LinkContext, analysis: FileAnalysis, qualified: string): { typeName: string; files: string[] } | null {
  const dot = qualified.lastIndexOf(".");
  if (dot <= 0) return null;
  const typeName = qualified.slice(dot + 1);
  const pkgDir = `/${qualified.slice(0, dot).replace(/\./g, "/")}/`;
  // A package is its directory, or — where the language declares it in the file (a C# namespace) — that name.
  const packageOf = qualified.slice(0, dot);
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const files = (ctx.classFiles.get(typeName) ?? []).filter((f) =>
    (`/${f.slice(0, f.lastIndexOf("/") + 1)}`.endsWith(pkgDir) || ctx.analysisByFile!.get(f)?.packageName === packageOf) &&
    sameTypeSpace(analysis.filePath, analysis.language, f, ctx.languageOf.get(f) ?? ""),
  );
  const own = files.filter((f) => ctx.projectOf.get(f) === analysis.projectId);
  return { typeName, files: own.length > 0 ? own : files };
}

/** `Clock.tick()` under `import a.Clock`, where no file is named after `Clock`: the one `Clock` package `a` declares. */
function packagedTypeMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  target: string,
  parts: string[],
  mkLink: MkLink,
): SymbolLink | null {
  if (parts.length !== 2 || !target.endsWith(`.${parts[0]}`)) return null;
  const found = packagedTypeFiles(ctx, analysis, target);
  if (found?.files.length !== 1) return null;
  const hit = findMethodInClass(ctx, found.typeName, found.files[0]!, receiverSegment(parts[1]!));
  return hit ? mkLink(hit.file, hit.symbol, hit.line, "EXTRACTED", "import-file") : null;
}

/**
 * `Fx.Calendar.Build()` under `using Fx = League.Fixtures;`: the alias names a namespace, so the call's
 * second segment is the one type of that namespace and the third its member. Null unless exactly one
 * class of the namespace has that name.
 */
function aliasedNamespaceMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  target: string,
  parts: string[],
  mkLink: MkLink,
): SymbolLink | null {
  if (parts.length !== 3 || !analysis.imports.some((i) => i.source === target && i.specifiers.includes(parts[0]!) && i.specifiers.length === 1 && !i.isNamespace)) return null;
  const found = packagedTypeFiles(ctx, analysis, `${target}.${parts[1]}`);
  if (found?.files.length !== 1) return null;
  const hit = findMethodInClass(ctx, found.typeName, found.files[0]!, receiverSegment(parts[2]!));
  return hit ? mkLink(hit.file, hit.symbol, hit.line, "EXTRACTED", "import-file") : null;
}

/**
 * The ONE definition a bare `name` reaches through the imports that put a
 * module's members in scope (`ImportInfo.inScope`) — the file's own, and
 * those of every file whose scope it is part of (a Dart library and its other
 * `part`s), with that library's own declarations. `named` when the import
 * lists the name (`import static a.Scores.tally`, `only: [offside: 1]`).
 */
function inScopeMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  name: string,
  /** The type the import names may be declared in the caller's own file (a bare call no class member answered). */
  ownFile = false,
): { file: string; def: SymbolDef; named: boolean } | null {
  // An alias the import gives the member (`import league.util.formatScore as fmt`) is looked up by its exported name.
  const scopes: Array<{ scope: NonNullable<ImportInfo["inScope"]>; from: string; aliases?: Record<string, string> }> = [];
  for (const imp of analysis.imports) if (imp.inScope) scopes.push({ scope: imp.inScope, from: analysis.filePath, aliases: imp.aliases });
  const hits = new Map<string, { file: string; def: SymbolDef; named: boolean }>();
  for (const lib of scopeLibraries(ctx, analysis.filePath)) {
    const d = symbolIn(ctx, lib, name);
    if (d && d.name === name) hits.set(`${lib}\0${d.name}`, { file: lib, def: d, named: false });
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    for (const imp of ctx.analysisByFile.get(lib)?.imports ?? []) if (imp.inScope) scopes.push({ scope: imp.inScope, from: lib });
  }
  for (const module of projectStaticScopes(ctx, analysis)) scopes.push({ scope: { module }, from: analysis.filePath });
  if (scopes.length === 0) return null;
  // `transitive`: the module's own such imports are in scope here too, followed down the chain, each file once.
  const chained = new Set<string>([analysis.filePath]);
  // An import that binds the name itself (`import a.b.Match`, Scala/Kotlin/Java) decides before a wildcard scope: the
  // wildcard's member of that name is shadowed (Scala 2 spec 2: an explicit import has higher precedence than a wildcard).
  const binders = analysis.imports.filter((i) => !i.inScope && !i.glob && !i.isNamespace && i.specifiers.includes(name));
  const bound = binders.length > 0;
  for (const { scope, from, aliases } of scopes) {
    if (scope.transitive) {
      const file = importPath(ctx, scope.module, from);
      if (file && !chained.has(file)) {
        chained.add(file);
        ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
        for (const imp of ctx.analysisByFile.get(file)?.imports ?? []) if (imp.inScope?.transitive) scopes.push({ scope: imp.inScope, from: file });
      }
    }
    const exported = ownValue(aliases, name) ?? name;
    if (bound && !scope.names) continue;
    if (scope.names && !scope.names.includes(exported)) continue;
    if (scope.except?.includes(exported)) continue;
    for (const hit of moduleMembers(ctx, analysis, scope.module, from, exported)) {
      if (ownFile || hit.file !== analysis.filePath) hits.set(`${hit.file}\0${hit.def.name}`, { ...hit, named: !!scope.names });
    }
  }
  // The import that binds the name decided before every wildcard: it is the class that import names.
  if (bound && hits.size === 0) {
    const cls = boundImportClass(ctx, analysis, name, binders);
    if (cls) return { ...cls, named: true };
  }
  if (hits.size !== 1) return null;
  const only = [...hits.values()][0]!;
  // Where the package is the scope (Kotlin), a top-level function the caller's own package declares shadows a star import's member.
  if (!only.named && pluginFor(analysis.language)?.packageScope && ownDirectoryFunction(ctx, analysis, analysis.filePath, name)) return null;
  return only;
}

/**
 * The project class a single-type or brace import of the file binds to `name` (`import a.b.Match`, `import a.b.{Match, Club}`,
 * `import a.b.{Match => Game}`), or null: a library's class is no project class. `inScopeMember` reads it after the
 * wildcards, Strategy 6d for a bare `Match(3)` in a file with no wildcard import.
 */
function boundImportClass(
  ctx: LinkContext,
  analysis: FileAnalysis,
  name: string,
  binders = analysis.imports.filter((i) => !i.inScope && !i.glob && !i.isNamespace && i.specifiers.includes(name)),
): { file: string; def: SymbolDef } | null {
  if (binders.length === 0) return null;
  const projectId = analysis.projectId ?? ctx.projectOf.get(analysis.filePath) ?? "";
  // An alias (`import a.b.{Match => Game}`) names the class by its declared name; a library's class is no project class.
  const aliased = analysis.imports.some((i) => !i.inScope && ownValue(i.aliases, name) !== undefined);
  // A brace import lists the class in a package (`import a.b.{Match, Club}`): the class that package declares.
  const braced = aliased ? undefined : binders.find((i) => !importPath(ctx, i.source, analysis.filePath));
  const inPackage = braced ? packageClassFile(ctx, braced, name, analysis.filePath) : undefined;
  const declared = inPackage ? { typeName: name, typeFile: inPackage } : aliased ? (importedLibraryClassIn(ctx, analysis, name) ? undefined : importedTypeRef(ctx, name, analysis.filePath, projectId)) : { typeName: name, typeFile: typeFileFor(ctx, name, analysis.filePath, projectId) };
  const file = declared?.typeFile;
  const def = file && ctx.classAt.has(memberKey(file, declared.typeName)) ? symbolIn(ctx, file, declared.typeName) : undefined;
  return file && def && def.name === declared.typeName ? { file, def } : null;
}

/**
 * The types whose static members every file of the analysis's sub-project has in scope without writing the import:
 * a `global using static X;` of any of its files, and a build's implicit import that names a class of the project
 * (`<Using Include="League.Tools.Parts" Static="true" />` — a type, whatever the namespace beside it is called).
 */
function projectStaticScopes(ctx: LinkContext, analysis: FileAnalysis): string[] {
  if (!manifestFor(analysis.language as Language)?.nestedPackageLookup) return [];
  const memo = ctx.memos.projectStatic;
  const forTests = packageTest(ctx, analysis.filePath);
  const key = `${analysis.projectId}\0${analysis.language}\0${forTests}`;
  const known = memo.get(key);
  if (known) return known;
  const out = new Set<string>();
  const sameProject = ctx.analyses.filter((a) => a.projectId === analysis.projectId && a.language === analysis.language);
  for (const a of sameProject) {
    // A test file's `global using static` is the tests' own, never production code's.
    if (!forTests && packageTest(ctx, a.filePath)) continue;
    for (const imp of a.imports) if (imp.projectWide && imp.inScope) out.add(imp.inScope.module);
  }
  const implicit = ctx.implicitImports.get(analysis.projectId) ?? [];
  if (implicit.length > 0) {
    const classes = new Set<string>();
    for (const a of sameProject) for (const c of a.classes) classes.add(normalizeQualifiedName(a.packageName ? `${a.packageName}.${c.name}` : c.name));
    for (const n of implicit) if (classes.has(normalizeQualifiedName(n))) out.add(n);
  }
  const list = [...out];
  memo.set(key, list);
  return list;
}

/** The files whose `inScope.shared` import names `file` (a Dart library of its `part`), built on first use. */
function scopeLibraries(ctx: LinkContext, file: string): string[] {
  if (!ctx.scopeLibraries) {
    ctx.scopeLibraries = new Map();
    for (const a of ctx.analyses) {
      for (const imp of a.imports) {
        if (!imp.inScope?.shared) continue;
        const part = importPath(ctx, imp.inScope.module, a.filePath);
        if (part && part !== a.filePath) (ctx.scopeLibraries.get(part) ?? ctx.scopeLibraries.set(part, []).get(part)!).push(a.filePath);
      }
    }
  }
  return ctx.scopeLibraries.get(file) ?? [];
}

/**
 * The definitions of `name` among the members of `module`, as an import in
 * `from` names it: the file it names (a top-level function, or a member of
 * the type the module is — `a.Scores` → `Scores.tally`), else the type it
 * names by its declared name, else the package directory it names (a Go
 * dot-import, a Kotlin package's top-level function).
 */
function moduleMembers(
  ctx: LinkContext,
  analysis: FileAnalysis,
  module: string,
  from: string,
  name: string,
): Array<{ file: string; def: SymbolDef }> {
  const memo = (ctx.memos.moduleMembers ??= new Map());
  const key = `${analysis.filePath}\0${from}\0${module}\0${name}`;
  const known = memo.get(key);
  if (known) return known;
  const found = moduleMembersUncached(ctx, analysis, module, from, name);
  memo.set(key, found);
  return found;
}

/**
 * The one file declaring `name` at top level in the package a brace import names (`import a.b.{Match, Club}` in another
 * file: `a.b.Match`), never a namesake another package or an object nests; undefined when none or several do.
 */
function packageClassFile(ctx: LinkContext, imp: ImportInfo, name: string, sourceFile: string): string | undefined {
  const byFile = analysisByFileOf(ctx);
  const pkg = imp.source.replace(/^_root_\./, "");
  const declaring = (ctx.classFiles.get(name) ?? []).filter((f) => f !== sourceFile && byFile.get(f)?.packageName === pkg && topLevelClass(byFile.get(f), name));
  return declaring.length === 1 ? declaring[0] : undefined;
}

/** Does `language` make a package of its top-level classes only (`importsDeclaredPackages` / `importsNamePackages`), a nested class being named bare inside its owner alone, where a type does not span files? */
function nestedNeedsOwner(language: string | undefined): boolean {
  const m = language ? manifestFor(language as Language) : undefined;
  return !!(m?.importsDeclaredPackages || m?.importsNamePackages) && !typesSpanFiles(language);
}

/** The path a file's declaration of `typeName` goes by in an import: its package, the classes enclosing it, the name (`a.b.Outer.Inner`). */
function declaredPathOf(holder: FileAnalysis | undefined, typeName: string): string | null {
  const own = holder?.classes.find((c) => c.name === typeName);
  if (!holder || !own || !holder.packageName) return null;
  const owners = holder.classes.filter((c) => c !== own && c.line <= own.line && own.endLine <= c.endLine).sort((a, b) => a.line - b.line).map((c) => c.name);
  return [holder.packageName, ...owners, typeName].join(".");
}

/** The path an import spells for `typeName` (`import a.b.Outer.Inner`, `import a.b.Outer.{Inner}`), or null when a rename or a glob means another name. */
function spelledPath(imp: ImportInfo, typeName: string): string | null {
  if (imp.glob || Object.values(imp.aliases ?? {}).includes(typeName)) return null;
  if (imp.source.split(".").pop() === typeName) return imp.source;
  return imp.specifiers.includes(typeName) ? `${imp.source}.${typeName}` : null;
}

/** Does one of `source`'s imports spell the path of the class `file` nests as `typeName`? */
function importNamesNested(ctx: LinkContext, source: FileAnalysis, file: string, typeName: string): boolean {
  const path = declaredPathOf(ctx.analysisByFile?.get(file), typeName);
  return !!path && source.imports.some((imp) => spelledPath(imp, typeName) === path);
}

/**
 * An import that resolves to `file` by its stem (`import a.Outer.Config` reaching `Config.scala`) while spelling another
 * declaration's path: where a package holds top-level classes only, the file is a namesake, not the class imported.
 */
function importSpellsOtherPath(ctx: LinkContext, source: FileAnalysis, imp: ImportInfo, file: string, typeName: string): boolean {
  if (!nestedNeedsOwner(source.language)) return false;
  const spelled = spelledPath(imp, typeName);
  const path = declaredPathOf(ctx.analysisByFile?.get(file), typeName);
  return !!spelled && !!path && spelled !== path;
}

/** Whether a class of `source` extends or implements a class of `holder` that encloses its declaration of `name` (a nested class is in scope in its enclosing class's subclasses). */
function extendsEnclosingOf(source: FileAnalysis | undefined, holder: FileAnalysis | undefined, name: string): boolean {
  const own = holder?.classes.find((c) => c.name === name);
  if (!source || !holder || !own) return false;
  const supers = new Set(source.classes.flatMap((c) => [...(c.extends ? [c.extends] : []), ...(c.implements ?? [])].map((t) => t.replace(/<.*$/s, "").split(".").pop()!)));
  return holder.classes.some((c) => c !== own && supers.has(c.name) && c.line <= own.line && own.endLine <= c.endLine);
}

/** Whether `analysis` declares a class `name` that no other class of the file encloses (a package member, not a nested type). */
function topLevelClass(analysis: FileAnalysis | undefined, name: string): boolean {
  const classes = analysis?.classes;
  const own = classes?.find((c) => c.name === name);
  return !!classes && !!own && !classes.some((c) => c !== own && c.line <= own.line && own.endLine <= c.endLine && (c.line < own.line || own.endLine < c.endLine));
}

/**
 * Whether the class the file declares at `def` is a member of the module type `moduleName` the file also declares, or no
 * such module is there to say: a class of the file nested one level further down (`Fixtures.Attr.Match`) or declared
 * beside the module is not among what an import of the module puts in scope.
 */
function declaredDirectlyIn(ctx: LinkContext, file: string, moduleName: string, def: SymbolDef): boolean {
  const classes = analysisByFileOf(ctx).get(file)?.classes;
  // A type and its companion share the name (`trait Club`, `object Club`): any of them may be the module.
  const modules = classes?.filter((c) => c.name === moduleName && c.endLine > c.line);
  const member = classes?.find((c) => c.name === def.name && c.line === def.line);
  if (!classes || !modules?.length || !member || modules.includes(member)) return true;
  const holds = (outer: ClassInfo): boolean => outer !== member && outer.line <= member.line && member.endLine <= outer.endLine;
  return modules.some((module) => holds(module) && !classes.some((c) => c !== module && holds(c) && module.line <= c.line && c.endLine <= module.endLine && (c.line > module.line || c.endLine < module.endLine)));
}

function moduleMembersUncached(
  ctx: LinkContext,
  analysis: FileAnalysis,
  module: string,
  from: string,
  name: string,
): Array<{ file: string; def: SymbolDef }> {
  const typeName = module.split(/[./\\:]+/).pop() ?? module;
  const memberOf = (file: string, types: string[]): { file: string; def: SymbolDef } | undefined => {
    for (const t of types) {
      const d = symbolIn(ctx, file, `${t}.${name}`);
      if (d) return { file, def: d };
    }
    const d = symbolIn(ctx, file, name);
    if (d && d.name === name && declaredDirectlyIn(ctx, file, typeName, d)) return { file, def: d };
    // A barrel (`export 'src/club.dart';`) puts the names of the libraries it forwards in scope.
    const fwd = definitionIn(ctx, file, name, 0, new Set());
    return fwd && !fwd.namespace && fwd.file !== file ? { file: fwd.file, def: fwd.def } : undefined;
  };
  const inDirectory = (): Array<{ file: string; def: SymbolDef }> => {
    const dir = ctx.importDirectory(module, from);
    if (!dir) return [];
    ctx.directoryFiles ??= filesByDirectory(ctx.analyses);
    const family = extensionFamily(from);
    const out: Array<{ file: string; def: SymbolDef }> = [];
    for (const file of ctx.directoryFiles.get(`${dir}/`) ?? []) {
      if (extensionFamily(file) !== family || isTestFile(file, (ctx.languageOf.get(file) ?? analysis.language) as Language)) continue;
      const d = symbolIn(ctx, file, name);
      if (d && d.name === name) out.push({ file, def: d });
    }
    return out;
  };
  // Where an import names a directory (Go), the directory is what it loads.
  if (importsNameDirectories(analysis.language)) return inDirectory();
  const file = importPath(ctx, module, from);
  if (file) {
    const hit = memberOf(file, [module, typeName]);
    if (hit) return [hit];
  }
  // A module declared under that name (Elixir `League.Rules`), or a type of the package the name gives.
  const declared = (ctx.classFiles.get(module) ?? []).filter((f) => sameTypeSpace(from, analysis.language, f, ctx.languageOf.get(f) ?? ""));
  const typeFiles = declared.length > 0 ? { typeName: module, files: declared } : packagedTypeFiles(ctx, analysis, module);
  if (typeFiles && typeFiles.files.length === 1) {
    const hit = findMethodInClass(ctx, typeFiles.typeName, typeFiles.files[0]!, name);
    const d = hit ? symbolIn(ctx, hit.file, hit.symbol) : undefined;
    if (hit && d) return [{ file: hit.file, def: d }];
  }
  // A type nested in another (`import static a.Club.Status.active`): the one file the outer type's package declares
  // it in, where the nested class stands by its own name.
  const outer = module.lastIndexOf(".") > 0 ? packagedTypeFiles(ctx, analysis, module.slice(0, module.lastIndexOf("."))) : null;
  if (outer?.files.length === 1 && ctx.classAt.has(memberKey(outer.files[0]!, typeName))) {
    const hit = findMethodInClass(ctx, typeName, outer.files[0]!, name);
    const d = hit ? symbolIn(ctx, hit.file, hit.symbol) : undefined;
    if (hit && d) return [{ file: hit.file, def: d }];
    // A class declared directly in that nested type (`import a.Fixtures.Attr._`: `Attr`'s own `Match`).
    const nested = symbolIn(ctx, outer.files[0]!, name);
    if (nested && nested.name === name && ctx.classAt.has(memberKey(outer.files[0]!, name)) && declaredDirectlyIn(ctx, outer.files[0]!, typeName, nested)) return [{ file: outer.files[0]!, def: nested }];
  }
  return inDirectory();
}

/**
 * Where a bare `super` in `sourceSymbol` (`Class.method`) goes: the base
 * class's (own or inherited) method of the same name — or, from a
 * constructor, the base class's constructor.
 */
function superTarget(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  mkLink: MkLink,
): SymbolLink | null {
  const dot = sourceSymbol.indexOf(".");
  if (dot <= 0) return null;
  const consumer = sourceSymbol.slice(0, dot);
  const methodName = sourceSymbol.slice(dot + 1);
  const cls = ctx.classAt.get(memberKey(sourceFile, consumer));
  const base = bareClassName(cls?.extends);
  if (cls && !base) return prependeeTarget(ctx, cls, methodName, mkLink);
  if (!cls || !base) return null;
  const baseFile = locateClass(ctx, base, sourceFile, analysis.projectId);
  if (!baseFile) return null;
  const method = cls.methods.find((m) => m.name === methodName);
  const names = method && isConstructor(method, cls) ? [...CTOR_NAMES, "init", "initialize", base] : [methodName];
  for (const name of names) {
    const hit = findMethodInClass(ctx, base, baseFile, name);
    if (hit) return mkLink(hit.file, hit.symbol, hit.line, "INFERRED", "inheritance");
  }
  return null;
}

/**
 * `super` inside a method of a module a class prepends (Ruby `prepend Premium::Club`, the edition-extension
 * `prepend_mod_with`): the method of that name in the class that prepends it — the one the module was put in front
 * of. The module is matched by its name as the class writes it; the first prepending class defining the method is
 * the target, none when no class does.
 */
function prependeeTarget(ctx: LinkContext, module: ClassInfo, methodName: string, mkLink: MkLink): SymbolLink | null {
  const memos = ctx.memos;
  if (!memos.prependedBy) {
    const map = new Map<string, Array<{ file: string; cls: ClassInfo }>>();
    for (const a of ctx.analyses) {
      for (const c of a.classes) {
        for (const m of c.mixins ?? []) {
          if (m.kind !== "prepend") continue;
          const list = map.get(m.name) ?? map.set(m.name, []).get(m.name)!;
          list.push({ file: a.filePath, cls: c });
        }
      }
    }
    memos.prependedBy = map;
  }
  for (const { file, cls } of memos.prependedBy.get(module.name) ?? []) {
    const fn = cls.methods.find((m) => m.name === methodName);
    if (fn) return mkLink(file, `${cls.name}.${methodName}`, fn.line, "INFERRED", "inheritance");
  }
  return null;
}

/**
 * The one module/trait/interface the enclosing class (or a base class)
 * declares as a supertype that defines `method` — what a bare call reaches
 * when neither the class nor its base chain defines it. Two that do: none.
 */
function mixinMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  method: string,
  side: "instance" | "class" = "instance",
): { file: string; symbol: string; line: number } | null {
  const dot = sourceSymbol.indexOf(".");
  if (dot <= 0 || sourceSymbol.startsWith("route:")) return null;
  let name = sourceSymbol.slice(0, dot);
  let file: string | null = sourceFile;
  const found = new Map<string, { file: string; symbol: string; line: number }>();
  const seen = new Set<string>();
  for (let depth = 0; file && depth < MAX_BASE_DEPTH; depth++) {
    const key = memberKey(file, name);
    if (seen.has(key)) break;
    seen.add(key);
    const cls = ctx.classAt.get(key);
    if (!cls) break;
    // A module the class `extend`s adds to the class object, one it includes or prepends to an instance:
    // the side the call runs on sees only its own.
    const kinds = new Map<string, Set<string>>();
    for (const m of cls.mixins ?? []) (kinds.get(m.name) ?? kinds.set(m.name, new Set()).get(m.name)!).add(m.kind);
    const onSide = (t: string) => {
      const k = kinds.get(t);
      if (!k) return side === "instance" || t === cls.extends;
      return side === "class" ? k.has("extend") : k.has("include") || k.has("prepend");
    };
    const supertypes = (depth === 0 ? declaredSupertypes(cls, analysis) : cls.implements).filter(onSide);
    for (const raw of supertypes) {
      const mixin = bareClassName(raw);
      if (!mixin || mixin === bareClassName(cls.extends)) continue;
      const mixinFile = locateClass(ctx, mixin, file, ctx.projectOf.get(file) ?? "root");
      const entry = cls.mixins?.find((m) => bareClassName(m.name) === mixin);
      const asked = entry ? mixinMethodName(entry, method) : method;
      const hit = mixinFile && asked ? findMethodInClass(ctx, mixin, mixinFile, asked) : null;
      if (hit) found.set(`${hit.file}\0${hit.symbol}`, hit);
    }
    const base = bareClassName(cls.extends);
    if (!base) break;
    file = locateClass(ctx, base, file, ctx.projectOf.get(file) ?? "root");
    name = base;
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/**
 * A member the module a call names takes from a module it `use`s (`ClassInfo.mixins` flagged `injectedOnly`): the
 * function the used module defines for its users (`FunctionInfo.injected`), never one it only defines for itself.
 * `written` are the names the call's receiver may have (as the import wrote it, as the call spells it). The one
 * member among the used modules, else none: two modules defining it, or one outside the project, link nothing.
 */
function injectedMember(
  ctx: LinkContext,
  file: string,
  written: readonly string[],
  method: string,
): { file: string; symbol: string; line: number } | null {
  if (!ctx.injectingClasses) {
    ctx.injectingClasses = new Map();
    for (const a of ctx.analyses) {
      const injecting = a.classes.filter((c) => c.mixins?.some((m) => m.injectedOnly));
      if (injecting.length > 0) ctx.injectingClasses.set(a.filePath, injecting);
    }
  }
  const owner = ctx.injectingClasses.get(file)?.find((c) => written.includes(c.name));
  if (!owner) return null;
  const found = new Map<string, { file: string; symbol: string; line: number }>();
  for (const m of owner.mixins ?? []) {
    const hit = m.injectedOnly ? injectedIn(ctx, m.name, file, method) : null;
    if (hit) found.set(`${hit.file}\0${hit.symbol}`, hit);
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/**
 * The modules a `use` of `mixinName` (written in `fromFile`) hands its user, in order: the module itself, then each
 * module its `__using__` quote `use`s (`ClassInfo.injectedUses`), one level at a time under `seen`. A module outside the
 * project is not in the list and ends its branch.
 */
function injectedModules(ctx: LinkContext, mixinName: string, fromFile: string, seen: Set<string> = new Set()): Array<{ file: string; cls: ClassInfo }> {
  const mixinFile = locateClass(ctx, mixinName, fromFile, ctx.projectOf.get(fromFile) ?? "root");
  const cls = mixinFile ? ctx.classAt.get(memberKey(mixinFile, declaredTypeName(ctx, mixinFile, mixinName))) : undefined;
  if (!mixinFile || !cls || seen.has(`${mixinFile}\0${cls.name}`)) return [];
  seen.add(`${mixinFile}\0${cls.name}`);
  const out = [{ file: mixinFile, cls }];
  for (const next of cls.injectedUses ?? []) out.push(...injectedModules(ctx, next, mixinFile, seen));
  return out;
}

/**
 * `method` as the module `mixinName` (written in `fromFile`) defines it for its users (`FunctionInfo.injected`, a public
 * one: a private function is callable in the using module's body only), or a module its quote `use`s does; null where
 * the module is outside the project or defines it for itself only. The line is the injected definition's, never a
 * namesake the module defines for itself.
 */
function injectedIn(ctx: LinkContext, mixinName: string, fromFile: string, method: string): { file: string; symbol: string; line: number } | null {
  for (const { file, cls } of injectedModules(ctx, mixinName, fromFile)) {
    const fn = cls.methods.find((f) => f.injected && f.isExported && f.name === method);
    const def = fn ? symbolIn(ctx, file, `${cls.name}.${method}`) : undefined;
    if (fn && def) return { file, symbol: def.name, line: fn.line };
  }
  return null;
}

/**
 * The module an `alias` in the `__using__` quote of a module `sourceFile` `use`s (however deep) gives `head` at `line`
 * (`alias League.Repo` there, `Repo.save` here); null where the file has no such `use` or writes the alias itself
 * (the caller reads its own imports first).
 */
function injectedAlias(ctx: LinkContext, analysis: FileAnalysis, head: string, line: number): string | null {
  for (const cls of analysis.classes) {
    // Only the modules around the call: a `use` in a sibling module hands this one nothing.
    if (line < cls.line || line > cls.endLine) continue;
    for (const m of cls.mixins ?? []) {
      if (!m.injectedOnly) continue;
      for (const mod of injectedModules(ctx, m.name, analysis.filePath)) {
        const full = ownValue(mod.cls.injectedAliases, head);
        if (full) return full;
      }
    }
  }
  return null;
}

/**
 * The top-level function `name` declared by exactly one other file of
 * `sourceFile`'s directory in its language family — never a test file for
 * production code.
 */
function directoryFunction(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  name: string,
): { file: string; def: SymbolDef } | null {
  // Every call of a file naming the same function walks the folder's files again.
  const memo = (ctx.memos.directoryFunction ??= new Map<string, { file: string; def: SymbolDef } | null>());
  const key = `${analysis.filePath}\0${sourceFile}\0${name}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const found = directoryFunctionUncached(ctx, analysis, sourceFile, name);
  memo.set(key, found);
  return found;
}

/** True when the caller's directory scope declares a top-level function (not a class) of the name. */
function ownDirectoryFunction(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, name: string): boolean {
  const hit = directoryFunction(ctx, analysis, sourceFile, name);
  if (!hit) return false;
  return !!analysisByFileOf(ctx).get(hit.file)?.functions.some((f) => f.name === hit.def.name);
}

function directoryFunctionUncached(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  name: string,
): { file: string; def: SymbolDef } | null {
  const dir = sourceFile.slice(0, sourceFile.lastIndexOf("/") + 1);
  ctx.directoryFiles ??= filesByDirectory(ctx.analyses);
  const sourceIsTest = isTestFile(sourceFile, analysis.language);
  const family = extensionFamily(sourceFile);
  let found: { file: string; def: SymbolDef } | null = null;
  // Where the package is the scope (`packageScope`), the files of the caller's declared package in any folder of its
  // sub-project join the folder's own.
  const candidates = pluginFor(analysis.language)?.packageScope && analysis.packageName
    ? [...new Set([...(ctx.directoryFiles.get(dir) ?? []), ...samePackageFiles(ctx, analysis)])]
    : ctx.directoryFiles.get(dir) ?? [];
  for (const file of candidates) {
    if (file === sourceFile || extensionFamily(file) !== family) continue;
    if (!sourceIsTest && isTestFile(file, (ctx.languageOf.get(file) ?? analysis.language) as Language)) continue;
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    if (!sameDirectoryPackage(analysis, ctx.analysisByFile.get(file))) continue;
    // A file that declares another package than the caller's shares no scope with it, whatever the folder.
    const declared = ctx.analysisByFile?.get(file)?.packageName;
    if (analysis.packageName && declared && declared !== analysis.packageName) continue;
    const def = symbolIn(ctx, file, name);
    if (!def || def.name.includes(".")) continue;
    if (found) return null;
    found = { file, def };
  }
  return found;
}

/**
 * `targetLine`, moved to the twin that answers the call where the callee is a property with a read and a write accessor
 * (`FunctionInfo.accessor`, VB6 `Property Get` / `Property Let` under one name): a call that is the target of an
 * assignment (`CallInfo.written`) runs the write accessor (an object assignment the one taking an object where the
 * property has both, `FunctionInfo.accessorObject`), any other call the read one. A line that is no accessor of
 * the symbol, or a property that lacks the wanted accessor, keeps its line.
 */
function accessorTwinLine(ctx: LinkContext, file: string, symbol: string, targetLine: number, call: CallInfo): number {
  if (!pluginFor(ctx.languageOf.get(file) as Language)?.accessorTwinsByAccess) return targetLine;
  const target = analysisByFileOf(ctx).get(file);
  if (!target) return targetLine;
  let twins = (ctx.memos.accessorTwins ??= new Map()).get(target);
  if (!twins) {
    twins = new Map();
    const note = (name: string, fn: FunctionInfo): void => {
      if (!fn.accessor) return;
      const entry = twins!.get(name) ?? twins!.set(name, { lines: [] }).get(name)!;
      entry.lines.push(fn.line);
      const slot = fn.accessor === "get" ? "get" : fn.accessorObject ? "setObject" : "set";
      if (entry[slot] === undefined) entry[slot] = fn.line;
    };
    for (const fn of target.functions) note(fn.name, fn);
    for (const cls of target.classes) for (const m of cls.methods) note(`${cls.name}.${m.name}`, m);
    ctx.memos.accessorTwins!.set(target, twins);
  }
  if (twins.size === 0) return targetLine;
  const entry = twins.get(symbol);
  if (!entry || !entry.lines.includes(targetLine)) return targetLine;
  if (!call.written) return entry.get ?? targetLine;
  return (call.written === "object" ? entry.setObject ?? entry.set : entry.set ?? entry.setObject) ?? targetLine;
}

/**
 * The one procedure of the caller's sub-project and language that `FileAnalysis.projectGlobals` puts in the global
 * scope under `name` (bare call, `head` ""), or in module `head` (`Helpers.LogIt`). Two procedures of the name, a
 * caller whose own class (or a base, or a base the project does not declare and whose members `ClassInfo.baseMembers`
 * does not list) holds the name, a name the file's framework type holds (`implicitMembers`), and a parameter, local or
 * field of the head's name decide nothing: the caller's scopes come before the project's. A module in a namespace
 * (`ProjectGlobal.namespace`) counts only for a caller that opens it, or the Module itself (`FileAnalysis.openNamespaces`), or one the build imports project-wide (`SubProject.implicitImports`, a `.vbproj`'s `<Import Include>`).
 */
function projectGlobalMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceSymbol: string,
  head: string | null,
  name: string,
  line: number,
): { file: string; symbol: string; line: number } | null {
  if (head === null) return null;
  const fold = callablesFoldCase(analysis.language);
  const key = (n: string) => (fold ? n.toLowerCase() : n);
  if (!ctx.projectGlobalIndex) {
    const index = new Map<string, Array<{ file: string; symbol: string; module?: string; namespace?: string }>>();
    for (const a of ctx.analyses) {
      for (const g of a.projectGlobals ?? []) {
        const k = `${a.projectId}\0${a.language}\0${callablesFoldCase(a.language) ? g.name.toLowerCase() : g.name}`;
        const list = index.get(k) ?? index.set(k, []).get(k)!;
        if (!list.some((e) => e.file === a.filePath && e.symbol === g.symbol)) list.push({ file: a.filePath, symbol: g.symbol, ...(g.module ? { module: g.module } : {}), ...(g.namespace ? { namespace: g.namespace } : {}) });
      }
    }
    ctx.projectGlobalIndex = index;
  }
  // A module in a namespace is seen bare only where the caller sits in it or imports it (a root namespace written in front is the same one).
  const opened = [...(analysis.openNamespaces ?? []), ...projectImportsOf(ctx, analysis)].map(key);
  // `Imports League.Rules` opens the Module itself: its namespace plus its name.
  const opens = (ns: string) => opened.some((o) => o === ns || o.endsWith(`.${ns}`));
  const visible = (namespace: string | undefined, module?: string): boolean => {
    if (!namespace) return true;
    const ns = key(namespace);
    return opens(ns) || (module !== undefined && opens(`${ns}.${key(module)}`));
  };
  const entries = ctx.projectGlobalIndex.get(`${analysis.projectId}\0${analysis.language}\0${key(name)}`)?.filter((e) => visible(e.namespace, e.module) && (head === "" || (e.module !== undefined && key(e.module) === key(head))));
  if (!entries || entries.length !== 1) return null;
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const bound = (n: string) => !!callable && (callable.params.some((p) => key(p.name) === key(n)) || !!callable.localTypes?.some((l) => key(l.name) === key(n)));
  if (head === "" ? bound(name) : bound(head)) return null;
  if (head === "" && analysis.implicitMembers?.some((m) => key(m) === key(name))) return null;
  const owner = callerClass(ctx, analysis, sourceSymbol, line);
  if (owner) {
    const cls = analysis.classes.find((c) => c.name === owner);
    // A base the project does not declare (a framework `Form`) may hold the name: the bare call is its.
    // The plugin lists the members of a base it knows (`ClassInfo.baseMembers`); a base nothing states may hold any name.
    if (head === "" && cls?.extends && !typeFileFor(ctx, receiverTypeName(cls.extends, analysis.language) ?? cls.extends, analysis.filePath, analysis.projectId)) {
      if (!cls.baseMembers || cls.baseMembers.some((m) => key(m) === key(name))) return null;
    }
    const holds = (n: string) => !!cls && (cls.methods.some((m) => key(m.name) === key(n)) || cls.properties.some((p) => key(p.name) === key(n)));
    if (head === "" ? holds(name) || !!findMethodInClass(ctx, owner, analysis.filePath, name) : holds(head)) return null;
  }
  const [entry] = entries;
  const def = symbolIn(ctx, entry!.file, entry!.symbol);
  return def ? { file: entry!.file, symbol: def.name, line: def.line } : null;
}

/** The other files of `analysis`'s sub-project that declare its package (`packageScope`), whatever their folder. */
function samePackageFiles(ctx: LinkContext, analysis: FileAnalysis): string[] {
  ctx.samePackageIndex ??= new Map();
  const key = `${analysis.projectId}\0${analysis.language}\0${analysis.packageName}`;
  let files = ctx.samePackageIndex.get(key);
  if (!files) {
    files = ctx.analyses.filter((a) => a.projectId === analysis.projectId && a.language === analysis.language && a.packageName === analysis.packageName).map((a) => a.filePath);
    ctx.samePackageIndex.set(key, files);
  }
  return files.filter((f) => f !== analysis.filePath);
}

/** Every directory (with trailing slash) → the files directly inside it. */
function filesByDirectory(analyses: FileAnalysis[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const a of analyses) {
    const dir = a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1);
    const list = out.get(dir);
    if (list) list.push(a.filePath);
    else out.set(dir, [a.filePath]);
  }
  return out;
}

/** Longest receiver chain followed through member and return types (`this.a.b.c.m()`, `a.getB().getC().m()`); each hop types its own prefix, so the cap only bounds a pathological chain. */
const MAX_RECEIVER_CHAIN = 64;

/**
 * Strategy 2: resolve a qualified call through its receiver's DECLARED type.
 *
 * The receiver is everything before the leaf. Its first segment is looked up
 * the way the language scopes it — a typed local, then a parameter, then a
 * field of the enclosing class (`this.x` / `self.x` go straight to the
 * field); every further segment is a member of the previous segment's class
 * (`s.repo.Find()` on a Go receiver, `this.ctx.users.find()`). A container
 * lookup chained into the call (`app(Mailer::class)->send()`) carries its
 * type on the call itself (`CallInfo.receiverType`).
 *
 * The method part is always exactly the leaf: a receiver whose chain cannot
 * be typed to the end stays unresolved here rather than binding the leaf on
 * some intermediate type.
 */
function resolveThroughDeclaredType(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  analysis: FileAnalysis,
  ctx: LinkContext,
  parts: string[],
  leafName: string,
  mkLink: MkLink,
): SymbolLink | null {
  const dot = sourceSymbol.indexOf(".");
  const consumer = dot > 0 && !sourceSymbol.startsWith("route:") ? sourceSymbol.slice(0, dot) : "";
  // `x!.save()` / `x?.save()` mark the receiver; where a method's name ends in its mark (Ruby `update!`,
  // `valid?`), the mark is part of the name it calls.
  leafName = manifestFor(analysis.language as Language)?.marksEndNames ? leafName.replace(/\s+/g, "") : receiverSegment(leafName);

  // Several classes the receiver may be (`isinstance(x, (Club, Car))`, written `Club|Car`): the one that declares
  // the method is the receiver, when exactly one does and every alternative is a project class.
  if (call.receiverType?.includes("|") && !call.receiverQualifier) {
    const hits: InjectionPoint[] = [];
    for (const alt of call.receiverType.split("|").map((t) => t.trim())) {
      const typeName = receiverTypeName(alt, analysis.language);
      const imported = typeName ? importedTypeRef(ctx, typeName, sourceFile, analysis.projectId) : undefined;
      const name = typeName ? imported?.typeName ?? dealias(ctx, typeName, sourceFile) : null;
      const typeFile = name ? imported ? imported.typeFile : typeFileFor(ctx, name, sourceFile, analysis.projectId) : null;
      if (!name || !typeFile) return null;
      if (findMethodInClass(ctx, declaredTypeName(ctx, typeFile, name), typeFile, leafName)) {
        hits.push({ typeName: declaredTypeName(ctx, typeFile, name), typeFile, member: "", consumer });
      }
    }
    return hits.length === 1 ? linkThroughPoint(ctx, analysis, sourceFile, hits[0]!, leafName, mkLink) : null;
  }

  if (call.receiverType || call.receiverQualifier) {
    let typeName = receiverTypeName(call.receiverType, analysis.language, true);
    if (!typeName && !call.receiverQualifier) return null;
    if (typeName) typeName = unownedPathLeaf(ctx, typeName, sourceFile, analysis.projectId);
    const imported = typeName ? importedTypeRef(ctx, typeName, sourceFile, analysis.projectId) : undefined;
    // A Go alias of a package-written type (`type Expands = expand.Expand[Kind]`) is the class that package declares.
    const throughAlias = !imported && typeName ? aliasedWrittenType(ctx, typeName, sourceFile, analysis.projectId) : null;
    if (throughAlias && !throughAlias.ref) return null;
    if (typeName) typeName = imported?.typeName ?? throughAlias?.ref?.typeName ?? dealias(ctx, typeName, sourceFile);
    // `MatchEvent::HashScore(…)` inside `MatchLog`, which nests `MatchLog::MatchEvent`.
    // A class a barrel or an export alias passes on under the name the call states (`export { Club as Squad }`).
    const reexported = !imported && typeName ? reexportedType(ctx, typeName, sourceFile) : null;
    if (reexported) typeName = reexported.typeName;
    const nested = !imported && !reexported && typeName ? nestedTypeRef(ctx, consumer, typeName, sourceFile, false) : null;
    if (nested) typeName = nested.typeName;
    const direct = imported ?? throughAlias?.ref ?? reexported ?? nested;
    const written = call.receiverType?.trim().replace(/^::/, "");
    // A type written through its namespace (`league::Table`) is the declaration in that namespace, whichever
    // namesake (`rally::Table`) the bare name could also reach; a path no declaration bears out falls back to the name.
    const throughNamespace = !direct && typeName && written && written !== typeName && isNamespacePath(written)
      ? namespacedTypeRef(ctx, written, sourceFile, undefined) : undefined;
    let typeFile = direct ? direct.typeFile : (throughNamespace ? throughNamespace.typeFile : typeName ? typeFileFor(ctx, typeName, sourceFile, analysis.projectId) : null);
    if (throughNamespace === null) return null;
    // A language that names a class by its qualified path (`Billing::InvoiceService`)
    // declares it under that name, which the bare name does not find.
    if (typeName && !typeFile && written && written !== typeName && isNamespacePath(written)) {
      const qualified = typeFileFor(ctx, written, sourceFile, analysis.projectId);
      if (qualified) { typeName = written; typeFile = qualified; }
    }
    // A dotted package/namespace that is no project type is not a project namesake of the leaf.
    // Keep a file typeFileFor already named through the import directory.
    if (written && typeName) {
      // Written through a package an import binds outside the project (`(&model.Step{}).String()` with `model` a
      // library): no project namesake of the leaf is the receiver.
      if (!direct && !throughNamespace && writtenThroughLibraryPackage(ctx, written, typeName, sourceFile)) return null;
      ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
      const named = packageQualifiedFile(written, typeName, (n) => nameableClassFiles(ctx, n, sourceFile), (f) => ctx.analysisByFile!.get(f), analysis);
      // Written through a package an import binds (`[]*club_model.Shirt`): that directory's declaration.
      const inPackage = !direct && !throughNamespace && !named ? packageTypeRef(ctx, written, typeName, sourceFile) : null;
      if (named) typeFile = named;
      else if (inPackage) typeFile = inPackage.typeFile;
      else if (named === null && !typeFile) return null;
    }
    // `Garage::park()`: a path call names its type by what is in scope, never by a namesake or a lone declaration
    // elsewhere in the project (`pathCallTypesNeedScope`). Its link is the class-name one, not an injected receiver's.
    const pathCall = !!typeName && !imported && isPathCall(analysis, call);
    if (pathCall && typeName && typeFile && !pathCallInScope(ctx, analysis, sourceFile, call, typeName, typeFile)) return null;
    if (typeName && typeFile) typeName = declaredTypeName(ctx, typeFile, typeName);
    // A constant (`Table.new.build` inside `module Garage`, `Club::Table.new.build`) in a file declaring the name
    // twice: the declaration the caller's nesting reaches, as `classNameMember` reads it.
    if (typeName && typeFile && !direct && !throughNamespace && call.receiverType) {
      typeName = lexicalTwinKey(ctx, analysis, call.line, call.receiverType.trim(), typeFile, typeName) ?? typeName;
    }
    const point: InjectionPoint = {
      typeName: typeName ?? "",
      typeFile,
      member: "",
      consumer,
    };
    if (call.receiverQualifier) point.qualifier = call.receiverQualifier;
    const linked = linkThroughPoint(ctx, analysis, sourceFile, point, leafName, mkLink);
    if (linked && (pathCall || (imported && isPathCall(analysis, call))) && linked.strategy === "injection") {
      return { ...linked, strategy: "class-name", relation: relationForStrategy("class-name") };
    }
    return linked;
  }

  const receiver = receiverChainOf(call.name, analysis.language);
  if (!receiver || receiver.length === 0 || receiver.length > MAX_RECEIVER_CHAIN + 1 || receiverCutName(analysis, call)) return null;
  // A name a lambda around the call binds, typed by what the lambda is handed (`CallInfo.receiverFrom`): this
  // call's own scope, so another lambda binding the same name elsewhere in the method decides nothing here.
  if (call.receiverFrom && !receiver[0]!.call && !receiver[0]!.ctor) {
    const { from, element, argTypes } = call.receiverFrom;
    const bound = (argTypes ? genericHeadChainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, from, argTypes, element === true) : null)
      ?? initializerPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, { from, ...(element ? { element: true as const } : {}), ...(argTypes ? { argTypes } : {}) }, 0);
    const p = bound ? walkChain(ctx, bound, receiver.slice(1), false, undefined, analysis.language) : null;
    const link = p ? linkThroughPoint(ctx, analysis, sourceFile, p, leafName, mkLink) : null;
    if (link) return link;
  }
  // A parameter a nested block's own untyped declaration hides at this site (`CallInfo.boundLocally` on a dotted
  // call): its declared type is not the receiver's. A typed block element (`localTypes` with type/from) still is.
  if (call.boundLocally && !receiver[0]!.ctor && !receiver[0]!.call) {
    const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
    const head = receiver[0]!.name;
    if (callable?.params.some((p) => p.name === head)
      && !callable.localTypes?.some((l) => l.name === head && (l.type || l.from || l.qualifier))) return null;
  }
  const branches: InjectionPoint[] = [];
  const firstCall = call.chainArgTypes ? receiver.find((seg) => seg.call && !seg.ctor) : undefined;
  const literals = firstCall ? { seg: firstCall, types: call.chainArgTypes!, file: sourceFile, language: analysis.language } : undefined;
  ctx.chainSite = { file: sourceFile, symbol: sourceSymbol, line: call.line };
  let point: InjectionPoint | null;
  try {
    point = chainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, receiver, 0, false, branches, literals);
  } finally {
    ctx.chainSite = undefined;
  }
  if (point) return linkThroughPoint(ctx, analysis, sourceFile, point, leafName, mkLink);
  if (branches.length === 0) return collectionExtensionLink(ctx, analysis, sourceFile, sourceSymbol, consumer, receiver, leafName, mkLink);
  if (branches.length < 2) return null;
  // A local typed differently per branch (`const api = slug ? guestApi(slug).clubs : playerApi().clubs`, one conditional initializer), or a
  // parameter declared `Club | Player` / `Club & Named`: each candidate class that declares the member is linked.
  // Candidates reaching ONE method — a base all of them inherit it from — link once per class (that body runs
  // whichever the branch gave, on that branch's class). Candidates reaching different methods each link, AMBIGUOUS:
  // a run-time choice picks one and nothing says which. A candidate declaring no such member is skipped; when only
  // one declares it, that link stays INFERRED (the member names its class).
  const fanOut = branches.every((b) => b.choice);
  const out: SymbolLink[] = [];
  for (const b of branches) {
    const p = walkChain(ctx, b, receiver.slice(1), false, undefined, analysis.language);
    const link = p ? linkThroughPoint(ctx, analysis, sourceFile, p, leafName, mkLink) : null;
    if (!link) {
      if (fanOut) continue;
      return null;
    }
    // Not a choice (separate declarations): every candidate must reach ONE method, else the local stays untyped.
    if (!fanOut && out[0] && (out[0].targetFile !== link.targetFile || out[0].targetSymbol !== link.targetSymbol)) return null;
    if (!out.some((o) => o.targetFile === link.targetFile && o.targetSymbol === link.targetSymbol && o.viaType === link.viaType && o.viaTypeFile === link.viaTypeFile)) out.push(link);
  }
  if (out.length === 0) return null;
  if (new Set(out.map((o) => `${o.targetFile}|${o.targetSymbol}`)).size > 1) for (const o of out) o.confidence = "AMBIGUOUS";
  ctx.extraLinks.push(...out.slice(1));
  return out[0]!;
}

/** An attribute assignment (`club.status = x`) no method `status=` serves, and the project class its receiver is typed as. */
export interface AttributeWriteSite {
  /** The writing function as symbols name it (`Class.method`), its file and the line of the assignment. */
  function: string;
  file: string;
  line: number;
  /** The attribute, without the `=`. */
  member: string;
  /** The receiver's class and the file declaring it. */
  typeName: string;
  typeFile: string;
}

/**
 * A `CallInfo.syntax` setter (`club.status=`) that reached no method may still assign a field the receiver's class
 * declares — an ORM column no `def` backs. The receiver is typed as any call's is (a typed local, each hop of a chain
 * by its declared return); whether the class declares the member is decided by `joinAttributeWrites` once the
 * languages' project passes have added what the source never writes (schema columns).
 */
function recordAttributeWrite(sourceFile: string, sourceSymbol: string, call: CallInfo, analysis: FileAnalysis, ctx: LinkContext): void {
  if (!ctx.attributeWrites) return;
  const member = /^([A-Za-z_]\w*)=$/.exec(call.name.slice(call.name.lastIndexOf(".") + 1))?.[1];
  if (!member || call.name.indexOf(".") < 0) return;
  const receiver = receiverChainOf(call.name, analysis.language);
  if (!receiver || receiver.length === 0 || receiver.length > MAX_RECEIVER_CHAIN + 1 || receiverCutName(analysis, call)) return;
  const dot = sourceSymbol.indexOf(".");
  const consumer = dot > 0 && !sourceSymbol.startsWith("route:") ? sourceSymbol.slice(0, dot) : "";
  // `self.status = x` is the enclosing class's own attribute; any other head is typed as a call's receiver is.
  const own = receiver.length === 1 && !receiver[0]!.call && SELF_HEADS.has(receiver[0]!.name) && consumer;
  const point = own ? { typeName: consumer, typeFile: typeFileFor(ctx, consumer, sourceFile, analysis.projectId), qualifier: undefined } : chainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, receiver, 0, false);
  if (!point?.typeName || !point.typeFile || point.qualifier) return;
  const typeName = declaredTypeName(ctx, point.typeFile, point.typeName);
  if (!ctx.classAt.has(memberKey(point.typeFile, typeName))) return;
  for (const line of [call.line, ...(call.siteLines ?? [])]) ctx.attributeWrites.push({ function: sourceSymbol, file: sourceFile, line, member, typeName, typeFile: point.typeFile });
}

/**
 * The type a call's receiver chain (`club.manager` in `club.manager.notify()`) resolves to through
 * declared members and return types, and whether the project declares it; null when the chain cannot be typed.
 */
function chainReceiverType(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
): { name: string; project: boolean } | null {
  const receiver = receiverChainOf(call.name, analysis.language);
  if (!receiver || receiver.length < 2 || receiver.length > MAX_RECEIVER_CHAIN + 1 || receiverCutName(analysis, call)) return null;
  const dot = sourceSymbol.indexOf(".");
  const consumer = dot > 0 && !sourceSymbol.startsWith("route:") ? sourceSymbol.slice(0, dot) : "";
  const point = chainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, receiver, 0, false);
  if (!point?.typeName) return null;
  const project = !!point.typeFile && ctx.classAt.has(memberKey(point.typeFile, declaredTypeName(ctx, point.typeFile, point.typeName)));
  return { name: point.typeName, project };
}

/**
 * Whether a type as a declaration writes it (`*time.Time`, `mo.Option[Club]`) is a library package's, in a language where
 * a package is the scope. Not when it may still hold the class `target` a name guess picked: its type arguments name it
 * (`nullable.Nullable[Club]`, whose `Get()` is a `Club`), or a function or method of the declaring file that returns this type
 * builds that class (`func newSquad() api.Squad { return &squad{} }`, a library interface the project implements).
 */
function writtenFromLibrary(ctx: LinkContext, declared: { type: string; file: string } | null | undefined, target?: string): boolean {
  if (!declared || !packageScoped(ctx.languageOf.get(declared.file) ?? "")) return false;
  // Any type the text names through a package no project directory holds, as a collection's element too (`[]cli.Flag`).
  const holder = analysisByFileOf(ctx).get(declared.file);
  const qualifier = /(?<![\w.])([A-Za-z_]\w*)\.[A-Za-z_]\w*/g;
  let library = false;
  for (let m = qualifier.exec(declared.type); m && holder && !library; m = qualifier.exec(declared.type)) library = headNamesForeignPackage(holder, m[1]!, ctx);
  if (!library) return false;
  if (!target) return true;
  if (perTypeName(TARGET_WORD_PATTERNS, target, (t) => new RegExp(`(?<![\\w.])${escapeRegex(t)}(?![\\w])`)).test(declared.type)) return false;
  const builds = (f: { returnType?: string | null; declaredReturn?: string | null; calls: CallInfo[] }): boolean =>
    (f.declaredReturn ?? f.returnType)?.trim() === declared.type.trim() && f.calls.some((c) => c.construction === "literal" && c.name.split(".").pop() === target);
  return !(holder?.functions.some(builds) || holder?.classes.some((c) => c.methods.some(builds)));
}

/**
 * Whether the value a receiver chain reads comes out of a library type, in a language where a package is the scope
 * (`packageScoped`): its head is declared through a package no project directory holds (a parameter `end time.Time`, a
 * package variable `var Cmd = &cli.Command{}`), a hop's declared type is such (`in.AsOf` a `time.Time` field,
 * `clock.Now()` a project function returning one), or the head is a local initialized from one of these (`v := m.DeletedAt`,
 * `for _, f := range Cmd.Flags`, `file, err := os.Create(p)`). What a library value's member returns is nobody's
 * project type, so a name guess never picks a project member of the same name for it. A chain the linker cannot read
 * is not judged (false).
 */
function chainFromLibrary(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  chain: ChainSegment[],
  depth: number,
  /** The class the name guess picked, which a library type that may hold it does not refuse. */
  target?: string,
): boolean {
  if (chain.length === 0 || chain.length > MAX_RECEIVER_CHAIN + 1 || depth >= MAX_INITIALIZER_DEPTH) return false;
  const head = chain[0]!;
  if (head.ctor) return false;
  if (!head.call) {
    const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
    const key = nameKey(analysis.language, head.name);
    const locals = callable?.localTypes?.filter((l) => nameKey(analysis.language, l.name) === key) ?? [];
    const param = callable?.params.find((p) => nameKey(analysis.language, p.name) === key);
    if (locals.length > 0) {
      // A name several blocks declare (`img` in each subtest) is a library's only when every declaration is: the call may
      // sit in any of them.
      if (locals.every((l) => {
        if (l.type) return writtenFromLibrary(ctx, { type: l.type, file: sourceFile }, target);
        const initializer = l.from ? receiverChainOf(`${l.from}.x`, analysis.language) : null;
        return !!initializer && chainFromLibrary(ctx, analysis, sourceFile, sourceSymbol, consumer, initializer, depth + 1, target);
      })) return true;
    } else if (param) {
      if (param.type && writtenFromLibrary(ctx, { type: param.type, file: sourceFile }, target)) return true;
    } else if (chain.length >= 2 && headNamesForeignPackage(analysis, head.name, ctx)) {
      return true;
    } else if (!callable?.boundNames?.includes(head.name) && writtenFromLibrary(ctx, moduleVariableType(ctx, analysis, head.name), target)) {
      return true;
    }
  }
  for (let k = chain.length; k >= (head.call ? 1 : 2); k--) {
    if (writtenFromLibrary(ctx, chainDeclaredType(ctx, analysis, sourceFile, sourceSymbol, consumer, chain.slice(0, k), depth), target)) return true;
  }
  return false;
}

/** {@link chainFromLibrary} for the receiver of `call` as written (not a name that keeps only the last names of a path). */
function receiverFromLibrary(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, call: CallInfo, target?: string): boolean {
  if (!packageScoped(analysis.language) || receiverCutName(analysis, call) || call.receiverCut) return false;
  const receiver = receiverChainOf(call.name, analysis.language);
  if (!receiver || receiver.length === 0) return false;
  const dot = sourceSymbol.indexOf(".");
  const consumer = dot > 0 && !sourceSymbol.startsWith("route:") ? sourceSymbol.slice(0, dot) : "";
  return chainFromLibrary(ctx, analysis, sourceFile, sourceSymbol, consumer, receiver, 0, target);
}

/**
 * Whether the receiver's type, where the linker can type it, refuses a member a name guess picked
 * (`unique-global`, `deep-qualified`). The type is what Strategy 2 reads — a stated type, a local typed by
 * the call initializing it (`localTypes[].from`), each hop of a chain through declared field and return
 * types (`club.league` → `League`). When that is a project type which, with its ancestors and mixins,
 * does not declare the member, the call is on a value of that type: another class's member of the name
 * is coincidence (`season_ticket.player_id` on a `SeasonTicket` is its column, never `Contract.player_id`),
 * and a member the type lacks but a library supplies stays unlinked. An extension method is called on a
 * type that does not declare it, so the type never refuses one.
 */
function receiverTypeRefuses(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  leafName: string,
  target: { file: string; symbol: string },
): boolean {
  if (ctx.extensionMethods.has(`${target.file}\0${target.symbol}`)) return false;
  // The call states its receiver's type: Strategy 7's own veto reads it as written.
  if (call.receiverType || call.receiverQualifier || receiverCutName(analysis, call)) return false;
  const receiver = receiverChainOf(call.name, analysis.language);
  if (!receiver || receiver.length === 0 || receiver.length > MAX_RECEIVER_CHAIN + 1) return false;
  // A head the callable itself binds — a local (typed as written or by its initializer) or a parameter —, its
  // own instance's member chain (`this.club.x`), or, where the name spells the receiver from its head
  // (`callPathsFromHead`, the call not `receiverCut`), a typed field of the caller's class or a module binding the
  // name reaches. Where a name keeps only its last segments (`items[0].league.relegate(` read as
  // `league.relegate`), a field of that name is not the receiver at all.
  const head = receiver[0]!;
  if (head.ctor || head.call) return false;
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const key = nameKey(analysis.language, head.name);
  const dot = sourceSymbol.indexOf(".");
  const consumer = dot > 0 && !sourceSymbol.startsWith("route:") ? sourceSymbol.slice(0, dot) : "";
  const bound = SELF_HEADS.has(head.name)
    ? receiver.length >= 2
    : (!!callable && (callable.localTypes?.some((l) => nameKey(analysis.language, l.name) === key) || callable.params.some((p) => nameKey(analysis.language, p.name) === key))) ||
      (!!pluginFor(analysis.language)?.callPathsFromHead && !call.receiverCut && !callable?.untypedLocals?.includes(head.name) &&
        !!scopedName(ctx, analysis, sourceFile, sourceSymbol, consumer, head.name, 0));
  if (!bound) return false;
  if (call.boundLocally && callable?.params.some((p) => p.name === head.name)) return false;
  const point = chainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, receiver, 0, false);
  if (!point?.typeFile || !point.typeName || point.qualifier) return false;
  const typeName = declaredTypeName(ctx, point.typeFile, point.typeName);
  if (!ctx.classAt.has(memberKey(point.typeFile, typeName))) return false;
  // A namesake in another namespace (`Overlay::Concerns::Club` beside `Club`) may be a part of the type
  // mixed in by a means the analysis does not read (a namespace list applied at load time): never refused.
  const leafOf = (name: string) => name.split(/::|\./).pop();
  const owner = target.symbol.slice(0, target.symbol.lastIndexOf("."));
  if (owner && leafOf(owner) === leafOf(typeName)) return false;
  const member = manifestFor(analysis.language as Language)?.marksEndNames ? leafName.replace(/\s+/g, "") : receiverSegment(leafName);
  const own = findMethodInClass(ctx, typeName, point.typeFile, member, sourceFile);
  return !own || own.file !== target.file || own.symbol !== target.symbol;
}

/**
 * Where a receiver chain ends: its head as the enclosing callable scopes it
 * (or a constructed instance, an own method's result, a project class), then
 * each further segment as a member of the previous one's class — a field
 * through its declared type, a call through its declared return type.
 * `depth` counts the initializer calls already followed to type a local;
 * `awaited`: the chain's value is awaited, so its last call yields what its
 * task/promise resolves to.
 */
function chainPoint(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  receiver: ChainSegment[],
  depth: number,
  awaited: boolean,
  /** Receives the head's per-branch types when its local is typed differently per branch (see {@link scopedName}). */
  branches?: InjectionPoint[],
  /** The class literals the chain's first call is handed (`CallInfo.chainArgTypes`). */
  literals?: ChainLiterals,
): InjectionPoint | null {
  const head = receiver[0]!;
  let point: InjectionPoint | null;
  let rest: ChainSegment[];
  if (head.ctor) {
    // `new Report(…).render()` — an instance of the class named.
    point = instancePoint(ctx, head.name, sourceFile, analysis.projectId, consumer);
    rest = receiver.slice(1);
  } else if (receiver.length >= 2 && !head.call && SELF_HEADS.has(head.name)) {
    const own = receiver[1]!;
    // Inside an extension function, `this` is its receiver (`this.bay.count()` in `fun Garage.total()`).
    const self = consumer ? null : receiverPoint(ctx, analysis, sourceFile, findEnclosingCallable(ctx, analysis, sourceSymbol));
    // An instance member the callable itself states the type of (`localTypes` named `this.club`: a plugin read it off
    // the object `this` is, a Vue component's `data()`), where no class is the receiver.
    const stated = !self && !consumer && !own.call ? scopedName(ctx, analysis, sourceFile, sourceSymbol, consumer, `${head.name}.${own.name}`, depth) : null;
    // `self.open_tally().__enter__()`: the method states what entering its result gives.
    const owner = self ?? (consumer && ctx.classAt.has(memberKey(sourceFile, consumer)) ? { typeName: consumer, typeFile: sourceFile } : null);
    const hit = own.call && receiver[2]?.call && owner?.typeFile && runHasResultHops(ctx) ? findMethodInClass(ctx, owner.typeName, owner.typeFile, own.name) : null;
    const entered = hit ? resultHopPoint(ctx, hit.file, symbolIn(ctx, hit.file, hit.symbol), receiver[2], consumer) : null;
    point = entered ?? stated ?? (self
      ? own.call ? methodResult(ctx, self, own.name, false, undefined, literalsFor(literals, own)) : ctx.memberTypes.get(memberKey(self.typeFile!, self.typeName))?.get(nameKey(analysis.language, own.name)) ?? readerResult(ctx, self, own.name)
      : own.call ? ownMethodResult(ctx, sourceFile, consumer, own.name, false, literalsFor(literals, own)) : ownMember(ctx, sourceFile, consumer, own.name)
        ?? (consumer && ctx.classAt.has(memberKey(sourceFile, consumer)) ? readerResult(ctx, { typeName: consumer, typeFile: sourceFile, member: "", consumer }, own.name) : null)
        ?? globalMember(ctx, sourceFile, own.name));
    rest = receiver.slice(entered ? 3 : 2);
    // `this.provider.get().save()`: the field declares a wrapper and the next hop takes the value out of it.
    const wrapped = point?.typeFile ? null : wrappedHead(ctx, analysis, sourceFile, sourceSymbol, consumer, own.name, receiver[2], true);
    if (wrapped) {
      point = wrapped;
      rest = receiver.slice(3);
    }
  } else if (head.call) {
    // `root().getPriority()` — what the enclosing class's own method returns;
    // `Report(…).render()` where no such method exists and `Report` is a
    // class — the instance its constructor makes (as Strategy 5 reads a bare
    // class call).
    // `open_tally().__enter__()`: the function states what entering its result gives.
    const called = receiver[1]?.call && runHasResultHops(ctx) ? calledFunction(ctx, analysis, sourceFile, sourceSymbol, head.name) : null;
    const entered = called ? resultHopPoint(ctx, called.file, called.def, receiver[1], consumer) : null;
    point = entered ?? (!ownClass(ctx, sourceFile, consumer) && argumentsMisfit(ctx, analysis, sourceFile, sourceSymbol, consumer, head) ? null : ownMethodResult(ctx, sourceFile, consumer, head.name, awaited && receiver.length === 1, literalsFor(literals, head), { analysis, symbol: sourceSymbol }))
      ?? instancePoint(ctx, head.name, sourceFile, analysis.projectId, consumer, true)
      ?? importedFunctionResult(ctx, analysis, sourceFile, sourceSymbol, consumer, head.name, awaited && receiver.length === 1)
      ?? (depth > 0 || (ownClassLacks(ctx, sourceFile, consumer, head.name) && !argumentsMisfit(ctx, analysis, sourceFile, sourceSymbol, consumer, head)) ? sameFileFunctionResult(ctx, analysis, sourceFile, sourceSymbol, consumer, head.name, awaited && receiver.length === 1) : null)
      ?? passThroughResult(ctx, analysis, sourceFile, sourceSymbol, consumer, head, depth);
    rest = receiver.slice(entered ? 2 : 1);
    // `useLeague().clubs.getAll()`: a member of the object literal the function returns, typed by what it holds.
    if (!point && rest[0] && !rest[0].call) {
      const called = calledFunction(ctx, analysis, sourceFile, sourceSymbol, head.name);
      point = called ? returnedMemberPoint(ctx, called.file, called.def, rest[0].name, consumer) : null;
      if (point) rest = rest.slice(1);
    }
  } else {
    // `provider.get().save()`, `_lazy.Value.Save()`: a head declared as a wrapper, then the hop out of it.
    const wrapped = wrappedHead(ctx, analysis, sourceFile, sourceSymbol, consumer, head.name, receiver[1], false);
    // `ports.repo.save()`, `ports.repo.inner.save()`: a member of the parameter's inline object type, stated as a local
    // named by its whole path; the longest stated path is the point.
    let stated = 0;
    if (!wrapped) {
      for (let k = Math.min(receiver.length, MAX_STATED_PATH); k >= 2 && !stated; k--) {
        const segments = receiver.slice(0, k);
        if (!segments.some((r) => r.call) && statedMemberLocal(ctx, analysis, sourceSymbol, segments.map((r) => r.name).join("."))) stated = k;
      }
    }
    point = stated ? scopedName(ctx, analysis, sourceFile, sourceSymbol, consumer, receiver.slice(0, stated).map((r) => r.name).join("."), depth) : wrapped ?? scopedName(ctx, analysis, sourceFile, sourceSymbol, consumer, head.name, depth, branches);
    rest = receiver.slice(wrapped ? 2 : stated || 1);
    // `League::SERVICE.process` — a variable a namespace declares, written by its qualified name
    // (`ModuleBindingInfo.name` of a binding inside a namespace).
    ctx.hasQualifiedBindings ??= ctx.analyses.some((a) => a.moduleBindings?.some((b) => b.name.includes("::") || b.lexical?.name.includes("::")));
    for (let k = receiver.length; !point && ctx.hasQualifiedBindings && k >= 2 && /^[A-Z]/.test(head.name); k--) {
      const segments = receiver.slice(0, k);
      if (segments.some((r) => r.call)) continue;
      point = moduleBindingPoint(ctx, analysis, sourceFile, consumer, segments.map((r) => r.name).join("::"));
      if (point) rest = receiver.slice(k);
    }
    // `League::Club.find(id)` where constants are looked up lexically: the class at that path heads the chain.
    let names = 1;
    while (!point && names < receiver.length && !receiver[names]!.call && /^[A-Z]/.test(receiver[names]!.name)) names++;
    // Only a chain through a call on it: `League::Club.find` itself is a class call, linked by its class name.
    const path = names > 1 && names < receiver.length && /^[A-Z]/.test(head.name)
      ? lexicalPathRef(ctx, receiver.slice(0, names).map((r) => r.name).join("::"), sourceFile, analysis.projectId)
      : undefined;
    if (path) {
      point = { ...path, member: "", consumer, container: false };
      rest = receiver.slice(names);
    }
    // `com.example.league.Fixtures.Kickoff.open().time()`: the chain starts at the class its full package path names
    // (a class nested in it when the path goes on through capitalized names).
    // A receiver that is only the class path (`pkg.Fixtures.Kickoff` of a static call) is linked by its class name instead.
    if (!point && receiver.length >= 3 && !head.call && receiver.some((r) => r.call)) {
      const names: string[] = [];
      for (const r of receiver) {
        if (r.call) break;
        names.push(r.name);
      }
      const owner = names.length >= 2 ? packagePathOwner(ctx, analysis, names) : null;
      if (owner) {
        const nested = nestedClassPoint(ctx, owner.file, receiver, owner.k, consumer);
        const held = nested ?? { point: { typeName: names[owner.k]!, typeFile: owner.file, member: "", consumer, container: false }, rest: receiver.slice(owner.k + 1) };
        if (nested || owner.k === names.length - 1) {
          point = held.point;
          rest = held.rest;
        }
      }
    }
    // `Factory::getInstance()->run()` — a call on a project class itself; `PlayerService.instance.add()` — a
    // static member of one.
    if (!point && rest[0] && /^[A-Z]/.test(head.name)) {
      const imported = importedTypeRef(ctx, head.name, sourceFile, analysis.projectId);
      const typeFile = imported ? imported.typeFile : typeFileFor(ctx, head.name, sourceFile, analysis.projectId);
      if (typeFile) {
        point = { typeName: imported?.typeName ?? head.name, typeFile, member: "", consumer, container: false };
        // `Fixtures.Kickoff.Open().Time()`: a class nested in the head, then a call on it.
        const nested = !imported && rest[0]!.call === false && rest.some((r) => r.call) ? nestedClassPoint(ctx, typeFile, receiver, 0, consumer) : null;
        if (nested) {
          point = nested.point;
          rest = nested.rest;
        }
        // `Club.new().train()` (`constructorCalls`): the call constructs the class named, so the chain goes on from the instance.
        if (depth > 0 && rest[0]!.call && isConstructorCall(analysis.language, rest[0]!.name)) rest = rest.slice(1);
      }
    }
    // `store.NewRepo()` — a function reached through an imported package or
    // module: the chain goes on from what that function is declared to return.
    // Guarded: `db := db.GetEngine(ctx)` names a local after the package it
    // calls, and resolving the call would type the local by itself again.
    const guard = `${sourceFile}\0${sourceSymbol}\0${head.name}.${rest[0]?.name ?? ""}`;
    if (!point && rest[0]?.call && !resolvingPackageCalls.has(guard) && analysis.imports.some((i) => i.specifiers.includes(head.name) || i.source.split(/[./\\:]/).pop() === head.name)) {
      const name = `${head.name}.${rest[0].name}`;
      const written = findEnclosingCallable(ctx, analysis, sourceSymbol)?.calls.find((c) => c.name === name);
      resolvingPackageCalls.add(guard);
      let link: SymbolLink | null;
      try {
        link = resolveCallToDefinition(sourceFile, sourceSymbol, written ?? { name, kind: "internal", target: null, line: 0 }, analysis, ctx);
      } finally {
        resolvingPackageCalls.delete(guard);
      }
      // `league.Status(x)` where `Status` is a defined type (`ClassInfo.kind: "type"`): a conversion, its result a `Status`.
      if (link && (link.relation === "calls" || link.relation === "instantiates") && ctx.classAt.get(memberKey(link.targetFile, link.targetSymbol))?.kind === "type") {
        point = { typeName: link.targetSymbol, typeFile: link.targetFile, member: "", consumer, container: false };
        rest = rest.slice(1);
      } else if (link && link.relation === "calls") {
        point = returnedPoint(ctx, instanceReturn(linkedDef(ctx, link)), link.targetFile, { typeName: "", typeFile: null, consumer });
        rest = rest.slice(1);
      }
    }
  }
  return walkChain(ctx, point, rest, awaited, literals, analysis.language);
}

/**
 * A receiver chain that goes on from the class at `receiver[at]` (declared in `file`) through capitalized names: the
 * class nested along that path (`Fixtures.Kickoff` in `Fixtures.Kickoff.Open().Time()`) as the next point, and what
 * is left of the chain. The longest path some class of the file bears out; null when none does.
 */
function nestedClassPoint(ctx: LinkContext, file: string, receiver: readonly ChainSegment[], at: number, consumer: string): { point: InjectionPoint; rest: ChainSegment[] } | null {
  const classes = ctx.analysisAt.get(file)?.classes;
  if (!classes) return null;
  let end = at + 1;
  while (end < receiver.length && !receiver[end]!.call && /^[A-Z]/.test(receiver[end]!.name)) end++;
  for (let stop = end; stop > at + 1; stop--) {
    const typeName = nestedClassByPath(classes, receiver.slice(at, stop).map((r) => r.name).join("."));
    if (typeName) return { point: { typeName, typeFile: file, member: "", consumer, container: false }, rest: receiver.slice(stop) };
  }
  return null;
}

/** The class literals the first call of a receiver chain is handed (`CallInfo.chainArgTypes`), with that call's segment and the file they are written in. */
interface ChainLiterals {
  seg: ChainSegment;
  types: Array<string | null>;
  file: string;
  language: string;
}

/** The literals when `seg` is the call they were written on. */
function literalsFor(literals: ChainLiterals | undefined, seg: ChainSegment): ChainLiterals | undefined {
  return literals && literals.seg === seg ? literals : undefined;
}

/** Whether any function of the run (a method too) states `resultHops`. */
function runHasResultHops(ctx: LinkContext): boolean {
  return (ctx.hasResultHops ??= ctx.analyses.some((a) => a.functions.some((f) => f.resultHops) || a.classes.some((c) => c.methods.some((m) => m.resultHops))));
}

/**
 * A call of `fn` followed by the call `hop` on its result, where the function states what that hop returns
 * (`FunctionInfo.resultHops`: a context-manager generator entered by `with`): the type, read in the function's file.
 */
function resultHopPoint(ctx: LinkContext, file: string, def: SymbolDef | undefined, hop: ChainSegment | undefined, consumer: string): InjectionPoint | null {
  if (!def || !hop?.call) return null;
  const type = ownValue(functionOfDef(ctx, file, def)?.fn.resultHops, hop.name);
  return type ? returnedPoint(ctx, type, file, { typeName: "", typeFile: null, consumer }) : null;
}

/** Each further segment of a receiver chain, from the point its head is typed as. */
function walkChain(ctx: LinkContext, start: InjectionPoint | null, rest: readonly ChainSegment[], awaited: boolean, literals?: ChainLiterals, language?: string): InjectionPoint | null {
  let point = start;
  for (let i = 0; i < rest.length; i++) {
    const seg = rest[i]!;
    if (!point?.typeFile) return null;
    // `findAll().@element().league()`: the hop reads the type the segment before it DECLARES, which is no project class.
    const after = rest[i + 1];
    if (after?.call && after.name === ELEMENT_HOP) {
      point = elementHop(ctx, point, seg, after);
      if (!point) return null;
      i++;
      continue;
    }
    // `repo.findAsync(id).join()`: the unwrapping call takes the value out of the wrapper the call before it declares.
    // What the hop after this segment takes out of a declared type, asked once: gated on the hop's name, so no
    // segment's declared type is read for a hop that takes nothing.
    const takes = after ? valueOutOf(ctx.languageOf.get(point.typeFile))?.takes(after) ?? null : null;
    if (seg.call && after?.call) {
      const unwrapped = takes?.wrapper ? methodResult(ctx, point, seg.name, false, after) : null;
      if (unwrapped) {
        point = unwrapped;
        i++;
        continue;
      }
    }
    // `a.getLazy().value`, `a.provider.get()`, `a.lazy.Value`, `repo.all().get(0)`, `club.players.get(0)`: a field or
    // method declaring a wrapper, a list or a map, then the hop out of it.
    // (A call then a call is the wrapper step above, unless the second takes an element.)
    if (after && takes && (!seg.call || !after.call || takes.element)) {
      const declared = seg.call ? methodDeclaredReturn(ctx, point, seg.name) : fieldDeclaredType(ctx, point, seg.name);
      const unwrapped = declared ? unwrappedDeclared(ctx, declared, after, point.consumer) : null;
      if (unwrapped) {
        point = unwrapped;
        i++;
        continue;
      }
    }
    // `bench.open_tally().__enter__()`: the method states what entering its result gives.
    if (seg.call && after?.call && runHasResultHops(ctx)) {
      const hit = findMethodInClass(ctx, point.typeName, point.typeFile, seg.name);
      const entered = hit ? resultHopPoint(ctx, hit.file, symbolIn(ctx, hit.file, hit.symbol), after, point.consumer) : null;
      if (entered) {
        point = entered;
        i++;
        continue;
      }
    }
    point = seg.call
      ? methodResult(ctx, point, seg.name, awaited && i === rest.length - 1, undefined, literalsFor(literals, seg))
      : ctx.memberTypes.get(memberKey(point.typeFile, point.typeName))?.get(nameKey(ctx.languageOf.get(point.typeFile), seg.name)) ??
        promotedMemberPoint(ctx, point.typeName, point.typeFile, seg.name, new Set()) ?? readerResult(ctx, point, seg.name) ?? getterResult(ctx, point, seg.name) ?? beanPropertyResult(ctx, language, point, seg.name);
  }
  return point;
}

/** The language's hook for taking a value out of a declared type (`valueOut`), if it states one. */
function valueOutOf(language: string | undefined): ValueOutHook | undefined {
  return manifestFor((language ?? "") as Language)?.valueOut;
}

/**
 * Whether the project declares a class named like a wrapper where the declaring file could mean it: same language
 * family (the manifest's `family`) and same sub-project. A namesake in another family or service shadows nothing.
 */
function wrapperShadowed(ctx: LinkContext, name: string, declFile: string): boolean {
  const family = manifestFor((ctx.languageOf.get(declFile) ?? "") as Language)?.family;
  const project = ctx.projectOf.get(declFile) ?? "root";
  return (ctx.classFiles.get(name) ?? []).some((f) => {
    const other = manifestFor((ctx.languageOf.get(f) ?? "") as Language)?.family;
    return (family !== undefined ? other === family : ctx.languageOf.get(f) === ctx.languageOf.get(declFile)) && (ctx.projectOf.get(f) ?? "root") === project;
  });
}

/**
 * The wrapper a declared type is, when the hop after it takes the value out: `Provider<Club>` before `.get()`
 * (a `valueOut` call), `Lazy<Club>` before `.value`, `IOptions<Club>` before `.Value` (a `valueOut` member) — the wrapper's
 * first type argument, as the next receiver. Never a wrapper name the project declares as its own class, and never a
 * generic the manifest does not list (`Box<Club>.value`).
 */
function unwrappedDeclared(ctx: LinkContext, declared: { type: string; file: string }, hop: ChainSegment, consumer: string): InjectionPoint | null {
  const out = valueOutOf(ctx.languageOf.get(declared.file))?.at(declared.type, hop);
  if (!out || wrapperShadowed(ctx, out.wrapper, declared.file)) return null;
  return returnedPoint(ctx, out.type, declared.file, { typeName: "", typeFile: null, consumer });
}

/**
 * A chain's head (a local, parameter or field of the caller's class, `self` written or not) declared as a wrapper the
 * hop after it takes the value out of: the point of what it holds, or null.
 */
function wrappedHead(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  name: string,
  hop: ChainSegment | undefined,
  viaSelf: boolean,
): InjectionPoint | null {
  if (!hop || hop.ctor || !(isElementHop(hop) || valueOutOf(analysis.language)?.takes(hop))) return null;
  const key = nameKey(analysis.language, name);
  let type: string | undefined;
  if (!viaSelf) {
    const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
    const locals = callable?.localTypes?.filter((l) => nameKey(analysis.language, l.name) === key) ?? [];
    if (locals.length > 0) {
      // One declaration with a written type: a name several blocks declare, or one a call initializes, decides nothing.
      if (locals.length > 1 || locals[0]!.qualifier) return null;
      if (locals[0]!.from) {
        // `var c = repo.find(1); c.get().save()`: the call the local is initialized from DECLARES the wrapper.
        const declared = wrapperFromInitializer(ctx, analysis, sourceFile, sourceSymbol, consumer, locals[0]!);
        return declared ? heldOrElement(ctx, declared, hop, consumer) : null;
      }
      if (!locals[0]!.type) return null;
      type = locals[0]!.type;
    } else {
      const param = callable?.params.find((p) => nameKey(analysis.language, p.name) === key);
      if (param) {
        if (!param.type || param.qualifier) return null;
        type = param.type;
      }
    }
  }
  if (type !== undefined) return heldOrElement(ctx, { type, file: sourceFile }, hop, consumer);
  if (!consumer || !ctx.classAt.has(memberKey(sourceFile, consumer))) return null;
  const field = fieldDeclaredType(ctx, { typeName: consumer, typeFile: sourceFile }, name);
  return field ? heldOrElement(ctx, field, hop, consumer) : null;
}

/** Whether a chain segment is the `@element()` hop a plugin writes in a `from` text. */
const isElementHop = (hop: ChainSegment): boolean => hop.call && hop.name === ELEMENT_HOP;

/**
 * What `hop` takes out of a declared type: the value a wrapper holds (`unwrappedDeclared`), or for `@element()` the
 * element of the declared collection (`clubs.@element().league()` over a parameter `List<Club> clubs`), only the
 * class the hop names when it names one.
 */
function heldOrElement(ctx: LinkContext, declared: { type: string; file: string }, hop: ChainSegment, consumer: string): InjectionPoint | null {
  if (!isElementHop(hop)) return unwrappedDeclared(ctx, declared, hop, consumer);
  const language = (ctx.languageOf.get(declared.file) ?? "") as Language;
  const element = declaredElementIn(ctx, language, declared.type, declared.file);
  const point = element ? returnedPoint(ctx, element.element, element.file, { typeName: "", typeFile: null, consumer }) : null;
  const named = hop.args?.trim();
  return point && (!named || receiverTypeName(named, language) === point.typeName) ? point : null;
}

/**
 * The type, as written, a single call initializer declares (`repo.find()` → `Optional<Club>`): read off the
 * declaration of the call's last segment. Only a plain call — not a tuple, loop, member read, awaited or iterator
 * initializer, which state other things.
 */
function wrapperFromInitializer(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  local: NonNullable<FunctionInfo["localTypes"]>[number],
): { type: string; file: string } | null {
  if (!isPlainCallInitializer(local)) return null;
  const chain = receiverChainOf(`${local.from}.x`, analysis.language);
  if (!chain || chain.length === 0 || chain.length > MAX_RECEIVER_CHAIN + 1 || !chain[chain.length - 1]!.call) return null;
  // A head naming the local itself would type it by itself again.
  if (nameKey(analysis.language, chain[0]!.name) === nameKey(analysis.language, local.name)) return null;
  return chainDeclaredType(ctx, analysis, sourceFile, sourceSymbol, consumer, chain, 0);
}

/**
 * A `localTypes` entry that is one plain call initializer and nothing else: no written type, and none of the marks
 * that say it states another thing (an awaited, destructured, member, element, iterator, tuple, conditional-arm,
 * inferred, soft, field, alias, keyed or module entry). A new mark that changes what `from` means belongs here.
 */
function isPlainCallInitializer(local: NonNullable<FunctionInfo["localTypes"]>[number]): local is typeof local & { from: string } {
  return !!local.from && !local.type && !local.awaited && !local.destructured && !local.member && !local.element && !local.iterator
    && local.fromIndex === undefined && local.choice === undefined && !local.inferred && !local.soft && !local.field
    && local.aliasOf === undefined && local.key === undefined && local.module === undefined;
}

/**
 * The element a declared type holds, as the language writes a collection (`collectionElementOf`), else — for a bare name
 * a file of the type's space declares as a collection (`type Clubs []*Club`), or a name an import qualifies
 * (`model.Clubs`, the declaration in the package directory that import names) — the element of that declaration.
 * `as: "received"` (the one variable of a Go `range`): only what a channel hands out.
 */
function declaredElement(ctx: LinkContext, language: Language, declared: string, file: string, as?: "iterated" | "dereferenced" | "received"): string | null {
  return declaredElementIn(ctx, language, declared, file, as)?.element ?? null;
}

/** {@link declaredElement} with the file its element is written in: a collection declared in another package states it there. */
function declaredElementIn(ctx: LinkContext, language: Language, declared: string, file: string, as?: "iterated" | "dereferenced" | "received"): { element: string; file: string } | null {
  const plugin = pluginFor(language);
  const written = declared.trim();
  const element = plugin?.collectionElementOf?.(written, as);
  if (element) return { element, file };
  if (as && as !== "received") return null;
  const decl = collectionDeclaration(ctx, language, written, file);
  const held = decl ? plugin?.collectionElementOf?.(decl.type, as) : null;
  return held ? { element: held, file: decl!.file } : null;
}

/**
 * The collection a named type stands for, as written, with the file that declares it (`FileAnalysis.collectionTypes`).
 * In a language whose package is a directory the name is that package's — a bare name the directory declares, a
 * qualified one (`model.Clubs`) the declaration in the directory the qualifier's import names; never a namesake of
 * another package. Elsewhere the alias rules (`followTypeAlias`) decide a bare name.
 */
function collectionDeclaration(ctx: LinkContext, language: Language, declared: string, file: string): { type: string; file: string } | null {
  const index = ctx.collectionTypes;
  const name = declared.trim().replace(/^\*/, "");
  if (!index) return null;
  const bare = /^[A-Za-z_]\w*$/.test(name);
  if (bare && !packageScoped(language)) {
    const collection = followTypeAlias(index, name, file, () => false);
    return collection !== name ? { type: collection, file } : null;
  }
  const qualified = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(name);
  if (!packageScoped(language) || (!bare && !qualified)) return null;
  let dir = file.slice(0, Math.max(0, file.lastIndexOf("/")));
  let leaf = name;
  if (qualified) {
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    const imp = ctx.analysisByFile.get(file)?.imports.find((i) => !i.isType && i.specifiers.includes(qualified[1]!));
    const named = imp ? ctx.importDirectory.exact(imp.source, file) : null;
    if (named === null || named === undefined) return null;
    dir = named;
    leaf = qualified[2]!;
  }
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const caller = ctx.analysisByFile.get(file);
  const defs = index.byName.get(leaf) ?? [];
  // The caller's own file states the name first (a file-scoped declaration too).
  const own = qualified ? [] : defs.filter((d) => d.file === file);
  if (own.length > 0) return new Set(own.map((d) => d.target)).size === 1 ? { type: own[0]!.target, file } : null;
  let inDir = new Set(packageFilesOf(ctx, dir, file));
  if (!qualified) {
    inDir.add(file);
    // A test file sees its package's other test files (`h_test.go` beside `c_test.go`); never another package clause of
    // the directory (a `package main` generator, an external `_test` package).
    if (packageTest(ctx, file)) for (const f of ctx.directoryFiles?.get(dir ? `${dir}/` : "") ?? []) if (extensionFamily(f) === extensionFamily(file) && packageTest(ctx, f)) inDir.add(f);
    inDir = new Set([...inDir].filter((f) => f === file || sameDirectoryPackage(caller, ctx.analysisByFile!.get(f))));
  } else {
    // The imported package is the directory's dominant clause: a generator file of another one is no part of it.
    const clauses = new Map<string, number>();
    for (const f of inDir) { const c = ctx.analysisByFile.get(f)?.packageClause; if (c) clauses.set(c, (clauses.get(c) ?? 0) + 1); }
    const ranked = [...clauses].sort((a, b) => b[1] - a[1]);
    if (ranked.length > 1) {
      if (ranked[0]![1] === ranked[1]![1]) return null;
      inDir = new Set([...inDir].filter((f) => ctx.analysisByFile!.get(f)?.packageClause === ranked[0]![0]));
    }
  }
  const declaredIn = defs.filter((d) => inDir.has(d.file) && !d.fileScoped);
  if (declaredIn.length === 0 || new Set(declaredIn.map((d) => d.target)).size !== 1) return null;
  return { type: declaredIn[0]!.target, file: declaredIn[0]!.file };
}

/**
 * The point an `@element()` segment of a `from` chain stands for: the element of the type the segment before it
 * DECLARES (a method's return type or a field's), through the plugin's `collectionElementOf`; with an argument, only
 * when that element is the class it names.
 */
function elementHop(ctx: LinkContext, before: InjectionPoint, previous: ChainSegment, hop: ChainSegment): InjectionPoint | null {
  const declared = previous.call
    ? methodDeclaredReturn(ctx, before, previous.name)
    : fieldDeclaredType(ctx, before, previous.name);
  if (!declared) return null;
  const language = (ctx.languageOf.get(declared.file) ?? "") as Language;
  const element = declaredElementIn(ctx, language, declared.type, declared.file);
  if (!element) return null;
  const hopped = returnedPoint(ctx, element.element, element.file, before);
  if (!hopped) return null;
  const named = hop.args?.trim();
  if (named && receiverTypeName(named, language) !== hopped.typeName) return null;
  return hopped;
}

/** The properties of the class at `mark` (`memberKey`) that a plugin marked `embedded`, once per class. */
function embeddedPropsOf(ctx: LinkContext, mark: string): NonNullable<ClassInfo["properties"]> {
  const memo = (ctx.memos.embeddedProps ??= new Map());
  let found = memo.get(mark);
  if (!found) memo.set(mark, (found = (ctx.classAt.get(mark)?.properties ?? []).filter((p) => hasMarker(p, "embedded"))));
  return found;
}

/**
 * The typed member a class gets from a struct it embeds (Go `type Context struct{ *Base }`, `c.Repo` is `Base.Repo`):
 * one embedded path typing it, through embedded structs in turn; several that differ → null.
 */
function promotedMemberPoint(ctx: LinkContext, className: string, classFile: string, name: string, searching: Set<string>): InjectionPoint | null {
  const mark = memberKey(classFile, className);
  if (searching.has(mark)) return null;
  const embedded = embeddedPropsOf(ctx, mark);
  if (embedded.length === 0) return null;
  searching.add(mark);
  try {
    const language = (ctx.languageOf.get(classFile) ?? "go") as Language;
    const key = nameKey(language, name);
    const found: InjectionPoint[] = [];
    for (const prop of embedded) {
      const typeName = receiverTypeName(prop.type, language);
      const typeFile = typeName ? typeFileFor(ctx, typeName, classFile, ctx.projectOf.get(classFile) ?? "root") : null;
      if (!typeName || !typeFile) continue;
      const hit = ctx.memberTypes.get(memberKey(typeFile, typeName))?.get(key) ?? promotedMemberPoint(ctx, typeName, typeFile, name, searching);
      if (hit && !found.some((f) => f.typeName === hit.typeName && f.typeFile === hit.typeFile)) found.push(hit);
    }
    return found.length === 1 ? found[0]! : null;
  } finally {
    searching.delete(mark);
  }
}

/** A paren-less member read naming a def marked `getter` (`FunctionInfo.getter`) on the hop's type: what that def returns, as a call hop does. */
function getterResult(ctx: LinkContext, point: InjectionPoint, name: string): InjectionPoint | null {
  if (!point.typeFile) return null;
  const hit = findMethodInClass(ctx, point.typeName, point.typeFile, name);
  if (!hit) return null;
  // Only a def the plugin marked a parameterless getter is read without a call; a method or a field of the name is a value.
  const owner = ctx.analysisAt.get(hit.file);
  if (!owner || !routineAt(owner, hit.symbol)?.getter) return null;
  return methodResult(ctx, point, name);
}

/** The getters a property read may run (`stadium` is `getStadium()` or, for a boolean, `isStadium()`), in the order the language tries them. */
const beanGetters = (name: string): string[] => (name ? [`get${name[0]!.toUpperCase()}${name.slice(1)}`, `is${name[0]!.toUpperCase()}${name.slice(1)}`] : []);

/**
 * A property read that is no field, in a language whose reads run bean getters (`beanPropertyReads`): the class's parameterless
 * `getName()` / `isName()` the read runs, found on the hop's type; null for a class with no such getter.
 */
function beanGetterHit(ctx: LinkContext, language: string | undefined, point: Pick<InjectionPoint, "typeName" | "typeFile">, name: string): { getter: string } | null {
  if (!point.typeFile || !manifestFor((language ?? "") as Language)?.beanPropertyReads) return null;
  for (const getter of beanGetters(name)) {
    const hit = findMethodInClass(ctx, point.typeName, point.typeFile, getter);
    const owner = hit ? ctx.analysisAt.get(hit.file) : undefined;
    if (hit && owner && routineAt(owner, hit.symbol)?.params.length === 0) return { getter };
  }
  return null;
}

/** The next receiver a bean property read gives: what its getter returns, as a call hop does. */
function beanPropertyResult(ctx: LinkContext, language: string | undefined, point: InjectionPoint, name: string): InjectionPoint | null {
  const hit = beanGetterHit(ctx, language, point, name);
  return hit ? methodResult(ctx, point, hit.getter) : null;
}

/** A paren-less member read that is no field: in a language where it may be a method call, what the method returns. */
function readerResult(ctx: LinkContext, point: InjectionPoint, name: string): InjectionPoint | null {
  if (!point.typeFile || !manifestFor((ctx.languageOf.get(point.typeFile) ?? "") as Language)?.parenlessMemberReads) return null;
  return methodResult(ctx, point, name);
}

/** Package-function calls being resolved to type a chain head — re-entry would recurse without end. */
const resolvingPackageCalls = new Set<string>();

/**
 * What an imported function returns, as a receiver: `useUserApi()` in `const
 * api = useUserApi()`, resolved like the call the source writes, then typed by
 * the definition's declared return type — also a function a C++ `#include` or
 * PHP `require` brings in (`auto c = makeCar();`, `$c = make_club();`).
 */
function importedFunctionResult(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  name: string,
  awaited: boolean,
): InjectionPoint | null {
  const link = importedFunctionLink(ctx, analysis, sourceFile, sourceSymbol, name);
  if (!link) return null;
  const def = linkedDef(ctx, link);
  return returnedPoint(ctx, instanceReturn(def), link.targetFile, { typeName: "", typeFile: null, consumer }, awaited)
    ?? statedResultPoint(ctx, link.targetFile, def, consumer, awaited);
}

/**
 * What a top-level function of the caller's own file returns, as a receiver — for a local's initializer (`depth` > 0:
 * `final w = topClub();` beside `Club topClub() => …`), and for a call heading a chain in a method whose class lacks a
 * member of the name ({@link ownClassLacks}).
 */
function sameFileFunctionResult(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, consumer: string, name: string, awaited: boolean): InjectionPoint | null {
  const def = linkedHeadDef(ctx, analysis, sourceFile, sourceSymbol, name) ?? symbolIn(ctx, sourceFile, name);
  if (!def || def.name !== name) return null;
  // The enclosing class's own member of that name is the call's target, however little its return type says; a parameter or local of the name is no function of the file.
  if (consumer && symbolIn(ctx, sourceFile, `${consumer}.${name}`)) return null;
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  if (callable?.params.some((p) => p.name === name) || callable?.localTypes?.some((l) => l.name === name)) return null;
  return returnedPoint(ctx, instanceReturn(def), sourceFile, { typeName: "", typeFile: null, consumer }, awaited)
    ?? statedResultPoint(ctx, sourceFile, def, consumer, awaited);
}

/** Whether `consumer` names a class of the file: the caller is a method, and `ownMethodResult` reads that class's members, not a free function. */
function ownClass(ctx: LinkContext, sourceFile: string, consumer: string): boolean {
  return !!consumer && ctx.classAt.has(memberKey(sourceFile, consumer));
}

/**
 * Whether a method caller's enclosing class, with its ancestors, declares no member `name`: a bare `name(…)` written
 * at the head of a chain (`kitType(p).Label()` in a method) then calls the file's top-level function, as it does from
 * a free function (`ownMethodResult` reads that function only where no class encloses the caller).
 */
function ownClassLacks(ctx: LinkContext, sourceFile: string, consumer: string, name: string): boolean {
  return !!consumer && ctx.classAt.has(memberKey(sourceFile, consumer)) && !findMethodInClass(ctx, consumer, sourceFile, name, sourceFile);
}

/**
 * Whether the arguments of a chain head's call (`next(it)->lace()`) plainly cannot be passed to the same-file function
 * of the name: the call of the name written on the chain's line (any call of it in the caller where none sits there) states an argument (`CallInfo.argKinds`, a variable typed as the
 * overload pass types it) whose kind, folded by the plugin's `calls.overloadTypeKey`, fits the declared parameter not at
 * all (`argFit` 0) — the call then reaches another function of the name (one its argument's type brings in, a
 * library's), so that function's result says nothing. Where the plugin folds no types, or either side is unknown,
 * nothing misfits.
 */
function argumentsMisfit(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, consumer: string, head: ChainSegment): boolean {
  const calls = pluginFor(analysis.language as Language)?.calls;
  const typeKey = calls?.overloadTypeKey;
  if (!typeKey) return false;
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const written = callable?.calls.filter((c) => c.name === head.name && c.argKinds?.length);
  if (!callable || !written?.length) return false;
  const def = symbolIn(ctx, sourceFile, head.name);
  const params = def ? functionOfDef(ctx, sourceFile, def)?.fn.params.filter((p) => !p.isReceiver) : undefined;
  if (!params) return false;
  const types = (ctx.typeHierarchy ??= projectTypeHierarchy(ctx.analyses));
  const at = { fn: callable, cls: ctx.classAt.get(memberKey(sourceFile, consumer)) ?? null };
  // Only the call this head writes: the one on the line of the chain being linked (a plain `next(it)` beside it is another call).
  const site = ctx.chainSite;
  const atLine = site && site.file === sourceFile && site.symbol === sourceSymbol ? written.filter((c) => c.line === site.line) : [];
  const own = atLine.length > 0 ? atLine : written;
  return own.some((call) => call.argKinds!.some((arg, i) => {
    const param = params[i];
    if (!param?.type || param.variadic) return false;
    const kind = arg.startsWith("@") ? variableKind(arg.slice(1), at, typeKey, (t) => types.ancestors(t) !== null, inheritedFieldOf(ctx, sourceFile)) : arg;
    return kind !== "?" && !kind.startsWith("@") && argFit(kind, typeKey(param.type), types, rankingOf(calls)) === 0;
  }));
}

/** How many of a file's functions carry the name, counted once per file. */
function functionNameCount(ctx: LinkContext, analysis: FileAnalysis, name: string): number {
  let counts = (ctx.memos.functionNameCounts ??= new Map()).get(analysis);
  if (!counts) {
    counts = new Map();
    for (const f of analysis.functions) counts.set(f.name, (counts.get(f.name) ?? 0) + 1);
    ctx.memos.functionNameCounts.set(analysis, counts);
  }
  return counts.get(name) ?? 0;
}

/** The names a file's classes' methods carry, once per file. */
function methodNamesOf(ctx: LinkContext, analysis: FileAnalysis): Set<string> {
  let names = (ctx.memos.methodNames ??= new Map()).get(analysis);
  if (!names) ctx.memos.methodNames.set(analysis, (names = new Set(analysis.classes.flatMap((c) => c.methods.map((m) => m.name)))));
  return names;
}

/**
 * Whether a bare call plainly cannot be a call of the one free function `def` of the target file: an argument that is a
 * variable of a type `argFit` finds impossible (`next(it)`, `it` a library iterator) for a parameter written as a pointer
 * to a project class — no converting constructor lets another type pass there. Nothing misfits where the call's arity
 * is not the function's, the file declares another function of the name (the overload pass chooses), the variable's
 * type is an alias the project declares or a placeholder the plugin names (`calls.placeholderType`), or the plugin folds no
 * types (`calls.overloadTypeKey`).
 */
function directCallMisfit(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, call: CallInfo, targetFile: string, def: SymbolDef): boolean {
  const calls = pluginFor(analysis.language as Language)?.calls;
  const typeKey = calls?.overloadTypeKey;
  if (!typeKey || !calls.misfitCheckedParam || def.name.includes(".") || !call.argKinds?.some((arg) => arg.startsWith("@"))) return false;
  const target = functionOfDef(ctx, targetFile, def);
  if (!target) return false;
  const params = target.fn.params.filter((p) => !p.isReceiver);
  if (call.argKinds.length > params.length || params.some((p) => p.variadic)) return false;
  if (functionNameCount(ctx, target.analysis, def.name) !== 1 || methodNamesOf(ctx, target.analysis).has(def.name)) return false;
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  if (!callable) return false;
  const types = (ctx.typeHierarchy ??= projectTypeHierarchy(ctx.analyses));
  const aliases = aliasNameSet(ctx);
  const renaming = (ctx.renamingMacroNames ??= new Set(ctx.analyses.flatMap((a) => a.renamingMacros ?? [])));
  const at = { fn: callable, cls: ctx.classAt.get(memberKey(sourceFile, callerClass(ctx, analysis, sourceSymbol, call.line) ?? "")) ?? null };
  return call.argKinds.some((arg, i) => {
    const param = params[i]!;
    if (!arg.startsWith("@") || !param.type || !param.typeAsWritten || !calls.misfitCheckedParam!(param.typeAsWritten)) return false;
    const want = typeKey(param.type);
    if (!types.ancestors(want)) return false;
    const kind = variableKind(arg.slice(1), at, typeKey, (t) => types.ancestors(t) !== null, inheritedFieldOf(ctx, sourceFile));
    // A name that is no project class is a fact only where the plugin says so (`knownForeignType`); otherwise it may stand for anything.
    const known = types.ancestors(kind) !== null || calls.knownForeignType?.(kind) === true;
    return kind !== "?" && !kind.startsWith("@") && known && !aliases.has(kind) && !renaming.has(kind) && !analysis.templateParameterNames?.includes(kind) && !callable.localAliases?.some((al) => al.name === kind) && !calls.placeholderType?.(kind) && argFit(kind, want, types, rankingOf(calls)) === 0;
  });
}

/** Functions whose returned value is being typed — a factory returning its own call would recurse. */
const typingResults = new Set<string>();

/** Longest run of factories followed to type what one returns (`useA()` returning `useB()` returning `new A()`). */
const MAX_RESULT_DEPTH = 4;

/** The function a symbol definition names, with the file analysis declaring it. */
function functionOfDef(ctx: LinkContext, file: string, def: SymbolDef): { analysis: FileAnalysis; fn: FunctionInfo; owner: string } | null {
  const analysis = ctx.analysisAt.get(file);
  if (!analysis) return null;
  const fn = analysis.functions.find((f) => f.name === def.name && f.line === def.line) ?? findEnclosingCallable(ctx, analysis, def.name);
  if (!fn) return null;
  const dot = def.name.lastIndexOf(".");
  const owner = dot > 0 && ctx.classAt.has(memberKey(file, def.name.slice(0, dot))) ? def.name.slice(0, dot) : "";
  return { analysis, fn, owner };
}

/**
 * A value a function hands back, spelled as a local's initializer is (`FunctionInfo.returnedFrom`,
 * `returnedMembers[].from`), typed in the function's own scope — or a local of it by name.
 */
function heldValuePoint(ctx: LinkContext, file: string, def: SymbolDef, at: { analysis: FileAnalysis; owner: string }, value: { from?: string; local?: string }, consumer: string): InjectionPoint | null {
  const key = `${file}\0${def.name}\0${def.line}`;
  if (typingResults.has(key) || typingResults.size >= MAX_RESULT_DEPTH) return null;
  typingResults.add(key);
  try {
    let point: InjectionPoint | null = null;
    if (value.from) {
      const chain = receiverChainOf(`${value.from}.x`, at.analysis.language);
      if (!chain || chain.length === 0 || chain.length > MAX_RECEIVER_CHAIN + 1) return null;
      point = chainPoint(ctx, at.analysis, file, def.name, at.owner, chain, 1, false);
    } else if (value.local) {
      point = scopedName(ctx, at.analysis, file, def.name, at.owner, value.local, 1);
    }
    return point?.typeFile ? { typeName: point.typeName, typeFile: point.typeFile, member: "", consumer, container: false } : null;
  } finally {
    typingResults.delete(key);
  }
}

/**
 * What a function that declares no return type hands back, read off its returns (`FunctionInfo.returnedFrom`:
 * `return new ClubApi()`, `return useClubApi()`): one class, when every return types the same one. An async
 * function's result is that class only awaited. A library's object (`return useI18n()`) types nothing.
 */
function statedResultPoint(ctx: LinkContext, file: string, def: SymbolDef | undefined, consumer: string, awaited: boolean, receiver: InjectionPoint | null = null): InjectionPoint | null {
  if (!def || def.returnType || def.declaredReturn) return null;
  const at = functionOfDef(ctx, file, def);
  if (!at?.fn.returnedFrom?.length || (at.fn.isAsync && !awaited)) return null;
  let typed: InjectionPoint | null = null;
  for (const returned of at.fn.returnedFrom) {
    // `this` (a fluent method's `return this`) is the receiver the method was called on — a subclass inheriting the
    // method keeps its own type — else the class declaring it.
    const p: InjectionPoint | null = returned === "this"
      ? receiver?.typeFile
        ? { typeName: receiver.typeName, typeFile: receiver.typeFile, member: "", consumer, container: false, ...(receiver.classSide ? { classSide: true } : {}) }
        : at.owner && ctx.classAt.has(memberKey(file, at.owner)) ? { typeName: at.owner, typeFile: file, member: "", consumer, container: false } : null
      : heldValuePoint(ctx, file, def, at, /[(.]/.test(returned) ? { from: returned } : { local: returned }, consumer);
    if (!p || (typed && (typed.typeFile !== p.typeFile || typed.typeName !== p.typeName))) return null;
    typed = p;
  }
  return typed;
}

/**
 * The class a member of the object literal a function returns holds (`FunctionInfo.returnedMembers`): an entry
 * written as a call or a construction (`clubs: useClubApi()`), or a local or outer name that is one
 * (`clubs: api`). Null for a function, an object of functions, or a literal that spreads another object.
 */
function returnedMemberPoint(ctx: LinkContext, file: string, def: SymbolDef | undefined, key: string, consumer: string): InjectionPoint | null {
  if (!def) return null;
  const at = functionOfDef(ctx, file, def);
  if (!at?.fn.returnedMembers || at.fn.returnedSpreads?.length) return null;
  const member = at.fn.returnedMembers.find((m) => m.key === key);
  if (!member || (member.kind !== "value" && member.kind !== "outer")) return null;
  return heldValuePoint(ctx, file, def, at, member, consumer);
}

/** The definition a bare call reaches: a function of the caller's file, else the one it imports. */
function calledFunction(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, name: string): { file: string; def: SymbolDef } | null {
  const own = linkedHeadDef(ctx, analysis, sourceFile, sourceSymbol, name) ?? symbolIn(ctx, sourceFile, name);
  if (own && own.name === name) return { file: sourceFile, def: own };
  const link = importedFunctionLink(ctx, analysis, sourceFile, sourceSymbol, name);
  const def = link ? linkedDef(ctx, link) : undefined;
  return link && def ? { file: link.targetFile, def } : null;
}

/**
 * The definition a resolved link lands on, for reading what the function returns. The symbol index keeps one entry
 * per name (the last declaration, its result merged with the others'); where the link names another declaration of
 * that name (a nested namesake, one overload the arguments chose) that declaration's own entry stands, so a function
 * declared later never types a call that links to an earlier one. A link that fits several overloads
 * (`overloadsFit`), or lands on a method, keeps the name's entry.
 */
function linkedDef(ctx: LinkContext, link: Pick<SymbolLink, "targetFile" | "targetSymbol" | "targetLine" | "overloadsFit">): SymbolDef | undefined {
  const named = symbolIn(ctx, link.targetFile, link.targetSymbol);
  if (!named || named.line === link.targetLine || link.overloadsFit) return named;
  const dot = link.targetSymbol.lastIndexOf(".");
  if (dot > 0 && ctx.classAt.has(memberKey(link.targetFile, link.targetSymbol.slice(0, dot)))) return named;
  const analysis = analysisByFileOf(ctx).get(link.targetFile);
  const fn = analysis?.functions.find((f) => f.line === link.targetLine && (f.name === link.targetSymbol || f.name === link.targetSymbol.slice(dot + 1)));
  return analysis && fn && fn.name === named.name ? functionDef(analysis, fn) : named;
}

/**
 * The function of the caller's own file the bare call `name(…)` at the head of a chain links to, as the call's
 * link states it ({@link linkedDef}): where the file declares the name twice (a function nested in another, one
 * overload of several) the call's target is the declaration the link chose, which the name's last entry may not be.
 * The calls written for the name are those on the chain's line, else any in the caller; they must agree on one
 * target. Undefined where the call is unlinked, links elsewhere or to several overloads, or the calls disagree: the
 * name's entry then answers, as it does for any unlinked call.
 */
function linkedHeadDef(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, name: string): SymbolDef | undefined {
  const named = symbolIn(ctx, sourceFile, name);
  if (!named || named.name !== name) return undefined;
  // Only a name the file declares more than once can pick another declaration than the index's.
  if (functionNameCount(ctx, analysis, name) < 2) return undefined;
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const written = callable?.calls.filter((c) => c.name === name && (c.kind === "internal" || c.kind === "cross-file"));
  if (!callable || !written?.length) return undefined;
  const site = ctx.chainSite;
  const atLine = site && site.file === sourceFile && site.symbol === sourceSymbol ? written.filter((c) => c.line === site.line) : [];
  const guard = `${sourceFile}\0${sourceSymbol}\0${name}()`;
  if (resolvingPackageCalls.has(guard)) return undefined;
  const memoKey = `${guard}\0${atLine.length > 0 ? atLine[0].line : ""}`;
  const heads = (ctx.memos.linkedHeads ??= new Map());
  if (heads.has(memoKey)) return heads.get(memoKey) ?? undefined;
  resolvingPackageCalls.add(guard);
  try {
    let found: SymbolDef | undefined;
    for (const call of atLine.length > 0 ? atLine : written) {
      const link = resolveCallToDefinition(sourceFile, sourceSymbol, call, analysis, ctx);
      if (!link || (link.relation !== undefined && link.relation !== "calls") || link.targetFile !== sourceFile) { found = undefined; break; }
      const def = linkedDef(ctx, link);
      if (!def || def.name !== name || (found && found.line !== def.line)) { found = undefined; break; }
      found = def;
    }
    heads.set(memoKey, found ?? null);
    return found;
  } finally {
    resolvingPackageCalls.delete(guard);
  }
}

/** The definition a bare call of an imported function (or one an include puts in scope) reaches, in another file. */
function importedFunctionLink(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  name: string,
): SymbolLink | null {
  // A function an include or `require` puts in scope is called bare, as the file's own would be (`internal`):
  // it is imported when the file does not define it.
  const shared = (importsShareScope(analysis.language) || !!pluginFor(analysis.language as Language)?.directoryNamesShared) && !analysis.functions.some((f) => f.name === name);
  // A function an import puts in scope by bare name (`ImportInfo.inScope`: Dart, Kotlin) is called as the file's own is.
  const dotAt = sourceSymbol.indexOf(".");
  const ownMember = dotAt > 0 && !sourceSymbol.startsWith("route:") && !!symbolIn(ctx, sourceFile, `${sourceSymbol.slice(0, dotAt)}.${name}`);
  const scoped = !shared && !ownMember && !analysis.functions.some((f) => f.name === name) && !symbolIn(ctx, sourceFile, name) && !!inScopeMember(ctx, analysis, name);
  const writes = (fn: FunctionInfo | null | undefined): CallInfo | undefined =>
    fn?.calls.find((c) => c.name === name && (c.kind === "cross-file" || ((shared || scoped) && c.kind === "internal")));
  const own = findEnclosingCallable(ctx, analysis, sourceSymbol);
  let written = writes(own);
  // A function written in place (a held callback, `<watch@12>`) types a local it closes over by an initializer the
  // function around it writes: the call is looked up there, innermost first, and resolved in that function's scope.
  if (!written && own) {
    const setup = analysis.functions.find((f) => f.name === "<setup>" && f !== own && f.line <= own.line && own.endLine <= f.endLine);
    for (let s = nestedScopesOf(ctx, analysis)?.byFunction.get(own)?.parent; s && !written; s = s.parent) {
      written = writes(s.fn);
      if (written) sourceSymbol = s.name;
    }
    if (!written && setup) {
      written = writes(setup);
      if (written) sourceSymbol = setup.name;
    }
  }
  if (!written) return null;
  const guard = `${sourceFile}\0${sourceSymbol}\0${name}()`;
  if (resolvingPackageCalls.has(guard)) return null;
  resolvingPackageCalls.add(guard);
  let link: SymbolLink | null;
  try {
    link = resolveCallToDefinition(sourceFile, sourceSymbol, written, analysis, ctx);
  } finally {
    resolvingPackageCalls.delete(guard);
  }
  return link && link.relation === "calls" && link.targetFile !== sourceFile ? link : null;
}

/**
 * `identity(club).promote()` where `identity<T>(c: T): T` — a function returning the type of one of its
 * parameters hands back the type of the argument it was given, when that argument is a name the caller types.
 */
function passThroughResult(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  head: ChainSegment,
  depth: number,
): InjectionPoint | null {
  if (head.args === undefined) return null;
  const own = linkedHeadDef(ctx, analysis, sourceFile, sourceSymbol, head.name) ?? symbolIn(ctx, sourceFile, head.name);
  const def = own && own.name === head.name && own.passesThrough !== undefined
    ? own
    : (() => {
        const link = importedFunctionLink(ctx, analysis, sourceFile, sourceSymbol, head.name);
        return link ? linkedDef(ctx, link) : undefined;
      })();
  if (def?.passesThrough === undefined && def?.passesElement === undefined) return null;
  // A returned name that is a class is already a type: the plain return-type rule decides.
  const args = splitTopLevel(head.args, { sep: "," });
  const arg = args[def.passesThrough ?? def.passesElement!]?.trim();
  if (def.passesThrough === undefined) {
    // `first(clubs)` with `first<T>(items: T[]): T`: the element of the collection the argument is declared as.
    if (!arg || !/^(?:(?:this|self)\.)?[A-Za-z_$][\w$]*$/.test(arg)) return null;
    const declared = argumentDeclaredType(ctx, analysis, sourceFile, sourceSymbol, consumer, arg);
    const element = declared ? declaredElement(ctx, analysis.language as Language, declared.type, declared.file) : null;
    return element ? returnedPoint(ctx, element, declared!.file, { typeName: "", typeFile: null, consumer }) : null;
  }
  if (!arg || !/^[A-Za-z_$][\w$]*$/.test(arg) || depth >= MAX_INITIALIZER_DEPTH) return null;
  return scopedName(ctx, analysis, sourceFile, sourceSymbol, consumer, arg, depth + 1);
}

/** The declared type of an argument name: the caller's own parameter or typed local, else its class's field. */
function argumentDeclaredType(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  arg: string,
): { type: string; file: string } | null {
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const own = /^(?:this|self)\.(.+)$/.exec(arg);
  if (!own) {
    const key = nameKey(analysis.language, arg);
    const local = callable?.localTypes?.filter((l) => nameKey(analysis.language, l.name) === key) ?? [];
    if (local.length > 0) return local.length === 1 && local[0]!.type ? { type: local[0]!.type, file: sourceFile } : null;
    const param = callable?.params.find((p) => nameKey(analysis.language, p.name) === key);
    if (param) return param.type ? { type: param.type, file: sourceFile } : null;
    if (pluginFor(analysis.language)?.explicitSelfMembers) return null;
  }
  if (!consumer || !ctx.classAt.has(memberKey(sourceFile, consumer))) return null;
  return fieldDeclaredType(ctx, { typeName: consumer, typeFile: sourceFile }, own ? own[1]! : arg);
}

/** Longest run of initializer calls followed to type one local (`a = f(); b = a.g(); b.h()`). */
const MAX_INITIALIZER_DEPTH = 3;

/** A local initialized by a call (`localTypes[].from`), typed by what that call is declared to return. */
function initializerPoint(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  local: { from?: string; awaited?: boolean; fromIndex?: number; element?: true; iterator?: "iterated" | "dereferenced"; destructured?: true; member?: true; typeArgs?: string[]; argTypes?: Array<string | null> },
  depth: number,
): InjectionPoint | null {
  if (!local.from || local.destructured || depth >= MAX_INITIALIZER_DEPTH) return null;
  if ((local.typeArgs || local.argTypes) && !local.member && !local.element && local.fromIndex === undefined) {
    const generic = genericResultPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, local.from, local.typeArgs, local.argTypes, local.awaited === true);
    if (generic) return generic;
  }
  if (local.member) {
    // A member the pattern reads off a value (`const { coach } = club`, `from` = `club.coach`; off a call's result,
    // `club.staff().coach`): the declared type of that field or method, read off the declaration.
    const chain = receiverChainOf(`${local.from}.x`, analysis.language);
    if (!chain || chain.length < 2 || chain.length > MAX_RECEIVER_CHAIN + 1) return null;
    // `var s = _options.Value`: the read takes the value out of the wrapper the head declares, as the same hop in a chain.
    const hop = chain[chain.length - 1]!;
    if (!hop.call && valueOutOf(analysis.language)?.takes(hop)?.wrapper) return chainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, chain, depth + 1, false);
    const declared = chainDeclaredType(ctx, analysis, sourceFile, sourceSymbol, consumer, chain, depth);
    if (!declared) return null;
    return returnedPoint(ctx, declared.type, declared.file, { typeName: "", typeFile: null, consumer }, local.awaited === true);
  }
  if (local.element && (local.typeArgs || local.argTypes) && local.fromIndex === undefined && !local.iterator) {
    // `for _, p := range model.Wrap(club)`: the element of the generic call's result, its type parameters bound.
    const result = genericResult(ctx, analysis, sourceFile, sourceSymbol, local.from, local.typeArgs, local.argTypes);
    const held = result ? declaredElementIn(ctx, analysis.language as Language, result.type, result.file) : null;
    const point = held ? returnedPoint(ctx, held.element, held.file, { typeName: "", typeFile: null, consumer }) : null;
    if (point) return point;
  }
  if (local.fromIndex !== undefined || local.element) {
    // A tuple unpacking (`a, b = repo.load()`) or a loop over a collection (`for c in self.clubs`): the element of
    // the declared type the call returns or the field states — read off the declaration, never inferred.
    let chain = receiverChainOf(`${local.from}.x`, analysis.language);
    // `iterator`: `from` is the call that returned an iterator (`clubs.begin()`, `clubs.find(id)`), so the element is
    // that of the collection it is called on — and when that is no collection, the call is an ordinary one.
    if (local.iterator) {
      const onCollection = chain && chain.length >= 2 && chain.length <= MAX_RECEIVER_CHAIN + 1 ? chain.slice(0, -1) : null;
      const held = onCollection ? chainDeclaredType(ctx, analysis, sourceFile, sourceSymbol, consumer, onCollection, depth) : null;
      const heldPlugin = held ? pluginFor((ctx.languageOf.get(held.file) ?? "") as Language) : undefined;
      const element = held ? heldPlugin?.collectionElementOf?.(held.type.trim(), local.iterator) : null;
      if (held && element) return returnedPoint(ctx, element, held.file, { typeName: "", typeFile: null, consumer });
      return initializerPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, { from: local.from }, depth + 1);
    }
    if (!chain || chain.length === 0 || chain.length > MAX_RECEIVER_CHAIN + 1) return null;
    const declared = chainDeclaredType(ctx, analysis, sourceFile, sourceSymbol, consumer, chain, depth);
    if (!declared) return null;
    const plugin = pluginFor((ctx.languageOf.get(declared.file) ?? "") as Language);
    const written = local.awaited ? awaitedType(declared.type.trim(), plugin?.asyncResultTypes) : declared.type.trim();
    const held = local.fromIndex !== undefined ? undefined : declaredElementIn(ctx, (ctx.languageOf.get(declared.file) ?? "") as Language, written, declared.file);
    const element = local.fromIndex !== undefined ? plugin?.tupleElementsOf?.(written)?.[local.fromIndex] : held?.element;
    if (!element && local.fromIndex !== undefined && plugin?.bindsStructFields) {
      // `auto [club, rank] = standing()` over a class the project declares: its data members, in declaration order.
      const holder = returnedPoint(ctx, written, declared.file, { typeName: "", typeFile: null, consumer });
      const cls = holder?.typeFile ? ctx.classAt.get(memberKey(holder.typeFile, holder.typeName)) : undefined;
      const members = cls && !cls.extends ? cls.properties.filter((p) => !p.isStatic) : [];
      const field = members.every((p) => p.type) ? members[local.fromIndex] : undefined;
      return field?.type && holder?.typeFile ? returnedPoint(ctx, field.type, holder.typeFile, { typeName: "", typeFile: null, consumer }) : null;
    }
    if (!element) return null;
    return returnedPoint(ctx, element, held?.file ?? declared.file, { typeName: "", typeFile: null, consumer });
  }
  // The initializer is the receiver of an imagined member call on its result: a call, or a
  // member read off one (`usePublicApi(slug).explore`).
  const chain = receiverChainOf(`${local.from}.x`, analysis.language);
  if (!chain || chain.length === 0 || chain.length > MAX_RECEIVER_CHAIN + 1 || !chain.some((seg) => seg.call)) return null;
  return chainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, chain, depth + 1, local.awaited === true);
}

/**
 * A `from` chain that starts with a generic call and goes on (`client.fetch().@element().spec()`, `argTypes` the
 * head call's): the head typed by {@link genericResult}, an `@element()` right after it the element of that result,
 * then each further segment by declared types; with `element`, the element of what the last segment declares. Null
 * when the chain is the generic call alone (initializerPoint reads that) or any step is not declared.
 */
function genericHeadChainPoint(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  from: string,
  argTypes: Array<string | null>,
  element: boolean,
): InjectionPoint | null {
  const chain = receiverChainOf(`${from}.x`, analysis.language);
  if (!chain || chain.length > MAX_RECEIVER_CHAIN + 1) return null;
  const segments = chain;
  // The head: plain names up to the first call (`fetch()`, `client.fetch()`, `this.client.fetch()`).
  const firstCall = segments.findIndex((seg) => seg.call);
  const head = firstCall >= 0 && firstCall < 3 ? firstCall + 1 : 0;
  if (head === 0 || segments.length <= head || segments.slice(0, head).some((s) => s.ctor)) return null;
  const headText = `${segments.slice(0, head).map((seg) => seg.name).join(".")}()`;
  const result = genericResult(ctx, analysis, sourceFile, sourceSymbol, headText, undefined, argTypes);
  if (!result) return null;
  let rest = segments.slice(head);
  let point: InjectionPoint | null;
  if (rest[0]!.call && rest[0]!.name === ELEMENT_HOP) {
    const held = declaredElementIn(ctx, (ctx.languageOf.get(result.file) ?? analysis.language) as Language, result.type, result.file);
    point = held ? returnedPoint(ctx, held.element, held.file, { typeName: "", typeFile: null, consumer }) : null;
    const named = rest[0]!.args?.trim();
    if (point && named && receiverTypeName(named, analysis.language) !== point.typeName) return null;
    rest = rest.slice(1);
  } else point = returnedPoint(ctx, result.type, result.file, { typeName: "", typeFile: null, consumer });
  if (element) {
    // The element of what the last segment declares: the same `@element()` hop after it.
    if (rest.length === 0) return null;
    rest = [...rest, { name: ELEMENT_HOP, call: true }];
  }
  return walkChain(ctx, point, rest, false, undefined, analysis.language);
}

/**
 * The point a generic call's result stands for: the callee's declared result with its type parameters replaced by the
 * type arguments the call writes, else by what the argument types bind (a parameter written `T`, `*T`, `[]T`, `map[K]T`
 * or `chan T` against an argument of a known type). Null unless every type parameter the result names is bound
 * the same way by every argument, and for any callee but a bare call of a generic function.
 */
function genericResultPoint(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  from: string,
  typeArgs: string[] | undefined,
  argTypes: Array<string | null> | undefined,
  awaited: boolean,
): InjectionPoint | null {
  const result = genericResult(ctx, analysis, sourceFile, sourceSymbol, from, typeArgs, argTypes);
  return result ? returnedPoint(ctx, result.type, result.file, { typeName: "", typeFile: null, consumer }, awaited) : null;
}

/**
 * The declared result of the generic function `from` names (a bare call, or `pkg.Pick()` through an import), its type
 * parameters replaced as {@link genericResultPoint} says, with the file the text is read in. The type arguments are the
 * caller's spelling, so a package's function reads as written in the caller's file, and a result that also names a class
 * the project declares (a type of the callee's own package) is no one file's text and says nothing.
 */
function genericResult(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  from: string,
  typeArgs: string[] | undefined,
  argTypes: Array<string | null> | undefined,
): { type: string; file: string } | null {
  const chain = receiverChainOf(`${from}.x`, analysis.language);
  // `pkg.Pick()`, `client.fetch()` or `this.client.fetch()`: plain names, then the call.
  const last = chain?.[chain.length - 1];
  const qualified = !!chain && chain.length >= 2 && chain.length <= 3 && !!last?.call && chain.slice(0, -1).every((seg) => !seg.call && !seg.ctor);
  if (!chain || !(qualified || (chain.length === 1 && chain[0]!.call))) return null;
  const name = qualified ? chain.map((seg) => seg.name).join(".") : chain[0]!.name;
  let def: SymbolDef | undefined;
  let file = sourceFile;
  let calleeFile = sourceFile;
  if (qualified) {
    const link = qualifiedFunctionLink(ctx, analysis, sourceSymbol, name);
    def = link ? linkedDef(ctx, link) : undefined;
    if (!link || !(def?.name === last!.name || def?.name.endsWith(`.${last!.name}`))) return null;
    calleeFile = link.targetFile;
  } else {
    def = linkedHeadDef(ctx, analysis, sourceFile, sourceSymbol, name) ?? symbolIn(ctx, sourceFile, name);
    if (def?.name !== name) {
      const link = importedFunctionLink(ctx, analysis, sourceFile, sourceSymbol, name) ?? packageFunctionLink(ctx, analysis, sourceFile, sourceSymbol, name);
      def = link ? linkedDef(ctx, link) : undefined;
      file = link?.targetFile ?? "";
    }
  }
  if (!def) return null;
  return genericOfDef(ctx, analysis.language, sourceFile, file, calleeFile, qualified, def, typeArgs, argTypes);
}

/**
 * The declared result of the generic definition `def`, its type parameters replaced as {@link genericResultPoint} says.
 * `sourceFile` is where the caller's type arguments and class literals are written, `file` the file a type spelled
 * there is read in, `calleeFile` the one declaring `def`; `qualified` (the callee is reached through a receiver or a
 * package) says a class of the project named in the result is the callee's own.
 */
function genericOfDef(
  ctx: LinkContext,
  language: string | undefined,
  sourceFile: string,
  file: string,
  calleeFile: string,
  qualified: boolean,
  def: SymbolDef,
  typeArgs: string[] | undefined,
  argTypes: Array<string | null> | undefined,
): { type: string; file: string } | null {
  // The result of the call under one declaration's signature: its type parameters bound as the call's type arguments
  // and argument types say.
  const substitute = (generic: NonNullable<SymbolDef["generic"]>, written: string): { type: string; file: string } | null => {
    const bound = new Map<string, string>();
    // The file each type parameter's type is written in: the caller's, or the one declaring the named collection an
    // argument of a collection parameter is (`xs []T` handed `cs model.Clubs` binds `T` to what `Clubs` is declared as).
    const writtenIn = new Map<string, string>();
    const { typeParams, params } = generic;
    (typeArgs ?? []).forEach((t, i) => { if (typeParams[i]) { bound.set(typeParams[i]!, t); writtenIn.set(typeParams[i]!, sourceFile); } });
    if (bound.size < typeParams.length) {
      const conflicts = new Set<string>();
      params.forEach((param, i) => {
        const arg = argTypes?.[i];
        if (!param || !arg) return;
        let text = arg;
        let at = sourceFile;
        if (!typeParams.includes(param.replace(/\s+/g, ""))) {
          const decl = collectionDeclaration(ctx, language as Language, arg, sourceFile);
          if (decl) { text = decl.type; at = decl.file; }
        }
        const here = new Map<string, string>();
        bindTypeParameters(param, text, typeParams, here, conflicts);
        for (const [k, v] of here) {
          if (bound.has(k) && (bound.get(k) !== v || writtenIn.get(k) !== at)) conflicts.add(k);
          else { bound.set(k, v); writtenIn.set(k, at); }
        }
      });
      for (const c of conflicts) bound.delete(c);
    }
    let complete = true;
    let foreign = false;
    const spelled = new Set<string>();
    const result = written.replace(/[A-Za-z_]\w*/g, (word) => {
      if (!typeParams.includes(word)) {
        if (qualified && ctx.classFiles.has(word)) foreign = true;
        return word;
      }
      const type = bound.get(word);
      if (!type) complete = false;
      else spelled.add(writtenIn.get(word)!);
      return type ?? word;
    });
    // A result naming only types of the callee's own package (`[]*Player`, `Roster`) is read in the callee's file, as
    // written: no type parameter's spelling in it is the caller's. A mix of the two spellings is no one file's text.
    if (foreign && complete && spelled.size === 0) return { type: result, file: calleeFile };
    if (!complete || foreign || result === written || spelled.size > 1) return null;
    const spelledIn = [...spelled][0]!;
    return { type: result, file: spelledIn === sourceFile ? file : spelledIn };
  };
  if (!def.overloads) {
    const written = def.declaredReturn ?? def.returnType;
    return def.generic && written ? substitute(def.generic, written) : null;
  }
  // Overloads of the name: those taking as many arguments as the call, with a type parameter at each position the call
  // hands a class literal. The result is bound when one qualifies, or every one that does gives the same type.
  const arity = argTypes?.length;
  const fits = def.overloads.filter((o) => o.generic && o.ret && o.arity === arity && argTypes!.every((a, i) => !a || o.generic!.params[i]));
  const results = fits.map((o) => substitute(o.generic!, o.ret!));
  const first = results[0];
  return first && results.every((r) => r && r.type === first.type && r.file === first.file) ? first : null;
}

/**
 * The definition a qualified call `pkg.Pick(…)` of the enclosing function reaches through an import: the call as the
 * function writes it, resolved like any other — guarded, since typing a local resolves the very call that reads it.
 */
function qualifiedFunctionLink(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, name: string): SymbolLink | null {
  const call = findEnclosingCallable(ctx, analysis, sourceSymbol)?.calls.find((c) => c.name === name);
  if (!call) return null;
  const guard = `${analysis.filePath}\0${sourceSymbol}\0${name}()`;
  if (resolvingPackageCalls.has(guard)) return null;
  resolvingPackageCalls.add(guard);
  try {
    const link = resolveCallToDefinition(analysis.filePath, sourceSymbol, call, analysis, ctx);
    return link?.relation === "calls" && link.targetFile !== analysis.filePath ? link : null;
  } finally {
    resolvingPackageCalls.delete(guard);
  }
}

/** Binds the type parameters `param` names (`T`, `*T`, `[]T`, `map[K]T`, `chan T`) by the argument type written `arg`; a parameter bound two ways is a conflict. */
function bindTypeParameters(param: string, arg: string, typeParams: readonly string[], bound: Map<string, string>, conflicts: Set<string>): void {
  const p = param.replace(/\s+/g, "");
  const a = arg.replace(/\s+/g, "");
  if (typeParams.includes(p)) {
    if (bound.has(p) && bound.get(p) !== a) conflicts.add(p);
    else bound.set(p, a);
    return;
  }
  const strip = (t: string, re: RegExp): string | null => { const m = re.exec(t); return m ? t.slice(m[0].length) : null; };
  const slice = /^\[(?:\d+|\.\.\.)?\]/;
  const pointer = /^\*/;
  const chan = /^(?:<-)?chan(?:<-)?/;
  for (const re of [slice, pointer, chan]) {
    const inner = strip(p, re);
    const rest = strip(a, re);
    if (inner !== null && rest !== null) { bindTypeParameters(inner, rest, typeParams, bound, conflicts); return; }
  }
  if (p.startsWith("map[") && a.startsWith("map[")) {
    const split = (t: string): [string, string] | null => {
      let depth = 0;
      for (let i = 3; i < t.length; i++) {
        if (t[i] === "[") depth++;
        else if (t[i] === "]" && --depth === 0) return [t.slice(4, i), t.slice(i + 1)];
      }
      return null;
    };
    const [pk, pv, ak, av] = [split(p)?.[0], split(p)?.[1], split(a)?.[0], split(a)?.[1]];
    if (pk && pv && ak && av) { bindTypeParameters(pk, ak, typeParams, bound, conflicts); bindTypeParameters(pv, av, typeParams, bound, conflicts); }
  }
}

/** The longest path of an inline object type's members read as one stated local (`ports.repo.inner`). */
const MAX_STATED_PATH = 4;

/** Does the enclosing callable state the type of `path` itself (a local named so: a member of an inline object type)? */
function statedMemberLocal(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, path: string): boolean {
  return !!findEnclosingCallable(ctx, analysis, sourceSymbol)?.localTypes?.some((l) => l.name === path && l.type);
}

/**
 * The declared type, as written, of the LAST segment of a receiver chain — a method's return type or a field's
 * type — with the file that declares it. `this.clubs` (a field of the caller's class), `self.repo.load()`, `all()`
 * (the caller's own method, a function of its file or an imported one). The head of the chain is typed as any
 * receiver is; only the last hop is read as text.
 */
function chainDeclaredType(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  chain: ChainSegment[],
  depth: number,
): { type: string; file: string } | null {
  const last = chain[chain.length - 1]!;
  const prefix = chain.slice(0, -1);
  const ownClass = consumer && ctx.classAt.has(memberKey(sourceFile, consumer))
    ? { typeName: consumer, typeFile: sourceFile, member: "", consumer }
    : null;
  let owner: InjectionPoint | null;
  if (prefix.length === 0) {
    if (last.call) {
      const own = ownClass ? methodDeclaredReturn(ctx, ownClass, last.name) : null;
      if (own) return own;
      const def = linkedHeadDef(ctx, analysis, sourceFile, sourceSymbol, last.name) ?? symbolIn(ctx, sourceFile, last.name);
      if (def && def.name === last.name && (def.declaredReturn ?? def.returnType)) return { type: (def.declaredReturn ?? def.returnType)!, file: sourceFile };
      const link = importedFunctionLink(ctx, analysis, sourceFile, sourceSymbol, last.name) ?? packageFunctionLink(ctx, analysis, sourceFile, sourceSymbol, last.name);
      const imported = link ? linkedDef(ctx, link) : undefined;
      const written = imported?.declaredReturn ?? imported?.returnType;
      return link && written ? { type: written, file: link.targetFile } : null;
    }
    // A bare name read as a field (a language where `clubs` means the class's own): never where fields need `this.`.
    if (pluginFor(analysis.language)?.explicitSelfMembers) return null;
    const field = ownClass ? fieldDeclaredType(ctx, ownClass, last.name) : null;
    return field ?? moduleVariableType(ctx, analysis, last.name);
  } else if (prefix.length === 1 && !prefix[0]!.call && SELF_HEADS.has(prefix[0]!.name)) {
    owner = ownClass;
  } else if (prefix.length <= MAX_STATED_PATH && !last.call && !prefix.some((r) => r.call) && statedMemberLocal(ctx, analysis, sourceSymbol, dottedPath([...prefix, last]))) {
    // `const r = ports.repo`, `ports.repo.inner`: the member the parameter's inline object type states.
    const path = dottedPath([...prefix, last]);
    const stated = findEnclosingCallable(ctx, analysis, sourceSymbol)?.localTypes?.find((l) => l.name === path);
    return stated ? { type: stated.type, file: sourceFile } : null;
  } else {
    owner = chainPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, prefix, depth + 1, false);
    // `squad.Roster()`: a function an imported package declares, its result as that package's file writes it.
    if (!owner?.typeFile && last.call && prefix.length === 1 && !prefix[0]!.call && typesSpanFiles(analysis.language)) {
      const link = qualifiedFunctionLink(ctx, analysis, sourceSymbol, `${prefix[0]!.name}.${last.name}`);
      const def = link ? linkedDef(ctx, link) : undefined;
      const written = def?.name === last.name ? def.declaredReturn ?? def.returnType : undefined;
      return link && written ? { type: written, file: link.targetFile } : null;
    }
  }
  if (!owner?.typeFile) return null;
  if (last.call) return methodDeclaredReturn(ctx, owner, last.name);
  const field = fieldDeclaredType(ctx, owner, last.name);
  if (field) return field;
  const bean = beanGetterHit(ctx, analysis.language, owner, last.name);
  return bean ? methodDeclaredReturn(ctx, owner, bean.getter) : null;
}

/** The dotted text of a receiver chain's hops (`ports.repo.inner`). */
function dottedPath(segments: readonly ChainSegment[]): string {
  return segments.map((r) => r.name).join(".");
}

/**
 * A call `local.name()` on a local every binding of which is a module: `localTypes[].module` (a literal
 * `importlib.import_module("x")`), or a call of a function declaring `returnsModule`. The module's file is found
 * the way an import of it would be, from the file that states it; the link is its own top-level function, never a
 * method or a namesake of another module. Any other binding of the name, or two modules, decides nothing.
 */
function moduleLocalCall(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, head: string, leaf: string, mkLink: MkLink): SymbolLink | null {
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  if (!callable || sourceSymbol === "<setup>") return null;
  const key = nameKey(analysis.language, head);
  const locals = callable.localTypes?.filter((l) => nameKey(analysis.language, l.name) === key) ?? [];
  if (locals.length === 0 || callable.params.some((p) => nameKey(analysis.language, p.name) === key)) return null;
  const resolveImport = pluginFor(analysis.language)?.resolveImport;
  if (!resolveImport) return null;
  let target: string | null = null;
  for (const l of locals) {
    let from: { file: string; module: string } | null = null;
    if (l.module && !l.type) from = { file: sourceFile, module: l.module };
    else if (!l.module && !l.type && l.from && !l.awaited && !l.element && l.fromIndex === undefined && !l.destructured && !l.member) {
      const callee = /^([A-Za-z_]\w*)\(\)$/.exec(l.from)?.[1];
      if (!callee) return null;
      let file = sourceFile;
      let def = symbolIn(ctx, sourceFile, callee);
      if (def?.name !== callee) {
        const link = importedFunctionLink(ctx, analysis, sourceFile, sourceSymbol, callee);
        file = link?.targetFile ?? "";
        def = link ? symbolIn(ctx, link.targetFile, link.targetSymbol) : undefined;
      }
      if (def?.name !== callee || !def.returnsModule) return null;
      from = { file, module: def.returnsModule };
    }
    if (!from) return null;
    const module = resolveImport(from.file, from.module, leaf, importResolveContext(ctx));
    if (!module) return null;
    if (target !== null && target !== module) return null;
    target = module;
  }
  const def = target ? ctx.symbolIndex.get(target)?.get(leaf) : undefined;
  return target && def && def.name === leaf ? mkLink(target, def.name, def.line, "INFERRED", "import-file") : null;
}

/**
 * A bare function call the file does not define or import, resolved like any other call (a Go function another
 * file of the package declares) — guarded, since typing a local resolves the very call that reads it.
 */
function packageFunctionLink(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string, name: string): SymbolLink | null {
  const guard = `${sourceFile}\0${sourceSymbol}\0${name}()`;
  if (resolvingPackageCalls.has(guard)) return null;
  resolvingPackageCalls.add(guard);
  try {
    const link = resolveCallToDefinition(sourceFile, sourceSymbol, { name, kind: "internal", target: null, line: 0 }, analysis, ctx);
    return link?.relation === "calls" ? link : null;
  } finally {
    resolvingPackageCalls.delete(guard);
  }
}

/**
 * The type a variable the module declares at its top level states (`FileAnalysis.moduleBindings`): the file's own,
 * else one an import puts in scope (`inScopeModuleBindings`), else — for a language whose package spans the files
 * of a directory — the one the sibling files declare. Two declarations of the name that differ decide nothing.
 */
function moduleVariableType(ctx: LinkContext, analysis: FileAnalysis, name: string): { type: string; file: string } | null {
  const key = nameKey(analysis.language, name);
  const own = analysis.moduleBindings?.find((b) => nameKey(analysis.language, b.name) === key);
  if (own) return own.type ? { type: own.type, file: analysis.filePath } : null;
  const scoped = inScopeModuleBindings(ctx, analysis, name);
  if (scoped.length > 0) {
    const types = new Set(scoped.map((s) => s.binding.type));
    return types.size === 1 && scoped[0]!.binding.type ? { type: scoped[0]!.binding.type, file: scoped[0]!.holder.filePath } : null;
  }
  if (!typesSpanFiles(analysis.language as Language)) return null;
  const dir = analysis.filePath.slice(0, analysis.filePath.lastIndexOf("/") + 1);
  const found = new Map<string, { type: string; file: string }>();
  for (const a of bindingFilesIn(ctx, analysis.language, dir)) {
    if (a === analysis) continue;
    const b = a.moduleBindings?.find((x) => nameKey(a.language, x.name) === key);
    if (b?.type) found.set(b.type, { type: b.type, file: a.filePath });
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/** The files of `language` in `dir` (with its trailing slash) that declare module bindings, in analysis order. */
function bindingFilesIn(ctx: LinkContext, language: string, dir: string): readonly FileAnalysis[] {
  let index = ctx.memos.bindingFilesByDir;
  if (!index) {
    index = new Map();
    for (const a of ctx.analyses) {
      if (!a.moduleBindings?.length) continue;
      const at = `${a.language}\0${a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1)}`;
      const files = index.get(at);
      if (files) files.push(a);
      else index.set(at, [a]);
    }
    ctx.memos.bindingFilesByDir = index;
  }
  return index.get(`${language}\0${dir}`) ?? [];
}

/** The return type a method of the point's class (own or inherited) declares, with the file of its declaration. */
function methodDeclaredReturn(ctx: LinkContext, point: Pick<InjectionPoint, "typeName" | "typeFile">, method: string): { type: string; file: string } | null {
  if (!point.typeFile) return null;
  const hit = findMethodInClass(ctx, point.typeName, point.typeFile, method);
  const def = hit ? symbolIn(ctx, hit.file, hit.symbol) : undefined;
  const written = def?.declaredReturn ?? def?.returnType;
  return hit && written ? { type: written, file: hit.file } : null;
}

/**
 * The type a field of the point's class (or a base's, or a sibling part of a type split over a directory)
 * declares, as written. A name two parts of the class declare with different types decides nothing.
 */
function fieldDeclaredType(
  ctx: LinkContext,
  point: Pick<InjectionPoint, "typeName" | "typeFile">,
  name: string,
  /** The types whose embedded fields are being searched, against embedding cycles. */
  searching: Set<string> = new Set(),
): { type: string; file: string } | null {
  let className = point.typeName;
  let file = point.typeFile;
  const key = nameKey(ctx.languageOf.get(point.typeFile ?? ""), name);
  const seen = new Set<string>();
  for (let depth = 0; file && depth < MAX_BASE_DEPTH; depth++) {
    const memberId = memberKey(file, className);
    if (seen.has(memberId)) return null;
    seen.add(memberId);
    const dir = file.slice(0, file.lastIndexOf("/") + 1);
    const here: string = file;
    const parts = typesSpanFiles((ctx.languageOf.get(here) ?? "") as Language)
      ? (ctx.classFiles.get(className) ?? []).filter((f) => f.slice(0, f.lastIndexOf("/") + 1) === dir && ctx.languageOf.get(f) === ctx.languageOf.get(here))
      : [];
    const found = new Map<string, { type: string; file: string }>();
    for (const f of parts.includes(here) ? parts : [here, ...parts]) {
      for (const cls of companionPairs(ctx.languageOf.get(f)) ? companionClasses(ctx, f, className) : [ctx.classAt.get(memberKey(f, className))]) {
        const prop = cls?.properties.find((p) => nameKey(ctx.languageOf.get(f), p.name) === key && p.type);
        if (prop?.type) found.set(prop.type, { type: prop.type, file: f });
      }
    }
    if (found.size > 1) return null;
    if (found.size === 1) return [...found.values()][0]!;
    // A field promoted from an embedded one (Go: `type Context struct{ *Base }` answers `c.Repo` with `Base.Repo`).
    const promoted = promotedFieldType(ctx, className, file, name, searching);
    if (promoted !== undefined) return promoted;
    const written = ctx.classAt.get(memberId)?.extends?.replace(/^::/, "");
    if (!written) return null;
    const base = bareClassName(written);
    const baseFile = locateClass(ctx, base, here, ctx.projectOf.get(here) ?? "root");
    if (!baseFile) return null;
    className = declaredTypeName(ctx, baseFile, base);
    file = baseFile;
  }
  return null;
}

/** One receiver segment of a call chain: `repo`, `getSheet()` (`call`), `new Report(…)` (`ctor`). */
interface ChainSegment {
  name: string;
  call: boolean;
  ctor?: boolean;
  /** The text between the parentheses of a call segment (`club` of `identity(club)`), or between the brackets of an index step. */
  args?: string;
  /** An index read `x[i]`: no name is written; `receiverChainOf` fills in the member the language's indexer is (Kotlin `get`). */
  index?: boolean;
}

/**
 * The receiver segments of a call name, leaf dropped: `a.getB(x.y).c` →
 * `a`, `getB()`. Splits on `.` and `::` outside brackets, so arguments that
 * contain dots stay inside their call. Null when the brackets do not balance.
 * An index read (`rows[i]`, `getAll()[0]`) is an `index` segment after what it indexes; `receiverChainOf` keeps
 * the chain only for a language whose hook reads one.
 */
function receiverChain(callName: string): ChainSegment[] | null {
  const out: ChainSegment[] = [];
  let i = 0;
  const ctor = /^\s*new\s+([\w$\\.]+)\s*(?=\()/.exec(callName);
  if (ctor) {
    const close = closingParen(callName, ctor[0].length);
    if (close < 0 || callName[close + 1] !== ".") return null;
    out.push({ name: ctor[1]!, call: true, ctor: true });
    i = close + 2;
  }
  let start = i;
  let depth = 0;
  const raw: string[] = [];
  for (; i < callName.length; i++) {
    const ch = callName[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth < 0) return null;
    } else if (depth === 0 && ch === ".") {
      raw.push(callName.slice(start, i));
      start = i + 1;
    } else if (depth === 0 && ch === ":" && callName[i + 1] === ":") {
      raw.push(callName.slice(start, i));
      start = i + 2;
      i++;
    }
  }
  if (depth !== 0) return null;
  // `raw` now holds everything before the leaf.
  for (const text of raw) {
    const seg = receiverSegment(text);
    const paren = seg.indexOf("(");
    if (paren < 0) {
      // Most segments hold no bracket: only one that does can be an index read.
      const head = seg.includes("[") ? /^[A-Za-z_$][\w$]*(?=\[)/.exec(seg)?.[0] : undefined;
      const group = head ? bracketGroup(seg, head.length) : null;
      if (head && group && group.end === seg.length) {
        out.push({ name: head, call: false }, { name: "", call: true, index: true, args: group.inner });
        continue;
      }
      if (seg.includes("[") || seg.includes("<") || !seg) return null;
      out.push({ name: seg, call: false });
      continue;
    }
    // `getB(…)`, `getB(…)?`, `getB(…)!!` — a call; anything after its
    // argument list (`get(0)[1]`) indexes the result.
    const name = seg.slice(0, paren);
    const close = closingParen(seg, paren);
    if (!name || /[[<]/.test(name) || close < 0) return null;
    const indexes: string[] = [];
    let tail = seg.slice(close + 1);
    for (let g = bracketGroup(tail, 0); g; g = bracketGroup(tail, 0)) {
      indexes.push(g.inner);
      tail = tail.slice(g.end);
    }
    if (tail !== "") return null;
    out.push({ name, call: true, args: seg.slice(paren + 1, close) });
    for (const args of indexes) out.push({ name: "", call: true, index: true, args });
  }
  return out;
}

/**
 * `receiverChain` for a chain written in `language`: an index step is kept only where the language's `valueOut`
 * hook reads one, and then stands for the member its indexer is (`index`: Kotlin's `operator fun get`), so a hop that
 * takes no element still follows that member's declared return type. Null otherwise (`rows[i].m()`).
 */
function receiverChainOf(callName: string, language: string | undefined): ChainSegment[] | null {
  const chain = receiverChain(callName);
  if (!chain?.some((seg) => seg.index)) return chain;
  const hook = valueOutOf(language);
  if (hook?.index === undefined && !hook?.arrayIndex) return null;
  // Java has no indexer member: the empty name resolves to nothing, so only a hop that takes an array element passes.
  const indexer = hook.index ?? "";
  return chain.map((seg) => (seg.index ? { ...seg, name: indexer } : seg));
}

/** The `[…]` group opening at `open` — nested brackets balanced — as its inner text and the index past its `]`; null when none. */
function bracketGroup(s: string, open: number): { inner: string; end: number } | null {
  if (s[open] !== "[") return null;
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "[") depth++;
    else if (s[i] === "]" && --depth === 0) return { inner: s.slice(open + 1, i), end: i + 1 };
  }
  return null;
}

/** Index of the `)` closing the `(` at `open`, or -1. */
function closingParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/**
 * The return type a call on the result is made on. A function whose written type keeps more than `returnType`
 * (`FunctionInfo.declaredReturnType`: a Go slice, map or channel, which `returnType` reduces to its element) hands
 * back a container, which has no members of the element's class.
 */
function instanceReturn(def: SymbolDef | undefined): string | null | undefined {
  return def?.declaredReturn ? null : def?.returnType;
}

/** Return-type spellings that mean "the receiver's own class" (fluent setters, `static` factories). */
const SELF_TYPES: ReadonlySet<string> = new Set(["self", "static", "$this", "this", "Self"]);

/**
 * What a call of `method` on a receiver of the point's type returns, as the
 * next receiver: its DECLARED return type (own or inherited method), resolved
 * from the file that declares it. A method returning its own class
 * (`@return $this`, `-> Self`) keeps the receiver's type, so a fluent chain
 * on a subclass stays on the subclass.
 */
function methodResult(ctx: LinkContext, point: InjectionPoint, method: string, awaited = false, unwrap?: ChainSegment, literals?: ChainLiterals): InjectionPoint | null {
  if (!point.typeFile) return null;
  let hit = point.classSide ? findMethodInClass(ctx, point.typeName, point.typeFile, method, undefined, "class", true) : null;
  hit ??= findMethodInClass(ctx, point.typeName, point.typeFile, method);
  if (!hit) {
    // An extension function of the type (`fun Garage.inventory(): Report`): the chain goes on from what it returns.
    const owner = ctx.analysisAt.get(point.typeFile);
    hit = owner ? extensionMethodFor(ctx, owner, point.typeFile, point.typeName, point.typeFile, method) : null;
  }
  if (!hit) return unwrap ? null : frameworkSelfMember(ctx, point, method);
  const def = symbolIn(ctx, hit.file, hit.symbol);
  if (unwrap) {
    // Only a declared wrapper the unwrapping call takes the value out of (`CompletableFuture<Club>` before `.join()`).
    const out = valueOutOf(ctx.languageOf.get(point.typeFile))?.at(instanceReturn(def) ?? "", unwrap);
    if (out?.kind !== "wrapper" || wrapperShadowed(ctx, out.wrapper, hit.file)) return null;
    return returnedPoint(ctx, out.type, hit.file, point);
  }
  // `registry.get(Club.class).getName()`: the overload taking a `Class<T>` binds `T` to the literal's class.
  if (literals && def && (def.generic || def.overloads)) {
    const generic = genericOfDef(ctx, literals.language, literals.file, literals.file, hit.file, true, def, undefined, literals.types);
    const typed = generic ? returnedPoint(ctx, generic.type, generic.file, point, awaited) : null;
    if (typed) return typed;
  }
  const next = returnedPoint(ctx, instanceReturn(def), hit.file, point, awaited) ?? statedResultPoint(ctx, hit.file, def, point.consumer, awaited, point);
  // A class-level method returning `self` gives the class object, or a query of it (a scope): its
  // class-level methods answer next.
  return next && def?.classLevel && !def.returnsInstance && SELF_TYPES.has(def.returnType?.trim() ?? "") ? { ...next, classSide: true } : next;
}

/**
 * A member no class of the point's chain declares that the framework base it
 * reaches gives every subclass, returning the subclass (`selfTypedMembers`:
 * ActiveRecord's `Club.find(id)`, `Club.where(…)`): the point's own type.
 */
function frameworkSelfMember(ctx: LinkContext, point: InjectionPoint, method: string): InjectionPoint | null {
  if (!point.typeFile) return null;
  const spec = manifestFor((ctx.languageOf.get(point.typeFile) ?? "") as Language)?.selfTypedMembers;
  const query = !!spec?.queries?.includes(method);
  if (!spec || (!query && !spec.members.includes(method))) return null;
  let name = declaredTypeName(ctx, point.typeFile, point.typeName);
  let file = point.typeFile;
  const seen = new Set<string>();
  for (let depth = 0; depth < MAX_BASE_DEPTH && !seen.has(memberKey(file, name)); depth++) {
    seen.add(memberKey(file, name));
    const written = ctx.classAt.get(memberKey(file, name))?.extends?.replace(/^::/, "");
    if (!written) return null;
    if (spec.bases.includes(written)) {
      return { typeName: point.typeName, typeFile: point.typeFile, member: "", consumer: point.consumer, container: false, ...(query ? { classSide: true as const } : {}) };
    }
    const base = bareClassName(written);
    const baseFile = locateClass(ctx, base, file, ctx.projectOf.get(file) ?? "root");
    if (!baseFile) return null;
    name = declaredTypeName(ctx, baseFile, base);
    file = baseFile;
  }
  return null;
}

/**
 * The point a declared return type names, judged from `declFile`; `self`
 * keeps `receiver`'s type. Awaited, the type is first unwrapped from the
 * language's task/promise type (`Task<User>` → `User`); a type that is not
 * one is taken as written (Python/Rust declare the awaited type themselves).
 */
function returnedPoint(
  ctx: LinkContext,
  returnType: string | null | undefined,
  declFile: string,
  receiver: Pick<InjectionPoint, "typeName" | "typeFile" | "consumer">,
  awaited = false,
): InjectionPoint | null {
  if (!returnType) return null;
  let written = returnType.trim();
  if (awaited) {
    const plugin = pluginFor((ctx.languageOf.get(declFile) ?? "") as Language);
    const unwrapped = awaitedType(written, plugin?.asyncResultTypes);
    // A generator over a wrapper the async types leave (`Box[Club]`, a project's own) binds the element inside, never the wrapper.
    if (unwrapped === written && plugin?.calls?.generatorBindsElement && /[<[]/.test(written)) {
      const held = soleTypeArgument(written, (n) => ctx.classFiles.has(n));
      return held ? returnedPoint(ctx, held, declFile, receiver) : null;
    }
    written = unwrapped;
  }
  if (SELF_TYPES.has(written)) {
    return receiver.typeFile ? { typeName: receiver.typeName, typeFile: receiver.typeFile, member: "", consumer: receiver.consumer, container: false } : null;
  }
  const typeName = receiverTypeName(written, (ctx.languageOf.get(declFile) ?? "") as Language);
  if (!typeName) return null;
  const ref = qualifiedTypeRef(ctx, written, typeName, declFile) ?? (writtenThroughLibraryPackage(ctx, written, typeName, declFile) ? null : typeRefFor(ctx, typeName, declFile, ctx.projectOf.get(declFile) ?? "root"));
  return ref ? { ...ref, member: "", consumer: receiver.consumer, container: false } : null;
}

/** Patterns that depend only on a type's name, compiled once per name (none is global: `exec`/`test` keep no state). */
const LIBRARY_HEAD_PATTERNS = new Map<string, RegExp>();
/** `perTypeName` cache: the type name as a whole word, not a qualifier's tail (`writtenFromLibrary`). */
const TARGET_WORD_PATTERNS = new Map<string, RegExp>();
const PACKAGE_HEAD_PATTERNS = new Map<string, RegExp>();
const ALIAS_TARGET_PATTERNS = new Map<string, RegExp>();
function perTypeName(cache: Map<string, RegExp>, typeName: string, build: (typeName: string) => RegExp): RegExp {
  let pattern = cache.get(typeName);
  if (!pattern) cache.set(typeName, (pattern = build(typeName)));
  return pattern;
}

/**
 * The file of `typeName` as `declFile` writes it: the package-qualified class (`qualifiedTypeRef`), else the bare name's
 * own, never a library package's namesake (`writtenThroughLibraryPackage`).
 */
function writtenTypeFile(ctx: LinkContext, written: string | null | undefined, typeName: string, declFile: string): string | null | undefined {
  const qualified = written ? qualifiedTypeRef(ctx, written, typeName, declFile)?.typeFile : undefined;
  return qualified ?? (written && writtenThroughLibraryPackage(ctx, written, typeName, declFile) ? null : typeFileFor(ctx, typeName, declFile, ctx.projectOf.get(declFile) ?? "root"));
}

/**
 * A type written through a package the declaring file imports from outside the project (Go `*stadium.Session` beside the
 * file's own `Session` interface), where a package is the scope: a library's type, never the bare name's namesake.
 */
function writtenThroughLibraryPackage(ctx: LinkContext, written: string, typeName: string, declFile: string): boolean {
  if (!packageScoped(ctx.languageOf.get(declFile) ?? "")) return false;
  const head = perTypeName(LIBRARY_HEAD_PATTERNS, typeName, (t) => new RegExp(`(?:^|[^\\w.])([A-Za-z_]\\w*)\\.${escapeRegex(t)}(?![\\w.])`)).exec(written)?.[1];
  const analysis = head ? analysisByFileOf(ctx).get(declFile) : undefined;
  return !!analysis && headNamesForeignPackage(analysis, head!, ctx);
}

/**
 * A return type written with its package (`*entity.Album`, `entity.Label`) when the name alone is
 * several classes (`Album` in `form`, `entity` and `search`): the one in a directory of that name
 * the declaring file imports.
 */
function qualifiedTypeRef(ctx: LinkContext, written: string, typeName: string, declFile: string): { typeName: string; typeFile: string } | null {
  const inPackage = packageTypeRef(ctx, written, typeName, declFile);
  if (inPackage) return inPackage;
  const pkg = perTypeName(PACKAGE_HEAD_PATTERNS, typeName, (t) => new RegExp(`(?:^|[^\\w.])([a-z_]\\w*)\\.${t}(?![\\w.])`)).exec(written)?.[1];
  if (!pkg) return null;
  // The package the file names `pkg`: by its path's last segment, or by the alias the import binds it to
  // (`leagueprov "example.com/league/prov"`), whose directory then carries the path's own last segment.
  const aliasNamesPackage = typesSpanFiles(ctx.languageOf.get(declFile));
  const named = (analysisByFileOf(ctx).get(declFile)?.imports ?? []).filter((i) => i.source === pkg || i.source.endsWith(`/${pkg}`) || (aliasNamesPackage && i.specifiers.includes(pkg)));
  const sources = named.map((i) => i.source);
  if (sources.length === 0) return null;
  const dirNames = new Set([pkg, ...named.map((i) => i.source.slice(i.source.lastIndexOf("/") + 1))]);
  // Only the declaring file's own language family names a package by directory (`sameTypeSpace`): a generated client's
  // folder of the same name in another family is no candidate, and of several same-named directories the one the import
  // path ends with wins.
  const lang = ctx.languageOf.get(declFile) ?? "";
  const inDir = (ctx.classFiles.get(typeName) ?? []).filter((f) => dirNames.has(f.slice(0, f.lastIndexOf("/")).split("/").pop()!) && sameTypeSpace(declFile, lang, f, ctx.languageOf.get(f) ?? ""));
  // Per declaring file and package: how deep each directory's path ends like one of the imports'.
  const tailsOf = (ctx.memos.qualifiedTails ??= new Map<string, Map<string, number>>());
  const tailKey = `${declFile}\0${pkg}`;
  let tails = tailsOf.get(tailKey);
  if (!tails) tailsOf.set(tailKey, (tails = new Map()));
  const tail = (f: string): number => {
    const dirName = f.slice(0, f.lastIndexOf("/"));
    let best = tails.get(dirName);
    if (best === undefined) {
      const dir = dirName.split("/").reverse();
      best = Math.max(...sources.map((src) => {
        const path = src.split("/").reverse();
        let n = 0;
        while (n < dir.length && n < path.length && dir[n] === path[n]) n++;
        return n;
      }));
      tails.set(dirName, best);
    }
    return best;
  };
  const deepest = Math.max(0, ...inDir.map(tail));
  const files = inDir.filter((f) => tail(f) === deepest);
  // One type over several files of the package (Go methods beside the struct): its richest declaration.
  const pick = files.length > 0 ? pickDefinition(typeName, files, files[0]!, (f, n) => ctx.classAt.get(memberKey(f, n)), (f) => ctx.languageOf.get(f)) : null;
  return pick ? { typeName, typeFile: pick } : null;
}

/**
 * What the caller's own method `name()` returns: a method of the enclosing
 * class (own or inherited), else a top-level function of the same file.
 */
function ownMethodResult(ctx: LinkContext, sourceFile: string, consumer: string, name: string, awaited = false, literals?: ChainLiterals, from?: { analysis: FileAnalysis; symbol: string }): InjectionPoint | null {
  if (consumer && ctx.classAt.has(memberKey(sourceFile, consumer))) {
    return methodResult(ctx, { typeName: consumer, typeFile: sourceFile, member: "", consumer }, name, awaited, undefined, literals);
  }
  const def = (from ? linkedHeadDef(ctx, from.analysis, sourceFile, from.symbol, name) : undefined) ?? symbolIn(ctx, sourceFile, name);
  if (!def || def.name !== name) return null;
  return returnedPoint(ctx, instanceReturn(def), sourceFile, { typeName: consumer, typeFile: null, consumer }, awaited)
    ?? statedResultPoint(ctx, sourceFile, def, consumer, awaited);
}

/**
 * An instance of the project class `written` (`new X(…)`, or — `bareCall` —
 * `X(…)` in languages that construct without `new`). A bare call names a
 * class only when one is declared with exactly that name.
 */
function instancePoint(
  ctx: LinkContext,
  written: string,
  sourceFile: string,
  projectId: string,
  consumer: string,
  bareCall = false,
): InjectionPoint | null {
  const typeName = bareCall ? written : receiverTypeName(written, (ctx.languageOf.get(sourceFile) ?? "") as Language, true);
  if (!typeName || (bareCall && !/^[A-Z]/.test(typeName))) return null;
  const ref = typeRefFor(ctx, typeName, sourceFile, projectId);
  if (!ref || (bareCall && !ctx.classAt.has(memberKey(ref.typeFile, ref.typeName)))) return null;
  return { ...ref, member: "", consumer, container: false };
}

/** A field of the enclosing class — or, outside any class, of whichever class in the file declares it. */
function ownMember(ctx: LinkContext, sourceFile: string, consumer: string, name: string, method?: string): InjectionPoint | null {
  const key = memberKey(sourceFile, consumer);
  const member = nameKey(ctx.languageOf.get(sourceFile), name);
  // A class and its companion (`companionPairs`) typing the name differently: the one declaration that writes the
  // reading method answers it (the object's own `val garage: Shed`, not the class's constructor field of that name).
  if (method && companionPairs(ctx.languageOf.get(sourceFile)) && !ctx.memberTypes.get(key)?.has(member)) {
    const inside = companionClasses(ctx, sourceFile, consumer).filter((c) => c.methods.some((m) => m.name === method));
    const own = inside.length === 1 ? ctx.memberTypes.get(memberKey(sourceFile, classKey(inside[0]!)))?.get(member) : undefined;
    if (own) return own;
  }
  if (consumer && ctx.classAt.has(key)) return ctx.memberTypes.get(key)?.get(member) ?? null;
  return ctx.injectionMap.get(`${sourceFile}::${member}`) ?? null;
}

/**
 * A member the app installs on every component instance (`FileAnalysis.globalMembers`:
 * `app.config.globalProperties.$session = $session`), as `this.$session` reads it in any file of
 * that language family: the installing module's binding, typed where it is declared — the module
 * it is imported from, or the installing file itself. Two installations of one name decide nothing.
 */
function globalMember(ctx: LinkContext, sourceFile: string, name: string): InjectionPoint | null {
  let index = ctx.memos.globalMembers;
  if (!index) {
    index = new Map();
    for (const a of ctx.analyses) for (const g of a.globalMembers ?? []) (index.get(g.name) ?? index.set(g.name, []).get(g.name)!).push({ a, g });
    ctx.memos.globalMembers = index;
  }
  const installs = index.get(name) ?? [];
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  if (installs.length !== 1 || extensionFamily(installs[0]!.a.filePath) !== extensionFamily(sourceFile)) return null;
  const { a, g } = installs[0]!;
  const imp = a.imports.find((i) => i.specifiers.includes(g.binding));
  const file = imp ? importPath(ctx, imp.source, a.filePath) : a.filePath;
  const holder = file ? ctx.analysisByFile.get(file) : undefined;
  if (!holder) return null;
  const local = imp?.isDefault ? holder.exports.find((e) => e.kind === "default")?.sourceName ?? g.binding : g.binding;
  return scopedName(ctx, holder, holder.filePath, "<setup>", "", local);
}

/** A bare name as the enclosing callable sees it: local, then parameter, then field. */
/** `scopedNameUncached`, once per (file, symbol, consumer, name, depth): every call of a function on one local asks again. Callers get copies. */
function scopedName(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  name: string,
  depth = 0,
  branches?: InjectionPoint[],
): InjectionPoint | null {
  const memo = (ctx.memos.scopedName ??= new Map<string, { point: InjectionPoint | null; branches: InjectionPoint[] }>());
  const key = `${analysis.filePath}\0${sourceFile}\0${sourceSymbol}\0${consumer}\0${name}\0${depth}\0${branches ? 1 : 0}\0${ctx.tailHead === name ? 1 : 0}\0${ctx.callAt?.symbol === sourceSymbol && methodOverloads(ctx, analysis).has(sourceSymbol) ? ctx.callAt.line : ""}`;
  let hit = memo.get(key);
  if (!hit) {
    const pushed: InjectionPoint[] | undefined = branches ? [] : undefined;
    hit = { point: scopedNameUncached(ctx, analysis, sourceFile, sourceSymbol, consumer, name, depth, pushed), branches: pushed ?? [] };
    memo.set(key, hit);
  }
  if (branches && hit.branches.length > 0) branches.push(...hit.branches.map((b) => ({ ...b })));
  return hit.point ? { ...hit.point } : null;
}

function scopedNameUncached(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  name: string,
  depth = 0,
  /** Receives one point per branch when the local's initializers type it differently, each typed. */
  branches?: InjectionPoint[],
): InjectionPoint | null {
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const key = nameKey(analysis.language, name);
  // The first name of a tail reading is a member, not a binding of this function.
  const memberOnly = depth === 0 && ctx.tailHead === name;
  let local = memberOnly ? undefined : callable?.localTypes?.find((l) => nameKey(analysis.language, l.name) === key);
  if (local?.aliasOf !== undefined && !local.type && !local.qualifier && !local.from) {
    // `const q = p`: the alias is typed as the name it was assigned from, when every binding of it names the same one.
    const same = callable!.localTypes!.filter((l) => nameKey(analysis.language, l.name) === key).every((l) => !l.type && !l.qualifier && !l.from && l.aliasOf === local!.aliasOf);
    if (!same || depth >= MAX_INITIALIZER_DEPTH || nameKey(analysis.language, local.aliasOf) === key) return null;
    const aliased = scopedName(ctx, analysis, sourceFile, sourceSymbol, consumer, local.aliasOf, depth + 1, branches);
    return aliased ? { ...aliased, member: name } : null;
  }
  if (local?.elementOfType !== undefined && !local.type && !local.qualifier && !local.from) {
    // `for _, c := range clubs` over a value of a declared collection type: the element that declaration holds, when
    // every binding of the name reads the same one.
    const same = callable!.localTypes!.filter((l) => nameKey(analysis.language, l.name) === key).every((l) => !l.type && !l.qualifier && !l.from && l.elementOfType === local!.elementOfType && l.received === local!.received);
    const element = same ? declaredElementIn(ctx, analysis.language as Language, local.elementOfType, sourceFile, local.received ? "received" : undefined) : null;
    return element ? returnedPoint(ctx, element.element, element.file, { typeName: "", typeFile: null, consumer }) : null;
  }
  // A type read off one assignment (`inferred`) holds only while every other assignment of the name from a call
  // gives the same type; one the linker cannot type, or another class, leaves the local untyped (no fan-out).
  const inferredLocal = memberOnly ? undefined : callable?.localTypes?.find((l) => l.inferred && l.type && nameKey(analysis.language, l.name) === key);
  if (inferredLocal) {
    const own = receiverTypeName(inferredLocal.type, analysis.language);
    for (const init of callable!.localTypes!.filter((l) => l.from && !l.type && nameKey(analysis.language, l.name) === key)) {
      const p = initializerPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, init, depth);
      if (!p || !own || nameKey(analysis.language, p.typeName) !== nameKey(analysis.language, own)) return null;
    }
  }
  if (local?.from && !local.type && !local.qualifier) {
    // Every call the local is initialized from (one per branch) must agree.
    const inits = callable!.localTypes!.filter((l) => nameKey(analysis.language, l.name) === key && l.from);
    let typed: InjectionPoint | null = null;
    const each: InjectionPoint[] = [];
    for (const init of inits) {
      const p = initializerPoint(ctx, analysis, sourceFile, sourceSymbol, consumer, init, depth);
      if (!p) {
        each.length = 0;
        typed = null;
        break;
      }
      if (!each.some((q) => q.typeFile === p.typeFile && q.typeName === p.typeName)) each.push(p);
      typed = each.length === 1 ? p : null;
    }
    if (typed) return typed;
    // Typed differently per branch (`slug ? useGuestApi(slug).explore : usePlayerApi()`): each
    // branch's type, for a caller that follows the chain on each.
    // Only the arms of ONE conditional initializer are a choice; separate declarations of the name (one per
    // block or closure) are not, and keep the one-method rule.
    if (each.length > 1 && branches) {
      const arms = inits.filter((l) => l.from);
      const oneChoice = arms[0]!.choice !== undefined && arms.every((l) => l.choice === arms[0]!.choice);
      branches.push(...(oneChoice ? each.map((q) => ({ ...q, choice: true as const })) : each));
    }
    // A local that reassigns a parameter (`$repo = $this->fallback()`) keeps
    // the parameter's declared type when the call states none.
    local = undefined;
    if (!callable?.params.some((p) => nameKey(analysis.language, p.name) === key)) return null;
  }
  const param = local || memberOnly ? undefined : callable?.params.find((p) => nameKey(analysis.language, p.name) === key);
  const declared = local ?? param;
  if (declared) {
    let typeName = receiverTypeName(declared.type, analysis.language, true);
    if (typeName) typeName = unownedPathLeaf(ctx, typeName, sourceFile, analysis.projectId);
    // `x: Either` for `type Either = Club | Player`: the union the alias states, its names read where it is declared.
    const unionAlias = typeName && !declared.qualifier && branches && ctx.typeAliases && pluginFor(analysis.language)?.candidateTypeUnions
      ? followUnionAlias(ctx.typeAliases, typeName, sourceFile, (n, near) => (ctx.classFiles.get(n) ?? []).some((f) => sameTypeSpace(near, ctx.languageOf.get(near) ?? "", f, ctx.languageOf.get(f) ?? "")))
      : null;
    if ((!typeName && !declared.qualifier) || unionAlias) {
      // `x: Club | Player`, `x: Club & Named`: each candidate class, for a caller that follows the chain on each.
      if (branches && pluginFor(analysis.language)?.candidateTypeUnions) {
        const candidates = receiverTypeCandidates(unionAlias ? unionAlias.text : declared.type, analysis.language);
        const nameFile = unionAlias ? unionAlias.file : sourceFile;
        const points: InjectionPoint[] = [];
        for (const name of candidates?.names ?? []) {
          const ref = nestedTypeRef(ctx, consumer, name, nameFile) ?? typeRefFor(ctx, name, nameFile, analysis.projectId, () => namespaceScope(ctx, analysis, sourceSymbol), name);
          // A candidate that is no project class (a library's `Response`, a primitive) may be what the value is
          // and may declare the member: no candidate decides then, and no namesake of it is guessed.
          if (!ref?.typeFile || !ctx.classAt.has(memberKey(ref.typeFile, declaredTypeName(ctx, ref.typeFile, ref.typeName)))) { points.length = 0; break; }
          points.push({ typeName: ref.typeName, typeFile: ref.typeFile, member: name, consumer, choice: true, ...(param && !param.injected ? { container: false } : {}) });
        }
        branches.push(...points);
      }
      return null;
    }
    // A class the caller's own body declares is the type its name states there, before an import or a namesake.
    const ownClass = typeName && callable && pluginFor(analysis.language)?.lexicalCallScope
      ? analysis.classes.find((c) => c.name === typeName && callable.line < c.line && c.endLine <= callable.endLine)
      : undefined;
    const found = ownClass
      ? { typeName: classKeyIn(analysis.classes, ownClass), typeFile: sourceFile }
      : typeName
      ? nestedTypeRef(ctx, consumer, typeName, sourceFile) ??
        typeRefFor(ctx, typeName, sourceFile, analysis.projectId, () => namespaceScope(ctx, analysis, sourceSymbol), declared.type)
      : null;
    // A bare constant (`t = Table.new` inside `module Garage`) naming one of two classes of its file: the declaration
    // the namespaces open around the method reach; a method sits in the same namespaces as every call it holds.
    const twin = found && callable && typeName && !ownClass && found.typeName === typeName && !declared.type?.includes("::")
      ? lexicalTwinKey(ctx, analysis, callable.line, typeName, found.typeFile, typeName) : null;
    const ref = twin && found ? { ...found, typeName: twin } : found;
    const point: InjectionPoint = {
      typeName: ref?.typeName ?? typeName ?? "",
      typeFile: ref?.typeFile ?? null,
      member: name,
      consumer,
    };
    // A parameter or local written through a namespace path is the class declared in exactly that namespace, never a namesake's.
    const writtenPath = (local ?? param)?.typePath;
    const pathSep = writtenPath && typeName ? manifestFor(analysis.language as Language)?.classNamesByEvidence?.separator : undefined;
    if (pathSep && writtenPath && typeName && point.typeName === typeName) {
      const candidates = nameableClassFiles(ctx, typeName, sourceFile);
      if (candidates.length > 0) {
        ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
        const named = filesByTypePath(analysis, pathSep, writtenPath, candidates, (f) => ctx.analysisByFile!.get(f));
        point.typeFile = named.length === 1 ? named[0]! : named.length === 0 ? null : point.typeFile;
      }
    }
    // A local, parameter or field written through its package or namespace is the class declared there, never a namesake's.
    if (typeName && declared.type && point.typeName === typeName) {
      ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
      const named = packageQualifiedFile(declared.type, typeName, (n) => nameableClassFiles(ctx, n, sourceFile), (f) => ctx.analysisByFile!.get(f), analysis);
      if (named) point.typeFile = named;
      else if (named === null && !ref?.typeFile) point.typeFile = null;
    }
    if (declared.qualifier) point.qualifier = declared.qualifier;
    if (param && !param.qualifier && !param.injected) {
      const cls = consumer ? ctx.classAt.get(memberKey(sourceFile, consumer)) : undefined;
      if (!(callable && cls && isConstructor(callable, cls))) point.container = false;
    }
    return point;
  }
  // A local of a function the callable is declared in (`const api = useUserApi()`
  // in a composable, read by the functions it returns): lexical scope, as for the module's below.
  if (callable && sourceSymbol !== "<setup>" && depth < 4 && pluginFor(analysis.language)?.moduleLocalsInScope) {
    let outer: FunctionInfo | undefined;
    for (const f of analysis.functions) {
      if (f === callable || f.name.startsWith("<") || f.line > callable.line || f.endLine < callable.endLine || (f.line === callable.line && f.endLine === callable.endLine)) continue;
      if (!f.localTypes?.some((l) => nameKey(analysis.language, l.name) === key)) continue;
      if (!outer || f.endLine - f.line < outer.endLine - outer.line) outer = f;
    }
    if (outer && analysis.functions.filter((f) => f.name === outer!.name).length === 1) return scopedName(ctx, analysis, sourceFile, outer.name, consumer, name, depth + 1, branches);
  }
  // A module-scope binding the callable does not shadow with a typed local
  // or a parameter (`const api = useUserApi()` above `function save() { api.x.y() }`).
  if (sourceSymbol !== "<setup>" && pluginFor(analysis.language)?.moduleLocalsInScope) {
    const setup = analysis.functions.find((f) => f.name === "<setup>");
    // The callable (or a function it is written in) rebinds the name: the module's binding is not what it reads.
    const rebound = (f: FunctionInfo) => !!f.boundNames?.includes(name) || f.params.some((p) => nameKey(analysis.language, p.name) === key);
    if (setup?.localTypes?.some((l) => nameKey(analysis.language, l.name) === key) && !(!!callable && (rebound(callable) ||
      analysis.functions.some((f) => f !== callable && !f.name.startsWith("<") && f.line <= callable.line && callable.endLine <= f.endLine && rebound(f))))) {
      return scopedName(ctx, analysis, sourceFile, "<setup>", consumer, name, depth, branches);
    }
  }
  // Where fields need `this.`/`self.`, a bare name is a local or global the
  // body did not type — never the field of the same name.
  if (pluginFor(analysis.language)?.explicitSelfMembers) return null;
  return receiverMember(ctx, analysis, sourceFile, callable, name) ?? ownMember(ctx, sourceFile, consumer, name, sourceSymbol.slice(sourceSymbol.indexOf(".") + 1))
    ?? (pluginFor(analysis.language)?.directoryNamesShared && callable?.boundNames?.includes(name) ? null : moduleBindingPoint(ctx, analysis, sourceFile, consumer, name, callable?.line));
}

/** Module bindings being typed through their initializer call, to stop a cycle between them. */
const resolvingBindings = new Set<string>();

/**
 * A typed variable declared at module level (`FileAnalysis.moduleBindings`, `var dmLeague: TdmLeague;`, a Dart
 * top-level getter's return type) that a bare name reaches when no local, parameter or field takes it: the file's
 * own, else an exported one of a file the caller's imports put in scope (`importsShareScope`: a unit seen through
 * `uses`; `ImportInfo.inScope`: a Dart library, its parts and barrels — `inScopeModuleBindings`).
 * Its type is read where it is declared. Two such files typing the name differently decide nothing.
 */
function moduleBindingPoint(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, consumer: string, name: string, at?: number): InjectionPoint | null {
  const key = nameKey(analysis.language, name);
  const point = (holder: FileAnalysis, binding: Pick<ModuleBindingInfo, "type" | "from">): InjectionPoint | null => {
    // A binding initialised by a call states no type: the callee's declared result, read from where it is declared.
    if (!binding.type && binding.from) {
      // `var a = b.New()` beside `var b = a.New()`: a binding whose initializer reads itself again types nothing.
      const guard = `${holder.filePath}\0${binding.from}`;
      if (resolvingBindings.has(guard)) return null;
      resolvingBindings.add(guard);
      try {
        const typed = initializerPoint(ctx, holder, holder.filePath, "<setup>", "", { from: binding.from }, 0);
        return typed ? { ...typed, member: name, consumer, container: false } : null;
      } finally {
        resolvingBindings.delete(guard);
      }
    }
    const typeName = receiverTypeName(binding.type, holder.language);
    if (!typeName) return null;
    // Written with its package (`*entity.Session` beside the file's own `Session`): the package's type, as it is declared.
    const ref = typeRefFor(ctx, typeName, holder.filePath, holder.projectId, undefined, binding.type);
    return { typeName: ref?.typeName ?? typeName, typeFile: ref?.typeFile ?? null, member: name, consumer, container: false };
  };
  // A name inside the namespace body that declares it (Ruby `module League; SERVICE = …`) comes before a top-level namesake.
  let own = at === undefined ? undefined : innermostLexicalBinding(analysis, name, at);
  own ??= analysis.moduleBindings?.find((b) => nameKey(analysis.language, b.name) === key);
  if (own) return point(analysis, own);
  const held: Array<{ holder: FileAnalysis; binding: ModuleBindingInfo }> = inScopeModuleBindings(ctx, analysis, name);
  if (pluginFor(analysis.language)?.directoryNamesShared) {
    // The binding another file of the directory declares (Go: one package). Two that disagree decide nothing, and a
    // test file's is never read by code that is not a test.
    const dir = analysis.filePath.slice(0, analysis.filePath.lastIndexOf("/") + 1);
    const callerIsTest = isTestFile(analysis.filePath, analysis.language as Language);
    for (const sibling of bindingFilesIn(ctx, analysis.language, dir)) {
      if (sibling === analysis || (!callerIsTest && isTestFile(sibling.filePath, sibling.language as Language)) || !sameDirectoryPackage(analysis, sibling)) continue;
      const binding = sibling.moduleBindings?.find((b) => nameKey(sibling.language, b.name) === key);
      if (binding) held.push({ holder: sibling, binding });
    }
  }
  if (pluginFor(analysis.language)?.moduleBindingsFollowImports) {
    held.push(...requiredModuleBindings(ctx, analysis, name, key));
  } else if (pluginFor(analysis.language)?.importsShareScope) {
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    for (const imp of analysis.imports) {
      const file = importPath(ctx, imp.source, sourceFile);
      const holder = file && file !== sourceFile ? ctx.analysisByFile.get(file) : undefined;
      const binding = holder?.moduleBindings?.find((b) => b.exported && nameKey(holder.language, b.name) === key);
      if (holder && binding) held.push({ holder, binding });
    }
  }
  let found: InjectionPoint | null = null;
  for (const { holder, binding } of held) {
    const p = point(holder, binding);
    if (!p || (found && (found.typeName !== p.typeName || found.typeFile !== p.typeFile))) return null;
    found = p;
  }
  return found;
}

/** The binding whose namespace body (`ModuleBindingInfo.lexical`) encloses line `at` and which stands for the bare `name` there — the innermost body wins. */
function innermostLexicalBinding(analysis: FileAnalysis, name: string, at: number): ModuleBindingInfo | undefined {
  let best: ModuleBindingInfo | undefined;
  for (const b of analysis.moduleBindings ?? []) {
    const l = b.lexical;
    if (!l || l.name !== name || at < l.line || at > l.endLine) continue;
    if (!best || l.endLine - l.line < best.lexical!.endLine - best.lexical!.line) best = b;
  }
  return best;
}

/**
 * The exported module bindings named `name` of the files `analysis` imports, and of the files those import in turn
 * (`moduleBindingsFollowImports`), a few files deep — each file once, never `analysis` itself.
 */
function requiredModuleBindings(ctx: LinkContext, analysis: FileAnalysis, name: string, key: string): Array<{ holder: FileAnalysis; binding: ModuleBindingInfo }> {
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const ownResolver = pluginFor(analysis.language)?.resolveImport;
  const found: Array<{ holder: FileAnalysis; binding: ModuleBindingInfo }> = [];
  const seen = new Set([analysis.filePath]);
  let frontier = [analysis];
  for (let depth = 0; depth < 3 && frontier.length > 0; depth++) {
    const next: FileAnalysis[] = [];
    for (const from of frontier) {
      for (const imp of from.imports) {
        const file = (ownResolver ? ownResolver(from.filePath, imp.source, undefined, importResolveContext(ctx)) : null) ?? importPath(ctx, imp.source, from.filePath);
        const holder = file && !seen.has(file) ? ctx.analysisByFile.get(file) : undefined;
        if (!holder) continue;
        seen.add(file!);
        next.push(holder);
        const binding = holder.moduleBindings?.find((b) => b.exported && nameKey(holder.language, b.name) === key);
        if (binding) found.push({ holder, binding });
      }
    }
    frontier = next;
  }
  return found;
}

/**
 * The module bindings named `name` that imports putting a library's top-level names in scope bring in
 * (`ImportInfo.inScope`: a Dart `import`, narrowed by its `show` list): the imported library's exported ones, its
 * `part`s' (`inScope.shared`) and those its barrel `export`s forward, a few deep. Seen from a `part`, the library
 * it belongs to and that library's other parts and imports count as its own (private names included). One entry
 * per declaring file; the caller decides what disagreeing types mean.
 */
function inScopeModuleBindings(ctx: LinkContext, analysis: FileAnalysis, name: string): Array<{ holder: FileAnalysis; binding: ModuleBindingInfo }> {
  const key = nameKey(analysis.language, name);
  const memo = ctx.memos.inScopeBinding;
  const memoKey = `${analysis.filePath}\0${key}`;
  const cached = memo.get(memoKey);
  if (cached) return [...cached];
  const found = collectInScopeModuleBindings(ctx, analysis, name, key);
  memo.set(memoKey, found);
  return [...found];
}

function collectInScopeModuleBindings(
  ctx: LinkContext,
  analysis: FileAnalysis,
  name: string,
  key: string,
): Array<{ holder: FileAnalysis; binding: ModuleBindingInfo }> {
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const byFile = ctx.analysisByFile;
  const out = new Map<string, { holder: FileAnalysis; binding: ModuleBindingInfo }>();
  const seen = new Set<string>();
  const visit = (file: string, depth: number, exportedOnly: boolean): void => {
    if (depth > MAX_REEXPORT_DEPTH || seen.has(`${file}\0${exportedOnly}`)) return;
    seen.add(`${file}\0${exportedOnly}`);
    const holder = byFile.get(file);
    if (!holder) return;
    const binding = holder.moduleBindings?.find((b) => (b.exported || !exportedOnly) && nameKey(holder.language, b.name) === key);
    if (binding && file !== analysis.filePath) out.set(file, { holder, binding });
    for (const imp of holder.imports) {
      if (!imp.inScope?.shared) continue;
      const part = importPath(ctx, imp.inScope.module, file);
      if (part && part !== file) visit(part, depth + 1, exportedOnly);
    }
    if (!exportedOnly) return;
    for (const e of holder.exports) {
      if (e.kind !== "re-export" || !e.source || (e.name !== "*" && e.name !== name)) continue;
      const target = importPath(ctx, e.source, file);
      if (target && target !== file) visit(target, depth + 1, true);
    }
  };
  const importers = [analysis.filePath, ...scopeLibraries(ctx, analysis.filePath)];
  for (const lib of importers.slice(1)) visit(lib, 0, false);
  for (const from of importers) {
    for (const imp of byFile.get(from)?.imports ?? []) {
      const scope = imp.inScope;
      if (!scope || scope.shared) continue;
      if ((scope.names && !scope.names.includes(name)) || scope.except?.includes(name)) continue;
      const lib = importPath(ctx, scope.module, from);
      if (lib && lib !== analysis.filePath) visit(lib, 0, true);
    }
  }
  return [...out.values()];
}

/**
 * A member of the type an extension function extends, read through the body's implicit `this` — the receiver
 * parameter the plugin names `this` (`fun Garage.total() = bay.count()`: `bay` is `Garage`'s). An extension
 * has no fields of its own, so its receiver's come before any class the file declares.
 */
function receiverMember(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  callable: FunctionInfo | null | undefined,
  name: string,
): InjectionPoint | null {
  const point = receiverPoint(ctx, analysis, sourceFile, callable);
  return point?.typeFile ? ctx.memberTypes.get(memberKey(point.typeFile, point.typeName))?.get(nameKey(analysis.language, name)) ?? null : null;
}

/** The type an extension function's implicit `this` is: its receiver parameter named `this`/`self`. */
function receiverPoint(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, callable: FunctionInfo | null | undefined): InjectionPoint | null {
  const recv = callable?.params.find((p) => p.isReceiver && SELF_HEADS.has(p.name));
  const typeName = recv ? receiverTypeName(recv.type, analysis.language) : null;
  const ref = typeName ? typeRefFor(ctx, typeName, sourceFile, analysis.projectId) : null;
  return ref ? { ...ref, member: "this", consumer: "", container: false } : null;
}

/**
 * Class `typeName` as `sourceFile` names it: the class a barrel the name is
 * imported from re-exports under it (`export { UserApiClient as UserApi } from
 * "./client-user"`), under its own name — before `typeFileFor`, whose
 * project-wide lookup would take an unrelated class that happens to be
 * called `UserApi` — else the file defining it.
 */
function typeRefFor(
  ctx: LinkContext,
  typeName: string,
  sourceFile: string,
  projectId: string,
  scope?: () => NamespaceScope,
  written?: string | null,
): { typeName: string; typeFile: string } | null {
  const leaf = unownedPathLeaf(ctx, typeName, sourceFile, projectId);
  if (leaf !== typeName) {
    written ??= typeName;
    typeName = leaf;
  }
  // The same type is named again and again by the calls of one file; the answer reads the namespace scope (which
  // depends on the naming symbol) only where `scope` is called, so an answer that never called it holds for any caller.
  const memo = (ctx.memos.typeRef ??= new Map());
  const memoKey = `${typeName}\0${sourceFile}\0${projectId}\0${written ?? ""}`;
  if (memo.has(memoKey)) {
    const hit = memo.get(memoKey)!;
    return hit ? { ...hit } : null;
  }
  let scopeAsked = false;
  const watched = scope ? () => { scopeAsked = true; return scope(); } : undefined;
  const ref = typeRefForInner(ctx, typeName, sourceFile, projectId, watched, written);
  // A type written through a namespace (`other::Valve`) is never a class of an anonymous namespace that is not
  // that namespace's: the file's own `Valve` stays out of it, whatever the bare name resolves to.
  const answer = ref && written && declaredInOtherNamespace(ref, written, typeName, ctx.languageOf.get(sourceFile), (n) => ctx.classFiles.has(n), (f, n) => ctx.classAt.get(memberKey(f, n))) ? null : ref;
  if (!scopeAsked) memo.set(memoKey, answer ? { ...answer } : null);
  return answer;
}

function declaredInOtherNamespace(
  ref: { typeName: string; typeFile: string },
  written: string,
  typeName: string,
  language: string | undefined,
  hasClass: (name: string) => boolean,
  classOf: (file: string, name: string) => FileAnalysis["classes"][number] | undefined,
): boolean {
  const path = writtenTypePath(written, typeName, language);
  if (!path) return false;
  const segments = path.split("::");
  if (segments.length < 2 || hasClass(path) || !segments.slice(0, -1).every((s) => /^[a-z_]/.test(s))) return false;
  const cls = classOf(ref.typeFile, ref.typeName);
  if (!cls?.fileLocal) return false;
  const qualifier = segments.slice(0, -1).join("::");
  return !(cls.namespace === qualifier || cls.namespace?.endsWith(`::${qualifier}`));
}

/**
 * A type written through the package an import binds (Go `*hub.Config`): the declaration in that import's own directory,
 * read from the directory's files, so a name declared in more places than `classFiles` keeps still finds it. Null where
 * the type is not written so, or its package declares no such type.
 */
function packageTypeRef(ctx: LinkContext, written: string, typeName: string, sourceFile: string, hops = 0): { typeName: string; typeFile: string } | null {
  const consumer = analysisByFileOf(ctx).get(sourceFile);
  if (!consumer) return null;
  const filesIn = (dir: string): readonly string[] => (ctx.directoryFiles ??= filesByDirectory(ctx.analyses)).get(dir) ?? [];
  const inPackage = packageQualifiedType(ctx.importDirectory, consumer, written, typeName, filesIn, (f) => ctx.classAt.has(memberKey(f, typeName)));
  if (inPackage?.length) {
    const declOf = (f: string, n: string) => ctx.classAt.get(memberKey(f, n));
    const pick = pickDefinition(typeName, declarationCandidates(ctx.classAt, typeName, inPackage, "all"), sourceFile, declOf, (f) => ctx.languageOf.get(f), (f) => includeClosure(ctx, sourceFile).has(f));
    return pick ? { typeName, typeFile: pick } : null;
  }
  // The package declares no such class but an alias of the same name for another package's (`type Club = squad.Club`):
  // the class that alias's own file names.
  if (hops >= 4) return null;
  const aliasOf = (f: string): string | undefined => analysisByFileOf(ctx).get(f)?.typeAliases?.find((a) => a.name === typeName)?.type;
  const aliasFiles = packageQualifiedType(ctx.importDirectory, consumer, written, typeName, filesIn, (f) => aliasOf(f) !== undefined);
  if (!aliasFiles?.length) return null;
  let found: { typeName: string; typeFile: string } | null = null;
  const aliasTarget = perTypeName(ALIAS_TARGET_PATTERNS, typeName, (t) => new RegExp(`^\\*?[A-Za-z_]\\w*\\.${escapeRegex(t)}(?:\\[.*\\])?$`, "s"));
  for (const f of aliasFiles) {
    const target = aliasOf(f)!;
    if (!aliasTarget.test(target.trim())) return null;
    const ref = packageTypeRef(ctx, target.trim(), typeName, f, hops + 1);
    if (!ref || (found && found.typeFile !== ref.typeFile)) return null;
    found = ref;
  }
  return found;
}

function typeRefForInner(
  ctx: LinkContext,
  typeName: string,
  sourceFile: string,
  projectId: string,
  /** The namespaces the naming code sits in and imports (`namespaceScope`), where classes have namespaces. */
  scope?: () => NamespaceScope,
  /** The type as declared, which may spell the namespace `typeName` leaves off (`league::Club&`). */
  written?: string | null,
): { typeName: string; typeFile: string } | null {
  // A constant path where the language looks it up lexically names one class — never its last name's namesake.
  const path = lexicalPathRef(ctx, typeName, sourceFile, projectId);
  if (path !== undefined) return path;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const consumer = written ? ctx.analysisByFile.get(sourceFile) : undefined;
  const inPackage = written ? packageTypeRef(ctx, written, typeName, sourceFile) : null;
  if (inPackage) return inPackage;
  const inModule = written?.includes(".") ? moduleQualifiedType(ctx, written, typeName, sourceFile) : null;
  if (inModule) return inModule;
  const imported = importedTypeRef(ctx, typeName, sourceFile, projectId);
  if (imported !== undefined) return imported?.typeFile ? { typeName: imported.typeName, typeFile: imported.typeFile } : null;
  const aliased = aliasedWrittenType(ctx, typeName, sourceFile, projectId, scope);
  if (aliased) return aliased.ref;
  typeName = dealias(ctx, typeName, sourceFile);
  const reexported = reexportedType(ctx, typeName, sourceFile);
  if (reexported) return reexported;
  const namespaced = namespacedTypeRef(ctx, writtenTypePath(written, typeName, ctx.languageOf.get(sourceFile)) ?? typeName, sourceFile, scope);
  if (namespaced !== undefined) return namespaced;
  const named = written
    ? packageQualifiedFile(written, typeName, (n) => nameableClassFiles(ctx, n, sourceFile), (f) => ctx.analysisByFile!.get(f), consumer)
    : undefined;
  if (named !== undefined) return named ? { typeName, typeFile: named } : null;
  const typeFile = typeFileFor(ctx, typeName, sourceFile, projectId);
  if (typeFile) return { typeName, typeFile };
  // A path no nested class is named by (`Engine::Car` where `Engine` is a namespace): its last name.
  // A longer path (`Club::League::Table`, a module in front of the type's own path) loses its first name at a time.
  const dc = typeName.indexOf("::");
  return dc > 0 && !ctx.classFiles.has(typeName) ? typeRefFor(ctx, typeName.slice(dc + 2), sourceFile, projectId) : null;
}

/**
 * A type written through a module an import binds (`m.Club` after `import league.models as m`, `lm.Club` after
 * `from league import models as lm`, `other.models.Club` after `import other.models`): the class that module's file
 * declares, never a namesake another module declares. Null where the type is not written so, the qualifier binds no
 * import of the file, the module is no project file, or it declares no such class (the bare name's rules decide then).
 */
function moduleQualifiedType(ctx: LinkContext, written: string, typeName: string, sourceFile: string): { typeName: string; typeFile: string } | null {
  const escaped = typeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const qualifier = new RegExp(`(?:^|[^\\w.])([A-Za-z_][\\w.]*)\\.${escaped}(?![\\w.])`).exec(written)?.[1];
  if (!qualifier) return null;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const analysis = ctx.analysisByFile.get(sourceFile);
  if (!analysis) return null;
  const ownResolver = pluginFor(analysis.language)?.resolveImport;
  const resolve = (source: string): string | null => (ownResolver ? ownResolver(sourceFile, source, typeName, importResolveContext(ctx)) ?? null : importPath(ctx, source, sourceFile));
  const found = new Map<string, { typeName: string; typeFile: string }>();
  for (const imp of analysis.imports) {
    if (imp.isType || imp.source.includes("/") || !imp.specifiers.includes(qualifier)) continue;
    let file: string | null;
    if (imp.isNamespace) file = resolve(imp.source);
    else {
      // `from league import models as lm`: the package's file of the name the alias stands for.
      const moduleName = ownValue(imp.aliases, qualifier) ?? qualifier;
      const sub = resolve(`${imp.source}${imp.source.endsWith(".") ? "" : "."}${moduleName}`);
      const isModule = !!sub && (sub.slice(sub.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "") === moduleName || sub.split("/").at(-2) === moduleName);
      file = isModule ? sub : null;
    }
    if (!file || file === sourceFile) continue;
    const ref = ctx.classAt.has(memberKey(file, typeName)) ? { typeName, typeFile: file } : forwardedClass(ctx, file, typeName, 0, new Set());
    if (ref) found.set(`${ref.typeFile}\0${ref.typeName}`, ref);
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/**
 * The one file declaring the class a type written through its package or namespace names (`League.Scouting.Scout`,
 * `com.example.league.Scout`): among the files declaring `typeName`, the one whose package or namespace is the written
 * qualifier (a C# namespace may be written relative to an enclosing one, so a trailing match counts). `null` when the
 * qualifier is no project namespace, no nested type (`Outer.Inner`) and no import/using alias — a library namespace
 * must not take a project namesake through the bare name. Undefined when the type is written bare, the qualifier may
 * still be a nested type or alias, or several project files sit in that package.
 */
function packageQualifiedFile(
  written: string,
  typeName: string,
  filesOf: (name: string) => readonly string[],
  analysisOf: (file: string) => FileAnalysis | undefined,
  from?: FileAnalysis,
): string | null | undefined {
  if (!written.includes(".")) return undefined;
  const qualifier = new RegExp(`(?:^|[^\\w.])([A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*)\\.${escapeRegex(typeName)}(?![\\w.])`).exec(written)?.[1];
  if (!qualifier) return undefined;
  const files = filesOf(typeName);
  const home = files.length > 0 ? analysisOf(files[0]!)?.language : undefined;
  const named = files.filter((f) => {
    const a = analysisOf(f);
    const ns = a?.packageName ?? a?.declaredNamespace;
    return !!ns && (!home || a?.language === home) && (ns === qualifier || ns.endsWith(`.${qualifier}`));
  });
  if (named.length === 1) return named[0];
  if (named.length > 1) return undefined;
  return qualifierMayBeNestedOrAlias(qualifier, typeName, filesOf, analysisOf, from) ? undefined : null;
}

/**
 * True when the project class `typeName` declared in `file` (a namespaced or packaged language) is written through
 * a qualifier that is none of the project's namespaces, nested types or aliases: `System.IO.File` is not `League.File`.
 */
function qualifiedElsewhere(ctx: LinkContext, file: string, written: string, typeName: string, sourceFile: string, from: FileAnalysis): boolean {
  const byFile = analysisByFileOf(ctx);
  const target = byFile.get(file);
  if (!target || !(target.packageName ?? target.declaredNamespace)) return false;
  return packageQualifiedFile(written, typeName, (n) => nameableClassFiles(ctx, n, sourceFile), (f) => byFile.get(f), from) === null;
}

/** True when `qualifier.Type` may still be a nested class or a using/import alias, so the bare name's rules stand. */
function qualifierMayBeNestedOrAlias(
  qualifier: string,
  typeName: string,
  filesOf: (name: string) => readonly string[],
  analysisOf: (file: string) => FileAnalysis | undefined,
  from?: FileAnalysis,
): boolean {
  const written = `${qualifier}.${typeName}`;
  const outerLeaf = qualifier.split(".").pop()!;
  for (const name of [qualifier, outerLeaf, typeName]) {
    for (const f of filesOf(name)) {
      const classes = analysisOf(f)?.classes ?? [];
      if (nestedClassByPath(classes, written)) return true;
      const outers = classes.filter((c) => c.name === outerLeaf);
      if (outers.some((o) => classes.some((c) => c.name === typeName && o !== c && o.line <= c.line && c.endLine <= o.endLine))) return true;
    }
  }
  if (from?.typeAliases?.some((a) => a.name === qualifier || a.name === written)) return true;
  if (from?.imports.some((i) => !!i.aliases && Object.prototype.hasOwnProperty.call(i.aliases, qualifier))) return true;
  return false;
}

/**
 * The files declaring a type written through the package an import binds — `*squadRepo.Repository`,
 * `[]league.Club` — where a package is the scope (`packageScoped`): that package's declaration, whichever
 * namesake another package declares, and never the caller's own package's, which a qualified name does not mean.
 * Undefined where the type is not written so, its qualifier binds no import, or the import's package (its one
 * directory) declares no such type: the bare name's rules decide then. Test files of the package only when it
 * declares the type nowhere else.
 */
function packageQualifiedType(
  importDirectory: ImportDirectoryResolver,
  consumer: FileAnalysis,
  written: string,
  typeName: string,
  /** The analysed files of a directory (`dir/`, `""` for the root). */
  filesIn: (dir: string) => readonly string[],
  declares: (file: string) => boolean,
): string[] | undefined {
  if (!packageScoped(consumer.language)) return undefined;
  const escaped = typeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const qualifier = new RegExp(`(?:^|[^\\w.])([A-Za-z_]\\w*)\\.${escaped}(?![\\w.])`).exec(written)?.[1];
  if (!qualifier) return undefined;
  const imp = consumer.imports.find((i) => !i.isType && i.specifiers.includes(qualifier));
  const dir = imp ? importDirectory.exact(imp.source, consumer.filePath) : undefined;
  if (dir === undefined || dir === null) return undefined;
  const files = filesIn(dir ? `${dir}/` : "").filter((f) => f !== consumer.filePath && declares(f));
  const production = files.filter((f) => !isTestFile(f, consumer.language as Language));
  const out = production.length > 0 ? production : files;
  return out.length > 0 ? out : undefined;
}

/**
 * The import that binds `local` under a name other than the module's own
 * (`import { Engine as Motor }`, `import Machine from "./lathe"`, PHP `use
 * App\Models\Player as Footballer`, Kotlin `import garage.Mechanic as Fixer`,
 * Scala `import league.model.{Club => Team}`, Rust `use crate::car::Car as Motor`),
 * and that name; null when no import of the file renames `local`.
 */
function importRename(ctx: LinkContext, local: string, sourceFile: string): { imp: ImportInfo; exported: string } | null {
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  for (const imp of ctx.analysisByFile.get(sourceFile)?.imports ?? []) {
    // A default binding names the module's default, whatever the module calls it.
    if (defaultBinding(imp, local)) {
      const target = importPath(ctx, imp.source, sourceFile);
      const own = target ? ctx.analysisByFile.get(target)?.exports.find((e) => e.kind === "default")?.sourceName : undefined;
      if (own && own !== local) return { imp, exported: own };
      continue;
    }
    const exported = ownValue(imp.aliases, local);
    if (exported && exported !== local) return { imp, exported };
  }
  return null;
}

/**
 * Class `typeName` as an import renaming it makes it (`importRename`): the
 * class the module declares under its own name, in the file the import names
 * (or a barrel there forwards it to), else wherever that name is declared.
 * `undefined` when no import renames `typeName`; `typeFile: null` when one does
 * but its class is not found — the name never means another class called so.
 */
function importedTypeRef(ctx: LinkContext, typeName: string, sourceFile: string, projectId: string): { typeName: string; typeFile: string | null } | undefined {
  const renamed = importRename(ctx, typeName, sourceFile);
  if (!renamed) return undefined;
  const { imp, exported } = renamed;
  const target = importPath(ctx, imp.source, sourceFile);
  if (target && target !== sourceFile) {
    if (ctx.classAt.has(memberKey(target, exported))) return { typeName: exported, typeFile: target };
    const forwarded = forwardedClass(ctx, target, exported, 0, new Set());
    if (forwarded) return forwarded;
  }
  // Where an import names its module by path (`importsBindNames`), one that leads to no project
  // file is a package's: its class is not some project class sharing the name.
  const language = ctx.languageOf.get(sourceFile) as Language | undefined;
  if (!target && language && pluginFor(language)?.importsBindNames) return { typeName: exported, typeFile: null };
  // A brace import names a package and lists the class (`import a.b.{Match => Game}`): the class that package declares,
  // before a namesake another import of the file brings in.
  if (!target && imp.specifiers.includes(typeName)) {
    const declaring = packageClassFile(ctx, imp, exported, sourceFile);
    if (declaring) return { typeName: exported, typeFile: declaring };
  }
  const found = typeFileFor(ctx, exported, sourceFile, projectId);
  // A class the container registers is no export of the module an import names.
  if (found && ctx.classAt.get(memberKey(found, exported))?.registered) return { typeName: exported, typeFile: null };
  return { typeName: exported, typeFile: found && withinImportConfinement(ctx, imp.source, sourceFile, found) ? found : null };
}

/** Whether `file` lies in the directory the import's path is confined to (`importConfinement`); true when it has none. */
function withinImportConfinement(ctx: LinkContext, source: string, importingFile: string, file: string, name?: string): boolean {
  const language = ctx.languageOf.get(importingFile) as Language | undefined;
  const plugin = language ? pluginFor(language) : undefined;
  const dir = plugin?.importConfinement?.(importingFile, source, importResolveContext(ctx));
  if (dir === null || dir === undefined || dir === "" || file.startsWith(`${dir}/`)) return true;
  // A module of the unit that re-exports the name from elsewhere (`pub use other::Garage;`) is the language's own answer.
  return !!name && plugin?.resolveImport?.(importingFile, source, name, importResolveContext(ctx)) === file;
}

/**
 * `nestedPackageLookup` (C#): a call whose `target` names a namespace, not a type's file. `Scout.IsHomeKit()` is the class
 * the compiler's lookup finds (`classNameMember`); `Lineup.Scout.IsHomeKit()` writes the class through the tail of its
 * namespace, which the caller's own namespace or one of its imports completes (`League.Services` + `Lineup`,
 * `using League` + `Services.Lineup`): the one class of that name declared in exactly that namespace — never a
 * namesake of another, and nothing when the written qualifier is no namespace of the project.
 */
function namespaceHeadMember(ctx: LinkContext, analysis: FileAnalysis, parts: string[], mkLink: MkLink, line: number): SymbolLink | null {
  if (parts.length === 2) return ctx.classNameIndex.has(parts[0]!) ? classNameMember(ctx, analysis, analysis.filePath, parts, mkLink, line) : null;
  // The member found depends on the caller's file and the written path only; the same path is written many times in a file.
  const memo = (ctx.memos.namespaceHead ??= new Map());
  const key = `${analysis.filePath}\0${parts.join(".")}`;
  let hit = memo.get(key);
  if (hit === undefined) {
    const className = parts[parts.length - 2]!;
    const qualifier = parts.slice(0, -2).join(".");
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    const own = analysis.packageName?.split(".") ?? [];
    const roots = [...own.map((_, i) => own.slice(0, own.length - i).join(".")), "", ...analysis.imports.filter((i) => i.isNamespace).map((i) => i.source)];
    const wanted = new Set(roots.map((r) => (r ? `${r}.${qualifier}` : qualifier)));
    const hits = (ctx.classNameIndex.get(className) ?? []).filter((f) => wanted.has(ctx.analysisByFile!.get(f)?.packageName ?? "\0") && ctx.projectOf.get(f) === analysis.projectId);
    hit = hits.length !== 1 ? null : findMethodInClass(ctx, className, hits[0]!, parts[parts.length - 1]!, analysis.filePath);
    memo.set(key, hit);
  }
  return hit ? mkLink(hit.file, hit.symbol, hit.line, "INFERRED", "class-name") : null;
}

/**
 * The class a full package or namespace path names: the longest leading run of `names` that is the package some file
 * declares (where the language looks namespaces up from the caller's, the caller's own enclosing namespaces and
 * imported ones complete it), then the owner class that package declares at `names[k]`, its own project's first.
 * `names` holds the path's names up to and including its last owner; `k` is the owner's index, at least 1. Null when
 * no declared package bears the path out, or when it names two classes.
 */
function packagePathOwner(ctx: LinkContext, analysis: FileAnalysis, names: readonly string[]): { k: number; file: string } | null {
  const relative = !!manifestFor(analysis.language as Language)?.nestedPackageLookup;
  const own = relative ? analysis.packageName?.split(".") ?? [] : [];
  const roots = relative ? [...own.map((_, i) => own.slice(0, own.length - i).join(".")), "", ...analysis.imports.filter((i) => i.isNamespace).map((i) => i.source)] : [""];
  const byFile = analysisByFileOf(ctx);
  for (let k = names.length - 1; k >= 1; k--) {
    const owner = names[k]!;
    if (!/^[A-Z]/.test(owner) || !names.slice(k + 1).every((p) => /^[A-Z]/.test(p))) continue;
    const qualifier = names.slice(0, k).join(".");
    const wanted = new Set(roots.map((r) => (r ? `${r}.${qualifier}` : qualifier)));
    const declaring = (ctx.classNameIndex.get(owner) ?? []).filter((f) => wanted.has(byFile.get(f)?.packageName ?? "\0") && ctx.classAt.has(memberKey(f, owner)));
    if (declaring.length === 0) continue;
    const near = declaring.filter((f) => ctx.projectOf.get(f) === analysis.projectId);
    const files = near.length > 0 ? near : declaring;
    return files.length === 1 ? { k, file: files[0]! } : null;
  }
  return null;
}

/**
 * The file of the class a call chain's written head names through a full package path (`com.example.league.Fixtures.Kickoff.open().time`,
 * `parts` the call name split at its dots): the declared package `packagePathOwner` finds, when the path goes on through
 * capitalized class names up to the first call. Null for a head a local shadows, or one no declaration bears out.
 */
function packagePathChainFile(ctx: LinkContext, analysis: FileAnalysis, parts: readonly string[], shadowed: boolean): string | null {
  if (shadowed) return null;
  const firstCall = parts.findIndex((p) => p.includes("("));
  if (firstCall < 3) return null;
  return packagePathOwner(ctx, analysis, parts.slice(0, firstCall))?.file ?? null;
}

/**
 * A call written through a package or namespace path to a class, or to a class nested in another
 * (`com.example.league.Fixtures.Kickoff.open()`, `League.Fixtures.Kickoff.Open()`): the class `packagePathOwner` finds
 * holds the rest of the path (its nested owners, then the member). Reached by every language whose files state a
 * `packageName`.
 */
function packagePathMember(ctx: LinkContext, analysis: FileAnalysis, parts: string[], mkLink: MkLink, line: number, headIsMember = false): SymbolLink | null {
  const owner = packagePathOwner(ctx, analysis, parts.slice(0, -1));
  const link = owner ? classNameMember(ctx, analysis, analysis.filePath, parts.slice(owner.k), mkLink, line, undefined, undefined, [owner.file]) : null;
  // A path written from the root (`com.example.league.Fixtures.open`) whose leading run a file declares as its package is as certain
  // as an import of the class. A path a language completes from the caller's own namespaces (`nestedPackageLookup`: C#) may begin
  // with a member or a type in scope, so it keeps the class-name guess.
  if (link?.confidence !== "INFERRED" || link.strategy !== "class-name" || manifestFor(analysis.language as Language)?.nestedPackageLookup || headIsMember) return link;
  return { ...link, confidence: "EXTRACTED", strategy: "deep-qualified", relation: relationForStrategy("deep-qualified") };
}

/** `ScoreCalc.Add()` where `ScoreCalc` aliases a class (`using ScoreCalc = League.Scoring.Calc;`): that class's member. */
function aliasedClassMember(ctx: LinkContext, analysis: FileAnalysis, head: string, leafName: string, mkLink: MkLink): SymbolLink | null {
  const target = dealias(ctx, head, analysis.filePath);
  if (target === head) return null;
  const file = typeFileFor(ctx, target, analysis.filePath, analysis.projectId);
  const hit = file ? findMethodInClass(ctx, target, file, leafName) : null;
  return hit ? mkLink(hit.file, hit.symbol, hit.line, "INFERRED", "class-name") : null;
}

/** `T` in class `X` (or `X::Y`) → `X::T` when exactly such a nested class is declared, in another file than `file`. */
function nestedMemberType(owner: string, typeName: string, file: string, declaring: (name: string) => string[]): string | null {
  if (typeName.includes("::") || !/^[A-Z]/.test(typeName)) return null;
  for (let scope = owner; scope; scope = scope.includes("::") ? scope.slice(0, scope.lastIndexOf("::")) : "") {
    const files = declaring(`${scope}::${typeName}`);
    if (files.length > 0) return files.includes(file) ? null : `${scope}::${typeName}`;
  }
  return null;
}

/**
 * A type named bare inside a class that nests one of that name (`Handler` in `TeamSheet::Iterate`, the
 * class declaring `TeamSheet::Handler`): the nested class, as the compiler looks in the class first —
 * then in each class around it. Only where nested classes are named by their path (`::`).
 */
function nestedTypeRef(
  ctx: LinkContext,
  consumer: string,
  typeName: string,
  sourceFile: string,
  /** A declared type: one nested in the source file its plugin already named so where the text means it. */
  declared = true,
): { typeName: string; typeFile: string } | null {
  if (!consumer || typeName.includes("::") || !/^[A-Z]/.test(typeName)) return null;
  const bare = !!pluginFor((ctx.languageOf.get(sourceFile) ?? "") as Language)?.nestedTypesScopeBare;
  for (let scope = consumer; scope; scope = scope.includes("::") ? scope.slice(0, scope.lastIndexOf("::")) : "") {
    const name = `${scope}::${typeName}`;
    if (!ctx.classFiles.has(name) || (declared && !bare && ctx.classAt.has(memberKey(sourceFile, name)))) continue;
    const typeFile = typeFileFor(ctx, name, sourceFile, ctx.projectOf.get(sourceFile) ?? "root");
    if (typeFile) return { typeName: name, typeFile };
  }
  return null;
}

/**
 * A constant path (`League::Club`, `::League::Club`) as a language that looks
 * constants up lexically (`lexicalConstants`) resolves it from `sourceFile`:
 * under each namespace the file opens, innermost first, then at the top level
 * — the first path some class is declared at decides. The class as declared
 * (`Club` in `module League`, or the compact `League::Club`) and its file;
 * null when no class is declared there, or its declarations do not settle on
 * one file; undefined when the name is no path or the language looks types
 * up otherwise.
 */
function lexicalPathRef(ctx: LinkContext, written: string, sourceFile: string, projectId: string): { typeName: string; typeFile: string } | null | undefined {
  if (!written.includes("::") || !manifestFor((ctx.languageOf.get(sourceFile) ?? "") as Language)?.lexicalConstants) return undefined;
  ctx.typePaths ??= buildTypePaths(ctx.analyses);
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const analysisByFile = ctx.analysisByFile;
  return lexicalPathIn({
    typePaths: ctx.typePaths,
    analysisOf: (f) => analysisByFile.get(f),
    languageOf: (f) => ctx.languageOf.get(f),
    projectOf: (f) => ctx.projectOf.get(f),
    declOf: (f, n) => ctx.classAt.get(memberKey(f, n)),
  }, written, sourceFile, projectId);
}

/** What `lexicalPathIn` reads: the path index and per-file facts. */
interface LexicalPathEnv {
  typePaths: Map<string, Array<{ file: string; name: string; line?: number }>>;
  analysisOf: (file: string) => FileAnalysis | undefined;
  languageOf: (file: string) => string | undefined;
  projectOf: (file: string) => string | undefined;
  declOf: (file: string, name: string) => ClassInfo | undefined;
}

/** `lexicalPathRef` over the facts it needs, so the member-type index (built before the link context) shares it. */
function lexicalPathIn(env: LexicalPathEnv, written: string, sourceFile: string, projectId: string): { typeName: string; typeFile: string } | null | undefined {
  const language = env.languageOf(sourceFile) ?? "";
  const lexical = written.includes("::") ? manifestFor(language as Language)?.lexicalConstants : undefined;
  if (!lexical) return undefined;
  const path = written.replace(/^::/, "");
  const source = env.analysisOf(sourceFile);
  const scopes = written.startsWith("::") || !source
    ? []
    : [...new Set(source.classes.map((c) => lexical.pathOf(c, source.classes)))].sort((a, b) => b.split("::").length - a.split("::").length);
  for (const scope of [...scopes, ""]) {
    const decls = (env.typePaths.get(scope ? `${scope}::${path}` : path) ?? [])
      .filter((d) => sameTypeSpace(sourceFile, language, d.file, env.languageOf(d.file) ?? ""));
    if (decls.length === 0) continue;
    const own = decls.filter((d) => env.projectOf(d.file) === projectId);
    const pool = own.length > 0 ? own : decls;
    const names = new Set(pool.map((d) => d.name));
    if (names.size !== 1) return null;
    const name = [...names][0]!;
    const typeFile = pickDefinition(name, [...new Set(pool.map((d) => d.file))], sourceFile, env.declOf, env.languageOf);
    if (!typeFile) return null;
    // A file declaring the name twice: the declaration at this path, when the path names one (a reopened class is both).
    const classes = env.analysisOf(typeFile)?.classes ?? [];
    const twin = twinClassNames(classes)?.has(name) ? twinAtPath(pool, typeFile, name, classes) : undefined;
    return { typeName: twin ? classKey(twin) : name, typeFile };
  }
  return null;
}

/** Every segment of a path a class or module of a `lexicalConstants` language is declared at. */
function projectConstantNames(ctx: LinkContext): Set<string> {
  if (ctx.constantNames) return ctx.constantNames;
  ctx.typePaths ??= buildTypePaths(ctx.analyses);
  const names = new Set<string>();
  for (const path of ctx.typePaths.keys()) for (const seg of path.split("::")) if (seg) names.add(seg);
  return (ctx.constantNames = names);
}

/** Every class of a `lexicalConstants` language by the full path it is declared at. */
function buildTypePaths(analyses: readonly FileAnalysis[]): Map<string, Array<{ file: string; name: string; line?: number }>> {
  const out = new Map<string, Array<{ file: string; name: string; line?: number }>>();
  for (const a of analyses) {
    const lexical = manifestFor(a.language as Language)?.lexicalConstants;
    if (!lexical) continue;
    for (const cls of a.classes) {
      const path = lexical.pathOf(cls, a.classes);
      (out.get(path) ?? out.set(path, []).get(path)!).push({ file: a.filePath, name: cls.name, line: cls.line });
    }
  }
  return out;
}

/**
 * `Right.Builder` (`ownerPathTypes`): the class declared inside the body of the class `Right` names — found
 * through `Right`'s own file, then each next segment's class within the previous one's lines (or the class a
 * generated file states as `nestedPath`) — and the file that declares it; never a namesake nested in another
 * owner or declared at the top level. Null when no owner bears the path out, or when the file holds two classes
 * of the leaf name (a class is told apart by file and name). `from` is the file whose scope names the owner
 * (`declaredTypeName` asks from the file already found, where the owner's name is known to be that file's).
 */
function ownerPathType(ctx: LinkContext, written: string, from: string, projectId: string | undefined): { typeName: string; typeFile: string } | null {
  const memo = (ctx.memos.ownerPathType ??= new Map());
  const key = `${from}\0${projectId ?? ""}\0${written}`;
  if (memo.has(key)) return memo.get(key)!;
  const analysisByFile = analysisByFileOf(ctx);
  const lang = ctx.languageOf.get(from) ?? "";
  const found = ownerPathIn(written, {
    fileOf: (name) => typeFileFor(ctx, name, from, projectId ?? ctx.projectOf.get(from) ?? ""),
    filesNamed: (name) => (ctx.classFiles.get(name) ?? []).filter((f) => sameTypeSpace(from, lang, f, ctx.languageOf.get(f) ?? "")),
    classesOf: (f) => analysisByFile.get(f)?.classes,
  }, 0, !!manifestFor(lang as Language)?.ownerPathNamespaces);
  memo.set(key, found);
  return found;
}

/** The file → analysis map of the run. */
function analysisByFileOf(ctx: LinkContext): Map<string, FileAnalysis> {
  return ctx.analysisAt;
}

/** Whether `language`'s owner paths may lead with namespaces (`ownerPathNamespaces`): a path no owner bears out is read by its leaf. */
/**
 * `typeName` as `sourceFile` means it: a namespace-qualified type no class owner bears out (`Vendor.Lib.Widget` in a
 * language whose namespaces read like owners, `ownerPathNamespaces`) by its leaf, any other name as written. The one
 * rule every site that keeps an owner path (`receiverTypeName(…, true)`) applies before it looks the type up.
 */
function unownedPathLeaf(ctx: LinkContext, typeName: string, sourceFile: string, projectId: string | undefined): string {
  if (!typeName.includes(".") || !namespacedOwnerPath(ctx.languageOf.get(sourceFile)) || ownerPathType(ctx, typeName, sourceFile, projectId)) return typeName;
  return typeName.slice(typeName.lastIndexOf(".") + 1);
}

function namespacedOwnerPath(language: string | undefined): boolean {
  return !!manifestFor((language ?? "") as Language)?.ownerPathNamespaces;
}

/** Whether `written` (`Right.Builder`) is a type named through its owner in `language` (`ownerPathTypes`). */
function writtenThroughOwner(language: string | undefined, written: string): boolean {
  return written.includes(".") && /^[A-Z]/.test(written) && !!manifestFor((language ?? "") as Language)?.ownerPathTypes;
}

/** What `ownerPathIn` reads of the project: where a class name is declared and the classes of a file. */
interface OwnerPathEnv {
  fileOf: (name: string) => string | null;
  filesNamed: (name: string) => readonly string[];
  classesOf: (file: string) => readonly ClassInfo[] | undefined;
}

/**
 * `ownerPathType` over the facts it needs (the member-type index is built before the link context). The owner's
 * file is the one its name means from the written place; where that decides nothing (a same-package class of
 * another module), the one file declaring both the owner and a class nested in it. A nested type the owner
 * inherits (`TagReconciler.Request`, declared in the interface it implements) is read through its bases, three
 * hops. Several answers decide nothing.
 */
function ownerPathIn(written: string, env: OwnerPathEnv, depth = 0, namespaces = false): { typeName: string; typeFile: string } | null {
  const segments = written.split(".");
  // Capitalized namespaces may lead (`ownerPathNamespaces`): the longest tail some owner bears out.
  if (namespaces) {
    for (let i = 0; i < segments.length - 1; i++) {
      const hit = ownerPathIn(segments.slice(i).join("."), env, depth);
      if (hit) return hit;
    }
    return null;
  }
  const owner = segments[0]!;
  const ownerFile = env.fileOf(owner);
  if (!ownerFile) {
    const holders = env.filesNamed(owner).flatMap((f) => {
      const typeName = nestedClassByPath(env.classesOf(f) ?? [], written);
      return typeName ? [{ typeName, typeFile: f }] : [];
    });
    return holders.length === 1 ? holders[0]! : null;
  }
  const classes = env.classesOf(ownerFile) ?? [];
  const own = nestedClassByPath(classes, written);
  if (own) return { typeName: own, typeFile: ownerFile };
  if (depth >= 3) return null;
  const decl = classes.filter((c) => c.name === owner && !c.synthetic);
  if (decl.length !== 1) return null;
  const hits = new Map<string, { typeName: string; typeFile: string }>();
  for (const base of [decl[0]!.extends, ...decl[0]!.implements]) {
    const name = base?.replace(/<.*$/s, "").split(".").pop()?.trim();
    if (!name || !/^[A-Z]/.test(name)) continue;
    const hit = ownerPathIn([name, ...segments.slice(1)].join("."), env, depth + 1);
    if (hit) hits.set(`${hit.typeFile}\0${hit.typeName}`, hit);
  }
  return hits.size === 1 ? [...hits.values()][0]! : null;
}

/** The name of the class `written` (`Right.Builder`) stands for among `classes`, all of one file: the one inside its owner's lines, or a generated class's `nestedPath`; null when none or two bear that name. */
function nestedClassByPath(classes: readonly ClassInfo[], written: string): string | null {
  const segments = written.split(".");
  if (segments.length < 2) return null;
  const gen = classes.find((c) => c.nestedPath === written);
  if (gen) return classes.filter((c) => c.name === gen.name).length === 1 ? gen.name : null;
  const owners = classesAtOwnerPath(classes, segments[0]!, segments.slice(1));
  // Two classes of the leaf name in the file (two nested `Builder`s): the one at this path, by its own key.
  return owners.length === 1 ? classKeyIn(classes, owners[0]!) : null;
}

/** The classes at owner path `owner` + `rest` within one file's `classes`: the non-synthetic class `owner`, then each next name inside the previous one's lines — the one lookup of the C# call-chain walk and of `ownerPathTypes`. */
function classesAtOwnerPath(classes: readonly ClassInfo[], owner: string, rest: readonly string[]): readonly ClassInfo[] {
  return classesNestedAlong(classes, classes.filter((c) => c.name === owner && !c.synthetic), rest);
}

/** The classes each next name of an owner path stands for inside the previous ones' lines (`Right` → `Builder`), within one file's `classes`. */
function classesNestedAlong(classes: readonly ClassInfo[], owners: readonly ClassInfo[], names: readonly string[]): readonly ClassInfo[] {
  let current = owners;
  for (const name of names) {
    const outer = current;
    current = classes.filter((c) => c.name === name && outer.some((o) => o !== c && o.line <= c.line && c.endLine <= o.endLine && (o.line < c.line || c.endLine < o.endLine)));
    if (current.length === 0) break;
  }
  return current;
}

/** The name `file` declares the class at path `written` under (`Club` for `League::Club` in `module League`), else `written`. */
function declaredTypeName(ctx: LinkContext, file: string, written: string): string {
  if (writtenThroughOwner(ctx.languageOf.get(file), written)) return ownerPathType(ctx, written, file, undefined)?.typeName ?? (namespacedOwnerPath(ctx.languageOf.get(file)) ? written.slice(written.lastIndexOf(".") + 1) : written);
  if (!written.includes("::") || ctx.classAt.has(memberKey(file, written))) return written;
  // `LeagueCore::Valve` where the file declares `Valve` in namespace `LeagueCore`: the class as declared.
  const path = written.replace(/^::/, "");
  const cut = path.lastIndexOf("::");
  const inNamespace = cut > 0 ? ctx.classAt.get(memberKey(file, path.slice(cut + 2)))?.namespace : undefined;
  if (inNamespace && (inNamespace === path.slice(0, cut) || inNamespace.endsWith(`::${path.slice(0, cut)}`))) return path.slice(cut + 2);
  if (!ctx.typePaths) return written;
  const names = new Set<string>();
  for (const [p, decls] of ctx.typePaths) {
    if (p !== path && !p.endsWith(`::${path}`)) continue;
    for (const d of decls) if (d.file === file) names.add(d.name);
  }
  return names.size === 1 ? [...names][0]! : written;
}

/**
 * Where a type's parts are its directory's (`typePartsInDirectory`: Go), an alias of a type written through its package
 * (`type Expands = expand.Expand[Kind]`) names the package in the file that declares the alias, so the class is
 * resolved there and not by the bare name. `ref` is null when the written target names no project class; undefined
 * as a whole when `typeName` is no such alias.
 */
function aliasedWrittenType(
  ctx: LinkContext,
  typeName: string,
  sourceFile: string,
  projectId: string,
  scope?: () => NamespaceScope,
): { ref: { typeName: string; typeFile: string } | null } | null {
  if (!ctx.typeAliases || !partsInDirectoryOf(ctx.languageOf.get(sourceFile))) return null;
  const via: { file?: string; written?: string } = {};
  const followed = dealias(ctx, typeName, sourceFile, via);
  const written = followed !== typeName && via.file ? packageWrittenAlias(via, followed) : null;
  if (!written) return null;
  return { ref: typeRefForInner(ctx, followed, via.file!, projectId, scope, written) };
}

const PACKAGE_WRITTEN_TYPE = /^\*?([a-z_]\w*\.([A-Za-z_]\w*))(?:\[.*\])?$/;

/** The package-written type (`squad.Lineup`) an alias `via` followed to `followed` is written as, or null when it is written another way (`via` as `dealias` fills it). */
function packageWrittenAlias(via: { file?: string; written?: string }, followed: string | null | undefined): string | null {
  const m = via.written ? PACKAGE_WRITTEN_TYPE.exec(via.written) : null;
  return m && m[2] === followed ? m[1]! : null;
}

/** What `typeName` stands for where it is an alias (`followTypeAlias`), else itself. */
function dealias(ctx: LinkContext, typeName: string, sourceFile: string, via?: { file?: string; written?: string }): string {
  if (!ctx.typeAliases) return typeName;
  const isClass = (name: string, near: string): boolean => {
    const lang = ctx.languageOf.get(near) ?? "";
    return (ctx.classFiles.get(name) ?? []).some((f) => sameTypeSpace(near, lang, f, ctx.languageOf.get(f) ?? ""));
  };
  const whole = followTypeAlias(ctx.typeAliases, typeName, sourceFile, isClass, via);
  if (whole !== typeName || !typeName.includes("::") || ctx.classFiles.has(typeName)) return whole;
  // An alias used as a scope (`League::Iterator` for `typedef Table League;`): the class nested in what it names.
  const segments = typeName.split("::");
  for (let k = segments.length - 1; k >= 1; k--) {
    const head = segments.slice(0, k).join("::");
    const target = followTypeAlias(ctx.typeAliases, head, sourceFile, isClass);
    const path = `${target}::${segments.slice(k).join("::")}`;
    if (target !== head && ctx.classFiles.has(path)) return path;
  }
  return typeName;
}

/** The class an import of `typeName` reaches through a barrel's re-exports; null when the import names a declaration directly, or none. */
function reexportedType(ctx: LinkContext, typeName: string, sourceFile: string): { typeName: string; typeFile: string } | null {
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  let found: { typeName: string; typeFile: string } | null = null;
  for (const imp of ctx.analysisByFile.get(sourceFile)?.imports ?? []) {
    if (!imp.specifiers.includes(typeName)) continue;
    const barrel = importPath(ctx, imp.source, sourceFile);
    const hit = barrel ? forwardedClass(ctx, barrel, typeName, 0, new Set()) : null;
    if (!hit) continue;
    if (found && (found.typeFile !== hit.typeFile || found.typeName !== hit.typeName)) return null;
    found = hit;
  }
  return found;
}

/** The class `file` re-exports as `name`, followed through further barrels (`forwardedDefinition`, for types). */
function forwardedClass(ctx: LinkContext, file: string, name: string, depth: number, seen: Set<string>): { typeName: string; typeFile: string } | null {
  if (depth > MAX_REEXPORT_DEPTH || seen.has(file)) return null;
  seen.add(file);
  let found: { typeName: string; typeFile: string } | null = null;
  for (const e of ctx.analysisByFile!.get(file)?.exports ?? []) {
    let hit: { typeName: string; typeFile: string } | null;
    if (!e.source && e.sourceName && e.name === name && (e.kind === "re-export" || e.kind === "default")) {
      // A name the module exports under another name for its own class (`export { Club as Squad }`, `export default Club`).
      hit = ctx.classAt.has(memberKey(file, e.sourceName)) ? { typeName: e.sourceName, typeFile: file } : null;
    } else {
      if (e.kind !== "re-export" || !e.source || (e.name !== name && e.name !== "*")) continue;
      const inner = e.name === "*" ? name : e.sourceName ?? name;
      const target = resolveTarget(e.source, file, ctx.filePathMap);
      if (!target || target === file) continue;
      hit = ctx.classAt.has(memberKey(target, inner)) ? { typeName: inner, typeFile: target } : forwardedClass(ctx, target, inner, depth + 1, seen);
    }
    if (!hit) continue;
    if (found && (found.typeFile !== hit.typeFile || found.typeName !== hit.typeName)) return null;
    found = hit;
  }
  return found;
}

/**
 * A path call through a type (`Shape::Kind::make()`, `typeSegment`): an associated item no import or module path
 * binds. A capitalized segment that names a module of the project (`mod Util;` in `Util.rs`) is a module, not a type.
 */
function isAssociatedTypePath(ctx: LinkContext, analysis: FileAnalysis, call: CallInfo): boolean {
  const rule = manifestFor(analysis.language as Language)?.pathCallTypesNeedScope;
  if (!call.receiverType || !rule?.typeSegment) return false;
  const segs = call.receiverType.trim().split(rule.separator);
  return segs.length > 1 && call.name.startsWith(`${segs[segs.length - 1]}.`) &&
    segs.slice(0, -1).some((s) => rule.typeSegment!.test(s) && !namesModuleFile(ctx, analysis, s));
}

/**
 * A path call whose type segment is capitalized (`crate::Util::tune()`) but names no type of the project while a
 * file of the caller's sub-project is the module of that name (`Util.rs`): the call of a module function, read as
 * the lowercase spelling is (`target` the written path, `member` the function). Only a written path, never a bare
 * `Util::tune()` an import of a foreign type could bind, and never where a project type bears the name.
 */
function capitalizedModuleCall(ctx: LinkContext, analysis: FileAnalysis, call: CallInfo): CallInfo | null {
  const rule = manifestFor(analysis.language as Language)?.pathCallTypesNeedScope;
  if (call.kind !== "internal" || !rule?.typeSegment || !isPathCall(analysis, call)) return null;
  const segs = call.receiverType!.trim().split(rule.separator);
  const head = segs[segs.length - 1]!;
  if (segs.length < 2 || !rule.typeSegment.test(head) || ctx.classFiles.has(head) || !namesModuleFile(ctx, analysis, head)) return null;
  const member = call.name.slice(head.length + 1);
  const { receiverType: _receiverType, ...rest } = call;
  return { ...rest, name: `${segs.join(rule.separator)}${rule.separator}${member}`, kind: "cross-file", target: segs.join(rule.separator), member, moduleMember: true, confidence: "EXTRACTED" };
}

/** Whether a file of the caller's sub-project (and language) is the module `name` (`Util.rs`, or `Util/mod.rs`'s directory). */
function namesModuleFile(ctx: LinkContext, caller: FileAnalysis, name: string): boolean {
  const memo = ctx.memos.moduleStem;
  const key = `${caller.projectId}\0${caller.language}`;
  let stems = memo.get(key);
  if (!stems) {
    stems = new Set();
    for (const a of ctx.analyses) {
      if (a.language !== caller.language || a.projectId !== caller.projectId) continue;
      const parts = a.filePath.split("/");
      const stem = parts[parts.length - 1]!.replace(/\.[^.]+$/, "");
      stems.add(stem);
      if (parts.length > 1 && /^(?:mod|lib|main|index)$/.test(stem)) stems.add(parts[parts.length - 2]!);
    }
    memo.set(key, stems);
  }
  return stems.has(name);
}

/**
 * A call whose receiver is a type written as a path (`Garage::park()`, `crate::garage::Garage::new()`), in a language
 * that binds such a type by scope (`pathCallTypesNeedScope`): `receiverType` is the written path, the name its last
 * segment and the method. A call on a typed value (`garage.park()`) is no path call.
 */
function isPathCall(analysis: FileAnalysis, call: CallInfo): boolean {
  const rule = manifestFor(analysis.language as Language)?.pathCallTypesNeedScope;
  if (!call.receiverType || !rule) return false;
  const head = call.receiverType.trim().split(rule.separator).pop()!;
  return !rule.selfTypes.includes(head) && call.name.startsWith(`${head}.`) && !call.name.slice(head.length + 1).includes(".");
}

/**
 * Whether the type of a path call is in scope in `sourceFile`: declared there, imported (a `use` naming it, a glob, a
 * module re-exporting it), or reached by the module path the call writes (`crate::garage::Garage::park()`).
 */
function pathCallInScope(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, call: CallInfo, typeName: string, typeFile: string): boolean {
  const memo = ctx.memos.pathScope;
  const key = `${sourceFile}\0${call.receiverType}\0${typeName}\0${typeFile}`;
  let known = memo.get(key);
  if (known === undefined) {
    known = computePathCallInScope(ctx, analysis, sourceFile, call, typeName, typeFile) ||
      declarationInScope(ctx, analysis, sourceFile, call, typeName, typeFile);
    memo.set(key, known);
  }
  return known;
}

/**
 * A method found on an `extension` part (a Rust `impl` block in another file than the struct) belongs to the type
 * its declaration names: the call is in scope when the declaration is, in the same sub-project as the part.
 */
function declarationInScope(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, call: CallInfo, typeName: string, typeFile: string): boolean {
  if (!ctx.classAt.get(memberKey(typeFile, typeName))?.extension) return false;
  const project = ctx.projectOf.get(typeFile);
  return (ctx.classFiles.get(typeName) ?? []).some((file) => {
    if (file === typeFile || ctx.projectOf.get(file) !== project) return false;
    const decl = ctx.classAt.get(memberKey(file, typeName));
    return !!decl && !decl.extension && !decl.fileLocal && computePathCallInScope(ctx, analysis, sourceFile, call, typeName, file);
  });
}

function computePathCallInScope(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, call: CallInfo, typeName: string, typeFile: string): boolean {
  if (typeFile === sourceFile || ctx.classAt.has(memberKey(sourceFile, typeName))) return true;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  // A module the path or an import names, which is the type's file or passes the type on: a barrel's re-export,
  // or a `pub use` of it (an import of the type that its module's own users then reach).
  const separator = manifestFor(analysis.language as Language)!.pathCallTypesNeedScope!.separator;
  const segs = call.receiverType!.trim().split(separator);
  const writtenName = segs[segs.length - 1]!;
  // `name` is what the path calls the type at this hop: the type's own, then the target of an alias that renames it
  // (the first hop also takes an alias of the name the call writes).
  const passesOn = (module: string, depth: number, name = typeName): boolean => {
    if (name === typeName && (module === typeFile || forwardedClass(ctx, module, typeName, 0, new Set())?.typeFile === typeFile)) return true;
    if (depth >= 3) return false;
    const reached = ctx.analysisByFile!.get(module);
    const onward = (imp: ImportInfo, as = name) => importFiles(ctx, imp, module).some((next) => next !== module && passesOn(next, depth + 1, as));
    // A type alias the module declares under that name (`pub type Squad = squad::Squad;`) stands for its target: the
    // type passes on when the target path, read from the module, leads to it (through further aliases).
    for (const alias of reached?.typeAliases ?? []) {
      if (alias.name !== name && !(depth === 0 && alias.name === writtenName)) continue;
      const target = alias.type.replace(/<.*$/s, "").trim().split(separator);
      const leaf = target.pop()!;
      if (target.length === 0) continue;
      if (onward({ source: target.join(separator), specifiers: [leaf] } as ImportInfo, leaf)) return true;
      // The path starts at a module the file declares or imports (`pub mod squad;` ... `squad::Squad`).
      for (const imp of reached?.imports ?? []) {
        if (!imp.specifiers.includes(target[0]!)) continue;
        if (target.length === 1 ? onward(imp, leaf) : onward({ source: [imp.source, ...target.slice(1)].join(separator), specifiers: [leaf] } as ImportInfo, leaf)) return true;
      }
    }
    return (reached?.imports ?? []).some((imp) => {
      if (!imp.specifiers.includes(name) && !imp.isNamespace && !imp.specifiers.includes("*")) return false;
      return onward(imp);
    });
  };
  if (importsFile(analysis, typeFile, ctx) || [...importedFilesOf(analysis, ctx)].some((f) => passesOn(f, 0))) return true;
  if (segs.length > 1) {
    // The module the path names (`crate::garage`), looked up for the type as an import of it would be.
    const named = (source: string) => importFiles(ctx, { source, specifiers: [typeName] } as ImportInfo, sourceFile).some((f) => passesOn(f, 0));
    if (named(segs.slice(0, -1).join(separator))) return true;
    // `use crate::garage;` ... `garage::Garage::park()`: the module an import binds, then the rest of the path.
    for (const imp of analysis.imports) {
      if (imp.specifiers.includes(segs[0]!) && named([imp.source, ...segs.slice(0, -1)].join(separator))) return true;
    }
  }
  return false;
}

/**
 * The files declaring `typeName` that `sourceFile` can name: a class inside an anonymous namespace
 * (`ClassInfo.fileLocal`) is its own file's alone, so another file's `Worker` never means it.
 */
function nameableClassFiles(ctx: LinkContext, typeName: string, sourceFile: string): string[] {
  const files = ctx.classFiles.get(typeName) ?? [];
  return files.filter((f) => isNameableFrom(ctx, f, typeName, sourceFile));
}

function isNameableFrom(ctx: LinkContext, file: string, typeName: string, sourceFile: string): boolean {
  // In a header the anonymous namespace is each includer's own.
  return file === sourceFile || !ctx.classAt.get(memberKey(file, typeName))?.fileLocal || includeClosure(ctx, sourceFile).has(file);
}

/**
 * The project file defining class `typeName` as seen from `sourceFile`: the
 * one definition in the caller's sub-project (or the closest of several),
 * else a definition unique across the whole language family. Null when the
 * type is not a project class or is ambiguous.
 */

function typeFileFor(ctx: LinkContext, typeName: string, sourceFile: string, projectId: string): string | null {
  // One answer per (type, file, project) in a link run: the same few thousand questions are asked ~13 times each.
  const memo = ctx.memos.typeFile;
  const key = `${typeName}\0${sourceFile}\0${projectId}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const found = preferBody(ctx, typeFileForUncached(ctx, typeName, sourceFile, projectId), typeName, sourceFile);
  memo.set(key, found);
  return found;
}

/** Does `language` declare in headers beside the bodies it includes (`declarationExtensions`: C, C++), so a class may be written without a body? */
function declaredInHeaders(language: string | undefined): boolean {
  return importsShareScope(language) && !!manifestFor(language as Language)?.declarationExtensions;
}

/**
 * Where includes share scope, a forward declaration (`struct club_ops;`, `class Club;`) is a class without members that
 * must neither hide nor tie with the declaration that has them: when the file found has no body (or none was found),
 * the ONE declaration with fields or methods in the caller's include closure is the type, never a namesake outside it.
 */
function preferBody(ctx: LinkContext, found: string | null, typeName: string, sourceFile: string): string | null {
  if (!declaredInHeaders(ctx.languageOf.get(sourceFile))) return found;
  const hasBody = (f: string): boolean => {
    const c = ctx.classAt.get(memberKey(f, typeName));
    return !!c && !c.extension && ((c.properties?.length ?? 0) > 0 || (c.methods?.length ?? 0) > 0);
  };
  if (found && hasBody(found)) return found;
  const files = ctx.classFiles.get(typeName);
  if (!files || files.length < (found ? 2 : 1)) return found;
  const seen = includeClosure(ctx, sourceFile);
  const bodies = files.filter((f) => seen.has(f) && hasBody(f));
  return bodies.length === 1 ? bodies[0]! : found;
}

function typeFileForUncached(ctx: LinkContext, typeName: string, sourceFile: string, projectId: string): string | null {
  if (writtenThroughOwner(ctx.languageOf.get(sourceFile), typeName)) {
    const owned = ownerPathType(ctx, typeName, sourceFile, projectId);
    if (owned || !namespacedOwnerPath(ctx.languageOf.get(sourceFile))) return owned?.typeFile ?? null;
    typeName = typeName.slice(typeName.lastIndexOf(".") + 1);
  }
  const named = typeFileByImportedNamespace(ctx, typeName, sourceFile);
  if (named !== undefined) return named;
  const file = typeFileForInner(ctx, typeName, sourceFile, projectId);
  if (!file) return file;
  // A type the file's own import names through a path confined to the importer's unit (`importConfinement`)
  // lives inside it: a namesake outside is no answer.
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const imports = ctx.analysisByFile.get(sourceFile)?.imports;
  if (!imports || !pluginFor((ctx.languageOf.get(sourceFile) ?? "") as Language)?.importConfinement) return file;
  const binding = imports.filter((imp) => imp.specifiers.includes(typeName) || Object.values(imp.aliases ?? {}).includes(typeName));
  return binding.length > 0 && binding.every((imp) => !withinImportConfinement(ctx, imp.source, sourceFile, file, typeName)) ? null : file;
}

/**
 * Where classes are looked up by namespace (`classNamesByEvidence`), a type the file's own `use` names is the class
 * declared in exactly that namespace — wherever its directory sits, and never a namesake of another namespace.
 * Undefined when no import binds the name or the namespace names no unique class (the other rules decide); null when
 * an import binds it and no project class is declared there (a package's class).
 */
function typeFileByImportedNamespace(ctx: LinkContext, typeName: string, sourceFile: string): string | null | undefined {
  const language = ctx.languageOf.get(sourceFile) as Language | undefined;
  const sep = language ? manifestFor(language)?.classNamesByEvidence?.separator : undefined;
  if (!sep || typeName.includes(sep)) return undefined;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const source = ctx.analysisByFile.get(sourceFile);
  const imp = source?.imports.find((i) => i.isType && i.specifiers.includes(typeName) && !ownValue(i.aliases, typeName));
  if (!source || !imp) return undefined;
  const candidates = declarationCandidates(ctx.classAt, typeName, nameableClassFiles(ctx, typeName, sourceFile).filter((f) => ctx.languageOf.get(f) === language), "declared");
  if (candidates.length === 0) return undefined;
  const named = filesNamedByEvidence(ctx, source, sep, typeName, candidates);
  if (named.length === 1) return named[0]!;
  // No class there: a package's, when every candidate states another namespace; else the other rules decide.
  const states = (f: string): boolean => !!(ctx.analysisByFile!.get(f)?.declaredNamespace || ctx.analysisByFile!.get(f)?.classes.some((c) => c.namespace));
  return named.length === 0 && candidates.every(states) ? null : undefined;
}

/**
 * True when `typeName` is one of the library classes the language names with no import (`defaultImportedClasses`) and
 * nothing of the file's own reaches a project class of that name: no import spells it or ends in it, no glob names a
 * class (`import a.Fixtures.*` brings the nested ones), every project declaration of it is nested (a top-level
 * namesake of the file's package or of a glob it imports is the class meant) and none sits in a class the file extends.
 */
function defaultImportedLibraryClass(
  source: FileAnalysis,
  typeName: string,
  defaults: ReadonlySet<string> | undefined,
  filesOf: (name: string) => readonly string[],
  analysisOf: (file: string) => FileAnalysis | undefined,
): boolean {
  if (!defaults?.has(typeName)) return false;
  const imports = source.imports;
  if (imports.some((imp) => imp.specifiers.includes(typeName) || imp.source.endsWith(`.${typeName}`) || ownValue(imp.aliases, typeName) !== undefined
    || (imp.glob || imp.isNamespace || imp.specifiers.length === 0) && /^[A-Z]/.test(imp.source.slice(imp.source.lastIndexOf(".") + 1)))) return false;
  const declaring = filesOf(typeName);
  if (declaring.length === 0 || declaring.length >= CLASS_CANDIDATE_CAP || !declaring.every((f) => !topLevelClass(analysisOf(f), typeName))) return false;
  // A class the file extends or implements brings the classes nested in it into scope: its nested namesake is the one meant.
  const supers = new Set(source.classes.flatMap((c) => [...(c.extends ? [c.extends] : []), ...(c.implements ?? [])].map((t) => t.replace(/<.*$/s, "").split(".").pop()!)));
  if (supers.size === 0) return true;
  return !declaring.some((f) => {
    const classes = analysisOf(f)?.classes ?? [];
    const own = classes.find((c) => c.name === typeName);
    return !!own && classes.some((c) => c !== own && supers.has(c.name) && c.line <= own.line && own.endLine <= c.endLine);
  });
}

/**
 * True when one of the file's single-type imports (`import org.thirdparty.Club;`) names `typeName` and no project file
 * declares that class: the package it names is none a project file declares, and neither its ancestors with the rest
 * as a nested class path. A brace import (`import org.thirdparty.{Match => Game, Club}`) names the package, the classes it lists
 * (`ImportInfo.specifiers`, under their local names, `aliases` giving the declared one) the same way. Only where imports spell declared
 * packages (`importsDeclaredPackages`, `singleTypeImportsShadowPackage`); a glob, a static import, a renaming alias the import does
 * not list and a class the file declares itself never count.
 */
function importedLibraryClass(
  source: FileAnalysis,
  typeName: string,
  declares: (file: string, name: string) => boolean,
  filesOf: (name: string) => readonly string[],
  analysisOf: (file: string) => FileAnalysis | undefined,
  reach?: ImportReach,
): boolean {
  const manifest = manifestFor(source.language as Language);
  // Where a file sees another file's declarations only through its imports (`typesOnlyThroughImports`), a name whose
  // project declarations no import of the file reaches is a library's.
  if (manifest?.typesOnlyThroughImports) {
    if (typeName.includes(".") || declares(source.filePath, typeName)) return false;
    const declaring = filesOf(typeName);
    // Past the candidate cap the list may lack the one declaration the file reaches.
    if (declaring.length === 0 || declaring.length >= CLASS_CANDIDATE_CAP) return false;
    const seen = reach?.(source);
    return !!seen && !declaring.some((f) => seen.has(f));
  }
  if (!(manifest?.importsDeclaredPackages || manifest?.singleTypeImportsShadowPackage) || typeName.includes(".")) return false;
  if (declares(source.filePath, typeName)) return false;
  if (defaultImportedLibraryClass(source, typeName, manifest.defaultImportedClasses, filesOf, analysisOf)) return true;
  return source.imports.some((imp) => {
    if (imp.glob || imp.isNamespace || imp.inScope) return false;
    // An import naming the class by its path (`import org.thirdparty.Club`) or, in braces, a package and the classes
    // listed under their local names (`import org.thirdparty.{Match => Game, Club}`: `Game` is the package's `Match`).
    const alias = ownValue(imp.aliases, typeName);
    const exported = alias ?? typeName;
    const listed = imp.specifiers.includes(typeName);
    const direct = imp.source.endsWith(`.${exported}`);
    if (direct ? alias !== undefined && !listed : !listed) return false;
    const path = direct ? imp.source : `${imp.source}.${exported}`;
    // `_root_.a.b.Club` (Scala) is the absolute `a.b.Club`.
    const segments = path.replace(/^_root_\./, "").split(".");
    const own = filesOf(exported);
    // Scala reads `import model.Club` relative to the enclosing packages (`package a.b` then `model` is `a.b.model`).
    const enclosing = source.packageName ? source.packageName.split(".") : [];
    const roots = manifest.importsDeclaredPackages ? [""] : ["", ...enclosing.map((_, k) => `${enclosing.slice(0, k + 1).join(".")}.`)];
    for (const root of roots) {
      // `import a.b.Outer.Club`: some prefix `a.b` is a project package declaring `Outer`.
      for (let i = 1; i < segments.length; i++) {
        const pkg = root + segments.slice(0, i).join(".");
        if (filesOf(segments[i]!).some((f) => analysisOf(f)?.packageName === pkg)) return false;
      }
      // `import a.b.Fixtures.Kickoff` where `Fixtures` is an object no class record names (Scala): the project class
      // `Kickoff` declared in package `a.b` is the one the path leads to.
      if (!manifest.importsDeclaredPackages) {
        for (let i = 1; i < segments.length - 1; i++) {
          const pkg = root + segments.slice(0, i).join(".");
          if (own.some((f) => analysisOf(f)?.packageName === pkg)) return false;
        }
      }
    }
    // A relative import's own package part (`model` of `model.Club`) names a project package.
    if (!manifest.importsDeclaredPackages) {
      const pkgPart = segments.slice(0, -1).join(".");
      if (roots.some((root) => own.some((f) => analysisOf(f)?.packageName === root + pkgPart))) return false;
    }
    return true;
  });
}

/** The files whose declarations a file sees (`typesOnlyThroughImports`); null when an import leads somewhere the analysis cannot follow. */
type ImportReach = (source: FileAnalysis) => ReadonlySet<string> | null;

/**
 * Per file, the files reached through its imports, exports and parts, transitively (itself and its library's other
 * parts included): the superset of what its code can name. Null — no verdict — when an import is a project path no
 * analyzed file holds (a generated file), its language states no `importedFile` rule, or the closure passes the cap.
 */
function importReachLookup(
  analysisOf: (file: string) => FileAnalysis | undefined,
  filePathMap: ReadonlyMap<string, string>,
  packageRoots: ReadonlyMap<string, PackageRoot[]>,
  analyses: readonly FileAnalysis[],
): ImportReach {
  const memo = new Map<string, ReadonlySet<string> | null>();
  const packagesByLanguage = new Map<string, PackageRoot[]>();
  // A `part` file shares the library's imports: the library each part belongs to.
  let librariesOf: Map<string, string[]> | undefined;
  const sharers = (file: string): string[] => {
    if (!librariesOf) {
      librariesOf = new Map();
      for (const a of analyses) {
        const manifest = manifestFor(a.language as Language);
        if (!manifest?.typesOnlyThroughImports || !manifest.importedFile) continue;
        for (const imp of a.imports) {
          if (!imp.inScope?.shared) continue;
          const part = manifest.importedFile(a.filePath, imp.source, []);
          if (part && filePathMap.get(part) === part) (librariesOf.get(part) ?? librariesOf.set(part, []).get(part)!).push(a.filePath);
        }
      }
    }
    return librariesOf.get(file) ?? [];
  };
  const targetMemo = new Map<string, string[] | null>();
  const targetsOf = (a: FileAnalysis): string[] | null => {
    const known = targetMemo.get(a.filePath);
    if (known !== undefined) return known;
    const found = targetsUncached(a);
    targetMemo.set(a.filePath, found);
    return found;
  };
  const targetsUncached = (a: FileAnalysis): string[] | null => {
    const rule = manifestFor(a.language as Language)?.importedFile;
    if (!rule) return null;
    let packages = packagesByLanguage.get(a.language);
    if (!packages) packagesByLanguage.set(a.language, (packages = packageEcosystemsFor(a.language as Language).flatMap((e) => packageRoots.get(e) ?? [])));
    const out: string[] = [];
    for (const imp of a.imports) {
      const file = rule(a.filePath, imp.source, packages);
      if (file === null) continue;
      if (file === undefined || filePathMap.get(file) !== file) return null;
      out.push(file);
    }
    return out;
  };
  return (source) => {
    if (memo.has(source.filePath)) return memo.get(source.filePath)!;
    const seen = new Set<string>();
    const queue = [source.filePath];
    let complete = true;
    while (queue.length > 0 && complete) {
      const at = queue.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      if (seen.size > 4000) { complete = false; break; }
      const a = analysisOf(at);
      const targets = a ? targetsOf(a) : null;
      if (!targets) { complete = false; break; }
      queue.push(...targets, ...sharers(at));
    }
    const found = complete ? seen : null;
    memo.set(source.filePath, found);
    return found;
  };
}

/**
 * `importedLibraryClass`, answered once per file and type name: the one "a library import binds this name" test every
 * type-name entry point asks (the injection-point builder, `typeFileForInner`, the constructor tier, Strategy 8's type
 * argument and the call-site type reads), over whichever class index the caller holds.
 */
function libraryImportLookup(
  declares: (file: string, name: string) => boolean,
  filesOf: (name: string) => readonly string[],
  analysisOf: (file: string) => FileAnalysis | undefined,
  reach?: ImportReach,
): (source: FileAnalysis, typeName: string) => boolean {
  const memo = new Map<string, Map<string, boolean>>();
  return (source, typeName) => {
    let perFile = memo.get(source.filePath);
    if (!perFile) memo.set(source.filePath, (perFile = new Map()));
    let hit = perFile.get(typeName);
    if (hit === undefined) {
      hit = importedLibraryClass(source, typeName, declares, filesOf, analysisOf, reach);
      perFile.set(typeName, hit);
    }
    return hit;
  };
}

/** `importedLibraryClass` over the link context. */
function importedLibraryClassIn(ctx: LinkContext, source: FileAnalysis, typeName: string): boolean {
  ctx.memos.importedLibrary ??= libraryImportLookup(
    (f, n) => ctx.classAt.has(memberKey(f, n)),
    (n) => ctx.classFiles.get(n) ?? [],
    (f) => analysisByFileOf(ctx).get(f),
    ctx.importReach,
  );
  return ctx.memos.importedLibrary(source, typeName);
}

function typeFileForInner(ctx: LinkContext, typeName: string, sourceFile: string, projectId: string): string | null {
  // `League::Club` where constants are looked up lexically: the class at that path, or none.
  const path = lexicalPathRef(ctx, typeName, sourceFile, projectId);
  if (path !== undefined) return path?.typeFile ?? null;
  const declOf = (f: string, n: string) => ctx.classAt.get(memberKey(f, n));
  // The file the source imports the type from, when that file declares it: two
  // same-named classes in other namespaces (`Auth\AuthenticationService`,
  // `Subsonic\AuthenticationService`) are told apart by the `use` that names one.
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const source = ctx.analysisByFile.get(sourceFile);
  if (source) {
    // A single-type import of a class no project file declares binds the name to that library class, which beats the
    // caller's own package's namesake (JLS 6.4.1): the name links no project class.
    if (importedLibraryClassIn(ctx, source, typeName)) return null;
    // An import renaming it (`import { Engine as Motor }`) names the module's `Engine` too.
    const named = source.imports.filter((i) => i.specifiers.includes(typeName) || i.source.split(/[\\/.:]+/).pop() === typeName
      || Object.values(i.aliases ?? {}).includes(typeName));
    for (const imp of named) {
      const f = importPath(ctx, imp.source, sourceFile);
      if (f && f !== sourceFile && declOf(f, typeName) && !importSpellsOtherPath(ctx, source, imp, f, typeName)) return f;
    }
    // A glob (`use crate::garage::*`) brings what its module re-exports (`pub use self::engine::Engine`): the language's own
    // resolver follows the re-export to the declaring file, which the module's path alone does not name. The file's own
    // declaration comes first; globs reaching different declarations of the name settle nothing (the later tiers decide).
    const resolveImport = pluginFor(source.language as Language)?.resolveImport;
    const own = declOf(sourceFile, typeName);
    if (resolveImport && !(own && !own.extension)) {
      const reached = new Set<string>();
      for (const imp of source.imports) {
        if (!imp.glob) continue;
        const f = resolveImport(sourceFile, imp.source, typeName, importResolveContext(ctx));
        if (f && f !== sourceFile && ctx.filePathMap.get(f) === f && declOf(f, typeName)) reached.add(f);
      }
      if (reached.size === 1) return [...reached][0]!;
    }
  }
  const languageOf = (f: string) => ctx.languageOf.get(f);
  // The source file's own class of that name is the one the name means there:
  // three test modules each declaring a `SymbolicInterpreter` helper are three
  // classes, and each module's `interp = SymbolicInterpreter()` is its own.
  // Not where one type spans files (partial classes): there the richest
  // declaration below stands for the type.
  if (declOf(sourceFile, typeName) && !typesSpanFiles(languageOf(sourceFile))) return sourceFile;
  // Where the package is a directory and a type spans its files (a Go struct beside the files holding its methods),
  // the source's own part is that type: its richest part stands for it, never a namesake another package declares —
  // which a catalog of the name's first few declarations may list instead.
  // Where a type's parts are its directory's only (`typePartsInDirectory`), a file that merely uses the name (a test beside
  // the struct) means the package's declaration too: another package's namesake never does.
  const inOwnPackage = partsInDirectoryOf(languageOf(sourceFile));
  if ((declOf(sourceFile, typeName) || inOwnPackage) && typesSpanFiles(languageOf(sourceFile)) && packageScoped(languageOf(sourceFile) ?? "")) {
    const dir = sourceFile.slice(0, sourceFile.lastIndexOf("/") + 1);
    // Parts that only extend a type declared elsewhere (a C++ `.cc` beside its header's class, a Rust `impl`) are not it.
    const parts = ((ctx.directoryFiles ??= filesByDirectory(ctx.analyses)).get(dir) ?? []).filter((f) => {
      const part = declOf(f, typeName);
      return !!part && !part.extension && languageOf(f) === languageOf(sourceFile);
    });
    const pick = parts.length > 0 ? pickDefinition(typeName, parts, sourceFile, declOf, languageOf, (f) => includeClosure(ctx, sourceFile).has(f)) : null;
    if (pick) return pick;
  }
  // Where a type spans files by its declaration and the bodies defined apart (a C++ class and its `.cpp`), the
  // file's own declaration is the class its code means: two `.cc` files each declaring a `Pit` are two.
  if (importsShareScope(languageOf(sourceFile)) && declOf(sourceFile, typeName) && !declOf(sourceFile, typeName)!.extension) return sourceFile;
  // Classes of one name in several namespaces: the one the source can see, else none.
  const namespaced = namespacedTypeRef(ctx, typeName, sourceFile, undefined);
  // (A name written through a namespace that reads as a class path — `LeagueCore::Valve` — is the class `Valve` of
  // that namespace: `declaredTypeName` names it so once its file is known.)
  if (namespaced !== undefined) return namespaced && (namespaced.typeName === typeName || typeName.endsWith(`::${namespaced.typeName}`)) ? namespaced.typeFile : null;
  // The one file the source imports that declares it, though the import names no type: `#include
  // "league/iterator.h"` means its `Iterator`, not the one another header nests in its own class.
  if (source) {
    // Where a package holds top-level classes only (`nestedNeedsOwner`), an import puts in scope the class whose path it spells
    // (`import a.Outer.Config`): not a namesake of the same name that another file of an imported path declares or nests.
    const nestedOut = nestedNeedsOwner(source.language);
    const declaring = importedFiles(ctx, source).filter((f) => {
      const d = declOf(f, typeName);
      if (!d || d.extension) return false;
      const path = nestedOut ? declaredPathOf(ctx.analysisByFile!.get(f), typeName) : null;
      return !nestedOut || !path || source.imports.some((imp) => spelledPath(imp, typeName) === path);
    });
    if (declaring.length === 1) return declaring[0]!;
    // Where an include puts a header's declarations in scope, the one declaration it reaches through further
    // includes (`match.cpp` → `squad.h` → `home/club.h`), when other headers declare the name too.
    if (importsShareScope(source.language)) {
      const seen = includeClosure(ctx, sourceFile);
      const reached = nameableClassFiles(ctx, typeName, sourceFile).filter((f) => f !== sourceFile && seen.has(f) && !declOf(f, typeName)?.extension);
      if (reached.length === 1 && nameableClassFiles(ctx, typeName, sourceFile).some((f) => !reached.includes(f) && !declOf(f, typeName)?.extension)) return reached[0]!;
    }
  }
  // A module reaches another module's class only through an import (`importsBindNames`).
  const reachable = (f: string): boolean => !source || !unboundAcrossModules(ctx, source, typeName, f);
  // The type's name means its declaration, not a part that only extends it (a Rust `impl` block elsewhere).
  const declaredFirst = (fs: string[]): string[] => declarationCandidates(ctx.classAt, typeName, fs, "all");
  // Where the package is the scope (`packageScope`), a bare name is the class the caller's own package declares — in
  // any folder, and before a namesake of another package that happens to sit nearer.
  if (source?.packageName && manifestFor(source.language as Language)?.packageScope) {
    const sourceIsTest = isTestFile(sourceFile, source.language);
    const inPackage = declaredFirst(nameableClassFiles(ctx, typeName, sourceFile).filter((f) =>
      sameTypeSpace(sourceFile, ctx.languageOf.get(sourceFile) ?? "", f, ctx.languageOf.get(f) ?? "") && reachable(f)
      && ctx.analysisByFile!.get(f)?.packageName === source.packageName && ctx.analysisByFile!.get(f)?.projectId === projectId
      && (sourceIsTest || !isTestFile(f, (ctx.languageOf.get(f) ?? source.language) as Language))));
    if (inPackage.length === 1) return inPackage[0]!;
  }
  // Where an import names the package a file declares (Java), a bare type no import names is the class the caller's
  // own package declares: the compiler's rule, and a namesake of another package never.
  if (source?.packageName && manifestFor(source.language as Language)?.importsDeclaredPackages && !manifestFor(source.language as Language)?.packageScope) {
    const here = declaredFirst(nameableClassFiles(ctx, typeName, sourceFile).filter((f) =>
      f !== sourceFile && sameTypeSpace(sourceFile, ctx.languageOf.get(sourceFile) ?? "", f, ctx.languageOf.get(f) ?? "") && reachable(f)
      && ctx.analysisByFile!.get(f)?.packageName === source.packageName && ctx.analysisByFile!.get(f)?.projectId === projectId));
    if (here.length === 1) return here[0]!;
  }
  // A language whose types live in nested namespaces finds the name the compiler would.
  if (source && manifestFor(source.language as Language)?.nestedPackageLookup) {
    const srcLang = ctx.languageOf.get(sourceFile) ?? "";
    const candidates = declaredFirst(nameableClassFiles(ctx, typeName, sourceFile).filter((f) =>
      sameTypeSpace(sourceFile, srcLang, f, ctx.languageOf.get(f) ?? "") && reachable(f),
    ));
    const nested = nestedPackageFile(ctx, source, typeName, candidates);
    if (nested) return nested;
  }
  const own = ctx.classByProject.get(`${projectId}\0${typeName}`);
  if (own) {
    let ownFiles = declaredFirst(own.files.filter((f) => reachable(f) && isNameableFrom(ctx, f, typeName, sourceFile)));
    // Where a package holds only its top-level classes (`nestedNeedsOwner`), a namesake nested in another file's declaration
    // is bare-named only from inside that declaration or a class extending it, never from a file that merely sits nearer.
    if (nestedNeedsOwner(source?.language)) {
      const named = source ? [...new Set(ownFiles)].filter((f) => importNamesNested(ctx, source, f, typeName)) : [];
      ownFiles = named.length > 0 ? named : [...new Set(ownFiles)].filter((f) => topLevelClass(ctx.analysisByFile!.get(f), typeName) || extendsEnclosingOf(source, ctx.analysisByFile!.get(f), typeName));
    }
    const pick = ownFiles.length === 1 ? ownFiles[0]! : ownFiles.length > 1 ? pickDefinition(typeName, ownFiles, sourceFile, declOf, languageOf, (f) => includeClosure(ctx, sourceFile).has(f)) : null;
    if (pick) return pick;
  }
  // Elsewhere in the type space: a unique definition — or one type split
  // across files of a single directory.
  const srcLang = ctx.languageOf.get(sourceFile) ?? "";
  const files = declaredReferenceFiles(ctx, projectId, declaredFirst(nameableClassFiles(ctx, typeName, sourceFile).filter((f) =>
    sameTypeSpace(sourceFile, srcLang, f, ctx.languageOf.get(f) ?? "") && reachable(f),
  ))) as string[];
  if (files.length === 1) return files[0]!;
  if (files.length > 1 && new Set(files.map((f) => f.slice(0, f.lastIndexOf("/") + 1))).size === 1) {
    return pickDefinition(typeName, files, sourceFile, declOf, languageOf);
  }
  // A namespace import (`using League.Clubs.Interfaces;`) names the directory a
  // definition sits in where folders mirror namespaces: the one it names.
  const named = files.length > 1 && source ? files.filter((f) => importsDirectoryOf(source, f)) : [];
  return named.length === 1 ? named[0]! : null;
}

/** The project files a file's imports resolve to, itself left out — once per file and link pass. */
function importedFiles(ctx: LinkContext, source: FileAnalysis): string[] {
  const memo = ctx.memos.importedFiles;
  let files = memo.get(source.filePath);
  if (!files) {
    const found = new Set<string>();
    for (const imp of source.imports) {
      const f = importPath(ctx, imp.source, source.filePath);
      if (f && f !== source.filePath) found.add(f);
    }
    memo.set(source.filePath, (files = [...found]));
  }
  return files;
}

/** Longest include chain followed for a file's include set. */
const MAX_INCLUDE_FILES = 4000;

/**
 * The project files `file` sees through its imports, transitively, itself included — for languages whose
 * imports put declarations in scope (a C++ `#include` of a header including others). Once per file and link pass.
 */
function includeClosure(ctx: LinkContext, file: string): Set<string> {
  const memo = ctx.memos.includeClosure;
  const known = memo.get(file);
  if (known) return known;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const seen = new Set<string>([file]);
  const queue = [file];
  while (queue.length > 0 && seen.size < MAX_INCLUDE_FILES) {
    const a = ctx.analysisByFile.get(queue.shift()!);
    if (!a) continue;
    for (const f of importedFiles(ctx, a)) {
      if (seen.has(f)) continue;
      seen.add(f);
      queue.push(f);
    }
  }
  memo.set(file, seen);
  return seen;
}

/** Are `language`'s imports textual includes (`textualInclude`: COBOL `COPY`)? */
function textualInclude(language: string | undefined): boolean {
  return !!language && manifestFor(language as Language)?.textualInclude === true;
}

/**
 * The one definition of a bare name in the files `file` includes, transitively (never `file` itself, which the caller
 * tried first): null when no file or more than one defines it. A dotted symbol is a member, not a paragraph.
 */
function includedDefinition(ctx: LinkContext, file: string, name: string): { file: string; def: SymbolDef } | null {
  const memo = (ctx.memos.includedDefinition ??= new Map());
  const key = `${file}\0${name}`;
  if (memo.has(key)) return memo.get(key)!;
  let found: { file: string; def: SymbolDef } | null = null;
  for (const f of includeClosure(ctx, file)) {
    if (f === file) continue;
    const def = symbolIn(ctx, f, name);
    if (!def || def.name.includes(".")) continue;
    if (found) {
      found = null;
      break;
    }
    found = { file: f, def };
  }
  memo.set(key, found);
  return found;
}

/** A link for a call to the definition of `targetSymbol`, in the field order every strategy writes. */
function callLink(
  sourceFile: string,
  sourceSymbol: string,
  call: CallInfo,
  target: { file: string; symbol: string; line: number },
  confidence: Confidence,
  strategy: SymbolLinkStrategy,
): SymbolLink {
  return {
    sourceFile,
    sourceSymbol,
    sourceLine: call.line,
    callName: call.name,
    targetFile: target.file,
    targetSymbol: target.symbol,
    targetLine: target.line,
    confidence,
    strategy,
    relation: relationForStrategy(strategy),
  };
}

/**
 * The files that include `file`, transitively, grouped on the first use (one pass over the run's files of a
 * `textualInclude` language): the reverse of `includeClosure`.
 */
function includersOf(ctx: LinkContext, file: string): readonly string[] {
  if (!ctx.includers) {
    const map = new Map<string, string[]>();
    for (const a of ctx.analyses) {
      if (!textualInclude(a.language)) continue;
      for (const f of includeClosure(ctx, a.filePath)) {
        if (f === a.filePath) continue;
        const list = map.get(f);
        if (list) list.push(a.filePath);
        else map.set(f, [a.filePath]);
      }
    }
    ctx.includers = map;
  }
  return ctx.includers.get(file) ?? [];
}

/** `CallInfo.linkAs` on the link its call yielded: strategy and relation replace, confidence only weakens. */
export function stampLinkAs(link: SymbolLink, as: NonNullable<CallInfo["linkAs"]>): SymbolLink {
  const stamped: SymbolLink = { ...link };
  if (as.strategy) stamped.strategy = as.strategy;
  if (as.relation) stamped.relation = as.relation;
  if (as.confidence && CONFIDENCE_RANK[as.confidence] < CONFIDENCE_RANK[link.confidence ?? "EXTRACTED"]) stamped.confidence = as.confidence;
  return stamped;
}

/**
 * A bare call in an included file that the file does not define (a copybook's `PERFORM CLEAR-PITCH`): the paragraph
 * is the includer's, so each file that includes it and defines the name is reached — one link per such file, never
 * one for a file that merely includes it without defining the name. Only a call nothing else resolved.
 */
function includedByLinks(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string, call: CallInfo): SymbolLink[] {
  if (call.kind !== "internal" || call.entry || call.passed || call.read || call.name.includes(".") || !textualInclude(analysis.language)) return [];
  // The includers that define the name depend on the file and the name only; a copybook called from many paragraphs asks once.
  const memo = (ctx.memos.includedBy ??= new Map());
  const key = `${analysis.filePath}\0${call.name}`;
  let targets = memo.get(key);
  if (!targets) {
    targets = [];
    for (const includer of includersOf(ctx, analysis.filePath)) {
      const def = symbolIn(ctx, includer, call.name);
      if (!def || def.name.includes(".")) continue;
      targets.push({ file: includer, symbol: def.name, line: def.line });
    }
    memo.set(key, targets);
  }
  return targets.map((t: { file: string; symbol: string; line: number }) => {
    const link = callLink(analysis.filePath, sourceSymbol, call, t, "INFERRED", "import-file");
    return call.jump ? { ...link, jump: true as const } : link;
  });
}

/**
 * The exported programs of a language family by name (folded where names are case-insensitive): what an `entry` call
 * (`CallInfo.entry`) may reach. Built on the first entry call.
 */
function entryPrograms(ctx: LinkContext, family: string): Map<string, Array<{ file: string; name: string; line: number }>> {
  ctx.entryPrograms ??= new Map();
  let index = ctx.entryPrograms.get(family);
  if (!index) {
    index = new Map();
    for (const a of ctx.analyses) {
      if (manifestFor(a.language as Language)?.family !== family) continue;
      const fold = callablesFoldCase(a.language);
      for (const fn of a.functions) {
        if (!fn.isExported || fn.name.includes(".") || fn.name.startsWith("<")) continue;
        const key = fold ? fn.name.toLowerCase() : fn.name;
        const list = index.get(key);
        const row = { file: a.filePath, name: fn.name, line: fn.line };
        if (list) list.push(row);
        else index.set(key, [row]);
      }
    }
    ctx.entryPrograms.set(family, index);
  }
  return index;
}

/**
 * The program an `entry` call starts (`CallInfo.entry`): the one EXPORTED program of the caller's family named so — a
 * paragraph or function of the name is no candidate, and two programs of the name leave it unlinked. A data-name call
 * follows the item's single `VALUE` through the file and what it includes (INFERRED); no value, or two, stays unresolved.
 */
function resolveEntryCall(sourceFile: string, sourceSymbol: string, call: CallInfo, analysis: FileAnalysis, ctx: LinkContext): SymbolLink | null {
  const family = manifestFor(analysis.language as Language)?.family;
  if (!family) return null;
  const values = (written: string): string | null => {
    const found = new Set<string>();
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    const files = textualInclude(analysis.language) ? includeClosure(ctx, sourceFile) : new Set([sourceFile]);
    for (const f of files) {
      const a = ctx.analysisByFile.get(f);
      if (a?.ambiguousModuleValues?.includes(written)) return null;
      const value = ownValue(a?.moduleValues, written);
      if (value !== undefined) found.add(value);
    }
    return found.size === 1 ? [...found][0]! : null;
  };
  /** The name a written part stands for, and whether it took a data item's `VALUE` to get there. */
  const entryValue = (written: string, kind: EntryPart["entry"]): { name: string; inferred: boolean } | null => {
    if (kind !== "data-name") return { name: written, inferred: false };
    const value = values(written);
    return value === null ? null : { name: value, inferred: true };
  };
  const parts = [...(call.entryQualifiers ?? []), { name: call.name, entry: call.entry! }].map((p) => entryValue(p.name, p.entry));
  if (parts.some((p) => p === null)) return null;
  const confidence: Confidence = parts.some((p) => p!.inferred) ? "INFERRED" : "EXTRACTED";
  const name = parts.map((p) => p!.name).join(manifestFor(analysis.language as Language)?.entryQualifierJoin ?? "");
  const hits = entryPrograms(ctx, family).get(callablesFoldCase(analysis.language) ? name.toLowerCase() : name);
  if (!hits || hits.length !== 1) return null;
  const hit = hits[0]!;
  return { ...callLink(sourceFile, sourceSymbol, call, { file: hit.file, symbol: hit.name, line: hit.line }, confidence, "direct"), entry: true };
}

/** A name's words, split at case changes and `_`: `fixtureList` → `fixture`, `list`; `HTTPServer` → `http`, `server`. */
function classWords(name: string): string[] {
  return (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z\d]+/g) ?? []).map((w) => w.toLowerCase());
}

/**
 * The receiver `receiver` (`clubFixture`) is spelled like the class `leaf` (`ClubFixture`, `ClubFixtureList`): its words
 * are the class's, or the class's last words, or it has at least two words and opens with the class's first word
 * (`clubProps` of a `ClubProperties`). A word is never part of another (`set` is not an `Asset`), and one word names a
 * class only when it is the class's whole name.
 */
function namesClass(leaf: string, receiver: string): boolean {
  const r = classWords(receiver);
  const c = classWords(leaf);
  if (r.length === 0 || r.length > c.length) return false;
  if (r.length === 1) return c.length === 1 && r[0] === c[0];
  return r.every((w, k) => w === c[c.length - r.length + k]) || r[0] === c[0];
}

/**
 * Whether `analysis` shows the class `path` (`Referee`, `League.Referee`): declares a class of one of its names, imports
 * it, or names it as a type. Any segment counts, so a nested class is seen through its outer one.
 */
function classInSight(ctx: LinkContext, analysis: FileAnalysis, path: string, targetFile: string, receiver: string): boolean {
  // A class of the caller's own directory or package needs no import to be named, but a receiver whose last word is
  // not the class's (`cursor`, `feeds`) says nothing of it: the call is as likely a library member of that name.
  const beside = sameDirectory(targetFile, analysis.filePath) || (!!analysis.packageName && analysisByFileOf(ctx).get(targetFile)?.packageName === analysis.packageName);
  if (beside && classWords(receiver).at(-1) === classWords(path.split(/[.:$]+/).pop()!).at(-1)) return true;
  const memo = (ctx.memos.classesInSight ??= new Map());
  let seen = memo.get(analysis.filePath);
  if (!seen) {
    seen = new Set();
    for (const c of analysis.classes) seen.add(c.name.split(/[.:$]+/).pop()!);
    for (const i of analysis.imports) {
      for (const s of i.specifiers) seen.add(s);
      seen.add(i.source.split(/[./]/).pop()!);
    }
    for (const t of analysis.typeReferences ?? []) seen.add(t.typeName);
    // A class built in the file (a call to its name, a `::Class` reference, inside a lambda or not) or held as a property's type.
    for (const c of analysis.classes) {
      for (const p of c.properties) if (p.type) seen.add(p.type.replace(/<.*$/s, "").replace(/[?!\[\]\s]/g, "").split(/[.:]+/).pop()!);
    }
    for (const fn of [...analysis.functions, ...analysis.classes.flatMap((c) => c.methods)]) {
      for (const call of fn.calls) {
        const leaf = call.name.replace(/<.*$/s, "").split(".").pop()!;
        if (/^[A-Z]/.test(leaf)) seen.add(leaf);
      }
    }
    // A type in sight serves what it extends or implements (`Striker` shows `Player`'s accessors), up to three levels.
    let frontier = [...seen];
    for (let depth = 0; depth < 3 && frontier.length > 0; depth++) {
      const next: string[] = [];
      for (const name of frontier) {
        for (const f of ctx.classFiles.get(name) ?? []) {
          const c = ctx.classAt.get(memberKey(f, name));
          for (const base of [...(c?.extends ? [c.extends] : []), ...(c?.implements ?? [])]) {
            const bare = base.replace(/<.*$/s, "").split(/[.:$]+/).pop()!;
            if (!seen.has(bare)) { seen.add(bare); next.push(bare); }
          }
        }
      }
      frontier = next;
    }
    memo.set(analysis.filePath, seen);
  }
  return path.split(/[.:$]+/).some((n) => seen.has(n));
}

/**
 * Where the naming code stands among namespaces: `chain`, the namespace it is declared in and each one around
 * it, innermost first (`league::home`, `league`); `usings`, what the file's `using` lines import (a namespace
 * `using namespace away;`, or one name `using away::Club;`).
 */
interface NamespaceScope {
  chain: string[];
  usings: string[];
}

function namespaceScope(ctx: LinkContext, analysis: FileAnalysis, sourceSymbol: string): NamespaceScope {
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const dot = sourceSymbol.indexOf(".");
  const owner = dot > 0 && !sourceSymbol.startsWith("route:") ? ctx.classAt.get(memberKey(analysis.filePath, sourceSymbol.slice(0, dot))) : undefined;
  const ns = callable?.namespace ?? callable?.scopeNamespace ?? owner?.namespace ?? owner?.scopeNamespace;
  const chain: string[] = [];
  if (ns) {
    const parts = ns.split("::");
    for (let i = parts.length; i > 0; i--) chain.push(parts.slice(0, i).join("::"));
  }
  const usings = visibleImports(ctx, analysis).map((i) => i.source.replace(/^::/, "")).filter((s) => /^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$/.test(s));
  return { chain, usings };
}

/** The qualified path a declared type spells for `typeName` (`league::Club` in `const league::Club&`), when it spells one. */
function writtenTypePath(written: string | null | undefined, typeName: string, language: string | undefined): string | null {
  if (!written || !written.includes("::")) return null;
  const leaf = typeName.split("::").pop()!;
  for (const m of written.matchAll(/(?<![\w:])(?:::\s*)?((?:[A-Za-z_]\w*\s*::\s*)+[A-Za-z_]\w*)/g)) {
    const path = m[1]!.replace(/\s+/g, "");
    if (path.split("::").pop() === leaf && !inLibraryNamespace(language, path)) return path;
  }
  return null;
}

/**
 * Class `written` (`Club`, `Away::Club`) where the project declares classes of that name in namespaces
 * (`ClassInfo.namespace`): the declaration in the namespace the name is written through — relative to the
 * namespaces around the code first —, else for a bare name the one the code's namespaces or `using` lines see,
 * innermost first. Several left (or no scope to look from): the one the code's include set reaches. Still
 * several: `null`, refused. `undefined` when no declaration of the name has a namespace, or the written path
 * is a class's own (a nested `Outer::Inner`): namespaces say nothing then.
 */
function namespacedTypeRef(
  ctx: LinkContext,
  written: string,
  sourceFile: string,
  /** The naming code's namespace scope, asked for only where a declaration has a namespace to tell apart. */
  scopeOf: (() => NamespaceScope) | undefined,
): { typeName: string; typeFile: string } | null | undefined {
  const path = written.replace(/^::/, "");
  const segments = path.split("::");
  const lang = ctx.languageOf.get(sourceFile) ?? "";
  if (segments.length > 1 && ctx.classFiles.has(path)) {
    // A class named by its namespace path (`club::Player`, which a file declaring two `Player` in two namespaces gives
    // each): the written path names it exactly, looked up from the code's own namespaces outward as C++ does. A nested
    // class (`Outer::Inner`) is no namespace's: not answered here.
    const qualifier = segments.slice(0, -1).join("::");
    for (const from of [...(scopeOf?.().chain ?? []), ""]) {
      const full = from ? `${from}::${path}` : path;
      const ns = from ? `${from}::${qualifier}` : qualifier;
      const named = (ctx.classFiles.get(full) ?? []).filter((f) => sameTypeSpace(sourceFile, lang, f, ctx.languageOf.get(f) ?? "") && ctx.classAt.get(memberKey(f, full))?.namespace === ns);
      if (named.length === 0) continue;
      if (named.length === 1) return { typeName: full, typeFile: named[0]! };
      const seen = includeClosure(ctx, sourceFile);
      const reached = named.filter((f) => seen.has(f));
      return reached.length === 1 ? { typeName: full, typeFile: reached[0]! } : null;
    }
    return undefined;
  }
  const declarations = (name: string) =>
    (ctx.classFiles.get(name) ?? [])
      .filter((f) => sameTypeSpace(sourceFile, lang, f, ctx.languageOf.get(f) ?? ""))
      .map((f) => ({ file: f, name, cls: ctx.classAt.get(memberKey(f, name))! }))
      .filter((d) => d.cls && !d.cls.extension);
  type Decl = ReturnType<typeof declarations>[number];
  let pool: Decl[] = [];
  if (segments.length === 1) {
    let decls = declarations(path);
    let byLastName = false;
    // Two namespaces' `Player` in one file are named `club::Player` and `league::Player`: a bare name finds them by last name.
    if (decls.length === 0) {
      if (!ctx.memos.namespacedByLeaf) {
        const byLeaf = new Map<string, string[]>();
        for (const name of ctx.classFiles.keys()) {
          const at = name.lastIndexOf("::");
          if (at > 0) (byLeaf.get(name.slice(at + 2)) ?? byLeaf.set(name.slice(at + 2), []).get(name.slice(at + 2))!).push(name);
        }
        ctx.memos.namespacedByLeaf = byLeaf;
      }
      decls = (ctx.memos.namespacedByLeaf.get(path) ?? []).flatMap(declarations).filter((d) => d.cls.namespace && d.name === `${d.cls.namespace}::${path}`);
      byLastName = decls.length > 0;
    }
    if (!decls.some((d) => d.cls.namespace)) return undefined;
    const scope = scopeOf?.();
    if (scope) {
      const usedBy = (d: Decl) => scope.usings.some((u) => {
        const ns = d.cls.namespace ?? "";
        return u === ns || u === `${ns}::${d.name}` || scope.chain.some((c) => u === ns.slice(c.length + 2) && ns.startsWith(`${c}::`));
      });
      for (const level of [...scope.chain, ""]) {
        const visible = decls.filter((d) => (d.cls.namespace ?? "") === level || (level === "" && d.cls.namespace && usedBy(d)));
        if (visible.length > 0) { pool = visible; break; }
      }
    }
    // A class found only by its last name must be explained by the code's namespaces or a `using`: no namesake of another namespace answers.
    if (byLastName && pool.length === 0) return undefined;
    // A namespace a header opens, or a `using` it carries, is out of sight here: every declaration stays in the running.
    if (pool.length === 0) pool = decls;
  } else {
    const leaf = segments.at(-1)!;
    if (!declarations(leaf).some((d) => d.cls.namespace)) return undefined;
    // A namespace alias (`namespace lib = home;`) rewrites the qualifier before matching.
    const aliasOf = (q: string): string => (ctx.typeAliases ? followTypeAlias(ctx.typeAliases, q, sourceFile, () => false) : q);
    const scope = scopeOf?.();
    search: for (let k = segments.length - 1; k >= 1; k--) {
      const name = segments.slice(k).join("::");
      const qualifier = segments.slice(0, k).join("::");
      const aliased = aliasOf(qualifier);
      const decls = declarations(name);
      const qualifiers = [...new Set([
        ...(scope?.chain ?? []).flatMap((c) => [`${c}::${qualifier}`, ...(aliased !== qualifier ? [`${c}::${aliased}`] : [])]),
        qualifier,
        ...(aliased !== qualifier ? [aliased] : []),
      ])];
      for (const ns of qualifiers) {
        const hit = decls.filter((d) => d.cls.namespace === ns);
        if (hit.length > 0) { pool = hit; break search; }
      }
    }
    // A foreign namespace (`lib::Twin` with no `lib` and no alias) must not fall through to a bare namesake.
    if (pool.length === 0) return null;
  }
  const files = [...new Set(pool.map((d) => d.file))];
  if (files.length === 1) return { typeName: pool[0]!.name, typeFile: files[0]! };
  const seen = includeClosure(ctx, sourceFile);
  const reached = pool.filter((d) => seen.has(d.file));
  return reached.length === 1 ? { typeName: reached[0]!.name, typeFile: reached[0]!.file } : null;
}

/** An import of a package or of the language's standard library: what it binds is never a project name. */
function externalImport(ctx: LinkContext, file: string, source: string): boolean {
  return isExternalImportSource(file, source, (p) => ctx.filePathMap.get(p) === p);
}

/** `file` takes `name` from a package or the standard library (`from pydantic import BaseModel`). */
function importedExternally(ctx: LinkContext, file: string, name: string): boolean {
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const imp = ctx.analysisByFile.get(file)?.imports.find((i) => i.specifiers.includes(name));
  return !!imp && externalImport(ctx, file, imp.source);
}

/** A file that imports or exports anything is a module: its top-level names are its own. */
const isModuleFile = (a: FileAnalysis): boolean => a.imports.length > 0 || (a.exports?.length ?? 0) > 0;

/**
 * `importsBindNames`: whether `name`, written in `source`, could only reach
 * `targetFile` by a global lookup no import supports — a module naming a
 * class it neither declares nor imports, declared in another module. `new
 * Map()` beside a project's own `export class Map`, a `Response` typed by the
 * DOM. A script on either side, an ambient `.d.ts`, a namespace or wildcard
 * import into the project and an auto-import sub-project all keep the lookup.
 */
function unboundAcrossModules(ctx: LinkContext, source: FileAnalysis, name: string, targetFile: string): boolean {
  if (targetFile === source.filePath || !pluginFor(source.language)?.importsBindNames || !isModuleFile(source)) return false;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const target = ctx.analysisByFile.get(targetFile);
  if (!target || !isModuleFile(target) || /\.d\.[cm]?ts$/.test(targetFile)) return false;
  for (const imp of source.imports) {
    // Bound by its import — to the project only when the import is not a
    // package's or the standard library's: `from pydantic import BaseModel`
    // never means a project class named `BaseModel`.
    if (imp.specifiers.includes(name) || Object.values(imp.aliases ?? {}).includes(name)) return externalImport(ctx, source.filePath, imp.source);
    const wildcard = imp.isNamespace || imp.specifiers.includes("*");
    // The module itself, and each name it gives as a module of its own
    // (`from league.pkgs import i18n` → `i18n.ProviderFactory`).
    const sep = imp.source.includes("/") ? "/" : ".";
    const modules = [imp.source, ...imp.specifiers.filter((s) => s !== "*").map((s) => `${imp.source}${imp.source.endsWith(sep) ? "" : sep}${s}`)];
    for (const mod of modules) {
      const f = resolveTarget(mod, source.filePath, ctx.filePathMap);
      if (!f) continue;
      if (f === targetFile || (wildcard && mod === imp.source)) return false;
      // A package: the entry file of a directory named as the module, holding the class.
      const dir = f.slice(0, f.lastIndexOf("/"));
      if (dir.split("/").pop() === mod.split(/[./]/).pop() && targetFile.startsWith(`${dir}/`)) return false;
    }
  }
  if (!ctx.autoImportProjects) {
    ctx.autoImportProjects = new Set();
    for (const a of ctx.analyses) {
      if (pluginFor(a.language)?.importsBindNames?.autoImport?.test(a.filePath)) ctx.autoImportProjects.add(ctx.projectOf.get(a.filePath) ?? "root");
    }
  }
  return !ctx.autoImportProjects.has(ctx.projectOf.get(source.filePath) ?? "root");
}

/** Whether a namespace the source imports is the file's directory, read with dots (`League.Clubs/Interfaces/X.cs`). */
function importsDirectoryOf(source: FileAnalysis, file: string): boolean {
  const dir = file.slice(0, file.lastIndexOf("/")).replace(/\//g, ".");
  return source.imports.some((i) => {
    const ns = i.source.replace(/[\\/:]+/g, ".").replace(/^\.+|(?<!\.)\.+$/g, "");
    return ns.includes(".") && (dir === ns || dir.endsWith(`.${ns}`));
  });
}

/**
 * Link a call of `method` on a receiver of the injection point's type:
 *  1. a container registration binding the type (or the point's token) to
 *     one implementation → that implementation's member (`di-binding`);
 *  2. an interface with exactly one implementation → its member
 *     (`interface-redirect`);
 *  3. the declared type's own (or inherited) member (`injection`) — for an
 *     interface with several implementations that is the interface method,
 *     and the navigational fan-out edges reach the implementations.
 */
function linkThroughPoint(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  point: InjectionPoint,
  method: string,
  mkLink: MkLink,
): SymbolLink | null {
  // The caller still depends on the DECLARED type's signature when the call
  // lands on an implementation: record that as a reference edge, so the
  // interface's blast radius keeps its callers.
  const throughDeclared = (link: SymbolLink): SymbolLink => {
    if (point.typeFile && point.typeFile !== link.targetFile && point.typeFile !== sourceFile) {
      // The declared type's member — its own, or inherited from a base
      // interface (`IOrderProducer : IProducer` declares no `ProduceAsync`).
      const declared = findMethodInClass(ctx, point.typeName, point.typeFile, method);
      if (declared && declared.file !== link.targetFile) {
        ctx.extraLinks.push({
          ...link,
          targetFile: declared.file,
          targetSymbol: declared.symbol,
          targetLine: declared.line,
          strategy: "injection",
          relation: "reference",
        });
      }
    }
    return link;
  };

  // A query of the class (an ActiveRecord relation) answers the class's class-level methods first.
  const classSide = point.classSide && point.typeFile ? findMethodInClass(ctx, point.typeName, point.typeFile, method, sourceFile, "class", true) : null;
  if (classSide) {
    const link = mkLink(classSide.file, classSide.symbol, classSide.line, "INFERRED", "injection");
    if (!classSide.symbol.startsWith(`${point.typeName}.`)) Object.assign(link, { viaType: point.typeName, viaTypeFile: point.typeFile });
    return link;
  }

  const bound = boundImplementation(ctx, analysis, sourceFile, point);
  if (bound) {
    const target = explicitImplementation(ctx, bound.className, bound.classFile, point.typeName, method) ?? findMethodInClass(ctx, bound.className, bound.classFile, method);
    if (target) return throughDeclared(mkLink(target.file, target.symbol, target.line, "INFERRED", "di-binding"));
  }
  if (!point.typeFile) {
    const ext = extensionMethodFor(ctx, analysis, sourceFile, point.typeName, null, method);
    return ext ? mkLink(ext.file, ext.symbol, ext.line, "INFERRED", "injection") : null;
  }

  const iface = ctx.interfaceImplMap.get(memberKey(point.typeFile, point.typeName));
  // Production code never dispatches to a test double (a mockery `mocks/`
  // type, a fake in a test file): only real implementations are counted.
  const sourceIsTest = isTestSupport(sourceFile, analysis.language);
  const impls = (iface?.impls ?? []).filter((im) =>
    sourceIsTest || !(isTestSupport(im.classFile, (ctx.languageOf.get(im.classFile) ?? analysis.language) as Language)),
  );
  // The one implementation is not the target when it IS the consumer (a
  // decorator holding another instance of its own interface), nor when an
  // interface extending this one has implementations of its own.
  if (impls.length === 1 && impls[0]!.className !== point.consumer && !(iface && implementedBelow(iface, impls[0]!, sourceIsTest, ctx))) {
    const impl = impls[0]!;
    // An implementation that does not declare the member is an abstract base:
    // the call runs in the one class below it that does (`ServiceImpl extends
    // AbstractQuery extends … AbstractSupport implements Service`).
    const target = explicitImplementation(ctx, impl.className, impl.classFile, point.typeName, method)
      ?? findMethodInClass(ctx, impl.className, impl.classFile, method)
      ?? overrideBelow(ctx, impl.className, impl.classFile, method, sourceIsTest);
    if (target) return throughDeclared(mkLink(target.file, target.symbol, target.line, "INFERRED", "interface-redirect"));
  }
  // An abstract class is never what a value of its type is: with ONE concrete class below it, that class's
  // member runs — its override, or what it inherits.
  if (!iface && ctx.classAt.get(memberKey(point.typeFile, point.typeName))?.abstract) {
    const concrete = concreteBelow(ctx, point.typeName, point.typeFile, sourceIsTest);
    if (concrete.length === 1 && concrete[0]!.name !== point.consumer) {
      const target = findMethodInClass(ctx, concrete[0]!.name, concrete[0]!.file, method);
      const declared = findMethodInClass(ctx, point.typeName, point.typeFile, method);
      if (target && (target.file !== declared?.file || target.symbol !== declared.symbol)) {
        return throughDeclared(mkLink(target.file, target.symbol, target.line, "INFERRED", "interface-redirect"));
      }
    }
  }

  // A value of the type: its class-level members (a Kotlin companion's) are no answer — a base's member may be.
  const target = findMethodInClass(ctx, point.typeName, point.typeFile, method, sourceFile, "instance", !point.classSide);
  if (target) {
    const link = mkLink(target.file, target.symbol, target.line, "INFERRED", "injection");
    // Inherited: say on which class it was called (see `SymbolLink.viaType`).
    if (!target.symbol.startsWith(`${point.typeName}.`)) Object.assign(link, { viaType: point.typeName, viaTypeFile: point.typeFile });
    return link;
  }
  // A defined type over an interface declares no method of its own: the call runs the underlying interface's.
  const over = iface?.over ? findMethodInClass(ctx, iface.over.name, iface.over.file, method) : null;
  if (over) return mkLink(over.file, over.symbol, over.line, "INFERRED", "injection");
  const ext = extensionMethodFor(ctx, analysis, sourceFile, point.typeName, point.typeFile, method);
  if (ext) return mkLink(ext.file, ext.symbol, ext.line, "INFERRED", "injection");
  const viaInterface = point.typeFile ? implementedMethod(ctx, baseChain(ctx, point.typeName, point.typeFile), method) : null;
  if (viaInterface) {
    return Object.assign(mkLink(viaInterface.file, viaInterface.symbol, viaInterface.line, "INFERRED", "injection"), { viaType: point.typeName, viaTypeFile: point.typeFile });
  }
  return null;
}

/**
 * Whether an interface extending `iface` (at any depth) has a real implementation (test doubles only for tests)
 * other than `only` and the classes extending it (`ClubRepository : BasicRepository<Club>, IClubRepository`
 * inherits what `BasicRepository` implements).
 */
function implementedBelow(
  iface: InterfaceImplInfo,
  only: { className: string; classFile: string },
  sourceIsTest: boolean,
  ctx: LinkContext,
  seen = new Set<InterfaceImplInfo>(),
): boolean {
  seen.add(iface);
  for (const sub of iface.extendedBy ?? []) {
    if (seen.has(sub)) continue;
    const other = sub.impls.some((im) =>
      (sourceIsTest || !(isTestSupport(im.classFile, (ctx.languageOf.get(im.classFile) ?? "") as Language)))
      && !baseChain(ctx, im.className, im.classFile).some((c) => c.name === only.className && c.file === only.classFile));
    if (other || implementedBelow(sub, only, sourceIsTest, ctx, seen)) return true;
  }
  return false;
}

/** Extension methods by name: their receiver parameter's normalized type. */
interface ExtensionDef {
  file: string;
  symbol: string;
  line: number;
  receiver: string;
  language: string;
}

/**
 * An extension method `method` declared for the receiver's type or one of
 * its base types (C# `static … M(this BandBase b)`, Kotlin `fun Band.m()`),
 * when the type itself declares no such member. Unique-or-nothing.
 */
function extensionMethodFor(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  typeName: string,
  typeFile: string | null,
  method: string,
): { file: string; symbol: string; line: number } | null {
  if (!typeName) return null;
  ctx.extensions ??= buildExtensionIndex(ctx.analyses);
  const needImport = manifestFor(analysis.language as Language)?.extensionsNeedImport === true;
  const defs = (ctx.extensions.get(method) ?? []).filter(
    (d) =>
      sameTypeSpace(sourceFile, analysis.language, d.file, d.language) &&
      (!needImport || d.file === analysis.filePath || extensionInScope(analysis, d, ctx)),
  );
  if (defs.length === 0) return null;
  // The type and its declared supertypes, nearest first.
  const types = new Set<string>([typeName]);
  let frontier: Array<{ name: string; file: string }> = typeFile ? [{ name: typeName, file: typeFile }] : [];
  for (let depth = 0; depth < MAX_BASE_DEPTH && frontier.length > 0; depth++) {
    const next: Array<{ name: string; file: string }> = [];
    for (const t of frontier) {
      const cls = ctx.classAt.get(memberKey(t.file, t.name));
      const owner = ctx.analysisAt.get(t.file);
      if (!cls || !owner) continue;
      for (const sup of declaredSupertypes(cls, owner)) {
        const name = bareSupertypeName(sup);
        if (!name || types.has(name)) continue;
        types.add(name);
        const file = locateClass(ctx, name, t.file, ctx.projectOf.get(t.file) ?? "root");
        if (file) next.push({ name, file });
      }
    }
    frontier = next;
  }
  const hits = defs.filter((d) => types.has(d.receiver));
  if (hits.length !== 1) return null;
  const hit = hits[0]!;
  return { file: hit.file, symbol: hit.symbol, line: hit.line };
}

/**
 * `extensionsNeedImport`: whether the declaring file of extension `def` is in scope of `analysis` — by the
 * namespace rules `importsFile` applies, or a `using static` of the class that holds it.
 */
function extensionInScope(analysis: FileAnalysis, def: ExtensionDef, ctx: LinkContext): boolean {
  if (importsFile(analysis, def.file, ctx)) return true;
  const declaring = ctx.analysisAt.get(def.file);
  if (!declaring) return false;
  // The global namespace is in scope everywhere.
  if (!declaring.packageName) return true;
  const holder = declaring.classes.find((c) => def.symbol.startsWith(`${c.name}.`));
  if (!holder) return false;
  // A nested static class is named through the classes whose lines enclose it (`League.Outer.Inner`).
  const outers = declaring.classes
    .filter((c) => c !== holder && c.line < holder.line && (c.endLine ?? 0) >= (holder.endLine ?? holder.line))
    .sort((a, b) => a.line - b.line);
  const qualified = normalizeQualifiedName([declaring.packageName, ...outers.map((c) => c.name), holder.name].join("."));
  return (
    analysis.imports.some((i) => i.inScope?.module !== undefined && normalizeQualifiedName(i.inScope.module) === qualified) ||
    projectImportsOf(ctx, analysis).some((n) => normalizeQualifiedName(n) === qualified)
  );
}

/** A dotted name as the compiler reads it: no spacing, no `global::` prefix. */
function normalizeQualifiedName(name: string): string {
  return name.replace(/\s+/g, "").replace(/^global::/, "");
}

/** An extension method whose receiver is a collection of `element` (a builtin collection names no project class). */
interface CollectionExtensionDef extends ExtensionDef {
  /** The element type the collection holds (`List<Club>` → `Club`). */
  element: string;
  /** The collection's own name as written (`List`, `Iterable`). */
  collection: string;
}

/** The project type a declared collection holds, as `receiverTypeName` spells it (`List<Club>` → `Club`). */
function collectionElementName(type: string | null | undefined, language: string): string | null {
  const element = pluginFor(language as Language)?.collectionElementOf?.((type ?? "").trim());
  return element ? receiverTypeName(element, language as Language) : null;
}

/** Every method of an extension on a collection (`extension on List<Club>`) by name, with the element it takes. */
function buildCollectionExtensionIndex(analyses: FileAnalysis[]): Map<string, CollectionExtensionDef[]> {
  const out = new Map<string, CollectionExtensionDef[]>();
  for (const a of analyses) {
    if (!pluginFor(a.language)?.collectionElementOf) continue;
    const visit = (fn: FileAnalysis["functions"][number], symbol: string): void => {
      const recv = fn.params.find((p) => p.isReceiver);
      const element = recv ? collectionElementName(recv.type, a.language) : null;
      if (!recv || !element) return;
      const list = out.get(fn.name) ?? [];
      list.push({ file: a.filePath, symbol, line: fn.line, receiver: "", element, collection: recv.type?.replace(/[<?].*$/s, "").trim() ?? "", language: a.language });
      out.set(fn.name, list);
    };
    for (const fn of a.functions) visit(fn, fn.name);
    for (const cls of a.classes) for (const m of cls.methods) visit(m, `${cls.name}.${m.name}`);
  }
  return out;
}

/**
 * A call on a collection typed as written (`List<Club> clubs`, a parameter, local or field of the caller's class):
 * the one extension on a collection of that element type, the receiver's own collection preferred among several
 * (an extension on `Iterable<Club>` answers a `List<Club>`). Null when none or several are left — an extension on
 * another element's collection (`List<Player>`) is never one.
 */
function collectionExtensionLink(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  sourceSymbol: string,
  consumer: string,
  receiver: readonly ChainSegment[],
  method: string,
  mkLink: MkLink,
): SymbolLink | null {
  if (receiver.length === 0 || receiver.length > 2 || receiver.some((r) => r.call || r.ctor)) return null;
  ctx.collectionExtensions ??= buildCollectionExtensionIndex(ctx.analyses);
  const candidates = ctx.collectionExtensions.get(method)?.filter((d) => sameTypeSpace(sourceFile, analysis.language, d.file, d.language));
  if (!candidates?.length) return null;
  const callable = findEnclosingCallable(ctx, analysis, sourceSymbol);
  const field = (name: string): string | null | undefined =>
    consumer ? ctx.classAt.get(memberKey(sourceFile, consumer))?.properties.find((p) => nameKey(analysis.language, p.name) === nameKey(analysis.language, name))?.type : null;
  let written: string | null | undefined;
  if (receiver.length === 2) {
    if (!SELF_HEADS.has(receiver[0]!.name)) return null;
    written = field(receiver[1]!.name);
  } else {
    const key = nameKey(analysis.language, receiver[0]!.name);
    const local = callable?.localTypes?.filter((l) => nameKey(analysis.language, l.name) === key);
    if (local?.length) written = local.length === 1 ? local[0]!.type : null;
    else written = callable?.params.find((p) => nameKey(analysis.language, p.name) === key)?.type ?? field(receiver[0]!.name);
  }
  const element = collectionElementName(written, analysis.language);
  if (!element) return null;
  let defs = candidates.filter((d) => d.element === element);
  if (defs.length > 1) {
    const own = (written ?? "").replace(/[<?].*$/s, "").trim();
    defs = defs.filter((d) => d.collection === own);
  }
  return defs.length === 1 ? mkLink(defs[0]!.file, defs[0]!.symbol, defs[0]!.line, "INFERRED", "injection") : null;
}

/**
 * Every receiver-bearing function/method name → its definitions with the
 * receiver type each extends, so `x.foo()` can resolve on the type of `x`.
 */
function buildExtensionIndex(analyses: FileAnalysis[]): Map<string, ExtensionDef[]> {
  const out = new Map<string, ExtensionDef[]>();
  const add = (name: string, def: ExtensionDef): void => {
    let list = out.get(name);
    if (!list) out.set(name, (list = []));
    list.push(def);
  };
  for (const a of analyses) {
    const visit = (fn: FileAnalysis["functions"][number], symbol: string): void => {
      const recv = fn.params.find((p) => p.isReceiver);
      const receiver = recv ? receiverTypeName(recv.type, a.language) : null;
      if (receiver) add(fn.name, { file: a.filePath, symbol, line: fn.line, receiver, language: a.language });
    };
    for (const fn of a.functions) visit(fn, fn.name);
    for (const cls of a.classes) for (const m of cls.methods) visit(m, `${cls.name}.${m.name}`);
  }
  return out;
}

/** Deepest base-class chain walked when looking a method up. */
const MAX_BASE_DEPTH = 8;

/** `method` as defined by class `className` in `classFile`, or inherited from its base classes. */
/**
 * The one class below `className` — its subclasses, theirs, … — that declares
 * `method`, test classes left out of production calls. Null when none or
 * several do.
 */
function overrideBelow(
  ctx: LinkContext,
  className: string,
  classFile: string,
  method: string,
  sourceIsTest: boolean,
): { file: string; symbol: string; line: number } | null {
  const below = (ctx.subclasses ??= buildSubclassIndex(ctx));
  const found: Array<{ file: string; symbol: string; line: number }> = [];
  const seen = new Set([memberKey(classFile, className)]);
  let frontier = [memberKey(classFile, className)];
  for (let depth = 0; depth < MAX_BASE_DEPTH && frontier.length > 0 && found.length < 2; depth++) {
    const next: string[] = [];
    for (const k of frontier) {
      for (const sub of below.get(k) ?? []) {
        const key = memberKey(sub.file, sub.name);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!sourceIsTest && (isTestSupport(sub.file, (ctx.languageOf.get(sub.file) ?? "") as Language))) continue;
        const def = symbolIn(ctx, sub.file, `${sub.name}.${method}`);
        if (def) found.push({ file: sub.file, symbol: def.name, line: def.line });
        else next.push(key);
      }
    }
    frontier = next;
  }
  return found.length === 1 ? found[0]! : null;
}

/** Whether class `className` in `file` declares `method` only abstractly (every declaration of the name bodyless). */
function isAbstractMethod(ctx: LinkContext, file: string, className: string, method: string): boolean {
  const decls = ctx.classAt.get(memberKey(file, className))?.methods.filter((m) => m.name === method) ?? [];
  return decls.length > 0 && decls.every((m) => m.abstract);
}

/**
 * The concrete classes below `className` — its subclasses, theirs, … — that
 * are neither abstract nor interfaces, test classes left out of production
 * calls.
 */
function concreteBelow(ctx: LinkContext, className: string, classFile: string, sourceIsTest: boolean): Array<{ name: string; file: string }> {
  const below = (ctx.subclasses ??= buildSubclassIndex(ctx));
  const out: Array<{ name: string; file: string }> = [];
  const seen = new Set([memberKey(classFile, className)]);
  let frontier = [memberKey(classFile, className)];
  for (let depth = 0; depth < MAX_BASE_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const k of frontier) {
      for (const sub of below.get(k) ?? []) {
        const key = memberKey(sub.file, sub.name);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!sourceIsTest && (isTestSupport(sub.file, (ctx.languageOf.get(sub.file) ?? "") as Language))) continue;
        next.push(key);
        const cls = ctx.classAt.get(key);
        if (cls && !cls.abstract && cls.kind !== "interface") out.push(sub);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * Every override of `method` below `className`: on each path down from it,
 * the nearest class declaring the method with a body (an abstract
 * re-declaration is passed through). Test classes left out of production
 * calls.
 */
function overridesBelow(
  ctx: LinkContext,
  className: string,
  classFile: string,
  method: string,
  sourceIsTest: boolean,
): Array<{ file: string; symbol: string; line: number }> {
  const below = (ctx.subclasses ??= buildSubclassIndex(ctx));
  const found: Array<{ file: string; symbol: string; line: number }> = [];
  const seen = new Set([memberKey(classFile, className)]);
  let frontier = [memberKey(classFile, className)];
  for (let depth = 0; depth < MAX_BASE_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const k of frontier) {
      for (const sub of below.get(k) ?? []) {
        const key = memberKey(sub.file, sub.name);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!sourceIsTest && (isTestSupport(sub.file, (ctx.languageOf.get(sub.file) ?? "") as Language))) continue;
        const def = isAbstractMethod(ctx, sub.file, sub.name, method) ? undefined : symbolIn(ctx, sub.file, `${sub.name}.${method}`);
        if (def) found.push({ file: sub.file, symbol: def.name, line: def.line });
        else next.push(key);
      }
    }
    frontier = next;
  }
  return found;
}

/**
 * Dispatch through abstract methods. A call that landed on an abstract method
 * runs an override: with ONE override below the class the call dispatches on,
 * it is re-aimed there (`interface-redirect`), keeping a `reference` edge to
 * the abstract method. The class it dispatches on is the caller's own when the
 * caller calls it on itself from the declaring class or one below it (`send()`
 * in the base's `notifyClub`), else the receiver's declared class, else the
 * declaring one. Every abstract method of a class also fans out to all its
 * overrides (`interface-fanout`, navigational), as an interface method does to
 * its implementations — what reaches the abstract method reaches them.
 */
function abstractDispatchLinks(links: SymbolLink[], ctx: LinkContext): void {
  const added: SymbolLink[] = [];
  for (let i = 0; i < links.length; i++) {
    const l = links[i]!;
    if (l.navigational || (l.relation && l.relation !== "calls")) continue;
    const dot = l.targetSymbol.lastIndexOf(".");
    if (dot <= 0) continue;
    const owner = l.targetSymbol.slice(0, dot);
    const method = l.targetSymbol.slice(dot + 1);
    if (!isAbstractMethod(ctx, l.targetFile, owner, method)) continue;
    const ownerClass = ctx.classAt.get(memberKey(l.targetFile, owner))!;
    const parts = l.callName.split(".");
    const onSelf = parts.length === 1 || (parts.length === 2 && SELF_HEADS.has(parts[0]!));
    const sourceDot = l.sourceSymbol.lastIndexOf(".");
    const caller = sourceDot > 0 ? l.sourceSymbol.slice(0, sourceDot) : "";
    let root: { name: string; file: string } | null = null;
    if (onSelf && caller && ctx.classAt.has(memberKey(l.sourceFile, caller))
      && baseChain(ctx, caller, l.sourceFile).some((c) => c.name === owner && c.file === l.targetFile)) {
      root = { name: caller, file: l.sourceFile };
    } else if (ownerClass.kind !== "interface") {
      // An interface's typed receivers are dispatched by its implementations' own rules.
      root = l.viaType && l.viaTypeFile ? { name: l.viaType, file: l.viaTypeFile } : { name: owner, file: l.targetFile };
    }
    if (!root) continue;
    const sourceIsTest = isTestSupport(l.sourceFile, (ctx.languageOf.get(l.sourceFile) ?? "") as Language);
    const overrides = overridesBelow(ctx, root.name, root.file, method, sourceIsTest);
    if (overrides.length !== 1) continue;
    const target = overrides[0]!;
    added.push({ ...l, strategy: "injection", relation: "reference" });
    links[i] = {
      ...l,
      targetFile: target.file,
      targetSymbol: target.symbol,
      targetLine: target.line,
      confidence: "INFERRED",
      strategy: "interface-redirect",
      relation: relationForStrategy("interface-redirect"),
    };
  }
  links.push(...added);

  for (const [key, cls] of ctx.classAt) {
    if (cls.kind === "interface" || !cls.methods.some((m) => m.abstract)) continue;
    const file = key.slice(0, key.indexOf("\0"));
    const baseIsTest = isTestSupport(file, (ctx.languageOf.get(file) ?? "") as Language);
    const done = new Set<string>();
    for (const m of cls.methods) {
      if (!m.abstract || done.has(m.name)) continue;
      done.add(m.name);
      for (const target of overridesBelow(ctx, cls.name, file, m.name, baseIsTest)) {
        links.push({
          sourceFile: file,
          sourceSymbol: `${cls.name}.${m.name}`,
          sourceLine: m.line,
          callName: m.name,
          targetFile: target.file,
          targetSymbol: target.symbol,
          targetLine: target.line,
          confidence: "INFERRED",
          strategy: "interface-fanout",
          relation: "implements",
          navigational: true,
        });
      }
    }
  }
}

/** `${file}\0${class}` → the classes that extend it, each base located as `findMethodInClass` locates it. */
function buildSubclassIndex(ctx: LinkContext): Map<string, Array<{ name: string; file: string }>> {
  const out = new Map<string, Array<{ name: string; file: string }>>();
  for (const [key, cls] of ctx.classAt) {
    if (cls.kind === "interface" || !cls.extends) continue;
    const base = bareClassName(cls.extends);
    if (!base) continue;
    const file = key.slice(0, key.indexOf("\0"));
    const baseFile = locateClass(ctx, base, file, ctx.projectOf.get(file) ?? "root");
    if (!baseFile) continue;
    const baseKey = memberKey(baseFile, base);
    (out.get(baseKey) ?? out.set(baseKey, []).get(baseKey)!).push({ name: cls.name, file });
  }
  return out;
}

/**
 * The overrides a route's own class supplies for the methods its base-class
 * handler calls on itself: a route served by `MatchController` through the
 * inherited `RestController.GetById`, which calls the abstract `GetResourceById`,
 * reaches `MatchController.GetResourceById` — never another subclass's.
 */
function ownerOverrideLinks(
  route: RouteInfo,
  sourceFile: string,
  sourceSymbol: string,
  analysis: FileAnalysis,
  ctx: LinkContext,
): SymbolLink[] {
  const handlerName = route.handler!.split(/[#.]/).pop()!;
  const host = analysis.classes.find((c) => c.name !== route.owner && route.line >= c.line && route.line <= c.endLine && c.methods.some((m) => m.name === handlerName));
  const owner = classEntryFor(ctx.classCatalog.get(route.owner!), sourceFile);
  if (!owner || owner.count !== 1) return [];
  if (!host) {
    // A handler the framework supplies (DRF's `create` on a `ModelViewSet`): no project method serves
    // the route, so the owner's own body (its `queryset`) is all it states.
    const ownerClass = ctx.classAt.get(memberKey(owner.file, route.owner!));
    const declared = ownerClass?.methods.some((m) => m.name === handlerName) || findMethodInClass(ctx, route.owner!, owner.file, handlerName);
    if (!ownerClass || declared) return [];
    return [{ sourceFile, sourceSymbol, sourceLine: route.line, callName: route.owner!, targetFile: owner.file, targetSymbol: route.owner!, targetLine: ownerClass.line, confidence: "INFERRED", strategy: "route-override", relation: "calls" }];
  }
  const action = host.methods.find((m) => m.name === handlerName && route.line >= m.line && route.line <= m.endLine)
    ?? host.methods.find((m) => m.name === handlerName)!;
  const own = new Set(host.methods.map((m) => m.name));
  const ownerClass = ctx.classAt.get(memberKey(owner.file, route.owner!));
  const out: SymbolLink[] = [];
  // What the owner states in its own body (`queryset = Club.objects.all()` on a viewset whose
  // handlers it inherits) is what those handlers serve.
  if (ownerClass) {
    out.push({
      sourceFile,
      sourceSymbol,
      sourceLine: route.line,
      callName: route.owner!,
      targetFile: owner.file,
      targetSymbol: route.owner!,
      targetLine: ownerClass.line,
      confidence: "INFERRED",
      strategy: "route-override",
      relation: "calls",
    });
  }
  for (const call of action.calls) {
    // `_providerFactory.All()` on a field the owner handed the base: on the owner's type.
    const onField = /^(?:this\.)?(\w+)\.(\w+)$/.exec(call.name);
    const handed = onField && ownerClass && bareClassName(ownerClass.extends) === host.name ? handedType(ownerClass, host, onField[1]!) : null;
    if (handed) {
      const link = resolveCallToDefinition(sourceFile, sourceSymbol, { ...call, receiverType: handed }, analysis, ctx);
      if (link) {
        const typeArgs = typeArgumentsAt(ctx, handed, owner.file, link.targetFile, link.targetSymbol);
        out.push({ ...link, strategy: "route-override", ...(typeArgs ? { typeArgs } : {}) });
      }
      continue;
    }
    const name = /^(?:this\.|self\.|base\.)?(\w+)$/.exec(call.name)?.[1];
    if (!name || name === handlerName || !own.has(name)) continue;
    const override = findMethodInClass(ctx, route.owner!, owner.file, name);
    if (!override || override.symbol === `${host.name}.${name}`) continue;
    const typeArgs = typeArgumentsAt(ctx, route.owner!, owner.file, override.file, override.symbol);
    out.push({
      sourceFile,
      sourceSymbol,
      sourceLine: call.line,
      callName: call.name,
      targetFile: override.file,
      targetSymbol: override.symbol,
      targetLine: override.line,
      confidence: "INFERRED",
      strategy: "route-override",
      relation: "calls",
      ...(typeArgs ? { typeArgs } : {}),
    });
  }
  return out;
}

/**
 * The member a class declares for `iface` explicitly (`void IScout.Report()`), beside another interface's
 * same-named one. Null when the class states no such member.
 */
function explicitImplementation(
  ctx: LinkContext,
  className: string,
  classFile: string,
  iface: string,
  method: string,
): { file: string; symbol: string; line: number } | null {
  return explicitImplementations(ctx, className, classFile, iface, method)[0] ?? null;
}

/**
 * Every member the class declares for `iface`: one, unless the class implements the interface for several type arguments
 * (`impl Scout<Pitch> for Club` beside `impl Scout<Ball> for Club`, C# `void IRepo<Club>.Save()` beside `IRepo<Player>.Save()`),
 * which compare equal bare. In declaration order.
 */
function explicitImplementations(
  ctx: LinkContext,
  className: string,
  classFile: string,
  iface: string,
  method: string,
): Array<{ file: string; symbol: string; line: number }> {
  const cls = ctx.classAt.get(memberKey(classFile, className));
  const bare = bareSupertypeName(iface);
  // C# `void IScout.Report()` / Rust `impl Named for Club { fn name }` (also `impl Scout<Pitch> for Club`, compared bare) — the member that answers a call through the trait.
  return (cls?.methods ?? [])
    .filter((f) => f.name === method && (f.explicitInterface === bare || (f.traitImpl !== undefined && bareSupertypeName(f.traitImpl) === bare)))
    .map((m) => ({ file: classFile, symbol: `${className}.${method}`, line: m.line }));
}

function findMethodInClass(
  ctx: LinkContext,
  className: string,
  classFile: string,
  method: string,
  /** The calling file: where a split type's member has several definitions, its own is the one it calls. */
  nearFile?: string,
  /** "class": a member called on the class object itself (see `methodAlongAncestors`). */
  side: "instance" | "class" = "instance",
  /** Strictly on `side`: with "class", only class-level members (`SymbolDef.classLevel`) count; with "instance", only the others. */
  classLevelOnly = false,
): { file: string; symbol: string; line: number } | null {
  // Several class bases (Python): the C3 method resolution order decides.
  if (pluginFor(ctx.languageOf.get(classFile) as Language)?.multipleInheritance && ctx.classAt.get(memberKey(classFile, className))?.implements.length) {
    const mro = methodResolutionOrder(ctx, className, classFile);
    if (mro) {
      for (const c of mro) {
        const def = symbolIn(ctx, c.file, `${c.name}.${method}`);
        if (def) return { file: c.file, symbol: def.name, line: def.line };
      }
      return null;
    }
  }
  return methodAlongAncestors(ctx, className, classFile, method, nearFile, new Set(), side, classLevelOnly);
}

/**
 * The name to look `method` up under in a module the class mixes in: the module's own name for it where
 * the class renamed it (`aliases`), null where the class excluded it from this module (`excludes`).
 */
function mixinMethodName(mixin: { excludes?: string[]; aliases?: Record<string, string> }, method: string): string | null {
  const own = ownValue(mixin.aliases, method);
  if (own) return own;
  return mixin.excludes?.includes(method) ? null : method;
}

/**
 * `findMethodInClass` past the multiple-inheritance case: the class, then
 * each base. Where a class records its mixins (Ruby), its ancestors are
 * looked up as the language does — the modules it prepends (the last
 * written first), the class itself, the modules it includes (the last
 * written first), then the superclass — each module with its own mixins.
 * `extend`ed modules add to the class object, never to an instance.
 */
function methodAlongAncestors(
  ctx: LinkContext,
  className: string,
  classFile: string,
  method: string,
  nearFile: string | undefined,
  seen: Set<string>,
  /** "class": a member called on the class object (`Club.table`) — its `extend`ed modules, not its includes. */
  side: "instance" | "class" = "instance",
  /** With "class": the class's and its bases' own members count only when class-level (an instance method is no answer). */
  classLevelOnly = false,
  /** Past the superclass chain, the `implements` list too (a Solidity `is A, B` keeps the bases after the first there): the superclass subtree first, then each interface in order. */
  throughImplements = false,
  /** A declaration that does not count as the answer (an overload group whose arities the call misses): the walk goes on past it. */
  unusable?: (file: string, symbol: string) => boolean,
): { file: string; symbol: string; line: number } | null {
  let name = className;
  let file = classFile;
  for (let depth = 0; depth < MAX_BASE_DEPTH; depth++) {
    // A constant path (`League::Club`) means the class as its file declares it (`Club`).
    name = declaredTypeName(ctx, file, name);
    const key = memberKey(file, name);
    if (seen.has(key)) return null;
    seen.add(key);
    const mixins = ctx.classAt.get(key)?.mixins;
    const viaMixins = (kind: "include" | "prepend" | "extend") => {
      for (const m of [...(mixins ?? [])].reverse()) {
        if (m.kind !== kind) continue;
        const asked = mixinMethodName(m, method);
        if (!asked) continue;
        // A `use`d module hands over only what it defines for its users, and its own mixins stay its own.
        if (m.injectedOnly) {
          const injected = injectedIn(ctx, m.name, file, asked);
          if (injected) return injected;
          continue;
        }
        const mixinFile = locateClass(ctx, m.name, file, ctx.projectOf.get(file) ?? "root");
        // A module's methods are instance methods of whatever mixes it in — on the class object, for `extend`.
        const hit = mixinFile ? methodAlongAncestors(ctx, m.name, mixinFile, asked, undefined, seen) : null;
        if (hit) return hit;
      }
      return null;
    };
    const prepended = mixins && side === "instance" ? viaMixins("prepend") : null;
    if (prepended) return prepended;
    const def = symbolIn(ctx, file, `${name}.${method}`);
    // Strictly on one side: an instance never reaches a class-level member (Ruby `def self.x`, a Kotlin
    // companion's) — look further up —, a class object reaches only those.
    if (def && (!classLevelOnly || (side === "class" ? !!def.classLevel : !def.classLevel)) && !unusable?.(file, def.name)) {
      // A base's property read through its accessor (`Count` → `GetCount`) runs the accessor as the
      // class the lookup started from overrides it, as a virtual getter dispatches.
      const accessor = depth > 0 ? accessorOverride(ctx, def.name, method, className, classFile, nearFile) : null;
      return accessor ?? { file, symbol: def.name, line: def.line };
    }
    const elsewhere = classLevelOnly && side === "class" ? null : methodBesideClass(ctx, name, file, method, nearFile);
    if (elsewhere) return elsewhere;
    const outOfLine = classLevelOnly && side === "class" ? null : outOfLineNamespaceMember(ctx, name, file, method);
    if (outOfLine) return outOfLine;
    const promoted = promotedMethod(ctx, name, file, method, seen);
    if (promoted !== undefined) return promoted;
    const embeddedHere = embeddedInterfaceMethod(ctx, name, file, method, seen);
    if (embeddedHere !== undefined) return embeddedHere;
    const mixedIn = mixins ? viaMixins(side === "instance" ? "include" : "extend") : null;
    if (mixedIn) return mixedIn;
    // An included module may extend its includers with another (a Rails concern's `ClassMethods`):
    // that one adds to the class object.
    if (mixins && side === "class") {
      for (const m of [...mixins].reverse()) {
        if (m.kind !== "include") continue;
        const mixinFile = locateClass(ctx, m.name, file, ctx.projectOf.get(file) ?? "root");
        const extended = mixinFile ? ctx.classAt.get(memberKey(mixinFile, declaredTypeName(ctx, mixinFile, m.name)))?.includerExtends : undefined;
        for (const written of extended ?? []) {
          const extendedFile = locateClass(ctx, written, mixinFile!, ctx.projectOf.get(mixinFile!) ?? "root");
          const hit = extendedFile ? methodAlongAncestors(ctx, written, extendedFile, method, undefined, seen) : null;
          if (hit) return hit;
        }
      }
    }
    const written = bareClassName(ctx.classAt.get(key)?.extends ?? baseOfSplitType(ctx, name, file));
    const viaImplements = (): { file: string; symbol: string; line: number } | null => {
      if (!throughImplements) return null;
      for (const base of ctx.classAt.get(key)?.implements ?? []) {
        const imp = importedTypeRef(ctx, bareClassName(base), file, ctx.projectOf.get(file) ?? "root");
        const baseName = imp?.typeName ?? bareClassName(base);
        const baseFile = imp ? imp.typeFile : locateClass(ctx, baseName, file, ctx.projectOf.get(file) ?? "root");
        const hit = baseFile ? methodAlongAncestors(ctx, baseName, baseFile, method, nearFile, seen, side, classLevelOnly, true, unusable) : null;
        if (hit) return hit;
      }
      return null;
    };
    if (!written) return viaImplements();
    // `class Turbo extends Motor` for `import { Engine as Motor }`: the module's `Engine`.
    const imported = importedTypeRef(ctx, written, file, ctx.projectOf.get(file) ?? "root");
    const base = imported?.typeName ?? written;
    // A class extends a class: an interface of the same name (`Contracts\Repository`
    // beside the abstract `Repository`) is no candidate when the name ties.
    const baseFile = imported ? imported.typeFile : locateClass(ctx, base, file, ctx.projectOf.get(file) ?? "root")
      ?? onlyConcrete(ctx, base, ctx.classAt.get(key)?.kind === "interface", file);
    if (!baseFile) return viaImplements();
    if (throughImplements) return methodAlongAncestors(ctx, base, baseFile, method, nearFile, seen, side, classLevelOnly, true, unusable) ?? viaImplements();
    name = base;
    file = baseFile;
  }
  return null;
}

/**
 * The linker's member lookup as a dispatch resolver sees it (`MemberLookup`): `findMethodInClass` along the superclass
 * chain and the `implements` list, then every declaration of the name in the class that holds the hit (its overloads).
 */
function memberLookupOf(ctx: LinkContext): MemberLookup {
  return {
    declared(className, classFile, name): DeclaredMember[] {
      const hit = methodAlongAncestors(ctx, className, classFile, name, undefined, new Set(), "instance", false, true);
      if (!hit) return [];
      const dot = hit.symbol.lastIndexOf(".");
      const owner = hit.symbol.slice(0, dot);
      const member = hit.symbol.slice(dot + 1);
      const cls = ctx.classAt.get(memberKey(hit.file, owner));
      return (cls?.methods ?? []).filter((m) => m.name === member).map((method) => ({ file: hit.file, className: cls!.name, method }));
    },
    fitting: fittingByCount,
  };
}

/**
 * Where `found` (the symbol a member lookup reached on a base class) is a property's accessor rather than
 * the member asked for, the accessor as `className` — where the lookup began — declares or inherits it.
 */
function accessorOverride(
  ctx: LinkContext,
  found: string,
  asked: string,
  className: string,
  classFile: string,
  nearFile?: string,
): { file: string; symbol: string; line: number } | null {
  const accessor = found.slice(found.lastIndexOf(".") + 1);
  if (accessor.toLowerCase() === asked.toLowerCase()) return null;
  return findMethodInClass(ctx, className, classFile, accessor, nearFile);
}

/** A class and the classes it extends, nearest first. */
function baseChain(ctx: LinkContext, className: string, classFile: string): Array<{ name: string; file: string }> {
  const out: Array<{ name: string; file: string }> = [];
  let name = className;
  let file = classFile;
  for (let depth = 0; depth < MAX_BASE_DEPTH && !out.some((c) => c.name === name && c.file === file); depth++) {
    out.push({ name, file });
    const written = bareClassName(ctx.classAt.get(memberKey(file, name))?.extends ?? null);
    const imported = written ? importedTypeRef(ctx, written, file, ctx.projectOf.get(file) ?? "root") : undefined;
    const base = imported?.typeName ?? written;
    const baseFile = imported ? imported.typeFile : base ? locateClass(ctx, base, file, ctx.projectOf.get(file) ?? "root") : null;
    if (!base || !baseFile) break;
    name = base;
    file = baseFile;
  }
  return out;
}

/**
 * A method none of the classes define but an interface they implement declares — a Rust trait's default
 * method (`impl TypedPath for UsersShow {}`, `#[derive(TypedPath)]`), a Java default method, or the contract a
 * class meets through a base outside the project. Every part of each class counts (its declaration and the
 * `extension` parts that implement interfaces for it). One such method, or none. The last resort of a typed
 * receiver: an abstract base that only declares the member dispatches to the subclass below it first.
 */
function implementedMethod(
  ctx: LinkContext,
  classes: ReadonlyArray<{ name: string; file: string }>,
  method: string,
): { file: string; symbol: string; line: number } | null {
  const hits = new Map<string, { file: string; symbol: string; line: number }>();
  for (const { name, file } of classes) {
    const lang = ctx.languageOf.get(file) ?? "";
    const parts = (ctx.classFiles.get(name) ?? []).filter((f) =>
      f === file || (ctx.classAt.get(memberKey(f, name))?.extension === true && sameTypeSpace(file, lang, f, ctx.languageOf.get(f) ?? "")));
    for (const part of parts) {
      for (const written of ctx.classAt.get(memberKey(part, name))?.implements ?? []) {
        const iface = bareClassName(written);
        const ifaceFile = iface ? locateClass(ctx, iface, part, ctx.projectOf.get(part) ?? "root") : null;
        if (!iface || !ifaceFile || ctx.classAt.get(memberKey(ifaceFile, iface))?.kind !== "interface") continue;
        const def = symbolIn(ctx, ifaceFile, `${iface}.${method}`);
        if (def) hits.set(`${ifaceFile}\0${def.name}`, { file: ifaceFile, symbol: def.name, line: def.line });
      }
    }
  }
  return hits.size === 1 ? [...hits.values()][0]! : null;
}

/**
 * C3 linearization of a class whose bases are all classes (`class D(B, C)`):
 * the class, then its bases merged so each comes before its own bases and
 * the declared order is kept. Bases outside the project (`object`,
 * `models.Model`) are left out. Null when the hierarchy has no consistent order.
 */
function methodResolutionOrder(ctx: LinkContext, name: string, file: string, depth = 0, seen = new Set<string>()): Array<{ name: string; file: string }> | null {
  const key = memberKey(file, name);
  if (depth > MAX_BASE_DEPTH || seen.has(key)) return null;
  const cls = ctx.classAt.get(key);
  const self = { name, file };
  if (!cls) return [self];
  const inner = new Set(seen).add(key);
  const bases: Array<{ name: string; file: string }> = [];
  for (const written of [cls.extends, ...cls.implements]) {
    const base = bareClassName(written);
    const baseFile = base ? locateClass(ctx, base, file, ctx.projectOf.get(file) ?? "root") : null;
    if (base && baseFile) bases.push({ name: base, file: baseFile });
  }
  // Solidity states the bases most-general first: the last written is the first looked in.
  if (pluginFor(ctx.languageOf.get(file) as Language)?.rightmostBaseFirst) bases.reverse();
  const lists: Array<Array<{ name: string; file: string }>> = [];
  for (const b of bases) {
    const l = methodResolutionOrder(ctx, b.name, b.file, depth + 1, inner);
    if (!l) return null;
    lists.push(l);
  }
  lists.push([...bases]);
  const id = (c: { name: string; file: string }) => memberKey(c.file, c.name);
  const out = [self];
  while (lists.some((l) => l.length > 0)) {
    const head = lists.find((l) => l.length > 0 && !lists.some((o) => o.slice(1).some((c) => id(c) === id(l[0]!))))?.[0];
    if (!head) return null;
    out.push(head);
    for (const l of lists) if (l.length > 0 && id(l[0]!) === id(head)) l.shift();
  }
  return out;
}

/**
 * The function-like macro a bare call names (`FileAnalysis.macros`): the caller's own, else the one definition of the
 * headers its includes reach — the includes themselves, then what those headers include, up to three headers deep,
 * the nearest level that has any deciding. Two files defining it (a platform's `#if` arms) decide nothing, and a
 * macro its file `#undef`s later is its own file's only.
 */
function macroDefinition(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, name: string): { file: string; macro: MacroInfo } | null {
  ctx.macroNames ??= new Set(ctx.analyses.flatMap((a) => a.macros?.map((m) => m.name) ?? []));
  if (!ctx.macroNames.has(name)) return null;
  const own = analysis.macros?.find((m) => m.name === name);
  if (own) return { file: sourceFile, macro: own };
  if (!importsShareScope(analysis.language)) return null;
  ctx.macroReach ??= new Map();
  let levels = ctx.macroReach.get(sourceFile);
  if (!levels) {
    levels = [];
    ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
    const seen = new Set([sourceFile]);
    let level: FileAnalysis[] = [analysis];
    for (let depth = 0; depth < 4 && level.length > 0; depth++) {
      const next: FileAnalysis[] = [];
      const byName = new Map<string, Array<{ file: string; macro: MacroInfo }>>();
      for (const from of level) {
        for (const imp of from.imports) {
          if (imp.executes) continue;
          const file = importPath(ctx, imp.source, from.filePath);
          if (!file || seen.has(file)) continue;
          seen.add(file);
          const target = ctx.analysisByFile.get(file);
          if (!target || target.projectId !== analysis.projectId) continue;
          for (const macro of target.macros ?? []) {
            if (macro.fileScoped) continue;
            const list = byName.get(macro.name);
            if (list) list.push({ file, macro });
            else byName.set(macro.name, [{ file, macro }]);
          }
          next.push(target);
        }
      }
      levels.push(byName);
      level = next;
    }
    ctx.macroReach.set(sourceFile, levels);
  }
  for (const byName of levels) {
    const hits = byName.get(name);
    if (hits) return hits.length === 1 ? hits[0]! : null;
  }
  return null;
}

/** How many macros deep a macro's body is followed (`#define A(x) B(x)`). */
const MACRO_DEPTH = 8;

/**
 * A call that landed on a function-like macro's `#define` makes the calls the macro's body makes, as the function
 * around it makes them: the expansion happens at the use, so the body's names resolve in the caller's scope. Each is
 * INFERRED and carries `viaMacro` — its line is the use, which does not spell the name. A macro the body uses is
 * followed in turn, eight deep (`MACRO_DEPTH`), never through one already on the way. A macro name in a body is looked up from
 * the caller too (the preprocessor rescans the expansion at the use). The symbol dedupe keeps one row per target, so
 * `viaMacro` names one of the macros that reach it.
 */
function macroBodyLinks(
  ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, sourceSymbol: string,
  call: CallInfo, link: SymbolLink, out: SymbolLink[], seen: readonly string[] = [], depth = 0,
): void {
  if (depth >= MACRO_DEPTH || call.kind !== "internal" || link.callName !== call.name) return;
  const hit = macroDefinition(ctx, analysis, sourceFile, call.name);
  if (!hit?.macro.calls || link.targetFile !== hit.file || link.targetSymbol !== call.name || link.targetLine !== hit.macro.line) return;
  const path = [...seen, call.name];
  for (const name of hit.macro.calls) {
    if (path.includes(name)) continue;
    const body: CallInfo = { name, kind: "internal", target: null, line: call.line };
    const inner = resolveCallToDefinition(sourceFile, sourceSymbol, body, analysis, ctx);
    if (!inner) continue;
    inner.confidence = "INFERRED";
    inner.viaMacro = call.name;
    out.push(inner);
    macroBodyLinks(ctx, analysis, sourceFile, sourceSymbol, body, inner, out, path, depth + 1);
  }
}

/**
 * `symbolIn` for a name a `this.m()` / `self.m()` call reads as a member: a function declared inside another
 * function is a local name of that one, never a member, so where the file's bare entry is such a function the
 * name's last declaration that is not nested stands (none: no symbol). Nesting is read from the spans
 * (`nestedScopesOf`), by column where two share a line: a minified file's sibling functions stay members, and a
 * one-line `function outer(){ function lap(){} }` keeps `lap` outer's local. A function local to an IIFE
 * (`FunctionInfo.iifeLocal`) is that body's name, as a nested one is. A function its holder
 * returns as a member of an object (`FunctionInfo.returnedMembers`: `() => ({ lap() {…}, run() { this.lap() } })`)
 * is a member of that object, which is what `this` is in its siblings. A file where nothing nests, and a bare entry
 * that is no free function, answer as `symbolIn` does. `imported`: the name an importer's call reads (a nested function
 * is never importable): a function stored on its receiver or returned as an object member is then nested too.
 */
function memberSymbolIn(ctx: LinkContext, file: string, name: string, imported = false): SymbolDef | undefined {
  const def = symbolIn(ctx, file, name);
  if (!def) return def;
  const analysis = analysisByFileOf(ctx).get(file);
  const named = (analysis ? nestedScopesOf(ctx, analysis) : null)?.functionsByName.get(def.name);
  const nested = (n: ScopeNode) => (!!n.parent || !!n.fn.iifeLocal) && (imported || !returnedAsMember(n));
  if (!named?.some((n) => n.line === def.line && nested(n))) return def;
  if (!imported && named.some((n) => n.line === def.line && storedOnReceiver(n))) return def;
  const top = named.filter((n) => !nested(n)).at(-1);
  return top ? functionDef(analysis!, top.fn) : undefined;
}

/**
 * The function a factory hands back as its member `name` (`useMatch()` → `kickoff`): one nested in the factory under that
 * name, or the one a listed key of its returned object names (`return { kickoff: start }`). Undefined where the factory
 * nests none, or nests the name more than once without a key naming it.
 */
function factoryMemberDef(ctx: LinkContext, file: string, factory: string, name: string): SymbolDef | undefined {
  const analysis = analysisByFileOf(ctx).get(file);
  const scopes = analysis ? nestedScopesOf(ctx, analysis) : null;
  if (!analysis || !scopes) return undefined;
  const holders = (scopes.functionsByName.get(factory) ?? []).filter((n) => !n.parent);
  if (holders.length !== 1) return undefined;
  const holder = holders[0]!;
  const listed = holder.fn.returnedMembers ?? holder.fn.returnedListed;
  const local = listed?.find((m) => m.key === name && m.kind === "function")?.local ?? name;
  const nested = (scopes.functionsByName.get(local) ?? []).filter((n) => n.parent?.fn === holder.fn);
  return nested.length === 1 ? functionDef(analysis, nested.at(-1)!.fn) : undefined;
}

/** Whether the function holding `n` returns it as a member of an object literal: inline, or a local under a key; a literal that also spreads something still lists its own members (`returnedListed`). */
function returnedAsMember(n: ScopeNode): boolean {
  const name = n.fn.name;
  return !!(n.parent?.fn.returnedMembers ?? n.parent?.fn.returnedListed)?.some((m) => (m.kind === "inline" ? m.key : m.kind === "function" ? (m.local ?? m.key) : null) === name);
}

/**
 * Whether the function holding `n` stores it on its receiver under its own name — a value-flow `copy` of the local
 * into `this.<name>` / `self.<name>` (`local lap = function() … end` … `self.lap = lap`): the function is then a
 * member of the object, which `this.lap()` / `self.lap()` in another method names. A store of anything else under the
 * name (`self.lap = makeLap()`), or of the local under another name, keeps it a local.
 */
function storedOnReceiver(n: ScopeNode): boolean {
  const name = n.fn.name;
  return !!n.parent?.fn.valueFlow?.some((f) =>
    f.kind === "copy" && f.from.name === name && f.from.member === undefined && !f.from.module
    && (f.to.name === "this" || f.to.name === "self") && f.to.member === name);
}

/**
 * Which of `files` hold the declaration of `typeName`, which only a part that extends it (`ClassInfo.extension`: a C++
 * body in a `.cc` beside the header's class, a Rust `impl` block elsewhere) — the one step every lookup of "the files
 * a type's name means" asks, so a part is never read as the type. `declared`: the declaring files, none when every file
 * is a part. `all`: the declaring files, else every file (the name's parts then stand in for it). `parts-last`: the
 * declaring files, then the parts. A file without the class counts as declaring, as `ClassInfo.extension` is absent there.
 */
export function declarationCandidates(
  classAt: { get(key: string): ClassInfo | undefined },
  typeName: string,
  files: readonly string[],
  keep: "declared" | "all" | "parts-last",
): string[] {
  // A stand-in for a type another file declares (`memberSpanOnly`, a Go stub holding methods) is a part of it wherever the
  // declaring files are asked for; where a name is looked up with every file as the fallback (`all`) it stays a candidate.
  const isPart = (f: string): boolean => {
    const c = classAt.get(memberKey(f, typeName));
    return !!c && (c.extension === true || (c.memberSpanOnly === true && keep !== "all"));
  };
  const parts = files.filter(isPart);
  if (parts.length === 0) return files as string[];
  const declared = files.filter((f) => !isPart(f));
  if (keep === "parts-last") return [...declared, ...parts];
  return keep === "all" && declared.length === 0 ? files as string[] : declared;
}

/** A symbol of `file` by name — case-insensitively where the file's language names callables so. */
function symbolIn(ctx: LinkContext, file: string, name: string): SymbolDef | undefined {
  const exact = ctx.symbolIndex.get(file)?.get(name);
  if (exact || !callablesFoldCase(ctx.languageOf.get(file))) return exact;
  let folded = ctx.foldedSymbols.get(file);
  if (!folded) {
    folded = new Map();
    for (const [n, d] of ctx.symbolIndex.get(file) ?? []) if (!folded.has(n.toLowerCase())) folded.set(n.toLowerCase(), d);
    ctx.foldedSymbols.set(file, folded);
  }
  return folded.get(name.toLowerCase());
}

/**
 * The declared type of a field the class gets from a struct it embeds, one embedded path declaring it (several →
 * null, as Go rejects the ambiguous selector; no embedded field or none declaring it → undefined).
 */
function promotedFieldType(
  ctx: LinkContext,
  className: string,
  classFile: string,
  name: string,
  searching: Set<string>,
): { type: string; file: string } | null | undefined {
  const embedded = embeddedPropsOf(ctx, memberKey(classFile, className));
  if (embedded.length === 0) return undefined;
  const mark = memberKey(classFile, className);
  if (searching.has(mark)) return undefined;
  searching.add(mark);
  try {
    const language = (ctx.languageOf.get(classFile) ?? "go") as Language;
    const found = new Map<string, { type: string; file: string }>();
    for (const prop of embedded) {
      const typeName = receiverTypeName(prop.type, language);
      const typeFile = typeName ? typeFileFor(ctx, typeName, classFile, ctx.projectOf.get(classFile) ?? "root") : null;
      if (!typeName || !typeFile) continue;
      const hit = fieldDeclaredType(ctx, { typeName, typeFile }, name, searching);
      if (hit) found.set(`${hit.file}\0${hit.type}`, hit);
    }
    if (found.size === 0) return undefined;
    return found.size === 1 ? [...found.values()][0]! : null;
  } finally {
    searching.delete(mark);
  }
}

/**
 * A method promoted from an EMBEDDED field (Go: a struct embedding `UserRepo`
 * answers `s.Find()` with the embedded value's `Find`) — properties carrying
 * the `embedded` decorator. One embedded path defining it → that method;
 * several → null (Go rejects the ambiguous selector); none → undefined.
 */
function promotedMethod(
  ctx: LinkContext,
  className: string,
  classFile: string,
  method: string,
  seen: Set<string>,
): { file: string; symbol: string; line: number } | null | undefined {
  const embedded = embeddedPropsOf(ctx, memberKey(classFile, className));
  if (embedded.length === 0) return undefined;
  const language = ctx.languageOf.get(classFile);
  const found: Array<{ file: string; symbol: string; line: number }> = [];
  for (const prop of embedded) {
    const typeName = receiverTypeName(prop.type, (language ?? "go") as Language);
    if (!typeName) continue;
    // Written with its package (`billingtest.BaseSuite` beside this file's own `BaseSuite`): the package's type.
    const typeFile = writtenTypeFile(ctx, prop.type, typeName, classFile);
    if (!typeFile || seen.has(memberKey(typeFile, typeName))) continue;
    const hit = findMethodInClass(ctx, typeName, typeFile, method);
    if (hit && !found.some((f) => f.file === hit.file && f.symbol === hit.symbol)) found.push(hit);
  }
  if (found.length === 0) return undefined;
  return found.length === 1 ? found[0]! : null;
}

/**
 * A method an interface gets from an interface it embeds (Go `type Engine interface { Session; Ping() error }` answers
 * `e.SQL()` with `Session.SQL`). One embedded interface declaring it → that method; several different → null; none
 * (or no embedding) → undefined.
 */
function embeddedInterfaceMethod(
  ctx: LinkContext,
  className: string,
  classFile: string,
  method: string,
  seen: Set<string>,
): { file: string; symbol: string; line: number } | null | undefined {
  const cls = ctx.classAt.get(memberKey(classFile, className));
  if (cls?.kind !== "interface" || !cls.embeds?.length) return undefined;
  const found: Array<{ file: string; symbol: string; line: number }> = [];
  for (const written of cls.embeds) {
    const typeName = bareSupertypeName(written);
    const typeFile = typeName ? writtenTypeFile(ctx, written, typeName, classFile) : null;
    if (!typeName || !typeFile || seen.has(memberKey(typeFile, typeName))) continue;
    // Each embedded interface is walked once per lookup: two interfaces embedding each other end here.
    const walked = new Set(seen);
    walked.add(memberKey(classFile, className));
    const hit = methodAlongAncestors(ctx, typeName, typeFile, method, undefined, walked);
    if (hit && !found.some((f) => f.file === hit.file && f.symbol === hit.symbol)) found.push(hit);
  }
  if (found.length === 0) return undefined;
  return found.length === 1 ? found[0]! : null;
}

/**
 * `Class.method` defined in ANOTHER file than the class declaration, where the
 * language puts it there: a Go method beside its type in the same package
 * directory, a C# partial class's other half (a file that declares the same
 * class in the same sub-project), an `extension` part implementing an
 * interface for the type in any sub-project. Unique-or-nothing, but for the
 * caller's own part (`nearFile`) among several.
 */
function methodBesideClass(
  ctx: LinkContext,
  className: string,
  classFile: string,
  method: string,
  nearFile?: string,
): { file: string; symbol: string; line: number } | null {
  const language = ctx.languageOf.get(classFile);
  if (!typesSpanFiles(language)) return null;
  const qualified = `${className}.${method}`;
  const files = ctx.qualifiedDefs.get(nameKey(language, qualified));
  if (!files) return null;
  // A field of the declared type (`Annotations`) is the name: a method of it in another directory is a namesake's, no
  // part of this type. A part beside the declaration still counts (a Rust `impl` in a sibling module may declare a getter
  // named like its field).
  const holdsField = ctx.classAt.get(memberKey(classFile, className))?.properties.some((p) => p.name === method) === true;
  // Go: a package is its directory, so a namesake type of another directory is another type (a call on an interface-typed
  // value reaches the interface's method and its implementers, not one same-named struct).
  const partsInDirectory = partsInDirectoryOf(language);
  const dir = classFile.slice(0, classFile.lastIndexOf("/") + 1);
  const projectId = ctx.projectOf.get(classFile);
  const family = extensionFamily(classFile);
  // A part naming another namespace's class of this name (`Home::Club` beside `Away::Club`) is that class's.
  const namespace = ctx.classAt.get(memberKey(classFile, className))?.namespace ?? "";
  let hits = files.filter((f) => {
    if (f === classFile || extensionFamily(f) !== family) return false;
    const part = ctx.classAt.get(memberKey(f, className));
    if (part?.namespace !== undefined && part.namespace !== namespace) return false;
    // A class inside an anonymous namespace is its own file's: never a part of the type another file declares.
    if (part?.fileLocal) return false;
    if (f.slice(0, f.lastIndexOf("/") + 1) === dir) return true;
    if (!part || holdsField || partsInDirectory) return false;
    // A part implementing an interface for the type may come from any sub-project (Rust `impl Trait for T` in
    // the crate that defines `Trait`).
    return ctx.projectOf.get(f) === projectId || (part.extension === true && part.implements.length > 0);
  });
  // A part beside the declaration before one in another directory: a Go struct's methods in a sibling file of its
  // package, not a namesake type another package declares with a method of that name.
  if (hits.length > 1) {
    const beside = hits.filter((f) => f.slice(0, f.lastIndexOf("/") + 1) === dir);
    if (beside.length > 0) hits = beside;
  }
  // Where the declaration comes in through an include, the parts whose includes reach it (`home/club.cpp` for
  // `home/club.h`, not `away/club.cpp` defining another `Club`); where none of several does, a part that only defines
  // members out of line and whose includes reach ANOTHER declaration of the class but never this one defines that
  // namesake's member (`other/decoy.cpp` → `other/decoy.h`'s `Club`), so it goes.
  if (hits.length > 0 && importsShareScope(language)) {
    const sees = (f: string): boolean => includeClosure(ctx, f).has(classFile);
    const seeing = hits.length > 1 ? hits.filter(sees) : [];
    const declaring = ctx.classAt.get(memberKey(classFile, className));
    const rivals = declaring && !declaring.extension
      ? declarationCandidates(ctx.classAt, className, ctx.classFiles.get(className) ?? [], "declared").filter((d) => d !== classFile)
      : [];
    if (seeing.length > 0) hits = seeing;
    else if (rivals.length > 0) {
      hits = hits.filter((f) => {
        const own = ctx.classAt.get(memberKey(f, className));
        if (own && !own.extension) return true;
        const closure = includeClosure(ctx, f);
        return closure.has(classFile) || !rivals.some((d) => closure.has(d));
      });
    }
  }
  // Defined in several parts (`spawn_posix.cc` and `spawn_win32.cc`, one per platform): the caller's own part, when
  // it is one of them, is the one its build compiles.
  const hit = hits.length === 1 ? hits[0]! : nearFile && hits.includes(nearFile) ? nearFile : null;
  if (!hit) return null;
  const def = symbolIn(ctx, hit, qualified);
  return def ? { file: hit, symbol: def.name, line: def.line } : null;
}

/**
 * A member defined outside its class body whose qualifier the extractor read as a namespace (`void garage::park(int) {…}`):
 * the extractor cannot tell that qualifier from a namespace, so the definition is a free function of namespace
 * `garage`. It is the member of the project class of that name when the file defining it includes the file declaring
 * the class — and exactly one function says so.
 */
function outOfLineNamespaceMember(ctx: LinkContext, className: string, classFile: string, method: string): { file: string; symbol: string; line: number } | null {
  const language = ctx.languageOf.get(classFile);
  if (!language || !typesSpanFiles(language) || !importsShareScope(language) || !hasFunctionNamespaces(ctx, language)) return null;
  const cls = ctx.classAt.get(memberKey(classFile, className));
  if (!cls || cls.extension || cls.kind === "enum" || className.includes("::")) return null;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  const caller = ctx.analysisByFile.get(classFile);
  if (!caller) return null;
  const qualified = cls.namespace ? `${cls.namespace}::${className}::${method}` : `${className}::${method}`;
  namespacedFunction(ctx, caller, [qualified]); // builds the index
  const hits = (ctx.namespacedFunctions?.get(`${caller.language}\0${namespaceKey(qualified, caller.language)}`) ?? []).filter((h) => h.file !== classFile && includeClosure(ctx, h.file).has(classFile));
  return hits.length === 1 ? { file: hits[0]!.file, symbol: hits[0]!.def.name, line: hits[0]!.def.line } : null;
}

/** The one non-interface declaration of `name` in `nearFile`'s type space (an interface's base may be an interface). */
function onlyConcrete(ctx: LinkContext, name: string, fromInterface: boolean, nearFile: string): string | null {
  if (fromInterface || importedExternally(ctx, nearFile, name)) return null;
  const lang = ctx.languageOf.get(nearFile) ?? "";
  const files = (ctx.classFiles.get(name) ?? []).filter((f) =>
    ctx.classAt.get(memberKey(f, name))?.kind !== "interface" && sameTypeSpace(nearFile, lang, f, ctx.languageOf.get(f) ?? ""));
  return files.length === 1 ? files[0]! : null;
}

/** The base class another part of a split type (same directory) declares. */
function baseOfSplitType(ctx: LinkContext, className: string, classFile: string): string | null {
  if (!typesSpanFiles(ctx.languageOf.get(classFile))) return null;
  const dir = classFile.slice(0, classFile.lastIndexOf("/") + 1);
  for (const f of ctx.classFiles.get(className) ?? []) {
    if (f === classFile || f.slice(0, f.lastIndexOf("/") + 1) !== dir) continue;
    const ext = ctx.classAt.get(memberKey(f, className))?.extends;
    if (ext) return ext;
  }
  return null;
}

/** Index `Class.method` symbol names to the files defining them. */
function buildQualifiedDefs(
  symbolIndex: Map<string, Map<string, SymbolDef>>,
  languageOf: Map<string, string>,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [file, syms] of symbolIndex) {
    const language = languageOf.get(file);
    for (const rawName of syms.keys()) {
      const dot = rawName.indexOf(".");
      if (dot <= 0 || rawName.indexOf(".", dot + 1) !== -1) continue;
      const name = nameKey(language, rawName);
      const list = out.get(name);
      if (list) list.push(file);
      else out.set(name, [file]);
    }
  }
  return out;
}

/**
 * A call-name segment as the receiver it names: `x?` (optional chaining),
 * `x!` / `x!!` (non-null assertions) and line-broken chains all name `x`.
 */
function receiverSegment(seg: string): string {
  return seg.replace(/\s+/g, "").replace(/(?:\?|!+)$/, "");
}

/**
 * The file defining class `name`, judged from `nearFile` (in `projectId`):
 * the one definition in that sub-project (or the closest of several), else a
 * definition unique in the language family.
 */
function locateClass(ctx: LinkContext, name: string, nearFile: string, projectId: string): string | null {
  // A name the file imports from a package is that package's, whatever the project declares.
  if (importedExternally(ctx, nearFile, name)) return null;
  return typeFileFor(ctx, name, nearFile, projectId);
}

/** Longest alias chain followed through bindings (`useExisting`, a binding to another bound interface). */
const MAX_BINDING_HOPS = 4;

/**
 * The implementation a DI container injects for this point, when its
 * registrations decide it. Production code never sees a test container's
 * registrations; a contextual registration for the consuming class beats a
 * general one; the caller's own sub-project's container beats the others.
 * What is left must name ONE implementation — or one `primary`, or (when the
 * container autowires by name) one whose qualifier is the member's name.
 * Anything else is a decision the source does not make statically (two
 * unconditional registrations, environment switches) and resolves to null.
 */
function boundImplementation(
  ctx: LinkContext,
  analysis: FileAnalysis,
  sourceFile: string,
  point: InjectionPoint,
): { className: string; classFile: string } | null {
  if (ctx.bindings.size === 0 || point.container === false) return null;
  const sourceIsTest = isTestFile(sourceFile, analysis.language);
  // Where a registration's implementation class is, as its registering file
  // sees it — two classes both named `AppService` are two implementations.
  const located = new Map<IndexedBinding, string | null>();
  const implFile = (c: IndexedBinding): string | null => {
    if (!located.has(c)) located.set(c, locateClass(ctx, c.binding.implementation, c.file, c.projectId));
    return located.get(c)!;
  };

  let service = point.qualifier && ctx.bindings.has(point.qualifier) ? point.qualifier : point.typeName;
  if (!service) return null;
  let byToken = service !== point.typeName;
  let member = point.member;
  let consumer = point.consumer;
  let serviceFile = byToken ? null : point.typeFile;
  for (let hop = 0; hop < MAX_BINDING_HOPS; hop++) {
    let cands = (ctx.bindings.get(service) ?? []).filter((c) => {
      if (c.isTest && !sourceIsTest) return false;
      return sameTypeSpace(sourceFile, analysis.language, c.file, ctx.languageOf.get(c.file) ?? "");
    });
    if (!byToken) {
      cands = point.qualifier && hop === 0
        ? cands.filter((c) => c.binding.qualifier === point.qualifier)
        : cands.filter((c) => !c.binding.keyedOnly);
      // Registrations name a type by its bare name: one registers THIS
      // definition only when its name resolves, from the registering file,
      // to the definition the injection point means (two packages may each
      // declare an `IAppService` with its own `AppService`).
      if (serviceFile) {
        const want = serviceFile;
        cands = cands.filter((c) => typeFileFor(ctx, c.binding.service, c.file, c.projectId) === want);
      }
    }
    const contextual = cands.filter((c) => c.binding.consumer && c.binding.consumer === consumer);
    cands = contextual.length > 0 ? contextual : cands.filter((c) => !c.binding.consumer);
    // A container never injects a class into itself: when the consuming class
    // is itself registered for this service, its member of that type is a
    // decorated inner instance or a computed value — something the
    // registrations do not decide (and another app's registration of the same
    // interface is certainly not it).
    if (consumer && cands.some((c) => c.binding.implementation === consumer && implFile(c) === sourceFile)) return null;
    const own = cands.filter((c) => c.projectId === analysis.projectId);
    if (own.length > 0) cands = own;

    const chosen = decideBinding(cands, member, sourceIsTest, (c) => `${implFile(c) ?? "?"}\0${c.binding.implementation}`);
    if (!chosen) return null;
    let implName = chosen.binding.implementation;
    let classFile = locateClass(ctx, implName, chosen.file, chosen.projectId)
      ?? locateClass(ctx, implName, sourceFile, analysis.projectId);
    if (!classFile && !ctx.bindings.has(implName)) {
      // A registration may name the PROVIDER function that builds the
      // instance (an fx/dig constructor declared in another file): the class
      // is its declared return type.
      const built = providerReturnType(ctx, implName, chosen.file, chosen.projectId);
      const builtFile = built ? locateClass(ctx, built, chosen.file, chosen.projectId) : null;
      // A provider declared to return the interface itself decides nothing.
      if (built && builtFile && ctx.classAt.get(memberKey(builtFile, built))?.kind !== "interface") {
        implName = built;
        classFile = builtFile;
      }
    }
    const kind = classFile ? ctx.classAt.get(memberKey(classFile, implName))?.kind : undefined;
    // An alias (`useExisting`, a binding to another bound interface): follow it.
    if ((!classFile || kind === "interface") && implName !== service && ctx.bindings.has(implName)) {
      service = implName;
      byToken = false;
      member = "";
      consumer = "";
      serviceFile = classFile;
      continue;
    }
    return classFile ? { className: implName, classFile } : null;
  }
  return null;
}

/**
 * The class a provider function returns: the one function named `name` in the
 * registration's directory, else its sub-project, whose declared return type
 * normalizes to a class. Unique-or-nothing.
 */
function providerReturnType(ctx: LinkContext, name: string, nearFile: string, projectId: string): string | null {
  ctx.functionsByName ??= buildFunctionsByName(ctx.analyses);
  const fns = ctx.functionsByName.get(name) ?? [];
  const dir = nearFile.slice(0, nearFile.lastIndexOf("/") + 1);
  const pool = fns.filter((f) => f.file.slice(0, f.file.lastIndexOf("/") + 1) === dir);
  const scoped = pool.length > 0 ? pool : fns.filter((f) => ctx.projectOf.get(f.file) === projectId);
  if (scoped.length !== 1) return null;
  return receiverTypeName(scoped[0]!.returnType, (ctx.languageOf.get(scoped[0]!.file) ?? "") as Language);
}

/** Every free function name → the files defining it and their declared return types. */
function buildFunctionsByName(analyses: FileAnalysis[]): Map<string, Array<{ file: string; returnType: string | null }>> {
  const out = new Map<string, Array<{ file: string; returnType: string | null }>>();
  for (const a of analyses) {
    for (const fn of a.functions) {
      let list = out.get(fn.name);
      if (!list) out.set(fn.name, (list = []));
      list.push({ file: a.filePath, returnType: fn.returnType });
    }
  }
  return out;
}

/** One registration out of the candidates, or null when they disagree. */
function decideBinding(
  cands: IndexedBinding[],
  member: string,
  sourceIsTest: boolean,
  implKey: (c: IndexedBinding) => string,
): IndexedBinding | null {
  if (cands.length === 0) return null;
  // A default (`TryAdd*`, `@ImplementedBy`) yields to any real registration.
  if (cands.some((c) => !c.binding.ifAbsent)) cands = cands.filter((c) => !c.binding.ifAbsent);
  // A registration active only under a condition (a profile) yields to an unconditional one.
  if (!sourceIsTest && cands.some((c) => !c.binding.conditional)) cands = cands.filter((c) => !c.binding.conditional || c.binding.primary);
  // Registrations agree when they name the same CLASS — the same definition,
  // not merely the same name.
  const single = (list: IndexedBinding[]): IndexedBinding | null =>
    list.length > 0 && new Set(list.map(implKey)).size === 1 ? list[0]! : null;
  return (
    single(cands) ??
    single(cands.filter((c) => c.binding.primary)) ??
    (member ? single(cands.filter((c) => c.binding.matchesMemberName && c.binding.qualifier === member)) : null)
  );
}

/**
 * Build reverse reference links: for each exported symbol, find all files
 * that import it and create a reference link — to the definition, as a call
 * through the import reaches it, when the imported module only forwards the
 * name (a barrel's re-export, a package `__init__`, a module-level alias).
 */
function buildReverseReferenceLinks(
  analyses: FileAnalysis[],
  ctx: LinkContext,
  symbolIndex: Map<string, Map<string, SymbolDef>>,
): SymbolLink[] {
  const { filePathMap } = ctx;
  const links: SymbolLink[] = [];
  const analysisAt = new Map(analyses.map((a) => [a.filePath, a]));

  // Build import usage: for each file, which specifiers are imported from which sources
  for (const analysis of analyses) {
    const manifest = manifestFor(analysis.language as Language);
    const declaredPackages = !!(manifest?.importsDeclaredPackages || manifest?.singleTypeImportsShadowPackage);
    for (const imp of analysis.imports) {
      if (imp.isType) continue;

      // A single-member import (`import a.b.Helpers.shout`) ends in the member: the module it names is the file.
      const memberOf = imp.inScope?.names && !resolveTarget(imp.source, analysis.filePath, filePathMap) ? imp.inScope.module : undefined;
      const importSource = memberOf ?? imp.source;
      const targetFile = resolveTarget(importSource, analysis.filePath, filePathMap);
      if (!targetFile || targetFile === analysis.filePath || !withinImportConfinement(ctx, importSource, analysis.filePath, targetFile)) continue;
      // A single-type import of another package's class is no reference to a project namesake found by file name.
      if (declaredPackages && importsOtherPackage(ctx, importSource, targetFile, manifest?.importsDeclaredPackages ? null : analysis.packageName)) continue;

      const targetSymbols = symbolIndex.get(targetFile);
      if (!targetSymbols) continue;

      // An include names its header's stem, which reads as the declaration of that name the header holds (`Club.h`).
      for (const spec of imp.includeStem ? [...imp.specifiers, imp.includeStem] : imp.specifiers) {
        // `import pump from "./tyre"` names the module's default export, by whatever name the module gives it.
        const own = defaultBinding(imp, spec)
          ? analysisAt.get(targetFile)?.exports.find((e) => e.kind === "default")?.sourceName
          : undefined;
        const name = own ?? ownValue(imp.aliases, spec) ?? spec;
        let def = targetSymbols.get(name);
        let defFile = targetFile;
        const forwarded = !def || def.reexport
          ? defaultBinding(imp, spec) && !def ? defaultDefinition(ctx, targetFile, 0, new Set()) : forwardedDefinition(ctx, targetFile, name, 0, new Set())
          : null;
        // Not back into the importing file: a module taking its own name through a barrel depends on the barrel.
        if (forwarded && !forwarded.namespace && forwarded.file !== analysis.filePath) {
          def = forwarded.def;
          defFile = forwarded.file;
        }
        if (def) {
          // Reference reverse-link: an explicit import with matching named specifier.
          links.push({
            sourceFile: analysis.filePath,
            sourceSymbol: "(reference)",
            sourceLine: imp.line,
            callName: spec,
            targetFile: defFile,
            targetSymbol: def.name,
            targetLine: def.line,
            confidence: "EXTRACTED",
            strategy: "reference",
            relation: "reference",
          });
        }
      }
    }
  }

  return links;
}

/** The name an import path's inline modules give a function of `targetFile` (`LanguagePluginManifest.importedItemName`); null when the language has none. */
function importedItemNameIn(ctx: LinkContext, analysis: FileAnalysis, sourceFile: string, source: string, name: string, targetFile: string): string | null {
  const hook = manifestFor(analysis.language as Language)?.importedItemName;
  return hook ? hook(sourceFile, source, name, targetFile, importResolveContext(ctx)) : null;
}

/** What a plugin's import resolver may ask, built once per linking run. */
function importResolveContext(ctx: LinkContext): ImportResolveContext {
  if (ctx.importResolve) return ctx.importResolve;
  ctx.analysisByFile ??= new Map(ctx.analyses.map((a) => [a.filePath, a]));
  // The project's one context (the import index and the component graph ask the same), with the run's package roots.
  ctx.importResolve = { ...buildImportResolveContext(ctx.analyses, new Set(ctx.analysisByFile.keys())), packageRoot: packageRootLookup(ctx.packageRoots) };
  return ctx.importResolve;
}

/**
 * `IRepo<Club, List<int>>` → `{ name: "IRepo", args: ["Club", "List<int>"] }`,
 * the name without its namespace. Null for anything not shaped `Name` or `Name<…>`.
 */
function parseGenericType(written: string): { name: string; args: string[] } | null {
  const t = written.trim().replace(/\?$/, "");
  const lt = t.indexOf("<");
  const name = bareSupertypeName(lt < 0 ? t : t.slice(0, lt));
  if (!/^\w+$/.test(name)) return null;
  if (lt < 0) return { name, args: [] };
  if (!t.endsWith(">")) return null;
  const args: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of t.slice(lt + 1, -1)) {
    if (ch === "<" || ch === "[" || ch === "(") depth++;
    else if (ch === ">" || ch === "]" || ch === ")") depth--;
    if (ch === "," && depth === 0) {
      args.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  args.push(cur.trim());
  return args.every(Boolean) ? { name, args } : null;
}

/** A written type with each type parameter replaced by what it is bound to. */
function substituteTypeParameters(written: string, bound: ReadonlyMap<string, string>): string {
  return bound.size === 0 ? written : written.replace(/\b\w+\b/g, (w) => bound.get(w) ?? w);
}

/**
 * Every class a written type is, itself and its bases transitively, each with
 * the type arguments it is closed over from there: `ClubRepository` (`:
 * BasicRepository<Club>`) → `BasicRepository` with `["Club"]`, and
 * `IBasicRepository` with `["Club"]` above it. Keyed by `${file}\0${class}`.
 */
function closedAncestors(ctx: LinkContext, written: string, fromFile: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const visit = (w: string, near: string, depth: number): void => {
    const parsed = parseGenericType(w);
    if (!parsed || depth > 8) return;
    const file = locateClass(ctx, parsed.name, near, ctx.projectOf.get(near) ?? "root");
    if (!file) return;
    const key = memberKey(file, parsed.name);
    const cls = ctx.classAt.get(key);
    if (!cls || out.has(key)) return;
    out.set(key, parsed.args);
    const params = cls.typeParameters ?? [];
    const bound = new Map<string, string>();
    if (params.length === parsed.args.length) params.forEach((p, i) => bound.set(p, parsed.args[i]!));
    for (const base of [cls.extends, ...cls.implements]) {
      if (base) visit(substituteTypeParameters(base, bound), file, depth + 1);
    }
  };
  visit(written, fromFile, 0);
  return out;
}

/**
 * What the type parameters of the class declaring `targetSymbol` are bound to
 * when a receiver of the written type calls it: the type's own arguments when
 * the class is among its bases (`ClubRepository` → `BasicRepository<Club>`),
 * else unified through a base both share (an `IRepository<Club>` receiver whose
 * call lands on the implementation `Repository<T> : IRepository<T>` binds `T`).
 * Null when the class is not generic or nothing binds it; disagreeing paths bind nothing.
 */
function typeArgumentsAt(ctx: LinkContext, written: string, fromFile: string, targetFile: string, targetSymbol: string): Array<string | null> | null {
  const dot = targetSymbol.lastIndexOf(".");
  if (dot <= 0) return null;
  const className = targetSymbol.slice(0, dot);
  const target = ctx.classAt.get(memberKey(targetFile, className));
  const params = target?.typeParameters ?? [];
  if (params.length === 0) return null;
  const up = closedAncestors(ctx, written, fromFile);
  const direct = up.get(memberKey(targetFile, className));
  if (direct) return direct.length === params.length ? direct : null;
  const down = closedAncestors(ctx, `${className}<${params.join(", ")}>`, targetFile);
  const binding: Array<string | null> = params.map(() => null);
  for (const [key, symbolic] of down) {
    const closed = up.get(key);
    if (!closed || closed.length !== symbolic.length) continue;
    for (let j = 0; j < symbolic.length; j++) {
      const i = params.indexOf(symbolic[j]!);
      if (i < 0) continue;
      if (binding[i] !== null && binding[i] !== closed[j]) return null;
      binding[i] = closed[j]!;
    }
  }
  return binding.some((b) => b !== null) ? binding : null;
}

/**
 * Bind each link into a generic class's method to the type arguments its
 * caller closes that class over (`SymbolLink.typeArgs`): a call on a member,
 * parameter or local whose declared type names them, or a self-call from a
 * subclass that closes its base. A self-call inside the class itself binds
 * nothing (the parameters stay its own).
 */
function annotateTypeArguments(links: SymbolLink[], ctx: LinkContext): void {
  const fnAt = new Map<string, FunctionInfo>();
  let indexed = false;
  for (const link of links) {
    if (link.typeArgs || link.navigational) continue;
    const dot = link.targetSymbol.lastIndexOf(".");
    if (dot <= 0 || !ctx.classAt.get(memberKey(link.targetFile, link.targetSymbol.slice(0, dot)))?.typeParameters?.length) continue;
    const sDot = link.sourceSymbol.lastIndexOf(".");
    const sourceClassName = sDot > 0 ? link.sourceSymbol.slice(0, sDot) : null;
    const sourceClass = sourceClassName ? ctx.classAt.get(memberKey(link.sourceFile, sourceClassName)) : undefined;
    let written: string | null | undefined = null;
    const onMember = /^(?:(?:this|base|self)\.)?(\w+)\.\w+$/.exec(link.callName);
    if (onMember) {
      const member = onMember[1]!;
      const point = sourceClass ? ctx.memberTypes.get(memberKey(link.sourceFile, sourceClassName!))?.get(nameKey(ctx.languageOf.get(link.sourceFile), member)) : undefined;
      written = point?.written ?? point?.typeName;
      if (!written) {
        if (!indexed) {
          indexed = true;
          for (const a of ctx.analyses) {
            for (const fn of a.functions) fnAt.set(memberKey(a.filePath, fn.name), fn);
            for (const cls of a.classes) for (const m of cls.methods) fnAt.set(memberKey(a.filePath, `${cls.name}.${m.name}`), m);
          }
        }
        const fn = fnAt.get(memberKey(link.sourceFile, link.sourceSymbol));
        written = fn?.params.find((p) => p.name === member)?.type ?? fn?.localTypes?.find((l) => l.name === member)?.type;
      }
    } else if (/^(?:(?:this|base|self)\.)?\w+$/.test(link.callName)) {
      if (sourceClass && !(link.sourceFile === link.targetFile && sourceClassName === link.targetSymbol.slice(0, dot))) {
        written = sourceClass.typeParameters?.length ? `${sourceClassName}<${sourceClass.typeParameters.join(", ")}>` : sourceClassName;
      } else if (link.sourceSymbol.startsWith("route:")) {
        // A route served through an inherited handler runs on its owner's instance.
        written = ctx.analysisAt.get(link.sourceFile)?.routes.find((r) => r.owner && routeSymbolName(r) === link.sourceSymbol)?.owner;
      }
    }
    if (!written) continue;
    const typeArgs = typeArgumentsAt(ctx, written, link.sourceFile, link.targetFile, link.targetSymbol);
    if (typeArgs) link.typeArgs = typeArgs;
  }
}
