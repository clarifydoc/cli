import { createEmptyAnalysis, type ClassInfo, type FileAnalysis, type FunctionInfo, type Language, type RouteFact } from "../types/analysis.js";
import { splitLines } from "../extractors/shared/source-lines.js";
import {
  extractFunctionsWithSpec,
  extractFunctionsFromParse,
  extractClassesWithSpec,
  extractImportsWithSpec,
  extractCallsFromBody,
  deriveExportsFromFnClasses,
  AFTER_CLASS_FUNCTIONS,
  type RegexLangSpec,
} from "../extractors/plugins/shared/regex-base.js";
import { regexSpecFor } from "../extractors/registry.js";
import { factsFor } from "./plugin-facts.js";
import type { ParsedFunctionSpan, ParsedStructure } from "../types/language-plugin.js";
import { extractEntities, mergeEntities } from "../extractors/entities/index.js";
import { isTestFile } from "./test-file-detector.js";

/** The lines of a source as the readers of its language get them. */
export function linesFor(language: Language, sourceText: string): string[] {
  return (regexSpecFor(language)?.splitLines ?? splitLines)(sourceText);
}

/**
 * Regex-based file analysis for languages without tree-sitter support,
 * or as a fallback when tree-sitter parsing fails. The per-language
 * `RegexLangSpec` comes from the plugin registry (`meta.regexSpec`).
 * `parsed`, from the language's ANTLR front end when that feature is on,
 * supplies the functions and their calls in place of the patterns; every
 * other extractor of the spec still reads the lines.
 */
export function extractWithRegex(
  sourceText: string,
  filePath: string,
  language: Language,
  /** The source already split into lines, when the caller has it. */
  presplit?: string[],
  parsed?: ParsedStructure,
): FileAnalysis {
  const analysis = createEmptyAnalysis(filePath, language);
  const spec = regexSpecFor(language);
  if (!spec) return analysis;

  const lines = presplit ?? linesFor(language, sourceText);

  const structure = readStructure(lines, spec, parsed);
  analysis.functions = structure.functions;
  analysis.classes = structure.classes;
  if (parsed?.moduleValueFlow?.length) analysis.moduleValueFlow = parsed.moduleValueFlow;
  if (parsed?.functionTypeAliases?.length) analysis.functionTypeAliases = parsed.functionTypeAliases;
  if (parsed?.tupleTypeAliases?.length) analysis.tupleTypeAliases = parsed.tupleTypeAliases;
  if (parsed?.otherTypeAliases?.length) analysis.otherTypeAliases = parsed.otherTypeAliases;
  analysis.imports = spec.extractImports ? spec.extractImports(lines) : extractImportsWithSpec(lines, spec);
  analysis.exports = deriveExportsFromFnClasses(analysis.functions, analysis.classes);
  const reExports = spec.extractReExports?.(lines);
  if (reExports?.length) analysis.exports.push(...reExports);
  // Test files (unit/integration/e2e specs) never expose real routes.
  const routeFacts: RouteFact[] = [];
  analysis.routes = isTestFile(filePath, language)
    ? []
    : spec.extractRoutes?.(lines, analysis.classes, filePath, analysis.functions, routeFacts, !!parsed) ?? [];
  if (routeFacts.length > 0) analysis.routeFacts = routeFacts;
  analysis.screens = spec.extractScreens?.(lines, filePath, analysis.classes) ?? [];
  const uiComponents = spec.extractUiComponents?.(lines, filePath, analysis.classes);
  if (uiComponents?.length) analysis.uiComponents = uiComponents;
  const navigationHelpers = spec.extractNavigationHelpers?.(lines, analysis.functions);
  if (navigationHelpers?.length) analysis.navigationHelpers = navigationHelpers;
  // UI markup files (Blazor .razor) contribute component usage + interactive
  // elements the same way Vue/React do via AST hooks — the screen builder's flat
  // fallback turns these into a screen tree.
  if (spec.extractSubComponents) analysis.subComponents = spec.extractSubComponents(lines);
  if (spec.extractInteractiveElements) analysis.interactiveElements = spec.extractInteractiveElements(lines);
  analysis.dataSources = spec.extractDataSources?.(lines, analysis.classes) ?? [];

  if (spec.postProcessFunctions) {
    analysis.functions = spec.postProcessFunctions(lines, analysis.functions, filePath, parsed);
  }
  if (spec.postProcessClasses) {
    analysis.classes = spec.postProcessClasses(lines, analysis.classes, filePath, parsed);
  }
  // The exports were read off the raw candidates: one a post-processor dropped (a call that looked like
  // a definition) must not stay exported, or a link lands on a function the file does not define.
  if (spec.postProcessFunctions || spec.postProcessClasses) {
    // A test case a harness runs is no export either, for a language whose manifest says its cases are no link target.
    const casesAreNoTarget = factsFor(analysis.language)?.testCasesAreNoLinkTarget;
    const defined = new Set([...analysis.functions.filter((f) => !(casesAreNoTarget && f.testCase?.kind === "case")).map((f) => `${f.name}:${f.line}`), ...analysis.classes.map((c) => `${c.name}:${c.line}`)]);
    analysis.exports = analysis.exports.filter((e) => (e.kind !== "function" && e.kind !== "class") || defined.has(`${e.name}:${e.line}`));
  }
  if (!parsed && spec.markLocalCalls) {
    spec.markLocalCalls(spec.callSourceLines?.(lines) ?? lines, [...analysis.functions, ...analysis.classes.flatMap((c) => c.methods)], filePath);
  }
  const setup = topLevelSetup(lines, analysis, spec, filePath, parsed);
  if (setup) analysis.functions.unshift(setup);
  spec.extractValueFlow?.(lines, analysis);
  const pathRefs = spec.extractPathReferences?.(lines);
  if (pathRefs && pathRefs.length > 0) analysis.pathReferences = pathRefs;
  const diBindings = spec.extractDiBindings?.(lines, filePath);
  if (diBindings && diBindings.length > 0) analysis.diBindings = diBindings;
  const addressed = spec.extractAddressedTypes?.(lines);
  if (addressed && addressed.length > 0) analysis.addressedTypes = addressed;
  const testTargets = spec.extractTestTargets?.(lines, filePath);
  if (testTargets && testTargets.length > 0) analysis.testTargets = testTargets;
  const declaredModules = spec.extractDeclaredModules?.(lines, filePath);
  if (declaredModules && declaredModules.length > 0) analysis.declaredModules = declaredModules;
  const handedOnTypes = spec.extractHandedOnTypes?.(lines, analysis);
  if (handedOnTypes && handedOnTypes.length > 0) analysis.handedOnTypes = handedOnTypes;
  const testSuites = spec.extractTestSuites?.(lines);
  if (testSuites && testSuites.length > 0) analysis.testSuites = testSuites;
  const typeAliases = spec.extractTypeAliases?.(lines);
  if (typeAliases && typeAliases.length > 0) analysis.typeAliases = typeAliases;
  const collectionTypes = spec.extractCollectionTypes?.(lines);
  if (collectionTypes && collectionTypes.length > 0) analysis.collectionTypes = collectionTypes;
  const namespaceAliases = spec.extractNamespaceAliases?.(lines);
  if (namespaceAliases && namespaceAliases.length > 0) analysis.namespaceAliases = namespaceAliases;
  const inlineNamespaces = spec.extractInlineNamespaces?.(lines);
  if (inlineNamespaces && inlineNamespaces.length > 0) analysis.inlineNamespaces = inlineNamespaces;
  const namespaceBodies = spec.extractNamespaceBodies?.(lines);
  if (namespaceBodies && namespaceBodies.length > 0) analysis.namespaceBodies = namespaceBodies;
  const templateParameterNames = spec.extractTemplateParameterNames?.(lines);
  if (templateParameterNames && templateParameterNames.length > 0) analysis.templateParameterNames = templateParameterNames;
  const renamingMacros = spec.extractRenamingMacros?.(lines);
  if (renamingMacros && renamingMacros.length > 0) analysis.renamingMacros = renamingMacros;
  const macros = spec.extractMacros?.(lines, analysis);
  if (macros && macros.length > 0) analysis.macros = macros;
  const packageName = spec.extractPackageName?.(lines, filePath);
  if (packageName) analysis.packageName = packageName;
  const projectGlobals = spec.extractProjectGlobals?.(lines, analysis.classes, analysis.functions, filePath);
  if (projectGlobals && projectGlobals.length > 0) analysis.projectGlobals = projectGlobals;
  const implicitMembers = spec.extractImplicitMembers?.(lines, filePath);
  if (implicitMembers && implicitMembers.length > 0) analysis.implicitMembers = implicitMembers;
  const openNamespaces = spec.extractOpenNamespaces?.(lines);
  if (openNamespaces && openNamespaces.length > 0) analysis.openNamespaces = openNamespaces;
  const packageClause = spec.extractPackageClause?.(lines);
  if (packageClause) analysis.packageClause = packageClause;
  const messageHandlers = spec.extractMessageHandlers?.(lines);
  if (messageHandlers && messageHandlers.length > 0) analysis.messageHandlers = messageHandlers;
  const channelBindings = spec.extractChannelBindings?.(lines);
  if (channelBindings && channelBindings.length > 0) analysis.channelBindings = channelBindings;
  const entryPoints = spec.extractEntryPoints?.(lines, filePath);
  if (entryPoints && entryPoints.length > 0) analysis.entryPoints = entryPoints;
  const clientRegistrations = spec.extractHttpClientRegistrations?.(lines, filePath);
  if (clientRegistrations && clientRegistrations.length > 0) analysis.httpClientRegistrations = clientRegistrations;
  const clientBases = spec.extractHttpClientBases?.(lines);
  if (clientBases && Object.keys(clientBases).length > 0) analysis.httpClientBases = clientBases;
  const clientRebases = spec.extractHttpClientRebases?.(lines);
  if (clientRebases && clientRebases.length > 0) analysis.httpClientRebases = clientRebases;
  const pathArgCalls = spec.extractPathArgCalls?.(lines);
  if (pathArgCalls && pathArgCalls.length > 0) analysis.pathArgCalls = pathArgCalls;
  const configKeyReads = spec.extractConfigKeyReads?.(lines);
  if (configKeyReads && configKeyReads.length > 0) analysis.configKeyReads = configKeyReads;
  const moduleValues = spec.extractModuleValues?.(lines);
  if (moduleValues && Object.keys(moduleValues).length > 0) analysis.moduleValues = moduleValues;
  const ambiguousModuleValues = spec.extractAmbiguousModuleValues?.(lines);
  if (ambiguousModuleValues && ambiguousModuleValues.length > 0) analysis.ambiguousModuleValues = ambiguousModuleValues;
  const moduleBindings = spec.extractModuleBindings?.(lines);
  if (moduleBindings && moduleBindings.length > 0) analysis.moduleBindings = moduleBindings;
  const packageVariables = spec.extractPackageVariables?.(lines);
  if (packageVariables && packageVariables.length > 0) analysis.packageVariables = packageVariables;
  const moduleValueFlow = spec.extractModuleValueFlow?.(lines, analysis);
  if (moduleValueFlow && moduleValueFlow.length > 0) analysis.moduleValueFlow = moduleValueFlow;
  if (spec.extractStringConstants) {
    const consts = spec.extractStringConstants(lines);
    if (Object.keys(consts).length > 0) analysis.stringConstants = consts;
  }

  // ORM entities & relations. `extractEntityRelations` covers schema-file
  // formats (Prisma); the `entities` domain covers code-embedded models
  // (Go/Rust/Ruby). Both contribute to entityRelations; entities are merged
  // into analysis.classes by name (enrich-or-add).
  const specRelations = spec.extractEntityRelations?.(lines, analysis.classes, analysis.imports) ?? [];
  const entityResult = extractEntities(analysis, sourceText, language);
  mergeEntities(analysis, entityResult);
  const relations = [...specRelations, ...entityResult.relations];
  if (relations.length > 0) analysis.entityRelations = relations;
  if (entityResult.schemaTables && entityResult.schemaTables.length > 0) {
    analysis.railsSchemaTables = entityResult.schemaTables;
  }
  if (entityResult.schemaOps && entityResult.schemaOps.length > 0) analysis.schemaOps = entityResult.schemaOps;

  return analysis;
}

/**
 * The functions and classes of a file as the full reading has them before its later stages: the patterns (or the parse),
 * the classes, and a member removed from the top-level list. What `regexStructure` and `extractWithRegex` share.
 */
function readStructure(source: string[], spec: RegexLangSpec, parsed?: ParsedStructure): { functions: FunctionInfo[]; classes: ClassInfo[] } {
  const lines = spec.declarationLines?.(source) ?? source;
  let functions = parsed ? extractFunctionsFromParse(lines, spec, parsed.functions) : extractFunctionsWithSpec(lines, spec);
  if (parsed && spec.declarationCallPatterns) addDeclarationCalls(spec.callSourceLines?.(lines) ?? lines, spec, functions);
  const classes = spec.extractClasses ? spec.extractClasses(lines, functions) : extractClassesWithSpec(lines, spec);
  // When classes have methods (e.g. Perl file-scoped packages), remove those methods
  // from the top-level functions list to avoid double-counting.
  if (spec.extractClasses) {
    if (parsed) adoptParsedMembers(classes, functions, parsed.functions);
    const methodLines = new Map<number, Set<string>>();
    for (const cls of classes) {
      for (const m of cls.methods) (methodLines.get(m.line) ?? methodLines.set(m.line, new Set()).get(m.line)!).add(m.name);
    }
    // A line holding several functions (a one-line class beside a free function) drops only the members' names.
    const perLine = new Map<number, number>();
    for (const fn of functions) perLine.set(fn.line, (perLine.get(fn.line) ?? 0) + 1);
    const all = functions;
    functions = all.filter((fn) => {
      const names = methodLines.get(fn.line);
      if (!names) return true;
      // Kept only beside a member of the same line it is plainly not (`struct A { void f() {} }; void g() {}`).
      // A function the patterns read after a one-line class's closing brace is no member.
      if (AFTER_CLASS_FUNCTIONS.has(fn) && !names.has(fn.name)) return true;
      return perLine.get(fn.line)! > 1 && !names.has(fn.name) && all.some((g) => g !== fn && g.line === fn.line && names.has(g.name));
    });
  }
  return { functions, classes };
}

/**
 * Only the functions and classes of a file — what a control-flow graph needs to name its functions — read the way
 * `extractWithRegex` reads them (patterns, classes, the plugin's post-processing of both), without its routes, data,
 * value flow and the rest. A pure function of the text.
 */
export function regexStructure(sourceText: string, filePath: string, language: Language): { functions: FunctionInfo[]; classes: ClassInfo[] } {
  const spec = regexSpecFor(language);
  if (!spec) return { functions: [], classes: [] };
  const lines = splitLines(sourceText);
  let { functions, classes } = readStructure(lines, spec);
  if (spec.postProcessKeepsStructure) return { functions, classes };
  if (spec.postProcessFunctions) functions = spec.postProcessFunctions(lines, functions, filePath);
  if (spec.postProcessClasses) classes = spec.postProcessClasses(lines, classes, filePath);
  return { functions, classes };
}

/** The calls `spec.declarationCallPatterns` read in each parsed function's lines that the parse did not name there. */
function addDeclarationCalls(lines: readonly string[], spec: RegexLangSpec, functions: FunctionInfo[]): void {
  // Only these patterns: the baseline `name(` would read every signature as a call.
  const patterns = (spec.declarationCallPatterns ?? []).map((p) => ({ ...p, replacesBaseline: true }));
  for (const fn of functions) {
    const read = extractCallsFromBody([...lines], fn.line - 1, fn.endLine, spec.lineCommentPrefixes, patterns, undefined, undefined, spec.keywordsCaseSensitive);
    const added = read.filter((c) => !fn.calls.some((k) => k.name === c.name && k.line === c.line));
    if (added.length === 0) continue;
    fn.calls.push(...added);
    fn.calls.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  }
}

/**
 * Class members as the parser read them. A class pass that reads methods by pattern (Swift's, Dart's) made its own
 * method objects, with pattern-read calls and extents: a method declared on a parsed function's line takes that
 * function's calls and extent (and the locals and request reads found over it), keeping what the class pass knows
 * of its signature — a Dart constructor's return type, a `this.repo` parameter's field type. A parsed function no
 * class pass found (an `override init` the pattern misses) is a member of the innermost class around it (never a `memberSpanOnly` one: its extent only spans its members), unless it
 * is nested in another function. Where the class pass attached the parsed functions themselves (Go, Rust) this
 * changes nothing.
 */
function adoptParsedMembers(classes: ClassInfo[], functions: FunctionInfo[], spans: readonly ParsedFunctionSpan[] = []): void {
  // The class a parser states a function is declared in, by the function's line and name.
  const stated = new Map<string, string>();
  for (const span of spans) if (span.owner) stated.set(`${span.line}\0${span.name}`, span.owner);
  const ownerOf = (fn: FunctionInfo): string | undefined => stated.get(`${fn.line}\0${fn.name}`);
  // Keyed by line AND name: a one-line class declares several members on one line.
  const parsedAt = new Map<string, FunctionInfo>();
  // Two of one name on one line (a one-line class's constructors) tell nothing of either but what both share.
  const twice = new Set<FunctionInfo>();
  for (const fn of functions) {
    const key = `${fn.line}\0${fn.name}`;
    if (parsedAt.has(key)) twice.add(fn);
    parsedAt.set(key, fn);
  }
  const claimed = new Set<FunctionInfo>();
  for (const cls of classes) {
    for (const m of cls.methods) {
      const fn = parsedAt.get(`${m.line}\0${m.name}`);
      if (!fn) continue;
      claimed.add(fn);
      if (fn === m) continue;
      m.calls = fn.calls;
      m.endLine = fn.endLine;
      if (fn.objectBinding) m.objectBinding = fn.objectBinding;
      if (fn.noConversion && !twice.has(fn)) m.noConversion = true;
      if (fn.valueFlow) m.valueFlow = fn.valueFlow;
      else delete m.valueFlow;
      if (fn.localTypes) m.localTypes = fn.localTypes;
      else delete m.localTypes;
      if (fn.requestAccess) m.requestAccess = fn.requestAccess;
      else delete m.requestAccess;
    }
  }
  const nested = (fn: FunctionInfo): boolean => functions.some((g) => g !== fn && g.line < fn.line && fn.endLine <= g.endLine);
  for (const fn of functions) {
    if (claimed.has(fn) || nested(fn)) continue;
    let owner: ClassInfo | null = null;
    // A parser that states the class a member is declared in decides it, even on the class's own line.
    // Several same-named classes sharing that extent (two `struct Twin` on one line): refuse rather than guess.
    const named = ownerOf(fn);
    if (named) {
      const hits = classes.filter((cls) =>
        (cls.name === named || cls.name.endsWith(`::${named}`)) && cls.line <= fn.line && fn.endLine <= cls.endLine);
      if (hits.length === 1) owner = hits[0]!;
      else if (hits.length > 1) continue;
    }
    if (!owner) {
      for (const cls of classes) {
        if (!cls.memberSpanOnly && cls.line < fn.line && fn.endLine <= cls.endLine && (!owner || cls.line > owner.line)) owner = cls;
      }
    }
    if (!owner) continue;
    owner.methods.push(fn);
    owner.methods.sort((a, b) => a.line - b.line);
  }
}

/**
 * A script's top-level statements as the `<setup>` pseudo-function (the
 * tree-sitter path builds the same one from module-level calls): the calls
 * on every line no function or class covers. Null when the spec does not
 * run top-level code for this file, or those lines neither call anything nor
 * touch data.
 */
function topLevelSetup(lines: string[], analysis: FileAnalysis, spec: RegexLangSpec, filePath: string, parsed?: ParsedStructure): FunctionInfo | null {
  const on = spec.topLevelCalls;
  const typeless = spec.topLevelCallsInTypelessFiles === true && !spec.typelessSetupExcluded?.test(filePath) && analysis.classes.length === 0 && analysis.routes.length === 0;
  if (!typeless && (!on || (on instanceof RegExp && !on.test(filePath)))) return null;
  if (on === "parsed" && !typeless && !parsed?.topLevelCalls.length) return null;
  // The lines as the call scan reads them (block comments, heredocs blanked), as a function body's are.
  const outside = [...(spec.callSourceLines?.(lines) ?? lines)];
  // A method declared outside its type's body (Go's `func (s *Svc) Run()`) is a span of its own.
  for (const span of [...analysis.functions, ...analysis.classes, ...analysis.classes.flatMap((c) => c.methods)]) {
    for (let i = span.line - 1; i < Math.min(span.endLine, outside.length); i++) outside[i] = "";
  }
  // A deferred block's opening line is the statement that registers it
  // (`get "/x" do`): that call runs now, its body later.
  for (const [start, end] of spec.deferredBlocks?.(lines) ?? []) {
    for (let i = start; i < Math.min(end, outside.length); i++) outside[i] = "";
  }
  // An attribute line (`@RestController`, VB `<Serializable>`) belongs to the
  // declaration below it: it is not a statement the script runs.
  const attribute = spec.attributeLine?.pattern;
  if (attribute) for (let i = 0; i < outside.length; i++) if (attribute.test(outside[i]!)) outside[i] = "";
  // A parse already knows which calls no function holds.
  const calls = parsed?.topLevelCalls ?? extractCallsFromBody(outside, 0, outside.length, spec.lineCommentPrefixes, spec.callPatterns, undefined, undefined, spec.keywordsCaseSensitive);
  // Top-level statements that call nothing still run when they read or write
  // data (a view's `json.goals player.goals.count`): that access is `<setup>`'s.
  if (calls.length === 0 && !analysis.dataSources.some((d) => (outside[d.line - 1] ?? "").trim())) return null;
  const setup: FunctionInfo = { name: "<setup>", params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls, line: 1, endLine: 1 };
  // `let repo = UserRepo()` at the top of a script types `repo.save()` below it.
  const locals = spec.extractLocalTypes?.(outside, setup) ?? [];
  if (locals.length > 0) setup.localTypes = locals;
  return setup;
}

