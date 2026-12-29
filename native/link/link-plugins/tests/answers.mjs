/**
 * What the TypeScript functions say that the crates of native/link are ported from. A crate has its questions in
 * `tests/cases.mjs`, over worlds of invented files, and beside them the answers in `cases.json`; `typescript.rs` asks
 * the crates the same. `plugins.json` says which functions each plugin has, and what the plugin table says of them.
 *
 *   node native/link/link-plugins/tests/answers.mjs     writes them after a change of a plugin, a function or a question
 *
 * A world:     { files: [{ path, language?, project?, package?, pathReferences?, imports?, functions?, classes?, typeReferences?, facts? }], packages?, subProjects?, ask }
 *              a function is its name or the fields of `FunctionInfo` with its calls, each its name or the fields of `CallInfo`; a type reference is the type as written,
 *              an import is [source, ...names] or the fields of `ImportInfo`, a class its name or the fields of `ClassInfo`; a package is [ecosystem, name, root, external?]
 *              and stands for a sub-project of its own, `subProjects` for those as they are; `facts` are more fields of `FileAnalysis`, as they are
 * A question:  [function, ...lists]: it is asked for every combination of one item per list, `FILES` being all files.
 *              The answers come in that order; a file is its number in the world.
 *              `["dispatch", ["aiosql.python"]]` asks a dispatch resolver, by its id and the first language that has it, for its links
 *              over the world. The lists of a file that the world leaves out are empty for it, and its member lookup is that of `dispatchRun`.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../../../../scripts/lib/files.mjs";
import { takesTypeScript } from "../../../../scripts/lib/takes-typescript.mjs";

const LINK = new URL("../../", import.meta.url);
const PLUGINS = fileURLToPath(new URL("plugins.json", import.meta.url));

/** In a question: every file of the world. */
export const FILES = "every file";

const inRust = (name) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
/** The hooks of `link-api`, by their names in the plugins: those the linker may call, and the functions inside the ones that hold several. */
const hooksIn = ({ MANIFEST_HOOKS, LOADED_HOOKS, CALL_HOOKS, NESTED_HOOKS }) => {
  const { resultApplication, ...nested } = NESTED_HOOKS;
  const within = ([group, names]) => [group, ...names.map((name) => `${group}.${name}`)];
  const calls = [...CALL_HOOKS, ...within(["resultApplication", resultApplication])];
  return [...new Set([...MANIFEST_HOOKS, ...LOADED_HOOKS, ...Object.entries(nested).flatMap(within), ...within(["calls", calls])])];
};

/** The TypeScript modules by the names used here; the suite hands over its own. */
export const MODULES = {
  registry: "src/extractors/registry.ts",
  facts: "src/core/plugin-facts.ts",
  lists: "src/types/plugin-facts.ts",
  linkScoring: "src/extractors/shared/link-scoring.ts",
  pathUtils: "src/extractors/plugins/shared/path-utils.ts",
  reachability: "src/extractors/plugins/shared/reachability-kit.ts",
  importIndex: "src/core/import-index.ts",
  importDirectories: "src/core/import-directories.ts",
  components: "src/extractors/plugins/javascript/dispatch.ts",
  propValues: "src/extractors/plugins/javascript/vuex.ts",
};

/** Per language, in the order of the registry, the hooks of its plugin, what the plugin table says of them, and the registries whose packages its imports are keyed for. */
function plugins({ registry, lists, facts }) {
  const named = hooksIn(lists);
  const resolvers = [];
  const numberOf = (resolver) => (resolvers.includes(resolver) ? resolvers.indexOf(resolver) : resolvers.push(resolver) - 1);
  const { manifests, loaded } = facts.pluginFactsTable(registry.REGISTERED_LANGUAGES);
  const languages = registry.REGISTERED_LANGUAGES.map((language) => {
    const plugin = registry.pluginFor(language);
    const hooks = named.filter((path) => path.split(".").reduce((held, name) => held?.[name], plugin) !== undefined).map(inRust);
    const { has, valueOut, structuralMatch } = manifests[language];
    const { hasLoaded, calls } = loaded[language];
    const registries = (plugin.packageManagers ?? []).filter((manager) => manager.importKey).map((manager) => manager.ecosystem);
    return {
      language,
      hooks,
      registries,
      manifest: { has, valueOut, structuralMatch },
      loaded: { hasLoaded, calls: calls && { has: calls.has, resultApplication: calls.resultApplication } },
      resolvers: (plugin.dispatchResolvers ?? []).map(numberOf),
    };
  });
  // A resolver runs where its plugin is loaded: for a file of its language, and for one of each that is loaded together with it.
  const loadedWith = (resolver) => registry.REGISTERED_LANGUAGES.filter((language) =>
    [...registry.pluginScopeOf([language])].some((loaded) => registry.pluginFor(loaded)?.dispatchResolvers?.includes(resolver)));
  return { languages, resolvers: resolvers.map((resolver) => ({ id: resolver.id, languages: resolver.languages, priority: resolver.priority, loadedWith: loadedWith(resolver) })) };
}

/** A file as the analysis states it, without what no question reads. */
function analysisOf(file, sharedFacts) {
  const ending = file.path.slice(file.path.lastIndexOf(".")).toLowerCase();
  const named = (name) => ({ name });
  const call = (held) => (typeof held === "string" ? { name: held, kind: "internal", line: 1 } : { kind: "internal", line: 1, ...held });
  const calling = (held) => ({ params: [], ...held, calls: (held.calls ?? []).map(call) });
  return {
    filePath: file.path,
    language: file.language ?? sharedFacts.languageOfExtension[ending] ?? "bash",
    ...(file.project ? { projectId: file.project } : {}),
    ...(file.package ? { packageName: file.package } : {}),
    ...(file.pathReferences ? { pathReferences: file.pathReferences } : {}),
    imports: (file.imports ?? []).map((held) => (Array.isArray(held) ? { source: held[0], specifiers: held.slice(1) } : { specifiers: [], ...held })),
    functions: (file.functions ?? []).map((held) => (typeof held === "string" ? named(held) : calling(held))),
    ...(file.typeReferences ? { typeReferences: file.typeReferences.map((rawType) => ({ rawType, typeName: rawType, usageKind: "extends", sourceFile: file.path, sourceLine: 1, sourceSymbol: "" })) } : {}),
    classes: (file.classes ?? []).map((held) => (typeof held === "string" ? named(held) : { ...held, ...(held.methods ? { methods: held.methods.map(calling) } : {}) })),
    ...file.facts,
  };
}

/** The analysis with every list that its type states, for a function that reads whole analyses. */
function whole(analysis) {
  const lists = (...names) => Object.fromEntries(names.map((name) => [name, []]));
  const functions = (held = []) => held.map((one) => ({ ...lists("params", "decorators", "calls"), returnType: null, ...one }));
  const classes = analysis.classes.map((held) => ({ extends: null, ...lists("implements", "decorators", "properties"), ...held, methods: functions(held.methods) }));
  return { ...lists("exports", "routes", "dataSources", "dataMutations", "subComponents", "interactiveElements", "events", "screens"), ...analysis, functions: functions(analysis.functions), classes };
}

/** The scripts of a world as their dispatch resolvers see them: the list that a resolver is handed when it is asked with this one. */
function scriptsSeen(registry, analyses) {
  const wrapped = registry.pluginFor("typescript").dispatchResolvers[0];
  const resolver = Object.getPrototypeOf(wrapped);
  resolver.resolve = (seen) => seen;
  try {
    return wrapped.resolve(analyses.filter((analysis) => wrapped.languages.includes(analysis.language)).map(whole));
  } finally {
    delete resolver.resolve;
  }
}

/**
 * What a dispatch resolver is given beside the analyses. The member lookup is the linker's, which is not here: this one, and
 * `OwnLookup` in `typescript.rs`, finds the methods of the class, else those of the class of the same file that it extends,
 * and an overload fits by its number of parameters.
 */
function dispatchRun(seen) {
  const values = new Map();
  const declared = (className, file, name) => {
    const classes = seen.find((analysis) => analysis.filePath === file)?.classes ?? [];
    for (let held = className, up = 0; held && up <= classes.length; up++) {
      const cls = classes.find((one) => one.name === held);
      const methods = cls?.methods.filter((method) => method.name === name) ?? [];
      if (methods.length > 0) return methods.map((method) => ({ file, className: held, method }));
      held = cls?.extends;
    }
    return [];
  };
  const fitting = (group, count) => {
    const fits = group.filter((one) => one.params.length === count);
    return fits.length > 0 ? fits : [...group];
  };
  return { memo: (key, build) => (values.has(key) ? values : values.set(key, build())).get(key), members: { declared, fitting } };
}

/** The packages of a world as the sub-projects state them: each on a project of its own. */
const projectsOf = (packages) =>
  packages.map(([ecosystem, name, root, external]) =>
    external ? { root, requiredPackages: [{ ecosystem, name }] } : { root, packageName: name, packageEcosystem: ecosystem });

/** The answers to the questions about one world. */
function asked(ts, { analyses, subProjects, ask }) {
  const { registry, linkScoring, pathUtils, reachability, importIndex, importDirectories, components, propValues } = ts;
  const paths = analyses.map((analysis) => analysis.filePath);
  const number = new Map(paths.map((path, place) => [path, place]));
  const known = new Set(paths);
  const byPath = new Map(analyses.map((analysis) => [analysis.filePath, analysis]));
  const languageOf = new Map(analyses.map((analysis) => [analysis.filePath, analysis.language]));
  const map = linkScoring.buildFilePathMap(analyses);
  const context = importIndex.importResolveContext(analyses, known, subProjects);
  const packageRoots = importDirectories.packageRootsOf(subProjects);
  const hook = (file, name) => registry.manifestFor(languageOf.get(file))[name];
  const file = (path) => (path == null ? null : (number.get(path) ?? path));
  const propLiterals = (held, child, prop) => {
    const [files, byPath] = [linkScoring.buildFilePathMap(held), new Map(held.map((one) => [one.filePath, one]))];
    const read = propValues.propLiterals(held, files, byPath, { filePathMap: files, byPath });
    return [[...read(child, prop)].map(([name, places]) => [name, places.map((place) => [file(place.file), place.line])]), !read.complete(child, prop)];
  };
  const functions = {
    resolveTarget: (source, from) => file(linkScoring.resolveTarget(source, from, map)),
    isExternalPackage: linkScoring.isExternalPackage,
    isStandardImport: (from, source) => registry.isStandardImport(from, source, (path) => known.has(path)),
    ownModuleRules: (from) => ts.facts.sharedFacts.ownImportRuleExtensions.has(from.slice(from.lastIndexOf(".")).toLowerCase()),

    resolveImport: (from, source, name) => file(hook(from, "resolveImport")(from, source, name ?? undefined, context)),
    resolveImportByFiles: (from, source, name) => {
      const answer = hook(from, "resolveImportByFiles")(from, source, name ?? undefined, (path) => known.has(path));
      return answer === undefined ? "unknown" : answer === null ? "outside" : number.get(answer);
    },
    importedItemName: (from, source, name, target) => hook(from, "importedItemName")(from, source, name, target, context),
    importConfinement: (from, source) => hook(from, "importConfinement")(from, source, context),
    childModules: (from) => {
      const held = analyses[number.get(from)];
      return [...hook(from, "childModules")(from, held.imports, known)].map(([name, module]) => [name, file(module)]);
    },
    seesRestrictedMember: (declaring, scope, from) => hook(declaring, "seesRestrictedMember")(declaring, scope, from, context),
    importedFile: (from, source) => {
      const packages = importDirectories.packagesOfLanguage(languageOf.get(from), packageRoots);
      const answer = hook(from, "importedFile")(from, source, packages);
      return answer === undefined ? "unknown" : answer === null ? "outside" : (number.get(answer) ?? "not analyzed");
    },
    standardImport: (from, source) => hook(from, "standardImport")(from, source, (path) => known.has(path)),
    packageDirectory: (from, source) => {
      const packages = importDirectories.packagesOfLanguage(languageOf.get(from), packageRoots);
      const directories = new Set(paths.map(reachability.dirOf));
      const answer = hook(from, "packageDirectory")(from, source, packages, (dir) => directories.has(dir));
      return answer === undefined ? "unknown" : answer;
    },
    importBindingNames: (language, specifiers, clauses) => registry.manifestFor(language).importBindingNames(specifiers, new Set(clauses)),
    importKey: (ecosystem, source) => registry.packageMatchingFor(ecosystem).importKey(source),
    collectionElementOf: (language, type, use) => registry.manifestFor(language).collectionElementOf(type, use ?? undefined),
    typeNamedByReceiver: (language, receiver) => registry.manifestFor(language).typeNamedByReceiver(receiver),
    autoloadedFiles: (from) => {
      const endingWith = (suffix) => paths.filter((path) => path === suffix || path.endsWith(`/${suffix}`));
      return hook(from, "autoloadedFiles")(analyses[number.get(from)], endingWith).map(file);
    },
    valueTakes: (language, name, form) => {
      const taken = registry.manifestFor(language).valueOut.takes({ name, call: form === "call", index: form === "index" });
      return taken && [taken.wrapper, taken.element];
    },
    valueOf: (language, type, name, form) => {
      const held = registry.manifestFor(language).valueOut.at(type, { name, call: form === "call", index: form === "index" });
      return held && [held.type, held.wrapper, held.kind];
    },
    tupleElementsOf: (language, type) => registry.pluginFor(language).tupleElementsOf(type),
    functionTypeParameters: (language, type) => registry.manifestFor(language).functionTypeParameters(type),
    composedTypeOf: (language, type) => {
      const composed = registry.manifestFor(language).composedTypeOf(type);
      return composed && [composed.wrapper, ...composed.parts];
    },
    beanPropertyReads: (language, name) => registry.manifestFor(language).beanPropertyReads(name),
    isFunctionType: (language, type) => registry.pluginFor(language).calls.isFunctionType(type),
    overloadTypeKey: (language, type) => registry.pluginFor(language).calls.overloadTypeKey(type),
    valueForm: (language, type) => registry.pluginFor(language).calls.valueForm(type) ?? null,
    refusesArgument: (language, kind, type) => registry.pluginFor(language).calls.refusesArgument(kind, type) ?? null,
    refusesArgumentKnowing: (language, kind, type, open, declared) => registry.pluginFor(language).calls.refusesArgument(kind, type, new Set(open), (name) => declared.includes(name)) ?? null,
    handedArguments: (language, type) => registry.pluginFor(language).calls.handedArguments(type),
    emptyClosurePicks: (language, own, open) => registry.pluginFor(language).calls.emptyClosurePicks(own, open),
    resultTypeHint: (language, kind) => registry.pluginFor(language).calls.resultTypeHint(kind),
    libraryMemberResult: (language, type, member, handed) => registry.pluginFor(language).calls.libraryMemberResult(type, member, handed ?? undefined),
    libraryStaticResult: (language, owner, member) => registry.pluginFor(language).calls.libraryStaticResult(owner, member),
    neverApplied: (language, type, own) => registry.pluginFor(language).calls.resultApplication.never(type, (name) => own.includes(name)),
    resultTakes: (language, type) => registry.pluginFor(language).calls.resultApplication.takes?.(type) ?? null,
    bracedListType: (language, type) => registry.pluginFor(language).calls.bracedListType(type),
    forwardedParameter: (language, type) => registry.pluginFor(language).calls.forwardedParameter(type),
    parameterBinding: (language, type) => {
      const bound = registry.pluginFor(language).calls.parameterBinding(type);
      return bound && [bound.binding, bound.referent];
    },
    pointeeConst: (language, type) => registry.pluginFor(language).calls.pointeeConst(type),
    templateArgumentKind: (language, written) => registry.pluginFor(language).calls.templateArgumentKind(written),
    aliasedValue: (language, type) => {
      const value = registry.pluginFor(language).calls.aliasedValue(type);
      return value && [value.held, value.readonly];
    },
    valueSupertypes: (language, key) => registry.pluginFor(language).calls.valueSupertypes(key) ?? null,
    libraryAncestors: (language, name) => registry.pluginFor(language).calls.libraryAncestors(name) ?? null,
    misfitCheckedParam: (language, type) => registry.pluginFor(language).calls.misfitCheckedParam(type),
    placeholderType: (language, key) => registry.pluginFor(language).calls.placeholderType(key),
    knownForeignType: (language, key) => registry.pluginFor(language).calls.knownForeignType(key),
    librarySupertypes: (language, type) => registry.pluginFor(language).librarySupertypes(type) ?? null,
    libraryPropertyType: (language, type, name) => registry.pluginFor(language).libraryPropertyType(type, name) ?? null,
    typeKey: (language, type, result) => registry.manifestFor(language).structuralMatch.typeKey(type, result),
    typeNames: (language, type) => registry.manifestFor(language).structuralMatch.typeNames(type).map(({ name, qualifier }) => [name, qualifier ?? null]),
    packagePrivate: (language, name) => registry.manifestFor(language).structuralMatch.packagePrivate(name),
    grpcServiceOf: (from) => analyses[number.get(from)].classes.map((held) => registry.pluginFor(languageOf.get(from)).grpcServiceOf(held) || null),
    keepUncalledRoutes: (from) => {
      const held = analyses[number.get(from)];
      return held.functions.map((declared) => registry.pluginFor(held.language).keepUncalledRoutes(declared, held, analyses));
    },
    foreignImportTarget: (from, source) => {
      const target = hook(from, "foreignImportTarget")(source);
      return target && [target.language, target.type, target.member];
    },
    constantPaths: (from) => {
      const { classes } = analyses[number.get(from)];
      return classes.map((held) => hook(from, "lexicalConstants").pathOf(held, classes));
    },
    constantNesting: (from, line) => hook(from, "lexicalConstants").nesting(analyses[number.get(from)].classes, line),

    tagKey: components.tagKey,
    globalComponent: (tag) => file(components.globalComponentFiles(analyses, map).get(tag)),
    autoImportedComponent: (project, tag) => file(components.autoImportedComponents(analyses).get(project)?.get(tag)),
    propLiterals: (child, prop) => propLiterals(analyses, child, prop),
    propLiteralsSeen: (child, prop) => propLiterals(scriptsSeen(registry, analyses), child, prop),
    /** Each component of a file with what names its own, as the dispatch resolvers read it. */
    tagSources: (from) => scriptsSeen(registry, analyses).find((held) => held.filePath === from)?.subComponents.map((tag) => tag.importSource || null) ?? null,
    recordChoice: (from, prop, keys) => {
      const chosen = registry.pluginFor(languageOf.get(from)).recordChoice(analyses)(from, { kind: "prop", name: prop }, keys);
      return chosen && keys.flatMap((key, place) => (chosen.has(key) ? [[place, chosen.get(key).map((at) => [file(at.file), at.line])]] : []));
    },
    dispatch: (key) => {
      const [id, language] = key.split(".");
      const resolver = registry.pluginFor(language).dispatchResolvers.find((held) => held.id === id);
      const seen = analyses.filter((analysis) => resolver.languages.includes(analysis.language)).map(whole);
      const end = (link, side) => [file(link[`${side}File`]), link[`${side}Symbol`], link[`${side}Line`]];
      const usage = ({ file: from, line, through = [] }) => [file(from), line, through.map((above) => [file(above.file), above.line])];
      return resolver.resolve(seen, dispatchRun(seen)).map((link) => [
        ...[end(link, "source"), link.callName, end(link, "target"), link.confidence, link.relation ?? null, link.resolvedBy === "text"],
        ...[link.viaType === undefined ? null : [link.viaType, file(link.viaTypeFile)], link.viaUsage?.map(usage) ?? null],
      ]);
    },
    constantValue: (from, written) => propValues.constantValue(byPath.get(from), written, { filePathMap: map, byPath }),

    declares: context.declares,
    declaredBy: (name) => context.declaredBy(name).map(file),
    globImportsOf: context.globImportsOf,
    namedImportOf: (from, name) => {
      const named = context.namedImportOf(from, name);
      return named && [named.source, named.name];
    },
    pathReferencesOf: context.pathReferencesOf,
    packageRoot: (ecosystem, name) => context.packageRoot?.(ecosystem, name) ?? null,

    extensionFamily: pathUtils.extensionFamily,
    isFragmentExtension: pathUtils.isFragmentExtension,
    relativeModulePath: pathUtils.relativeModulePath,
    stripTypeArguments: pathUtils.stripTypeArguments,
    stripAngleGroups: pathUtils.stripAngleGroups,
    trimTrailingSlashes: pathUtils.trimTrailingSlashes,
    isNamespacePath: pathUtils.isNamespacePath,
    inStandardNamespace: pathUtils.inStandardNamespace,
    dirOf: reachability.dirOf,
    ancestorDirs: (path) => [...pathUtils.ancestorDirs(path)],
    commonPrefixLength: pathUtils.commonPrefixLength,
    pickByPathAffinity: (candidates, from) => pathUtils.pickByPathAffinity(candidates, (path) => path, from),
    resolveViewBySuffix: (view, from) => file(pathUtils.resolveViewBySuffix(view, paths, from)),
    dirname: posix.dirname,
    extname: posix.extname,
    normalize: posix.normalize,
    join: posix.join,
    relative: posix.relative,
  };
  return ask.map(([name, ...lists]) => {
    const of = lists.map((list) => (list === FILES ? paths : list));
    const answers = of.reduce((rows, list) => rows.flatMap((row) => list.map((item) => [...row, item])), [[]]).map((args) => functions[name](...args));
    return { ask: name, of: lists, answers };
  });
}

/** Of a language's row in the plugin table, what ported functions read. A function that reads more needs it named here. */
const READ = ["has", "partialPrefix", "platformSuffixes", "importsDeclaredPackages", "packageEcosystems", "valueOut", "structuralMatch"];
/** Of the part for all languages, what none reads. */
const NOT_READ = { builtinMembers: [], languageOfNamedFile: {}, pathScopedExtensions: [], extensionsOfFamily: {}, packageSeparators: {}, ecosystemsWithImportKey: [] };
/** The plugin table with what the worlds can meet of it: a new language, or data that no ported function reads, then changes no file here. */
function cut({ shared, manifests, loaded }, worlds) {
  const texts = [...new Set((JSON.stringify(worlds).match(/"(?:[^"\\]|\\.)*"/g) ?? []).map((text) => JSON.parse(text)))];
  const endings = new Set(texts.map((text) => text.slice(text.lastIndexOf(".")).toLowerCase()));
  const met = (record) => Object.fromEntries(Object.entries(record).filter(([ending]) => endings.has(ending.startsWith(".") ? ending : `.${ending}`)));
  const { source, flags } = shared.sourceExtension;
  const [, before, alternatives, after] = /^(.*\()([^()]*)(\)\$)$/.exec(source);
  const written = alternatives.split("|").filter((ending) => {
    const alone = new RegExp(`${before}${ending}${after}`, flags);
    return texts.some((text) => alone.test(text));
  });
  const languageOfExtension = met(shared.languageOfExtension);
  const fragments = Object.entries(shared.fragmentExtensions).map(([family, held]) => [family, held.filter((ending) => endings.has(ending))]);
  const languages = new Set([...Object.keys(loaded), ...Object.values(languageOfExtension)]);
  const read = (facts) => Object.fromEntries(READ.flatMap((name) => (facts[name] === undefined ? [] : [[name, facts[name]]])));
  return {
    shared: {
      ...shared,
      ...NOT_READ,
      languageOfExtension,
      familyOfExtension: met(shared.familyOfExtension),
      fragmentExtensions: Object.fromEntries(fragments.filter(([, held]) => held.length > 0)),
      sourceExtension: { source: before + written.join("|") + after, flags },
      ownImportRuleExtensions: shared.ownImportRuleExtensions.filter((ending) => endings.has(ending)),
      externalModulePrefixes: shared.externalModulePrefixes.filter((prefix) => texts.some((text) => text.startsWith(prefix))),
    },
    manifests: Object.fromEntries(Object.entries(manifests).filter(([language]) => languages.has(language)).map(([language, facts]) => [language, read(facts)])),
    loaded: Object.fromEntries(Object.entries(loaded).map(([language, { hasLoaded, calls }]) => [language, { hasLoaded, calls: calls && { has: calls.has, ...(calls.resultApplication && { resultApplication: calls.resultApplication }) } }])),
  };
}

const readWorlds = (ts, worlds) =>
  worlds.map(({ files, packages = [], subProjects = [], ask }) => ({
    analyses: files.map((file) => analysisOf(file, ts.facts.sharedFacts)),
    subProjects: [...subProjects, ...projectsOf(packages)],
    ask,
  }));

/** The questions of each of `worlds`, with their answers alone. */
export const questionsOf = (ts, worlds) => readWorlds(ts, worlds).map((world) => asked(ts, world));

/** The questions of `worlds` with their answers, and the plugin table that they are answered from. */
export function answered(ts, worlds) {
  const read = readWorlds(ts, worlds);
  const languages = new Set(read.flatMap(({ analyses }) => analyses.map((analysis) => analysis.language)));
  return {
    table: ts.facts.pluginFactsTable([...languages].sort()),
    worlds: read.map((world) => ({ files: world.analyses, subProjects: world.subProjects, questions: asked(ts, world) })),
  };
}

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(",\n")}\n]`;

/** One line for each file and each question. */
function printed({ table, worlds }) {
  const world = ({ files, subProjects, questions }) => `{\n"files": ${lines(files)},\n"subProjects": ${lines(subProjects)},\n"questions": ${lines(questions)}\n}`;
  return `{\n"table": ${JSON.stringify(cut(table, worlds))},\n"worlds": [\n${worlds.map(world).join(",\n")}\n]\n}\n`;
}

/** The files with the answers: path, what is there and what the functions say today. */
export async function answerFiles(ts) {
  await ts.registry.ensureLanguagesLoaded(ts.registry.REGISTERED_LANGUAGES);
  const { languages, resolvers } = plugins(ts);
  const files = [{ path: PLUGINS, written: `{\n"languages": ${lines(languages)},\n"resolvers": ${lines(resolvers)}\n}\n` }];
  for (const crate of readdirSync(LINK).sort()) {
    const questions = new URL(`${crate}/tests/cases.mjs`, LINK);
    if (!existsSync(questions)) continue;
    const { worlds } = await import(questions.href);
    files.push({ path: fileURLToPath(new URL(`${crate}/tests/cases.json`, LINK)), written: printed(answered(ts, worlds)) });
  }
  return files.map((file) => ({ ...file, committed: existsSync(file.path) ? readFileSync(file.path, "utf-8") : "" }));
}

/** The modules for a run of its own; the suite has them loaded. */
export async function loadModules() {
  const loaded = Object.entries(MODULES).map(async ([name, path]) => [name, await import(new URL(`../../${path}`, LINK).href)]);
  return Object.fromEntries(await Promise.all(loaded));
}

async function write() {
  for (const { path, written, committed } of await answerFiles(await loadModules())) {
    if (written !== committed) writeFileSync(path, written);
  }
}

// Not awaited: the questions import this module, which has to be done by then.
if (isMain(import.meta.url) && takesTypeScript(import.meta.url)) void write();
