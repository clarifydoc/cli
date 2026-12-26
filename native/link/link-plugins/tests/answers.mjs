/**
 * What the TypeScript functions say that the crates of native/link are ported from. A crate has its questions in
 * `tests/cases.mjs`, over worlds of invented files, and beside them the answers in `cases.json`; `typescript.rs` asks
 * the crates the same. `plugins.json` says which functions each plugin has.
 *
 *   node native/link/link-plugins/tests/answers.mjs     writes them after a change of a plugin, a function or a question
 *
 * A world:     { files: [{ path, language?, project?, package?, pathReferences?, imports?, functions?, classes? }], packages?, ask }
 *              an import is [source, ...names] or the fields of `ImportInfo`, a package [ecosystem, name, root, external?]
 * A question:  [function, ...lists]: it is asked for every combination of one item per list, `FILES` being all files.
 *              The answers come in that order; a file is its number in the world.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LINK = new URL("../../", import.meta.url);
const PLUGINS = fileURLToPath(new URL("plugins.json", import.meta.url));

/** In a question: every file of the world. */
export const FILES = "every file";

/** The two endings that `link-scoring.ts` finds with a pattern of its own (`tryMatch`, `resolveTargetUncached`). */
const COMPILED = /\.(?:mjs|cjs|jsx|js)$/;
const ALIASED = /\.(?:[mc]?[jt]sx?|vue|svelte)$/;

const within = (group, names) => [group, ...names.map((name) => `${group}.${name}`)];
/** The hooks of `link-api`, by their names in the plugins. */
const HOOKS = [
  ...["resolveImport", "resolveImportByFiles", "standardImport", "importedFile", "foreignImportTarget", "childModules", "importBindingNames"],
  ...["importedItemName", "importConfinement", "packageDirectory", "autoloadedFiles", "seesRestrictedMember", "directoryMemberName"],
  ...["typeNamedByReceiver", "beanPropertyReads", "collectionElementOf", "tupleElementsOf", "functionTypeParameters", "parameterInjector"],
  ...["libraryPropertyType", "librarySupertypes", "recordChoice", "grpcServiceOf", "keepUncalledRoutes"],
  ...within("lexicalConstants", ["pathOf", "nesting"]),
  ...within("structuralMatch", ["typeKey", "typeNames", "packagePrivate"]),
  ...within("valueOut", ["takes", "at"]),
  ...within("calls", [
    ...["overloadTypeKey", "refusesArgument", "handedArguments", "valueForm", "valueSupertypes", "libraryAncestors", "isFunctionType"],
    ...["emptyClosurePicks", "resultTypeHint", "bracedListType", "forwardedParameter", "misfitCheckedParam", "parameterBinding"],
    ...["placeholderType", "pointeeConst", "templateArgumentKind", "knownForeignType", "aliasedValue", "libraryMemberResult"],
    ...["libraryStaticResult", "superStartClass", ...within("resultApplication", ["never", "takes"])],
  ]),
];
const inRust = (name) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** The TypeScript modules by the names used here; the suite hands over its own. */
export const MODULES = {
  registry: "src/extractors/registry.ts",
  facts: "src/core/plugin-facts.ts",
  linkScoring: "src/extractors/shared/link-scoring.ts",
  pathUtils: "src/extractors/plugins/shared/path-utils.ts",
  reachability: "src/extractors/plugins/shared/reachability-kit.ts",
  importIndex: "src/core/import-index.ts",
  importDirectories: "src/core/import-directories.ts",
};

/** Per language, in the order of the registry, the hooks and rows of its plugin. */
function plugins({ registry }) {
  const resolvers = [];
  const numberOf = (resolver) => (resolvers.includes(resolver) ? resolvers.indexOf(resolver) : resolvers.push(resolver) - 1);
  const languages = registry.REGISTERED_LANGUAGES.map((language) => {
    const plugin = registry.pluginFor(language);
    const hooks = HOOKS.filter((path) => path.split(".").reduce((held, name) => held?.[name], plugin) !== undefined).map(inRust);
    const packages = (plugin.packageManagers ?? []).filter((manager) => manager.importKey || manager.packageKey);
    return {
      language,
      hooks,
      packages: packages.map((manager) => [manager.ecosystem, !!manager.importKey, !!manager.packageKey]),
      resolvers: (plugin.dispatchResolvers ?? []).map(numberOf),
    };
  });
  return { languages, resolvers: resolvers.map(({ id, languages: of, priority }) => ({ id, languages: of, priority })) };
}

/** A file as the analysis states it, without what no question reads. */
function analysisOf(file, sharedFacts) {
  const ending = file.path.slice(file.path.lastIndexOf(".")).toLowerCase();
  const named = (name) => ({ name });
  return {
    filePath: file.path,
    language: file.language ?? sharedFacts.languageOfExtension[ending] ?? "bash",
    ...(file.project ? { projectId: file.project } : {}),
    ...(file.package ? { packageName: file.package } : {}),
    ...(file.pathReferences ? { pathReferences: file.pathReferences } : {}),
    imports: (file.imports ?? []).map((held) => (Array.isArray(held) ? { source: held[0], specifiers: held.slice(1) } : { specifiers: [], ...held })),
    functions: (file.functions ?? []).map(named),
    classes: (file.classes ?? []).map(named),
  };
}

/** The packages of a world as the sub-projects state them: each on a project of its own. */
const projectsOf = (packages) =>
  packages.map(([ecosystem, name, root, external]) =>
    external ? { root, requiredPackages: [{ ecosystem, name }] } : { root, packageName: name, packageEcosystem: ecosystem });

/** The answers to the questions about one world. */
function asked(ts, { analyses, packages, ask }) {
  const { registry, linkScoring, pathUtils, reachability, importIndex } = ts;
  const paths = analyses.map((analysis) => analysis.filePath);
  const number = new Map(paths.map((path, place) => [path, place]));
  const known = new Set(paths);
  const languageOf = new Map(analyses.map((analysis) => [analysis.filePath, analysis.language]));
  const map = linkScoring.buildFilePathMap(analyses);
  const context = importIndex.importResolveContext(analyses, known, projectsOf(packages));
  const hook = (file, name) => registry.manifestFor(languageOf.get(file))[name];
  const file = (path) => (path == null ? null : (number.get(path) ?? path));
  const functions = {
    resolveTarget: (source, from) => file(linkScoring.resolveTarget(source, from, map)),
    isExternalPackage: linkScoring.isExternalPackage,
    isStandardImport: (from, source) => registry.isStandardImport(from, source, (path) => known.has(path)),
    ownModuleRules: (from) => ts.facts.sharedFacts.ownImportRuleExtensions.has(from.slice(from.lastIndexOf(".")).toLowerCase()),

    resolveImport: (from, source, name) => file(hook(from, "resolveImport")(from, source, name ?? undefined, context)),
    importedItemName: (from, source, name, target) => hook(from, "importedItemName")(from, source, name, target, context),
    importConfinement: (from, source) => hook(from, "importConfinement")(from, source, context),
    childModules: (from) => {
      const held = analyses[number.get(from)];
      return [...hook(from, "childModules")(from, held.imports, known)].map(([name, module]) => [name, file(module)]);
    },
    importedFile: (from, source) => {
      const answer = hook(from, "importedFile")(from, source, context);
      return answer === undefined ? "unknown" : answer === null ? "outside" : (number.get(answer) ?? "not analyzed");
    },
    standardImport: (from, source) => hook(from, "standardImport")(from, source, (path) => known.has(path)),
    foreignImportTarget: (from, source) => {
      const target = hook(from, "foreignImportTarget")(source);
      return target && [target.language, target.type, target.member];
    },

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
  };
  return ask.map(([name, ...lists]) => {
    const of = lists.map((list) => (list === FILES ? paths : list));
    const answers = of.reduce((rows, list) => rows.flatMap((row) => list.map((item) => [...row, item])), [[]]).map((args) => functions[name](...args));
    return { ask: name, of: lists, answers };
  });
}

/** Of the data of all plugins, what the texts of the worlds can meet: a new language then changes no answer here. */
function factsFor({ facts, linkScoring }, worlds) {
  const { sharedFacts } = facts;
  const texts = new Set((JSON.stringify(worlds).match(/"(?:[^"\\]|\\.)*"/g) ?? []).map((text) => JSON.parse(text)));
  const endings = new Set([...texts].map((text) => text.slice(text.lastIndexOf(".")).toLowerCase()));
  const met = (record) => Object.fromEntries(Object.entries(record).filter(([ending]) => endings.has(ending.startsWith(".") ? ending : `.${ending}`)));
  const { source, flags } = sharedFacts.sourceExtension;
  const [, before, alternatives, after] = /^(.*\()([^()]*)(\)\$)$/.exec(source);
  const alone = (ending) => new RegExp(`${before}${ending}${after}`, flags);
  const written = alternatives.split("|").filter((ending) => [...texts].some((text) => alone(ending).test(text)));
  const families = met(Object.fromEntries(sharedFacts.familyOfExtension));
  const fragments = [...sharedFacts.fragmentExtensions].map(([family, held]) => [family, [...held].filter((ending) => endings.has(ending))]);
  const languages = new Set([...worlds.flatMap((world) => world.analyses.map((analysis) => analysis.language)), ...Object.values(met(sharedFacts.languageOfExtension))]);
  const pattern = (regex) => ({ source: regex.source, flags: regex.flags });
  return {
    languageOfExtension: met(sharedFacts.languageOfExtension),
    familyOfExtension: families,
    fragmentExtensions: Object.fromEntries(fragments.filter(([, held]) => held.length > 0)),
    sourceExtension: { source: before + written.join("|") + after, flags },
    externalModulePrefixes: sharedFacts.externalModulePrefixes.filter((prefix) => [...texts].some((text) => text.startsWith(prefix))),
    matchExtensions: linkScoring.MATCH_EXTENSIONS,
    ownImportRuleExtensions: [...sharedFacts.ownImportRuleExtensions].filter((ending) => endings.has(ending)),
    compiledExtension: pattern(COMPILED),
    aliasedExtension: pattern(ALIASED),
    languages: Object.fromEntries([...languages].sort().map((language) => {
      const { partialPrefix, platformSuffixes, importsDeclaredPackages } = facts.factsFor(language);
      return [language, { partialPrefix, platformSuffixes, importsDeclaredPackages }];
    })),
  };
}

/** The questions of `worlds` with their answers, and the data of the plugins that they are answered from. */
export function answered(ts, worlds) {
  const read = worlds.map(({ files, packages = [], ask }) => ({ analyses: files.map((file) => analysisOf(file, ts.facts.sharedFacts)), packages, ask }));
  // The crates get the packages as core lists them.
  const listed = (packages) => [...ts.importDirectories.packageRootsOf(projectsOf(packages))].flatMap(([ecosystem, held]) =>
    held.map(({ name, root, external }) => [ecosystem, name, root, ...(external ? [true] : [])]));
  return { facts: factsFor(ts, read), worlds: read.map((world) => ({ files: world.analyses, packages: listed(world.packages), questions: asked(ts, world) })) };
}

/** One line for each file and each question. */
function printed({ facts, worlds }) {
  const lines = (name, held, last) => `"${name}": [\n${held.map((item) => JSON.stringify(item)).join(",\n")}\n]${last ? "" : ",\n"}`;
  const world = ({ files, packages, questions }) => `{\n${lines("files", files)}${lines("packages", packages)}${lines("questions", questions, true)}\n}`;
  return `{\n"facts": ${JSON.stringify(facts)},\n"worlds": [\n${worlds.map(world).join(",\n")}\n]\n}\n`;
}

/** The files with the answers: path, what is there and what the functions say today. */
export async function answerFiles(ts) {
  await ts.registry.ensureLanguagesLoaded(ts.registry.REGISTERED_LANGUAGES);
  const { languages, resolvers } = plugins(ts);
  const lines = (items) => items.map((item) => JSON.stringify(item)).join(",\n");
  const files = [{ path: PLUGINS, written: `{\n"languages": [\n${lines(languages)}\n],\n"resolvers": [\n${lines(resolvers)}\n]\n}\n` }];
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

/** Runs the script `path` again in a Node that takes TypeScript, unless this one does. */
export function takesTypeScript(path) {
  if (process.execArgv.includes("--experimental-transform-types")) return true;
  const register = new URL("../../scripts/lib/ts-register.mjs", LINK).href;
  const flags = ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "--import", register];
  execFileSync(process.execPath, [...flags, path, ...process.argv.slice(2)], { stdio: "inherit" });
  return false;
}

async function write() {
  for (const { path, written, committed } of await answerFiles(await loadModules())) {
    if (written !== committed) writeFileSync(path, written);
  }
}

// Not awaited: the questions import this module, which has to be done by then.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && takesTypeScript(process.argv[1])) void write();
