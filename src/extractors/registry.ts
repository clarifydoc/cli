import type { Language, PackageCategory, PackageEcosystem } from "../types/analysis.js";
import type {
  CompilationDatabaseSpec,
  LanguagePluginMeta,
  LanguagePluginManifest,
  PreprocessContext,
  PreprocessOutcome,
  PackageManagerSpec,
  ProjectMarkerSpec,
  ConfigSourceSpec,
  ProxySourceSpec,
  ServiceConfigSpec,
  LanguageComplexitySpec,
  LanguageControlFlowSpec,
  LanguageRegexControlFlowSpec,
  SecurityRule,
  AstExtractorHooks,
  FrameworkRule,
  MigrationFileRule,
} from "../types/language-plugin.js";
import type { RegexLangSpec } from "./plugins/shared/regex-base.js";
import { escapeRegex } from "./plugins/shared/path-utils.js";
import { KNOWN_CODE_EXTENSIONS } from "./shared/known-code-extensions.js";
import { registerBuiltinTypes } from "./shared/builtin-types.js";
import { registerLibraryTypeFacts, registerNestedTypePaths, registerOwnerPathTypes, registerTransparentTypeWrappers, registerTupleElements } from "./shared/type-parser.js";
import { registerCallPatterns } from "./shared/call-patterns.js";
import { registerCallExtraction } from "./shared/call-graph.js";
import { registerLinkScoringData } from "./shared/link-scoring.js";
import { registerExtensionFamilies, registerFragmentExtensions } from "./plugins/shared/path-utils.js";
import { registerGrammar } from "../parsers/parser-manager.js";

// The language plugin registry: the one place core asks about a language (core never names one).
//
// Two tiers. The STATIC tier is every plugin's `manifest.ts` (`LanguagePluginManifest`), imported EAGERLY: extensions,
// `family`, parsing kind, grammar location, test-file patterns, external prefixes and roots, builtin members, framework
// rules, `activationFiles`, `projectMarkers`, `dispatchLanguages`, `docComments`, `packageManagers`/`packageEcosystems`/
// `importPackageNames`. The module-scope constants below (`EXTENSION_TO_LANGUAGE`, `ALL_EXTERNAL_MODULE_PREFIXES`,
// `ALL_BUILTIN_MEMBERS`, `FRAMEWORK_RULES`, `PACKAGE_MANAGERS`, `testFilePatternsFor`, `inferFileFrameworks`, …) are
// built from them. Manifests are leaf modules (types, the plugin's `frameworks.ts` and `package-manifests.ts`, leaf
// rules); static data a tool reads on demand — the MCP server loads no plugin until it analyzes — belongs there, never
// on the meta, and each meta spreads its manifest so a static field has one source. Known-package tables answer by
// ecosystem: an import is classified only by the plugins sharing a registry with the importing language
// (`importPackageScopeOf`), a declared package by those of its own (`ecosystemPackageScopeOf`).
//
// The LAZY tier is each `meta.ts` (`LanguagePluginMeta`) behind the `LOADERS` thunk map of dynamic imports (one chunk per
// plugin under tsdown's code splitting). The analyzer awaits `ensureLanguagesLoaded` after discovery with the discovered
// languages, the `ACTIVATION_FILE_LANGUAGES` hits (go.mod → go) and the `dispatchLanguages` couplings (VB needs C#'s UI
// bridge); `analyzeFile` self-activates per file as a safety net; vitest loads everything through `src/test-setup.ts`.
// `pluginFor` THROWS for a registered but unloaded language. Lazy accessors: `pluginFor`, `astHooksFor`,
// `complexityFor`, `regexSpecFor`, `securityRulesFor`, `classifyKnownPackage` (rebuilt from the loaded metas in manifest
// order; the analyzer passes the languages it loaded as `scope`, so a process that analyzed another repository first
// classifies this one's packages the same), `allPluginMetas`.
//
// The registry pushes data into the leaf modules plugin code itself imports (`shared/builtin-types.ts`,
// `shared/call-patterns.ts`, `shared/link-scoring.ts`, `shared/call-graph.ts` hooks): those must NOT import the
// registry — plugin code imports them and the registry imports the metas, so a static import back closes an ESM cycle
// and TDZs plugin classes. Metas are leaf modules too: types, their own plugin code and leaf shared helpers, never
// core or the registry. Adding a language means registering its manifest in `ALL_MANIFESTS` and its meta in `LOADERS`.

// ─── Static tier: plugin manifests (eager, cheap) ─────────────────────────
// Each plugin's manifest.ts is a leaf module carrying only pure data —
// extensions, grammar locations, framework rules, import-resolution string
// lists. The heavy plugin bodies (meta.ts and everything they import) load
// lazily via the thunk map below.

import { typescriptManifest, javascriptManifest } from "./plugins/javascript/manifest.js";
import { csharpManifest } from "./plugins/csharp/manifest.js";
import { pythonManifest } from "./plugins/python/manifest.js";
import { javaManifest, kotlinManifest } from "./plugins/java-kotlin/manifest.js";
import { pascalManifest, dfmManifest } from "./plugins/pascal/manifest.js";
import { phpManifest } from "./plugins/php/manifest.js";
import { goManifest } from "./plugins/go/manifest.js";
import { rustManifest } from "./plugins/rust/manifest.js";
import { rubyManifest } from "./plugins/ruby/manifest.js";
import { swiftManifest } from "./plugins/swift/manifest.js";
import { luaManifest } from "./plugins/lua/manifest.js";
import { scalaManifest } from "./plugins/scala/manifest.js";
import { perlManifest } from "./plugins/perl/manifest.js";
import { vbManifest } from "./plugins/vb/manifest.js";
import { sqlManifest } from "./plugins/sql/manifest.js";
import { cManifest } from "./plugins/c/manifest.js";
import { cppManifest } from "./plugins/cpp/manifest.js";
import { prismaManifest } from "./plugins/prisma/manifest.js";
import { dartManifest } from "./plugins/dart/manifest.js";
import { elixirManifest } from "./plugins/elixir/manifest.js";
import { erlangManifest } from "./plugins/erlang/manifest.js";
import { objcManifest } from "./plugins/objc/manifest.js";
import { haskellManifest } from "./plugins/haskell/manifest.js";
import { clojureManifest } from "./plugins/clojure/manifest.js";
import { blazorManifest } from "./plugins/blazor/manifest.js";
import { htmlManifest } from "./plugins/html/manifest.js";
import { erbManifest } from "./plugins/erb/manifest.js";
import { heexManifest } from "./plugins/heex/manifest.js";
import { ejsManifest, freemarkerManifest, gotemplateManifest, handlebarsManifest, liquidManifest, razorManifest, velocityManifest } from "./plugins/templates/manifest.js";
import { qmlManifest } from "./plugins/qml/manifest.js";
import { qtuiManifest } from "./plugins/qtui/manifest.js";
import { xamlManifest } from "./plugins/xaml/manifest.js";
import { jspManifest } from "./plugins/jsp/manifest.js";
import { springxmlManifest } from "./plugins/springxml/manifest.js";
import { jsightManifest } from "./plugins/jsight/manifest.js";
import { serverlessManifest } from "./plugins/serverless/manifest.js";
import { coredataManifest } from "./plugins/coredata/manifest.js";
import { storyboardManifest } from "./plugins/storyboard/manifest.js";
import { terraformManifest } from "./plugins/terraform/manifest.js";
import { protobufManifest } from "./plugins/protobuf/manifest.js";
import { thriftManifest } from "./plugins/thrift/manifest.js";
import { openapiManifest } from "./plugins/openapi/manifest.js";
import { graphqlManifest } from "./plugins/graphql/manifest.js";
import { wsdlManifest } from "./plugins/wsdl/manifest.js";
import { groovyManifest } from "./plugins/groovy/manifest.js";
import { powershellManifest } from "./plugins/powershell/manifest.js";
import { bashManifest } from "./plugins/bash/manifest.js";
import { batchManifest } from "./plugins/batch/manifest.js";
import { fsharpManifest } from "./plugins/fsharp/manifest.js";
import { coffeeManifest } from "./plugins/coffeescript/manifest.js";
import { rManifest } from "./plugins/r/manifest.js";
import { juliaManifest } from "./plugins/julia/manifest.js";
import { crystalManifest } from "./plugins/crystal/manifest.js";
import { zigManifest } from "./plugins/zig/manifest.js";
import { ocamlManifest } from "./plugins/ocaml/manifest.js";
import { rakuManifest } from "./plugins/raku/manifest.js";
import { commonLispManifest, racketManifest, schemeManifest } from "./plugins/lisp/manifest.js";
import { haxeManifest } from "./plugins/haxe/manifest.js";
import { mojoManifest } from "./plugins/mojo/manifest.js";
import { lessManifest, sassManifest, scssManifest } from "./plugins/stylesheet/manifest.js";
import { autohotkeyManifest } from "./plugins/autohotkey/manifest.js";
import { autoitManifest } from "./plugins/autoit/manifest.js";
import { applescriptManifest } from "./plugins/applescript/manifest.js";
import { nimManifest } from "./plugins/nim/manifest.js";
import { tclManifest } from "./plugins/tcl/manifest.js";
import { nixManifest } from "./plugins/nix/manifest.js";
import { gdscriptManifest } from "./plugins/gdscript/manifest.js";
import { robotManifest } from "./plugins/robot/manifest.js";
import { systemverilogManifest } from "./plugins/systemverilog/manifest.js";
import { solidityManifest } from "./plugins/solidity/manifest.js";
import { elmManifest } from "./plugins/elm/manifest.js";
import { cobolManifest } from "./plugins/cobol/manifest.js";
import { jclManifest } from "./plugins/jcl/manifest.js";
import { bmsManifest } from "./plugins/bms/manifest.js";
import { dManifest } from "./plugins/dlang/manifest.js";
import { vManifest } from "./plugins/vlang/manifest.js";
import { fortranManifest } from "./plugins/fortran/manifest.js";
import { apexManifest } from "./plugins/apex/manifest.js";
import { sfmarkupManifest } from "./plugins/sfmarkup/manifest.js";

/** All plugin manifests, in registration order (order is observable — keep stable). */
const ALL_MANIFESTS: readonly LanguagePluginManifest[] = [
  typescriptManifest, javascriptManifest,
  csharpManifest, pythonManifest,
  javaManifest, kotlinManifest,
  pascalManifest, dfmManifest,
  phpManifest,
  goManifest, rustManifest, rubyManifest, swiftManifest, luaManifest, scalaManifest, perlManifest,
  vbManifest, sqlManifest, cManifest, cppManifest, prismaManifest, dartManifest, elixirManifest, erlangManifest, objcManifest,
  haskellManifest, clojureManifest, blazorManifest, htmlManifest, erbManifest, heexManifest, handlebarsManifest, liquidManifest, velocityManifest, razorManifest, gotemplateManifest, freemarkerManifest, ejsManifest, qmlManifest, qtuiManifest, xamlManifest,
  jspManifest, springxmlManifest, jsightManifest, serverlessManifest, coredataManifest, storyboardManifest, terraformManifest, protobufManifest, thriftManifest,
  openapiManifest, graphqlManifest, wsdlManifest,
  groovyManifest,
  powershellManifest,
  bashManifest,
  batchManifest,
  fsharpManifest,
  coffeeManifest,
  rManifest,
  juliaManifest,
  crystalManifest,
  zigManifest,
  ocamlManifest,
  rakuManifest,
  racketManifest,
  schemeManifest,
  commonLispManifest,
  haxeManifest,
  mojoManifest,
  scssManifest,
  sassManifest,
  lessManifest,
  autohotkeyManifest,
  autoitManifest,
  applescriptManifest,
  nimManifest,
  tclManifest,
  nixManifest,
  gdscriptManifest,
  robotManifest,
  systemverilogManifest,
  solidityManifest,
  elmManifest,
  cobolManifest,
  jclManifest,
  bmsManifest,
  dManifest,
  vManifest,
  fortranManifest,
  apexManifest,
  sfmarkupManifest,
];

const MANIFEST_BY_LANGUAGE = new Map<Language, LanguagePluginManifest>();
for (const manifest of ALL_MANIFESTS) {
  MANIFEST_BY_LANGUAGE.set(manifest.language, manifest);
  registerGrammar(manifest.language, manifest.grammar);
}

/** Every language a plugin registers, in registration order. */
export const REGISTERED_LANGUAGES: readonly Language[] = ALL_MANIFESTS.map((m) => m.language);

/** Manifest for a language (static data — always available, no load needed). */
export function manifestFor(language: Language): LanguagePluginManifest | undefined {
  return MANIFEST_BY_LANGUAGE.get(language);
}

// ─── Lazy tier: plugin metas behind a static thunk map ────────────────────
// One loader per plugin DIRECTORY (family plugins load all member metas at
// once). The thunks are statically analyzable so bundlers (tsdown/rolldown with
// ESM code splitting) emit one lazy chunk per plugin.

interface PluginLoader {
  readonly languages: readonly Language[];
  readonly load: () => Promise<readonly LanguagePluginMeta[]>;
}

const LOADERS: readonly PluginLoader[] = [
  { languages: ["typescript", "javascript"], load: () => import("./plugins/javascript/meta.js").then((m) => [m.typescriptMeta, m.javascriptMeta]) },
  { languages: ["csharp"], load: () => import("./plugins/csharp/meta.js").then((m) => [m.csharpMeta]) },
  { languages: ["python"], load: () => import("./plugins/python/meta.js").then((m) => [m.pythonMeta]) },
  { languages: ["java", "kotlin"], load: () => import("./plugins/java-kotlin/meta.js").then((m) => [m.javaMeta, m.kotlinMeta]) },
  { languages: ["pascal", "dfm"], load: () => import("./plugins/pascal/meta.js").then((m) => [m.pascalMeta, m.dfmMeta]) },
  { languages: ["php"], load: () => import("./plugins/php/meta.js").then((m) => [m.phpMeta]) },
  { languages: ["go"], load: () => import("./plugins/go/meta.js").then((m) => [m.goMeta]) },
  { languages: ["rust"], load: () => import("./plugins/rust/meta.js").then((m) => [m.rustMeta]) },
  { languages: ["ruby"], load: () => import("./plugins/ruby/meta.js").then((m) => [m.rubyMeta]) },
  { languages: ["swift"], load: () => import("./plugins/swift/meta.js").then((m) => [m.swiftMeta]) },
  { languages: ["lua"], load: () => import("./plugins/lua/meta.js").then((m) => [m.luaMeta]) },
  { languages: ["scala"], load: () => import("./plugins/scala/meta.js").then((m) => [m.scalaMeta]) },
  { languages: ["perl"], load: () => import("./plugins/perl/meta.js").then((m) => [m.perlMeta]) },
  { languages: ["vb"], load: () => import("./plugins/vb/meta.js").then((m) => [m.vbMeta]) },
  { languages: ["sql"], load: () => import("./plugins/sql/meta.js").then((m) => [m.sqlMeta]) },
  { languages: ["c"], load: () => import("./plugins/c/meta.js").then((m) => [m.cMeta]) },
  { languages: ["cpp"], load: () => import("./plugins/cpp/meta.js").then((m) => [m.cppMeta]) },
  { languages: ["prisma"], load: () => import("./plugins/prisma/meta.js").then((m) => [m.prismaMeta]) },
  { languages: ["dart"], load: () => import("./plugins/dart/meta.js").then((m) => [m.dartMeta]) },
  { languages: ["elixir"], load: () => import("./plugins/elixir/meta.js").then((m) => [m.elixirMeta]) },
  { languages: ["erlang"], load: () => import("./plugins/erlang/meta.js").then((m) => [m.erlangMeta]) },
  { languages: ["objc"], load: () => import("./plugins/objc/meta.js").then((m) => [m.objcMeta]) },
  { languages: ["haskell"], load: () => import("./plugins/haskell/meta.js").then((m) => [m.haskellMeta]) },
  { languages: ["clojure"], load: () => import("./plugins/clojure/meta.js").then((m) => [m.clojureMeta]) },
  { languages: ["blazor"], load: () => import("./plugins/blazor/meta.js").then((m) => [m.blazorMeta]) },
  { languages: ["html"], load: () => import("./plugins/html/meta.js").then((m) => [m.htmlMeta]) },
  { languages: ["erb"], load: () => import("./plugins/erb/meta.js").then((m) => [m.erbMeta]) },
  { languages: ["heex"], load: () => import("./plugins/heex/meta.js").then((m) => [m.heexMeta]) },
  { languages: ["handlebars", "liquid", "velocity", "razor", "gotemplate", "freemarker", "ejs"], load: () => import("./plugins/templates/meta.js").then((m) => [m.handlebarsMeta, m.liquidMeta, m.velocityMeta, m.razorMeta, m.gotemplateMeta, m.freemarkerMeta, m.ejsMeta]) },
  { languages: ["qml"], load: () => import("./plugins/qml/meta.js").then((m) => [m.qmlMeta]) },
  { languages: ["qtui"], load: () => import("./plugins/qtui/meta.js").then((m) => [m.qtuiMeta]) },
  { languages: ["xaml"], load: () => import("./plugins/xaml/meta.js").then((m) => [m.xamlMeta]) },
  { languages: ["jsp"], load: () => import("./plugins/jsp/meta.js").then((m) => [m.jspMeta]) },
  { languages: ["springxml"], load: () => import("./plugins/springxml/meta.js").then((m) => [m.springxmlMeta]) },
  { languages: ["jsight"], load: () => import("./plugins/jsight/meta.js").then((m) => [m.jsightMeta]) },
  { languages: ["serverless"], load: () => import("./plugins/serverless/meta.js").then((m) => [m.serverlessMeta]) },
  { languages: ["coredata"], load: () => import("./plugins/coredata/meta.js").then((m) => [m.coredataMeta]) },
  { languages: ["storyboard"], load: () => import("./plugins/storyboard/meta.js").then((m) => [m.storyboardMeta]) },
  { languages: ["terraform"], load: () => import("./plugins/terraform/meta.js").then((m) => [m.terraformMeta]) },
  { languages: ["protobuf"], load: () => import("./plugins/protobuf/meta.js").then((m) => [m.protobufMeta]) },
  { languages: ["thrift"], load: () => import("./plugins/thrift/meta.js").then((m) => [m.thriftMeta]) },
  { languages: ["openapi"], load: () => import("./plugins/openapi/meta.js").then((m) => [m.openapiMeta]) },
  { languages: ["graphql"], load: () => import("./plugins/graphql/meta.js").then((m) => [m.graphqlMeta]) },
  { languages: ["wsdl"], load: () => import("./plugins/wsdl/meta.js").then((m) => [m.wsdlMeta]) },
  { languages: ["groovy"], load: () => import("./plugins/groovy/meta.js").then((m) => [m.groovyMeta]) },
  { languages: ["powershell"], load: () => import("./plugins/powershell/meta.js").then((m) => [m.powershellMeta]) },
  { languages: ["bash"], load: () => import("./plugins/bash/meta.js").then((m) => [m.bashMeta]) },
  { languages: ["batch"], load: () => import("./plugins/batch/meta.js").then((m) => [m.batchMeta]) },
  { languages: ["fsharp"], load: () => import("./plugins/fsharp/meta.js").then((m) => [m.fsharpMeta]) },
  { languages: ["coffeescript"], load: () => import("./plugins/coffeescript/meta.js").then((m) => [m.coffeeMeta]) },
  { languages: ["r"], load: () => import("./plugins/r/meta.js").then((m) => [m.rMeta]) },
  { languages: ["julia"], load: () => import("./plugins/julia/meta.js").then((m) => [m.juliaMeta]) },
  { languages: ["crystal"], load: () => import("./plugins/crystal/meta.js").then((m) => [m.crystalMeta]) },
  { languages: ["zig"], load: () => import("./plugins/zig/meta.js").then((m) => [m.zigMeta]) },
  { languages: ["ocaml"], load: () => import("./plugins/ocaml/meta.js").then((m) => [m.ocamlMeta]) },
  { languages: ["raku"], load: () => import("./plugins/raku/meta.js").then((m) => [m.rakuMeta]) },
  { languages: ["racket", "scheme", "commonlisp"], load: () => import("./plugins/lisp/meta.js").then((m) => [m.racketMeta, m.schemeMeta, m.commonLispMeta]) },
  { languages: ["haxe"], load: () => import("./plugins/haxe/meta.js").then((m) => [m.haxeMeta]) },
  { languages: ["mojo"], load: () => import("./plugins/mojo/meta.js").then((m) => [m.mojoMeta]) },
  { languages: ["scss", "sass", "less"], load: () => import("./plugins/stylesheet/meta.js").then((m) => [m.scssMeta, m.sassMeta, m.lessMeta]) },
  { languages: ["autohotkey"], load: () => import("./plugins/autohotkey/meta.js").then((m) => [m.autohotkeyMeta]) },
  { languages: ["autoit"], load: () => import("./plugins/autoit/meta.js").then((m) => [m.autoitMeta]) },
  { languages: ["applescript"], load: () => import("./plugins/applescript/meta.js").then((m) => [m.applescriptMeta]) },
  { languages: ["tcl"], load: () => import("./plugins/tcl/meta.js").then((m) => [m.tclMeta]) },
  { languages: ["nix"], load: () => import("./plugins/nix/meta.js").then((m) => [m.nixMeta]) },
  { languages: ["systemverilog"], load: () => import("./plugins/systemverilog/meta.js").then((m) => [m.systemverilogMeta]) },
  { languages: ["robot"], load: () => import("./plugins/robot/meta.js").then((m) => [m.robotMeta]) },
  { languages: ["gdscript"], load: () => import("./plugins/gdscript/meta.js").then((m) => [m.gdscriptMeta]) },
  { languages: ["solidity"], load: () => import("./plugins/solidity/meta.js").then((m) => [m.solidityMeta]) },
  { languages: ["elm"], load: () => import("./plugins/elm/meta.js").then((m) => [m.elmMeta]) },
  { languages: ["cobol"], load: () => import("./plugins/cobol/meta.js").then((m) => [m.cobolMeta]) },
  { languages: ["jcl"], load: () => import("./plugins/jcl/meta.js").then((m) => [m.jclMeta]) },
  { languages: ["bms"], load: () => import("./plugins/bms/meta.js").then((m) => [m.bmsMeta]) },
  { languages: ["nim"], load: () => import("./plugins/nim/meta.js").then((m) => [m.nimMeta]) },
  { languages: ["dlang"], load: () => import("./plugins/dlang/meta.js").then((m) => [m.dMeta]) },
  { languages: ["vlang"], load: () => import("./plugins/vlang/meta.js").then((m) => [m.vMeta]) },
  { languages: ["fortran"], load: () => import("./plugins/fortran/meta.js").then((m) => [m.fortranMeta]) },
  { languages: ["apex"], load: () => import("./plugins/apex/meta.js").then((m) => [m.apexMeta]) },
  { languages: ["sfmarkup"], load: () => import("./plugins/sfmarkup/meta.js").then((m) => [m.sfmarkupMeta]) },
];

const LOADER_BY_LANGUAGE = new Map<Language, PluginLoader>();
for (const loader of LOADERS) {
  for (const lang of loader.languages) LOADER_BY_LANGUAGE.set(lang, loader);
}

/**
 * language → loaders of OTHER plugins whose dispatch resolvers act on it
 * (`manifest.dispatchLanguages`). Requesting "vb" must also load csharp so
 * its UI-bridge resolver runs — matching the eager-registry behavior where
 * every resolver saw every project.
 */
const DISPATCH_COUPLED_LOADERS = new Map<Language, PluginLoader[]>();
for (const manifest of ALL_MANIFESTS) {
  for (const lang of manifest.dispatchLanguages ?? []) {
    const owner = LOADER_BY_LANGUAGE.get(manifest.language);
    if (!owner) continue;
    if (!DISPATCH_COUPLED_LOADERS.has(lang)) DISPATCH_COUPLED_LOADERS.set(lang, []);
    DISPATCH_COUPLED_LOADERS.get(lang)!.push(owner);
  }
}

const BY_LANGUAGE = new Map<Language, LanguagePluginMeta>();
const loadedLoaders = new Set<PluginLoader>();
const inflight = new Map<PluginLoader, Promise<void>>();

/** Fold one just-loaded meta into the per-language lookups and push registrations. */
function registerMeta(meta: LanguagePluginMeta): void {
  BY_LANGUAGE.set(meta.language, meta);
  if (meta.builtinTypes) registerBuiltinTypes(meta.language, meta.builtinTypes);
  registerTransparentTypeWrappers(meta.language, meta.transparentTypeWrappers);
  registerLibraryTypeFacts(meta.language, meta.peeledTypeWrappers, meta.typeOperators, meta.computedTypeText);
  registerNestedTypePaths(meta.language, meta.nestedTypePaths, meta.nestedTypeSeparator);
  registerTupleElements(meta.language, meta.tupleElementsOf);
  registerOwnerPathTypes(meta.language, meta.ownerPathTypes, meta.ownerPathNamespaces);
  registerCallPatterns(meta.language, meta.apiCallRoots, meta.dbCallRoots, meta.dbRootTypes);
  registerCallExtraction(meta.language, meta.calls);
  if (meta.securityRules && meta.securityRules.length > 0) {
    SECURITY_RULES_BY_LANGUAGE.set(meta.language, [...meta.securityRules].sort((a, b) => a.priority - b.priority));
  }
  knownPackagesDirty = true;
}

/**
 * Lazily load the plugin bodies for the given languages (idempotent, safe to
 * call concurrently). Languages without a registered plugin are ignored.
 * Family plugins load all member metas together. Call this after file
 * discovery with the project's language set (plus `ACTIVATION_FILE_LANGUAGES`
 * hits) — every synchronous accessor below assumes the language was loaded.
 */
export async function ensureLanguagesLoaded(languages: Iterable<Language>): Promise<void> {
  const wanted = new Set<PluginLoader>();
  for (const lang of languages) {
    const loader = LOADER_BY_LANGUAGE.get(lang);
    if (loader) wanted.add(loader);
    for (const coupled of DISPATCH_COUPLED_LOADERS.get(lang) ?? []) wanted.add(coupled);
  }

  const pending: Promise<void>[] = [];
  for (const loader of wanted) {
    if (loadedLoaders.has(loader)) continue;
    let p = inflight.get(loader);
    if (!p) {
      p = loader.load().then((metas) => {
        for (const meta of metas) registerMeta(meta);
        loadedLoaders.add(loader);
        inflight.delete(loader);
      });
      inflight.set(loader, p);
    }
    pending.push(p);
  }
  if (pending.length > 0) await Promise.all(pending);
}

/** Load every registered plugin (tests, and tools that can see any language). */
export async function loadAllPlugins(): Promise<void> {
  await ensureLanguagesLoaded(MANIFEST_BY_LANGUAGE.keys());
}

/**
 * Root-level build-manifest filename → languages it activates (`go.mod` → go),
 * aggregated from every plugin manifest's `activationFiles`. The analyzer
 * checks these at the project root and each sub-project root so a plugin's
 * `knownPackages` participate in the dependency inventory even when no source
 * file of the language was discovered.
 */
export const ACTIVATION_FILE_LANGUAGES: ReadonlyMap<string, readonly Language[]> = (() => {
  const map = new Map<string, Language[]>();
  for (const manifest of ALL_MANIFESTS) {
    for (const file of manifest.activationFiles ?? []) {
      if (!map.has(file)) map.set(file, []);
      map.get(file)!.push(manifest.language);
    }
  }
  return map;
})();

/**
 * Extension-less source-file basename → language (`routes` → scala), from
 * every manifest's `namedFiles`. Discovery adds a glob per entry and the
 * language lookup consults it before the extension table.
 */
export const NAMED_FILE_LANGUAGE: ReadonlyMap<string, Language> =
  claimTable(ALL_MANIFESTS, (m) => m.namedFiles ?? [], "Named file");

const ADOPTER_BY_SUFFIX: ReadonlyMap<string, Language> = claimTable(ALL_MANIFESTS, (m) => m.adoptsSuffixes ?? [], "Adopted suffix");

/** What one fragment extension is claimed for: the reading language, its family and how that family spells an include. */
export interface FragmentClaim {
  language: Language;
  family: string;
  includes(text: string, extension: string): readonly string[];
  dataOnly: boolean;
}

/**
 * Fragment extensions (`includedFragments`) by extension: the language that reads such a file once a file of its family
 * includes it, and how that family spells an include. One claim per extension (`claimTable` throws on a second).
 */
export const FRAGMENT_CLAIMS: ReadonlyMap<string, FragmentClaim> = (() => {
  const owners = claimTable(ALL_MANIFESTS, (m) => m.includedFragments?.extensions ?? [], "Fragment extension");
  const out = new Map<string, FragmentClaim>();
  for (const manifest of ALL_MANIFESTS) {
    const spec = manifest.includedFragments;
    if (!spec) continue;
    if (!manifest.family) throw new Error(`${manifest.language} declares includedFragments without a family`);
    const dataOnly = new Set((spec.dataOnly ?? []).map((e) => e.toLowerCase()));
    for (const ext of spec.extensions) {
      const key = ext.toLowerCase();
      if (owners.get(key) === manifest.language) out.set(key, { language: manifest.language, family: manifest.family, includes: spec.includes, dataOnly: dataOnly.has(key) });
    }
  }
  return out;
})();

/** The language whose plugin may adopt a file by its path suffix (`.cls` → apex), when it is not that language's own file. */
function adopterOf(relativePath: string, owner: Language): Language | undefined {
  const lower = relativePath.toLowerCase();
  for (const [suffix, language] of ADOPTER_BY_SUFFIX) if (language !== owner && lower.endsWith(suffix)) return language;
  return undefined;
}

/** Whether `preprocessFile` has anything to ask about this file (so a caller reads it only then). */
export function preprocessApplies(language: Language, relativePath: string): boolean {
  return adopterOf(relativePath, language) !== undefined || pluginFor(language)?.preprocess !== undefined;
}

/**
 * What a file's plugin makes of its content before it is read: a plugin that adopts the file's suffix is asked first
 * (loaded on that first file), then the owner's own `preprocess`.
 */
export async function preprocessFile(
  language: Language,
  rawSource: string,
  relativePath: string,
  context?: PreprocessContext,
): Promise<PreprocessOutcome | { skip: string } | null> {
  const adopter = adopterOf(relativePath, language);
  if (adopter) {
    await ensureLanguagesLoaded([adopter]);
    const adopted = pluginFor(adopter)?.adopt?.(rawSource, relativePath);
    if (adopted) return adopted;
  }
  return pluginFor(language)?.preprocess?.(rawSource, relativePath, context) ?? null;
}

/**
 * Build the shebang-interpreter list, refusing a second claim on any name a
 * manifest declares in `shebangInterpreterNames` (`claimTable` for interpreters).
 */
export function claimShebangInterpreters(
  manifests: readonly LanguagePluginManifest[],
): ReadonlyArray<{ language: Language; pattern: RegExp }> {
  const withPattern = manifests.filter((m) => m.shebangInterpreter);
  for (const m of withPattern) {
    if (!m.shebangInterpreterNames?.length) throw new Error(`${m.language} declares shebangInterpreter without shebangInterpreterNames`);
    // A declared name its own pattern does not match is a stale list.
    for (const n of m.shebangInterpreterNames) {
      if (!m.shebangInterpreter!.test(n)) throw new Error(`${m.language} shebangInterpreterNames "${n}" does not match its shebangInterpreter`);
    }
  }
  claimTable(withPattern, (m) => m.shebangInterpreterNames ?? [], "Shebang interpreter");
  return withPattern.map((m) => ({ language: m.language, pattern: m.shebangInterpreter! }));
}

/** The interpreters of extension-less scripts, by language (`shebangInterpreter`). */
export const SHEBANG_INTERPRETERS: ReadonlyArray<{ language: Language; pattern: RegExp }> =
  claimShebangInterpreters(ALL_MANIFESTS);

/** Languages that run only in a client and serve no endpoint (`clientOnly`). */
export const CLIENT_ONLY_LANGUAGES: ReadonlySet<Language> = new Set(ALL_MANIFESTS.filter((m) => m.clientOnly).map((m) => m.language));

/** The folders, besides the usual script ones, where an extension-less script is read (`shebangScriptDirs`). */
export const SHEBANG_EXTRA_SCRIPT_DIRS: readonly string[] = [...new Set(ALL_MANIFESTS.flatMap((m) => m.shebangScriptDirs ?? []))].sort();

/**
 * Path-scoped extension claims (`pathScopedExtensions`): glob patterns for
 * discovery and a matcher for `getLanguageForFile`. Keys are unique per
 * extension + under-directory (two plugins may not both claim `.md` under
 * `pages`).
 */
export const PATH_SCOPED_EXTENSIONS: ReadonlyArray<{
  language: Language;
  extension: string;
  /** Path segment that must appear (`pages` → `(^|/)pages/`). */
  under: string;
  /** The manifest text the project must have (see `packageJsonMatches`). */
  packageJsonMatches?: RegExp;
  /** Discovery glob: every file of that extension below a `pages` directory. */
  glob: string;
}> = (() => {
  const out: Array<{ language: Language; extension: string; under: string; glob: string; packageJsonMatches?: RegExp }> = [];
  const seen = new Map<string, Language>();
  for (const manifest of ALL_MANIFESTS) {
    for (const rule of manifest.pathScopedExtensions ?? []) {
      for (const rawExt of rule.extensions) {
        const extension = rawExt.toLowerCase();
        for (const under of rule.under) {
          const key = `${extension}\0${under.toLowerCase()}`;
          const owner = seen.get(key);
          if (owner && owner !== manifest.language) {
            throw new Error(
              `Path-scoped extension "${rawExt}" under "${under}" claimed by both ${owner} and ${manifest.language}`,
            );
          }
          seen.set(key, manifest.language);
          out.push({
            language: manifest.language,
            extension,
            under,
            glob: `**/${under}/**/*${extension}`,
            ...(rule.packageJsonMatches ? { packageJsonMatches: rule.packageJsonMatches } : {}),
          });
        }
      }
    }
  }
  return out;
})();

/** Language → the prefix its partials carry (`_` for Sass). See `LanguagePluginManifest.partialPrefix`. */
export const PARTIAL_PREFIX_BY_LANGUAGE: ReadonlyMap<string, string> = new Map(
  ALL_MANIFESTS.filter((m) => m.partialPrefix).map((m) => [m.language, m.partialPrefix!]),
);

/** Language → its platform infixes (`.ios`, `.android`). See `LanguagePluginManifest.platformSuffixes`. */
export const PLATFORM_SUFFIXES_BY_LANGUAGE: ReadonlyMap<string, readonly string[]> = new Map(
  ALL_MANIFESTS.filter((m) => m.platformSuffixes?.length).map((m) => [m.language, m.platformSuffixes!]),
);

/** Languages whose imports name the package a file declares (`LanguagePluginManifest.importsDeclaredPackages`). */
const DECLARED_PACKAGE_LANGUAGES: ReadonlySet<string> = new Set(
  ALL_MANIFESTS.filter((m) => m.importsDeclaredPackages).map((m) => m.language),
);

/** Language → the modules a file declares below itself (`LanguagePluginManifest.childModules`). */
const CHILD_MODULES_BY_LANGUAGE = new Map(ALL_MANIFESTS.flatMap((m) => (m.childModules ? [[m.language, m.childModules] as const] : [])));

/** Languages that describe an API rather than implement it (see `LanguagePluginManifest.apiContract`). */
const API_CONTRACT_LANGUAGES: ReadonlySet<string> = new Set(
  ALL_MANIFESTS.filter((m) => m.apiContract).map((m) => m.language),
);

/** Languages whose contract rows are served only by a class tied to the service (`LanguagePluginManifest.handlerByServiceTie`). */
const SERVICE_TIE_LANGUAGES: ReadonlySet<string> = new Set(
  ALL_MANIFESTS.filter((m) => m.handlerByServiceTie).map((m) => m.language),
);

export function requiresServiceTie(language: string): boolean {
  return SERVICE_TIE_LANGUAGES.has(language);
}

const GENERATED_CLIENT_ROLE: RegExp | null = (() => {
  const words = [...new Set(ALL_MANIFESTS.flatMap((m) => m.generatedClientRoleWords ?? []))];
  return words.length > 0 ? new RegExp(`(?:${words.map(escapeRegex).join("|")})$`) : null;
})();

/**
 * A class name as a contract format's generators spell it (`LanguagePluginManifest.generatedClientRoleWords`):
 * whether it ends in a role word, and its stem — the name without that word, letters and digits only, lower-cased
 * (`PlayerService` → `player`), which is the tag a spec row declares.
 */
export function generatedClientName(name: string): { hasRole: boolean; stem: string } {
  const bare = GENERATED_CLIENT_ROLE ? name.replace(GENERATED_CLIENT_ROLE, "") : name;
  return { hasRole: bare !== name, stem: bare.replace(/[^A-Za-z0-9]/g, "").toLowerCase() };
}

export function isApiContractLanguage(language: string): boolean {
  return API_CONTRACT_LANGUAGES.has(language);
}

/** Languages whose classes are declared data shapes (`apiContract` or `schemaFormat`), never code types. */
const SCHEMA_TYPE_LANGUAGES: ReadonlySet<string> = new Set(
  ALL_MANIFESTS.filter((m) => m.apiContract || m.schemaFormat).map((m) => m.language),
);

/**
 * Whether a file of `language` declares its classes as schemas — an API
 * contract's messages, a SQL table, a Prisma model — rather than as types code
 * can construct or call: the symbol linker never resolves a call to one.
 */
export function declaresSchemaTypes(language: string | undefined): boolean {
  return !!language && SCHEMA_TYPE_LANGUAGES.has(language);
}

/** Languages whose test cases are no link target (see `LanguagePluginManifest.testCasesAreNoLinkTarget`). */
const NO_TEST_TARGET_LANGUAGES: ReadonlySet<string> = new Set(
  ALL_MANIFESTS.filter((m) => m.testCasesAreNoLinkTarget).map((m) => m.language),
);

export function testCasesAreNoLinkTarget(language: string | undefined): boolean {
  return !!language && NO_TEST_TARGET_LANGUAGES.has(language);
}

/** Languages whose imports name package directories (see `LanguagePluginManifest.importsNameDirectories`). */
const DIRECTORY_IMPORT_LANGUAGES: ReadonlySet<string> = new Set(
  ALL_MANIFESTS.filter((m) => m.importsNameDirectories).map((m) => m.language),
);

export function importsNameDirectories(language: string): boolean {
  return DIRECTORY_IMPORT_LANGUAGES.has(language);
}

/** Every manifest's migration-file rules (`LanguagePluginManifest.migrationFiles`), whatever language was discovered. */
export const MIGRATION_FILE_RULES: readonly MigrationFileRule[] = ALL_MANIFESTS.flatMap((m) => m.migrationFiles ?? []);

/** Every manifest's `sourceDirs` (`bin/` beside a `META6.json`, …): skipped directories that are source. */
export const SOURCE_DIRS: ReadonlyArray<{ dir: string; marker: string; markerMatches?: RegExp; requiresAnyOf?: readonly string[]; directOnly?: true }> = ALL_MANIFESTS.flatMap((m) => m.sourceDirs ?? []);
/** Every manifest's `packageRoots` (`src/main/java/`, …): below them, a directory named like build output is a package. */
export const PACKAGE_ROOTS: readonly RegExp[] = ALL_MANIFESTS.flatMap((m) => m.packageRoots ?? []);
/** Files a default ignore skips that a marker says are source (`readmitFiles`). */
export const READMIT_FILES: ReadonlyArray<{ marker: string; pattern: string; markerIs(text: string): boolean }> = ALL_MANIFESTS.flatMap((m) => m.readmitFiles ?? []);

/**
 * Languages whose manifest names a family — programming languages, as opposed
 * to the data and markup formats (SQL, OpenAPI, Spring XML, HTML…) that have
 * none. Discovery reads a file of a code language whatever its name says.
 */
export const CODE_LANGUAGES: ReadonlySet<Language> = new Set(ALL_MANIFESTS.filter((m) => m.family).map((m) => m.language));

/**
 * Lowercased key (extension, basename) → the ONE language that claims it. A
 * second claim throws: the later plugin used to win silently, and the
 * earlier one's files vanished from analysis.
 */
export function claimTable(
  manifests: readonly LanguagePluginManifest[],
  keysOf: (manifest: LanguagePluginManifest) => readonly string[],
  what: string,
): Map<string, Language> {
  const map = new Map<string, Language>();
  for (const manifest of manifests) {
    for (const raw of keysOf(manifest)) {
      const key = raw.toLowerCase();
      const owner = map.get(key);
      if (owner) throw new Error(`${what} "${raw}" claimed by both ${owner} and ${manifest.language}`);
      map.set(key, manifest.language);
    }
  }
  return map;
}

/**
 * Meta for a language. Returns undefined for languages with no registered
 * plugin; THROWS for a registered language whose body hasn't been loaded —
 * silently returning undefined there would degrade extraction quietly.
 * Ask it for the language of an analyzed file. A language a fact names (an
 * import's `foreignImportTarget`) may have no file in the project, so nothing
 * loaded it: read `manifestFor` there.
 */
export function pluginFor(language: Language): LanguagePluginMeta | undefined {
  const meta = BY_LANGUAGE.get(language);
  if (!meta && MANIFEST_BY_LANGUAGE.has(language)) {
    throw new Error(
      `Plugin for language "${language}" is not loaded — await ensureLanguagesLoaded([...]) ` +
        `(or loadAllPlugins() in tests) before using extraction paths.`,
    );
  }
  return meta;
}

/**
 * Every LOADED plugin meta, in manifest registration order (stable regardless
 * of load order). Project-level passes iterate this; unloaded plugins have no
 * analyzed files, so their absence is correct.
 */
export function allPluginMetas(): readonly LanguagePluginMeta[] {
  const out: LanguagePluginMeta[] = [];
  for (const manifest of ALL_MANIFESTS) {
    const meta = BY_LANGUAGE.get(manifest.language);
    if (meta) out.push(meta);
  }
  return out;
}

/** AST extractor hooks for a language (undefined when the plugin has none). */
export function astHooksFor(language: Language): AstExtractorHooks | undefined {
  return pluginFor(language)?.ast;
}

/** Complexity tables for a language (undefined when the plugin has none). */
export function complexityFor(language: string): LanguageComplexitySpec | undefined {
  return pluginFor(language as Language)?.complexity;
}

/** Control-flow tables for a language (undefined when the plugin has none). */
export function controlFlowFor(language: string): LanguageControlFlowSpec | undefined {
  return pluginFor(language as Language)?.controlFlow;
}

/** Regex control-flow tables for a language (undefined when the plugin has none). */
export function regexControlFlowFor(language: string): LanguageRegexControlFlowSpec | undefined {
  return pluginFor(language as Language)?.regexControlFlow;
}

/** Regex extraction spec for a language (undefined when the plugin has none). */
export function regexSpecFor(language: Language): RegexLangSpec | undefined {
  return pluginFor(language)?.regexSpec;
}

// ─── Extensions ──────────────────────────────────────────────────────────

/**
 * File extension (with dot) → language, aggregated from every plugin manifest.
 * Keys are lowercase; look up with a lowercased extension — legacy Windows
 * codebases (Delphi, VB) routinely ship `UNIT1.PAS` / `FORM1.DFM` files that
 * a case-sensitive lookup would silently skip. One owner per extension (see
 * `claimTable`).
 */
export const EXTENSION_TO_LANGUAGE: Readonly<Record<string, Language>> = Object.fromEntries(
  claimTable(ALL_MANIFESTS, (m) => m.extensions, "Extension"),
);

/**
 * Code extensions (`KNOWN_CODE_EXTENSIONS`, with the language's name) no plugin claims — derived from the claims
 * above, so a plugin that takes one over removes it. What the "code no plugin reads" warning counts.
 */
export const UNCLAIMED_CODE_EXTENSIONS: ReadonlyMap<string, string> = new Map(
  Object.entries(KNOWN_CODE_EXTENSIONS).filter(([ext]) => !(ext in EXTENSION_TO_LANGUAGE)),
);

/**
 * Every registered extension of a language family, in manifest order (`script`
 * → `.ts`, `.tsx`, `.vue`, …, `.coffee`): what a relative import written
 * without an extension may name.
 */
const FAMILY_EXTENSIONS: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const manifest of ALL_MANIFESTS) {
    if (!manifest.family) continue;
    const list = map.get(manifest.family) ?? map.set(manifest.family, []).get(manifest.family)!;
    for (const ext of manifest.extensions) if (!list.includes(ext.toLowerCase())) list.push(ext.toLowerCase());
  }
  return map;
})();

export function extensionsOfFamily(family: string | null): readonly string[] {
  return family ? FAMILY_EXTENSIONS.get(family) ?? [] : [];
}

// Push each extension's language family into path-utils (a leaf module plugin
// code imports — it cannot import the registry, see link-scoring below).
registerExtensionFamilies(
  new Map(
    ALL_MANIFESTS.flatMap((manifest) =>
      manifest.family ? manifest.extensions.map((ext) => [ext.slice(1).toLowerCase(), manifest.family!] as const) : [],
    ),
  ),
);

// ...and the fragment extensions a family's includes name (`.def` is no family's file by extension).
registerFragmentExtensions(
  new Map(
    [...new Set([...FRAGMENT_CLAIMS.values()].map((c) => c.family))].map((family) => [
      family,
      new Set([...FRAGMENT_CLAIMS].filter(([, c]) => c.family === family).map(([ext]) => ext)),
    ]),
  ),
);

/**
 * Regex that strips a known source-file extension from a path, for building
 * import-resolution path maps. Extensions of `importTarget: false` languages
 * (e.g. .dfm resources) are excluded: stripping them would collide with the
 * code file of the same basename.
 */
export const STRIP_SOURCE_EXTENSION_RE: RegExp = (() => {
  const exts: string[] = [];
  for (const manifest of ALL_MANIFESTS) {
    if (manifest.importTarget === false) continue;
    for (const ext of manifest.extensions) {
      exts.push(ext.slice(1)); // drop the leading dot
    }
  }
  return new RegExp(`\\.(${exts.join("|")})$`, "i");
})();

// ─── Import resolution data ──────────────────────────────────────────────

/** Union of every plugin's external module prefixes (stdlib/package roots). */
export const ALL_EXTERNAL_MODULE_PREFIXES: readonly string[] = (() => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const manifest of ALL_MANIFESTS) {
    for (const prefix of manifest.externalModulePrefixes ?? []) {
      if (!seen.has(prefix)) {
        seen.add(prefix);
        out.push(prefix);
      }
    }
  }
  return out;
})();

/**
 * Union of every plugin's builtin member names (`set.add`, `str.toUpperCase`).
 * Calls with these leaves never resolve to project symbols via name-uniqueness
 * heuristics in the symbol linker.
 */
export const ALL_BUILTIN_MEMBERS: ReadonlySet<string> = (() => {
  const s = new Set<string>();
  for (const manifest of ALL_MANIFESTS) {
    for (const member of manifest.builtinMembers ?? []) s.add(member);
  }
  return s;
})();

/**
 * Each language's own builtin member names. A heuristic that reads a leaf as
 * "this is a stdlib value, not project code" must ask the CALLER's language:
 * the union lists Python's `login` (smtplib), so a React hook's
 * `const { login } = useAuth()` would read as a stdlib call.
 */
export const BUILTIN_MEMBERS_BY_LANGUAGE: ReadonlyMap<Language, ReadonlySet<string>> = (() => {
  const m = new Map<Language, Set<string>>();
  for (const manifest of ALL_MANIFESTS) {
    if (!manifest.builtinMembers?.length) continue;
    let s = m.get(manifest.language);
    if (!s) m.set(manifest.language, (s = new Set()));
    for (const member of manifest.builtinMembers) s.add(member);
  }
  return m;
})();

/**
 * Whether the importing file's language resolves its own imports by the path they spell (`LanguagePluginManifest.resolveImport`
 * without `importsNameDeclarations`): the generic rules then read a dotted import only as that path.
 */
export function hasOwnImportRules(importingFile: string): boolean {
  const dot = importingFile.lastIndexOf(".");
  const language = dot >= 0 ? EXTENSION_TO_LANGUAGE[importingFile.slice(dot).toLowerCase()] : undefined;
  const manifest = language ? manifestFor(language) : undefined;
  return !!manifest?.resolveImport && !manifest.importsNameDeclarations;
}

/**
 * Whether an import names the standard library of the importing file's
 * language rather than a project module (`LanguagePluginManifest.standardImport`).
 */
export function isStandardImport(importingFile: string, source: string, hasFile: (path: string) => boolean): boolean {
  const dot = importingFile.lastIndexOf(".");
  const language = dot >= 0 ? EXTENSION_TO_LANGUAGE[importingFile.slice(dot).toLowerCase()] : undefined;
  const rule = language ? manifestFor(language)?.standardImport : undefined;
  return !!rule && rule(importingFile, source, hasFile);
}

/**
 * The importing file's language's own reading of an import from the file set
 * alone (`LanguagePluginManifest.resolveImportByFiles`); `undefined` when the
 * language states none or leaves this import to the generic path rules.
 */
export function resolveImportByFiles(importingFile: string, source: string, specifier: string | undefined, hasFile: (path: string) => boolean): string | null | undefined {
  const dot = importingFile.lastIndexOf(".");
  const language = dot >= 0 ? EXTENSION_TO_LANGUAGE[importingFile.slice(dot).toLowerCase()] : undefined;
  return language ? manifestFor(language)?.resolveImportByFiles?.(importingFile, source, specifier, hasFile) : undefined;
}

/**
 * Matches import sources whose first segment is a well-known external
 * namespace root (e.g. "System.Windows.Forms", "com.example.app") — used to
 * skip directory-name matching for such imports.
 */
export const EXTERNAL_NAMESPACE_ROOT_RE: RegExp = (() => {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const manifest of ALL_MANIFESTS) {
    for (const root of manifest.externalNamespaceRoots ?? []) {
      if (!seen.has(root)) {
        seen.add(root);
        roots.push(root);
      }
    }
  }
  return new RegExp(`^(${roots.join("|")})\\b`);
})();

// Push the aggregates into link-scoring (it cannot import the registry: it is
// imported by plugin code, and metas are imported by the registry — a static
// import here would close an ESM cycle and TDZ plugin classes).
registerLinkScoringData(ALL_EXTERNAL_MODULE_PREFIXES, STRIP_SOURCE_EXTENSION_RE, PARTIAL_PREFIX_BY_LANGUAGE, PLATFORM_SUFFIXES_BY_LANGUAGE, isStandardImport, DECLARED_PACKAGE_LANGUAGES, hasOwnImportRules, CHILD_MODULES_BY_LANGUAGE);

// ─── Framework detection rules ───────────────────────────────────────────

/**
 * Manifest-level framework rules from every plugin, in `ALL_MANIFESTS` order
 * (rules within a plugin keep their declaration order). Consumed by
 * `core/framework-detector`, which sorts the *detections* by id so the output
 * never depends on plugin registration order. Rule ids must be globally
 * unique — plugins own disjoint framework domains by design. Static tier:
 * detection always runs over ALL rules, independent of which plugin bodies
 * are loaded.
 */
export const FRAMEWORK_RULES: readonly FrameworkRule[] = (() => {
  const seen = new Set<string>();
  const rules: FrameworkRule[] = [];
  for (const manifest of ALL_MANIFESTS) {
    for (const rule of manifest.frameworkRules ?? []) {
      if (seen.has(rule.id)) {
        throw new Error(`Duplicate framework rule id "${rule.id}" (contributed by ${manifest.language})`);
      }
      seen.add(rule.id);
      rules.push(rule);
    }
  }
  return rules;
})();

/**
 * Union of every plugin's vendored-framework marker paths, checked with a
 * cheap existsSync per project root while building `ProjectInfo.markerFiles`.
 */
export const FRAMEWORK_MARKER_CANDIDATES: readonly string[] = (() => {
  const seen = new Set<string>();
  for (const manifest of ALL_MANIFESTS) {
    for (const marker of manifest.markerCandidates ?? []) seen.add(marker);
  }
  return [...seen];
})();

// ─── Framework hints ─────────────────────────────────────────────────────

/** import source → framework id, aggregated from every plugin manifest. */
const FRAMEWORK_IMPORT_HINTS: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const manifest of ALL_MANIFESTS) {
    for (const [source, fwId] of Object.entries(manifest.frameworkImportHints ?? {})) {
      map.set(source, fwId);
    }
  }
  return map;
})();

/**
 * Infer which frameworks a specific file uses, based on its imports.
 * Exact match first; otherwise prefix match (`<hint>/...` or `<hint>....`).
 */
export function inferFileFrameworks(
  imports: { source: string }[],
  filePath: string,
): string[] {
  const fileFrameworks = new Set<string>();

  for (const imp of imports) {
    const exact = FRAMEWORK_IMPORT_HINTS.get(imp.source);
    if (exact) {
      fileFrameworks.add(exact);
      continue;
    }
    for (const [pattern, fwId] of FRAMEWORK_IMPORT_HINTS) {
      if (imp.source.startsWith(pattern + "/") || imp.source.startsWith(pattern + ".")) {
        fileFrameworks.add(fwId);
      }
    }
  }

  // .vue / .svelte files are implicitly Vue / Svelte
  if (filePath.endsWith(".vue")) {
    fileFrameworks.add("vue");
  }
  if (filePath.endsWith(".svelte")) {
    fileFrameworks.add("svelte");
  }
  if (filePath.endsWith(".astro")) {
    fileFrameworks.add("astro");
  }

  return [...fileFrameworks];
}

// ─── Package managers ────────────────────────────────────────────────────

/**
 * Every plugin's package managers, in `ALL_MANIFESTS` order — the order the
 * dependency inventory reads their manifests in, which decides which
 * declaration of a package is recorded first. Static tier: every manifest is
 * read whether or not its language was discovered.
 */
export const PACKAGE_MANAGERS: readonly PackageManagerSpec[] = ALL_MANIFESTS.flatMap((m) => m.packageManagers ?? []);

/**
 * Every plugin's sub-project markers, in manifest order, and the kind priority they state (lowest first).
 * A kind stated with two priorities is a plugin conflict and throws at load.
 */
export const PROJECT_MARKERS: readonly ProjectMarkerSpec[] = ALL_MANIFESTS.flatMap((m) => m.projectMarkers ?? []);
/** The folder names plugins declare as library bundles (`LanguagePluginManifest.libraryFolders`), lower-cased. */
export const LIBRARY_FOLDERS: ReadonlySet<string> = new Set(ALL_MANIFESTS.flatMap((m) => m.libraryFolders ?? []).map((n) => n.toLowerCase()));
export const PROJECT_KIND_PRIORITY: readonly string[] = (() => {
  const byKind = new Map<string, number>();
  for (const marker of PROJECT_MARKERS) {
    const seen = byKind.get(marker.kind);
    if (seen !== undefined && seen !== marker.priority) throw new Error(`Project kind "${marker.kind}" stated with priorities ${seen} and ${marker.priority}`);
    byKind.set(marker.kind, marker.priority);
  }
  const priorities = [...byKind.values()];
  if (new Set(priorities).size !== priorities.length) throw new Error("Two project kinds share one priority");
  return [...byKind].sort((a, b) => a[1] - b[1]).map(([kind]) => kind);
})();

/** Every language's build/test/start reader, in manifest order (the first to name a kind for a root wins). */
/** The compilation databases the languages read (`compile_commands.json`), one entry per parser. */
export const COMPILATION_DATABASES: readonly CompilationDatabaseSpec[] = [...new Map(ALL_MANIFESTS.flatMap((m) => (m.compilationDatabase ? [[m.compilationDatabase.parse, m.compilationDatabase] as const] : []))).values()];

export const PROJECT_COMMAND_READERS: ReadonlyArray<NonNullable<LanguagePluginManifest["projectCommands"]>> = ALL_MANIFESTS.flatMap((m) => (m.projectCommands ? [m.projectCommands] : []));

/** Every language's reader of the files its test framework runs while setting a test run up. */
export const TEST_SETUP_READERS: ReadonlyArray<NonNullable<LanguagePluginManifest["testSetupRuns"]>> = ALL_MANIFESTS.flatMap((m) => (m.testSetupRuns ? [m.testSetupRuns] : []));

/** Every language's reader of the folders its manifests say hold test code (`LanguagePluginManifest.testDirectories`). */
export const TEST_DIRECTORY_READERS: ReadonlyArray<NonNullable<LanguagePluginManifest["testDirectories"]>> = ALL_MANIFESTS.flatMap((m) => (m.testDirectories ? [m.testDirectories] : []));

/** Every language's reader of the code generators that bind other languages' modules to its functions. */
export const FOREIGN_BINDING_READERS: ReadonlyArray<NonNullable<LanguagePluginManifest["foreignBindings"]>> = ALL_MANIFESTS.flatMap((m) => (m.foreignBindings ? [m.foreignBindings] : []));

const MATCHING_FIELDS = ["importKey", "packageKey", "prefixMatch", "assertsUnused", "installedOwners"] as const;

/**
 * Per ecosystem, the spec that says how imports match its packages. Several
 * plugins may contribute manifests to one ecosystem (sbt → maven, rebar3 →
 * hex); a second one that also defines matching throws.
 */
const PACKAGE_MATCHING: ReadonlyMap<PackageEcosystem, PackageManagerSpec> = (() => {
  const map = new Map<PackageEcosystem, PackageManagerSpec>();
  for (const spec of PACKAGE_MANAGERS) {
    if (!MATCHING_FIELDS.some((f) => spec[f] !== undefined)) continue;
    if (map.has(spec.ecosystem)) throw new Error(`Package ecosystem "${spec.ecosystem}" has import matching defined twice`);
    map.set(spec.ecosystem, spec);
  }
  return map;
})();

/**
 * Every plugin's configuration-file readers, in `ALL_MANIFESTS` order. Static
 * tier like the package managers: an `appsettings.json` is read at a project
 * root whether or not a `.cs` file was found beside it.
 */
export const CONFIG_SOURCES: readonly ConfigSourceSpec[] = ALL_MANIFESTS.flatMap((m) => m.serviceConfig?.sources ?? []);

/** Every plugin's forwarding-rule readers (dev proxies, gateways), in `ALL_MANIFESTS` order — each once, though manifests share them. */
export const PROXY_SOURCES: readonly ProxySourceSpec[] = [...new Set(ALL_MANIFESTS.flatMap((m) => m.serviceConfig?.proxySources ?? []))];

/**
 * The plugins that read a configured route base (`ServiceConfigSpec.routeBaseOf`),
 * each once with the languages whose routes it applies to (manifests share a spec).
 */
export const ROUTE_BASE_SPECS: ReadonlyArray<{ languages: ReadonlySet<Language>; spec: ServiceConfigSpec }> = (() => {
  const bySpec = new Map<ServiceConfigSpec, Set<Language>>();
  for (const m of ALL_MANIFESTS) {
    if (!m.serviceConfig?.routeBaseOf) continue;
    const langs = bySpec.get(m.serviceConfig) ?? new Set<Language>();
    langs.add(m.language);
    bySpec.set(m.serviceConfig, langs);
  }
  return [...bySpec].map(([spec, languages]) => ({ languages, spec }));
})();

/**
 * The plugins that read configuration files (`ServiceConfigSpec.sources`), each spec once with the
 * languages whose code reads what those files set (manifests share a spec).
 */
export const CONFIG_SPECS: ReadonlyArray<{ languages: ReadonlySet<Language>; spec: ServiceConfigSpec }> = (() => {
  const bySpec = new Map<ServiceConfigSpec, Set<Language>>();
  for (const m of ALL_MANIFESTS) {
    if (!m.serviceConfig?.sources?.length) continue;
    const langs = bySpec.get(m.serviceConfig) ?? new Set<Language>();
    langs.add(m.language);
    bySpec.set(m.serviceConfig, langs);
  }
  return [...bySpec].map(([spec, languages]) => ({ languages, spec }));
})();

/** How a language's programs are configured to reach other services (undefined: the plugin says nothing). */
export function serviceConfigFor(language: string): ServiceConfigSpec | undefined {
  return MANIFEST_BY_LANGUAGE.get(language as Language)?.serviceConfig;
}

/** How imports match the packages of an ecosystem (undefined: they never do — usage stays unknown). */
export function packageMatchingFor(ecosystem: PackageEcosystem): PackageManagerSpec | undefined {
  return PACKAGE_MATCHING.get(ecosystem);
}

/**
 * A package name in its ecosystem's key form — how two manifests naming one
 * package compare (PyPI `Club_Stats` is `club-stats`); lower case where the
 * ecosystem says nothing.
 */
export function packageKeyOf(ecosystem: PackageEcosystem, name: string): string {
  return PACKAGE_MATCHING.get(ecosystem)?.packageKey?.(name) ?? name.toLowerCase();
}

/**
 * The ecosystem whose registry `ecosystem`'s names resolve from — Gradle's are
 * Maven's (`PackageManagerSpec.registry`); itself otherwise. Two names compare
 * as one package only within one registry.
 */
export function packageRegistryOf(ecosystem: PackageEcosystem): PackageEcosystem {
  return PACKAGE_REGISTRY.get(ecosystem) ?? ecosystem;
}

const PACKAGE_REGISTRY: ReadonlyMap<PackageEcosystem, PackageEcosystem> = new Map(PACKAGE_MANAGERS.flatMap((m) => (m.registry ? [[m.ecosystem, m.registry] as const] : [])));

/** The package ecosystems a language's imports are matched against. */
export function packageEcosystemsFor(language: Language): readonly PackageEcosystem[] {
  return MANIFEST_BY_LANGUAGE.get(language)?.packageEcosystems ?? [];
}

// ─── Package recognition ─────────────────────────────────────────────────

export interface KnownPackageEntry {
  category: PackageCategory;
  framework?: { id: string; name: string };
}

/**
 * Third-party package classification from the LOADED plugins' `knownPackages`
 * (lazy tier — the analyzer activates ecosystem plugins via source files or
 * `activationFiles` before the dependency inventory runs). Keyed by lowercased
 * package name; framework-bearing rules take precedence over plain-category
 * ones on a collision (two-pass build over the metas in manifest order, so the
 * result is independent of load order). One table per plugin scope
 * (`pluginScopeOf`): a process that analyzed another repository first has that
 * repository's plugins loaded too, and an analysis reading their tables would
 * classify its imports by what the process did before.
 */
interface KnownPackageTable {
  exact: Map<string, KnownPackageEntry>;
  patterns: Array<{ match: RegExp; entry: KnownPackageEntry }>;
}
let knownPackageTables = new WeakMap<ReadonlySet<Language>, KnownPackageTable>();
let allKnownPackages: KnownPackageTable | undefined;
let knownPackagesDirty = true;

function buildKnownPackages(scope: ReadonlySet<Language> | undefined): KnownPackageTable {
  const exact = new Map<string, KnownPackageEntry>();
  const patterns: Array<{ match: RegExp; entry: KnownPackageEntry }> = [];
  const metas = allPluginMetas().filter((m) => !scope || scope.has(m.language));
  // Pass 1: framework-bearing rules win (exact names + family patterns).
  for (const meta of metas) {
    for (const rule of meta.knownPackages ?? []) {
      if (!rule.framework) continue;
      const entry: KnownPackageEntry = { category: rule.category, framework: rule.framework };
      for (const n of rule.names ?? []) exact.set(n.toLowerCase(), entry);
      if (rule.match) patterns.push({ match: rule.match, entry });
    }
  }
  // Pass 2: plain-category rules fill remaining names / patterns.
  for (const meta of metas) {
    for (const rule of meta.knownPackages ?? []) {
      if (rule.framework) continue;
      const entry: KnownPackageEntry = { category: rule.category };
      for (const n of rule.names ?? []) {
        const key = n.toLowerCase();
        if (!exact.has(key)) exact.set(key, entry);
      }
      if (rule.match) patterns.push({ match: rule.match, entry });
    }
  }
  return { exact, patterns };
}

/**
 * The languages whose plugins an analysis of `languages` loads: each one's
 * loader with every meta it brings, plus the `dispatchLanguages` couplings —
 * as `ensureLanguagesLoaded` expands them. A project pass that reads plugin
 * data by scope sees the same plugins whatever else the process has loaded.
 */
export function pluginScopeOf(languages: Iterable<Language>): ReadonlySet<Language> {
  const out = new Set<Language>();
  for (const lang of languages) {
    out.add(lang);
    const loader = LOADER_BY_LANGUAGE.get(lang);
    for (const l of loader?.languages ?? []) out.add(l);
    for (const coupled of DISPATCH_COUPLED_LOADERS.get(lang) ?? []) for (const l of coupled.languages) out.add(l);
  }
  return out;
}

/**
 * Classify a package by name: exact plugin hit first, then family patterns
 * (framework-bearing patterns before plain-category ones; first match wins).
 * `scope` (`pluginScopeOf`) limits the tables to the plugins one analysis
 * loaded; without it every loaded plugin answers.
 */
export function classifyKnownPackage(name: string, scope?: ReadonlySet<Language>): KnownPackageEntry | undefined {
  if (knownPackagesDirty) {
    knownPackageTables = new WeakMap();
    allKnownPackages = undefined;
    knownPackagesDirty = false;
  }
  let table = scope ? knownPackageTables.get(scope) : allKnownPackages;
  if (!table) {
    table = buildKnownPackages(scope);
    if (scope) knownPackageTables.set(scope, table);
    else allKnownPackages = table;
  }
  const key = name.toLowerCase();
  const exact = table.exact.get(key);
  if (exact) return exact;
  for (const p of table.patterns) {
    if (p.match.test(key)) return p.entry;
  }
  return undefined;
}

/** `scope` narrowed to the plugins whose languages share a registry with `registries` (and `language` itself). */
function scopeSharingRegistries(registries: ReadonlySet<PackageEcosystem>, language: Language | undefined, scope: ReadonlySet<Language>): ReadonlySet<Language> {
  const out = new Set<Language>();
  for (const l of scope) {
    if (l === language || packageEcosystemsFor(l).some((e) => registries.has(packageRegistryOf(e)))) out.add(l);
  }
  return out;
}

const ecosystemScopes = new WeakMap<ReadonlySet<Language>, Map<string, ReadonlySet<Language>>>();

function cachedScope(scope: ReadonlySet<Language>, key: string, build: () => ReadonlySet<Language>): ReadonlySet<Language> {
  const bySet = ecosystemScopes.get(scope) ?? ecosystemScopes.set(scope, new Map()).get(scope)!;
  let hit = bySet.get(key);
  if (!hit) bySet.set(key, (hit = build()));
  return hit;
}

/**
 * The plugins whose known-package tables name what a file of `language` imports: its own and those of the
 * languages sharing a registry with it (TypeScript/JavaScript, C#/VB/F#, Java/Kotlin/Scala), within `scope`.
 * A rule of another ecosystem never classifies the import — a C# `Azure.` prefix is no Python package. A
 * language that states no ecosystem (a template or markup language importing its host's packages) and an
 * analysis with no `scope` are not narrowed: `scope` is returned as given.
 */
export function importPackageScopeOf(language: Language, scope?: ReadonlySet<Language>): ReadonlySet<Language> | undefined {
  if (!scope) return scope;
  const registries = new Set(packageEcosystemsFor(language).map(packageRegistryOf));
  if (registries.size === 0) return scope;
  return cachedScope(scope, `lang:${language}`, () => scopeSharingRegistries(registries, language, scope));
}

/** The same for a declared package of `ecosystem`: the plugins whose languages import from that registry. */
export function ecosystemPackageScopeOf(ecosystem: PackageEcosystem, scope?: ReadonlySet<Language>): ReadonlySet<Language> | undefined {
  if (!scope) return scope;
  return cachedScope(scope, `eco:${ecosystem}`, () => scopeSharingRegistries(new Set([packageRegistryOf(ecosystem)]), undefined, scope));
}

/** The names an import of `language` may be listed under in its registry (`importPackageNames`); none when the plugin has no mapping. */
export function importPackageNamesFor(language: Language, source: string): readonly string[] {
  return MANIFEST_BY_LANGUAGE.get(language)?.importPackageNames?.(source) ?? [];
}

// ─── Security rules ──────────────────────────────────────────────────────

/**
 * Per-language security rules, filled as plugins load (rules are pre-sorted
 * by priority in `registerMeta` so the reported issue order is stable).
 */
const SECURITY_RULES_BY_LANGUAGE = new Map<Language, readonly SecurityRule[]>();

export function securityRulesFor(language: Language): readonly SecurityRule[] {
  return SECURITY_RULES_BY_LANGUAGE.get(language) ?? [];
}

// ─── Test-file patterns ──────────────────────────────────────────────────

/** Language-specific test-file path patterns from every plugin manifest, bucketed per language. */
const TEST_FILE_PATTERNS_BY_LANGUAGE: ReadonlyMap<Language, readonly RegExp[]> = (() => {
  const map = new Map<Language, readonly RegExp[]>();
  for (const manifest of ALL_MANIFESTS) {
    if (manifest.testFilePatterns && manifest.testFilePatterns.length > 0) {
      map.set(manifest.language, manifest.testFilePatterns);
    }
  }
  return map;
})();

// A package root (`src/main/java/`) is a folder-role root too: below it every directory is a package segment.
const FOLDER_ROLE_ROOTS_BY_LANGUAGE: ReadonlyMap<Language, readonly RegExp[]> = new Map(
  ALL_MANIFESTS.map((m) => [m.language, [...(m.packageRoots ?? []), ...(m.folderRoleRoots ?? [])]] as const).filter(([, roots]) => roots.length > 0),
);

/** The language's `packageRoots` and `folderRoleRoots`: where the part of a path that holds folder roles ends. */
export function folderRoleRootsFor(language: Language): readonly RegExp[] {
  return FOLDER_ROLE_ROOTS_BY_LANGUAGE.get(language) ?? [];
}

export function testFilePatternsFor(language: Language): readonly RegExp[] {
  return TEST_FILE_PATTERNS_BY_LANGUAGE.get(language) ?? [];
}

/** The affixes a language's test file names put on their subject's stem (`LanguagePluginManifest.testSubjectAffixes`). */
export function testSubjectAffixesFor(language: Language): { prefixes: readonly string[]; suffixes: readonly string[] } {
  const a = ALL_MANIFESTS.find((m) => m.language === language)?.testSubjectAffixes;
  return { prefixes: a?.prefixes ?? [], suffixes: a?.suffixes ?? [] };
}

const GENERATED_FILE_PATTERNS_BY_LANGUAGE: ReadonlyMap<Language, readonly RegExp[]> = (() => {
  const map = new Map<Language, readonly RegExp[]>();
  for (const manifest of ALL_MANIFESTS) {
    if (manifest.generatedFilePatterns && manifest.generatedFilePatterns.length > 0) {
      map.set(manifest.language, manifest.generatedFilePatterns);
    }
  }
  return map;
})();

export function generatedFilePatternsFor(language: Language): readonly RegExp[] {
  return GENERATED_FILE_PATTERNS_BY_LANGUAGE.get(language) ?? [];
}

const VENDORED_BANNERS_BY_LANGUAGE: ReadonlyMap<Language, ReadonlyArray<{ library: string; banner: RegExp }>> = new Map(
  ALL_MANIFESTS.filter((m) => m.vendoredBanners?.length).map((m) => [m.language, m.vendoredBanners!]),
);

/** The banners of the language's single-file libraries (`LanguagePluginManifest.vendoredBanners`). */
export function vendoredBannersFor(language: Language): ReadonlyArray<{ library: string; banner: RegExp }> {
  return VENDORED_BANNERS_BY_LANGUAGE.get(language) ?? [];
}
