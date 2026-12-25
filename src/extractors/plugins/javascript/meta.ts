import { extractJavaScriptFilePathReads } from "./file-path-reads.js";
import { screenTableResolver } from "./routes/screen-tables.js";
import { detectFileBasedRoutes } from "./routes/file-based.js";
import { placedRoutes } from "./routes/placed-routes.js";
import { resolveAngularExternalTemplates } from "./angular-external-templates.js";
import { extractAttributeReads } from "./attribute-reads.js";
import { extractBrowserNavigations } from "./browser-navigations.js";
import { extractAppMount } from "./app-mounts.js";
import { withImportTypeArgs } from "./import-type-args.js";
import { templateEscapePreprocess } from "./template-escapes.js";
import { extractJsModuleNames } from "./module-names.js";
import { extractTsTypeAliases, extractJsNameAliases } from "./type-aliases.js";
import { markupCalls, markupFunctions } from "./markup-calls.js";
import { jsxFunctionProps, jsxPropElements, propBindings, unreadPropBindings } from "./prop-bindings.js";
import { extractStringConstants } from "./string-constants.js";
import { recordChoice } from "./record-choice.js";
import { componentSubscriptions } from "./component-subscriptions.js";
import { reactiveCells } from "./reactive-cells.js";
import { JsStoreWatchResolver, storeWatch } from "./store-watch.js";
import { withSubjectTriggers } from "./rxjs-subjects.js";
import { contextValues } from "./provide-inject.js";
import { JsContextTypeResolver, JsParamTypeResolver, JsPropFlowResolver, propFlows } from "./prop-flows.js";
import { busEvents, JsEventBusResolver } from "./bus-events.js";
import { contractCalls, JsContractCallResolver } from "./contract-calls.js";
import { subjectFlows, JsSubjectResolver } from "./subject-flows.js";
import { extractCdkResources } from "./cdk-resources.js";
import { cdkRouteResolver } from "./routes/cdk.js";
import { nextMiddlewareGuards } from "./routes/next-middleware.js";
import { renderModeResolver } from "./routes/render-mode.js";
import { astroMiddlewareGuards } from "./routes/astro-middleware.js";
import { nestGlobalGuards, nestGlobalInterceptors, nestInheritedGuards, nestInheritedRoutes } from "./routes/nestjs.js";
import { koaAppMiddleware } from "./routes/koa-middleware.js";
import { pathHelperResolver } from "./routes/path-helpers.js";
import { expressMountedRoutersResolver } from "./routes/express-mounted-routers.js";
import { expressRouterFunctionResolver } from "./routes/express-router-functions.js";
import { trpcRouterResolver } from "./routes/trpc.js";
import { convexBuilderResolver } from "./routes/convex.js";
import { extractEntryPoints } from "./entry-points.js";
import { jsKeepUncalledRoutes } from "./keep-uncalled-routes.js";
import type { Language, SecurityIssue } from "../../../types/analysis.js";
import type { Tree } from "web-tree-sitter";
import type { LanguagePluginManifest, LanguagePluginMeta, ProjectPass, SecurityRule, AstExtractorHooks } from "../../../types/language-plugin.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { extractTsTypeReferences } from "./type-references.js";
import { extractInteractiveElements } from "./interactive-elements.js";
import { extractSubComponents } from "./sub-components.js";
import { extractJsxComponentTree } from "./component-tree.js";
import {
  extractAngularComponentTree,
  extractAngularInteractiveElements,
  extractAngularTemplateUrl,
} from "./angular-template.js";
import { extractEvents } from "./events.js";
import { extractCustomElements } from "./web-components.js";
import { extractPathReferences } from "./path-references.js";
import { javascriptCallHooks, typescriptCallHooks } from "./call-hooks.js";
import { extractJsVariableAliases } from "./variable-aliases.js";
import { extractJsDiBindings } from "./di-bindings.js";
import { extractHttpClientBases, extractHttpClientRegistrations } from "./http-clients.js";
import { extractStoreModules, extractStoreShapes, VuexDispatchResolver } from "./vuex.js";
import { VuexStateWatchResolver } from "./vuex-state.js";
import { extractDevProxyRules } from "./dev-proxies.js";
import { extractKubbConfigs } from "./kubb.js";
import { extractMockedModules } from "./test-mocks.js";
import { extractPathArgCalls } from "./path-arg-calls.js";
import { extractDomBindings } from "./dom-bindings.js";
import { extractScopeRegistrations } from "./angularjs.js";
import { DomBindingResolver } from "./dom-binding-resolver.js";
import { ScopedHandlerResolver } from "./scoped-handlers.js";
import { JobEventResolver } from "./job-events.js";
import { extractInstantiations } from "./instantiations.js";
import { extractModuleValues } from "./module-values.js";
import { moduleValueFlowOf } from "./value-flow.js";
import { vuePreprocess, withMixinScope } from "./vue-hooks.js";
import { sveltePreprocess } from "./svelte-hooks.js";
import { LwcTemplateResolver } from "./lwc-template.js";
import { withWiredAdapters } from "./apex-imports.js";
import { auraScriptPreprocess } from "./aura-controllers.js";
import { astroPreprocess } from "./astro-hooks.js";
import { markdownPagesPreprocess } from "./markdown-pages.js";
import { bundlePreprocess } from "./bundles.js";
import { translationFilePreprocess } from "./translation-files.js";
import { npmPackages } from "./packages.js";
import { typescriptManifest, javascriptManifest } from "./manifest.js";
import { extractServerListens } from "./server-listens.js";
import { DEFAULT_COMPLEXITY } from "../../shared/complexity-defaults.js";
import {
  DEFAULT_CONTROL_FLOW,
  JS_REGEX_CONTROL_FLOW,
} from "../../shared/control-flow-defaults.js";
import { JavaScriptExtractor, topLevelLocalTypes } from "./functions-classes.js";
import { extractGlobalMembers } from "./global-members.js";
import { JavaScriptImportExportExtractor } from "./imports-exports.js";
import { JavaScriptDataSourceExtractor } from "./data-sources.js";
import { JavaScriptMutationExtractor } from "./data-mutations.js";
import { JavaScriptEntityExtractor } from "./entities.js";
import { javascriptRouteExtractor } from "./routes/index.js";
import { seeingNamespaceTags } from "./namespace-tags.js";
import { JsComponentEmitResolver, JsComponentRenderResolver, JsPropCallbackResolver, JsProvideInjectResolver, JsSlotScopeResolver, JsLoopItemCallbackResolver, angularSelectorsOf } from "./dispatch.js";
import { JsTemplateRefResolver } from "./template-refs.js";
import { javascriptRequestSchema } from "./request-schema.js";
import { javascriptReachability } from "./reachability.js";
import { CREDENTIAL_CONTEXT } from "../shared/security-context.js";
import { javascriptTaint } from "./taint.js";
import { reactRouterResolver } from "./routes/react-router-resolver.js";
import { angularRouterResolver } from "./routes/angular-router-resolver.js";
import { jsGrpcStub } from "../shared/grpc-stubs.js";
import { firstStub, jsThriftStub } from "../shared/thrift-stubs.js";
import { judgeHtmlAssignment, judgeLiteralShellCommand } from "./html-escapes.js";
import { jsLiteralAt } from "./literal-spans.js";
import { jsBoundTemplateAt } from "./template-tags.js";
import { nuxtAutoImports } from "./nuxt-auto-imports.js";

/** Utility types that compute a type: a value declared with one is the computed type's, no library's. */
const TS_TYPE_OPERATORS: readonly string[] = ["ReturnType", "Awaited", "Parameters", "ConstructorParameters", "InstanceType", "Pick", "Omit", "Partial", "Required", "Readonly", "NonNullable", "Exclude", "Extract"];
/** `typeof setup`, or an indexed access (`T['ctx']`, `Foo[K]`), computes its type; `string[]` and a tuple do not. */
const TS_COMPUTED_TYPE_TEXT = /\btypeof\b|[\w\]>)]\s*\[\s*[^\]\s]/;

const TS_BUILTINS: ReadonlySet<string> = new Set<string>([
  ...COMMON_PRIMITIVES,
  "Array", "ReadonlyArray", "Map", "Set", "WeakMap", "WeakSet",
  "Promise", "PromiseLike", "Awaited",
  "Record", "Partial", "Required", "Readonly", "Pick", "Omit", "Exclude", "Extract",
  "NonNullable", "ReturnType", "InstanceType", "Parameters", "Awaited",
  "Date", "RegExp", "Error", "Function",
  "Symbol", "BigInt", "Iterable", "Iterator", "AsyncIterable", "AsyncIterator",
  "Generator", "AsyncGenerator",
  "Buffer", "ArrayBuffer", "Uint8Array", "Int32Array", "Float64Array",
  // React common types
  "ReactNode", "ReactElement", "JSX", "FC", "FunctionComponent",
  "Element", "Component", "PropsWithChildren",
  // DOM
  "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "Node",
  "Event", "MouseEvent", "KeyboardEvent",
]);

// The TS/JS tables ARE the cross-language default (see complexity-defaults.ts
// and control-flow-defaults.ts) — reusing them here is what stops the default
// and the TS/JS tables from ever drifting apart.
const COMPLEXITY = DEFAULT_COMPLEXITY;
const CONTROL_FLOW = DEFAULT_CONTROL_FLOW;
// Also declared for the regex tier: a TS/JS file whose grammar failed to load
// falls back to regex extraction, and this is what lets it still be drawn. It
// doubles as the reference the regex scanner is measured against, since this
// is the one language where both tiers can be run over the same code.
const REGEX_CONTROL_FLOW = JS_REGEX_CONTROL_FLOW;

const SECURITY_RULES: readonly SecurityRule[] = [
  // Only assignments whose right-hand side has dynamic content (identifier,
  // `${…}` interpolation, or `+ identifier` concat) can inject — a static
  // literal (`el.innerHTML = ''`) can't, and `===` comparisons don't assign.
  {
    category: "xss",
    severity: "high",
    pattern: /(?:inner|outer)HTML\s*\+?=(?!=)\s*(?:[A-Za-z_$]|[^;\n]*?(?:\$\{|\+\s*[A-Za-z_$]))/,
    message: "Direct innerHTML assignment can lead to XSS. Sanitize user input.",
    priority: 20,
    excludeTest: true,
    // Re-graded low when every interpolated value passes an escaper (html-escapes.ts).
    judge: judgeHtmlAssignment,
  },
  {
    category: "xss",
    severity: "high",
    pattern: /dangerouslySetInnerHTML/,
    message: "dangerouslySetInnerHTML can lead to XSS attacks. Sanitize input.",
    priority: 21,
    excludeTest: true,
  },
  {
    category: "eval-exec",
    severity: "medium",
    pattern: /new\s+Function\s*\(/,
    message: "Function constructor is similar to eval(). Consider alternatives.",
    priority: 31,
    excludeTest: true,
  },
  // A shell command built from values: `exec(\`git log ${ref}\`)`,
  // `execSync("rm -rf " + dir)`. The rule used to fire on every
  // `child_process` import line, `execFileSync` (no shell) and tests included.
  // `.exec(` on any other receiver is a RegExp or a query builder.
  {
    category: "command-injection",
    severity: "high",
    pattern: /(?:(?<![.\w$])|\b(?:child_process|childProcess|cp|proc|shell)\.)(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|['"][^'"\n]*['"]\s*\+|[A-Za-z_$][\w$.]*\s*\+)/,
    message: "A shell command built from values: anything that reaches them can run commands. Pass arguments to execFile/spawn instead.",
    priority: 32,
    excludeTest: true,
  },
  {
    category: "command-injection",
    severity: "medium",
    multiline: true,
    pattern: /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\([^;]*?\bshell\s*:\s*true\b/,
    message: "A process started through a shell (shell: true): its arguments are parsed by the shell. Drop the shell or quote every value.",
    priority: 32,
    excludeTest: true,
    judge: judgeLiteralShellCommand,
  },
  {
    category: "insecure-config",
    cwe: "CWE-942",
    severity: "high",
    multiline: true,
    pattern: /\bcors\s*\(\s*\{[^}]*\borigin\s*:\s*(?:['"`]\*['"`]|true)[^}]*\bcredentials\s*:\s*true|\bcors\s*\(\s*\{[^}]*\bcredentials\s*:\s*true[^}]*\borigin\s*:\s*(?:['"`]\*['"`]|true)/,
    message: "CORS reflects any origin together with credentials: any site can make authenticated requests on a user's behalf.",
    priority: 33,
    excludeTest: true,
  },
  {
    category: "insecure-config",
    cwe: "CWE-295",
    severity: "high",
    pattern: /\brejectUnauthorized\s*:\s*false\b|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/,
    message: "TLS certificate verification is turned off.",
    priority: 34,
    excludeTest: true,
  },
  {
    // `process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY`, `import.meta.env.VITE_CLIENT_SECRET`: the bundler
    // inlines every variable with a public prefix into the browser code. Publishable keys and tokens are
    // public by design (`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, a map token), so only names that say secret.
    category: "insecure-config",
    cwe: "CWE-200",
    severity: "high",
    pattern: /\b(?:process\.env|import\.meta\.env)\s*\.\s*(?:NEXT_PUBLIC|NUXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|GATSBY|PUBLIC)_\w*?(?:SECRET|PRIVATE_KEY|PASSWORD|PASSWD|SERVICE_ROLE)\w*/,
    message: "A secret read from a public build variable: the bundler inlines it into the code every browser downloads.",
    priority: 34,
    excludeTest: true,
  },
  {
    category: "insecure-config",
    cwe: "CWE-1004",
    severity: "medium",
    pattern: /\bhttpOnly\s*:\s*false\b/,
    message: "A cookie readable from JavaScript (httpOnly: false): one XSS reads the session.",
    priority: 35,
    excludeTest: true,
  },
  {
    category: "weak-crypto",
    severity: "medium",
    pattern: new RegExp(String.raw`\bcreateHash\s*\(\s*['"\x60](?:md5|sha1|MD5|SHA1)['"\x60](?=.*${CREDENTIAL_CONTEXT})|\bcreateCipheriv?\s*\(\s*['"\x60](?:des|rc4|bf|DES|RC4|BF|[\w-]*-ecb)`),
    message: "Broken or weak cryptography (MD5/SHA-1, DES/RC4, ECB). Use SHA-256+ and AES-GCM.",
    priority: 36,
    excludeTest: true,
  },
  {
    category: "debug-statement",
    severity: "low",
    pattern: /\bdebugger\b/,
    message: "debugger statement found. Remove before production.",
    priority: 90,
  },
];

/** Flag files with more than 3 console statements (runs after the regex rules). */
function consolePostScan(lines: string[], filePath: string): SecurityIssue[] {
  const consoleLogs = lines.filter((l) => /console\.(log|debug|info)\(/.test(l));
  if (consoleLogs.length > 3) {
    return [{
      category: "debug-statement",
      severity: "low",
      message: `${consoleLogs.length} console statements found. Remove before production.`,
      filePath,
      line: lines.findIndex((l) => /console\.(log|debug|info)\(/.test(l)) + 1,
      snippet: "",
    }];
  }
  return [];
}

const API_CALL_ROOTS = ["fetch", "axios", "http", "request", "ajax", "$http", "ky", "got", "superagent", "ofetch"];
const DB_CALL_ROOTS = [
  "prisma", "mongoose", "sequelize", "knex", "typeorm", "drizzle",
  "db", "pool", "connection", "pgClient", "redis",
];

function astHooks(language: Language, manifest: LanguagePluginManifest): AstExtractorHooks {
  return {
    taint: javascriptTaint,
    filePathReads: extractJavaScriptFilePathReads,
    typeReferences: (tree, filePath) => extractTsTypeReferences(tree, language, filePath),
    interactiveElements: (tree, sourceText) => [
      ...extractInteractiveElements(tree, sourceText, language),
      ...extractAngularInteractiveElements(sourceText),
    ],
    subComponents: (tree, sourceText, imports) => extractSubComponents(tree, sourceText, language, imports),
    // JSX nesting (React) or, failing that, an Angular @Component inline template.
    componentTree: (tree, sourceText, imports) => {
      const jsx = extractJsxComponentTree(tree, language, imports);
      return jsx.length > 0 ? jsx : extractAngularComponentTree(sourceText);
    },
    events: (sourceText) => extractEvents(sourceText, language),
    markupCalls,
    markupFunctions,
    propBindings,
    unreadPropBindings,
    propElements: jsxPropElements,
    functionProps: jsxFunctionProps,
    componentSubscriptions,
    reactiveCells,
    storeWatch,
    contextValues,
    propFlows,
    busEvents,
    contractCalls,
    subjectFlows,
    externalTemplate: (sourceText) => extractAngularTemplateUrl(sourceText),
    customElements: (sourceText) => extractCustomElements(sourceText),
    globalMembers: (sourceText) => extractGlobalMembers(sourceText),
    httpClientBases: extractHttpClientBases,
    ...(manifest.statesServerListens ? { serverListens: extractServerListens } : {}),
    storeModules: extractStoreModules,
    storeShapes: extractStoreShapes,
    httpClientRegistrations: extractHttpClientRegistrations,
    entryPoints: extractEntryPoints,
    // AWS CDK stacks: the queues, tables and functions they create, for the deployment model.
    deployedResources: (tree, sourceText) => extractCdkResources(tree, sourceText),
    proxyRules: extractDevProxyRules,
    generatedClients: extractKubbConfigs,
    // A test's `vi.mock("./api")`: the module it replaces with a double, which the test does not run.
    mockedModules: extractMockedModules,
    pathArgCalls: extractPathArgCalls,
    domBindings: extractDomBindings,
    scopeRegistrations: extractScopeRegistrations,
    instantiations: extractInstantiations,
    moduleValues: extractModuleValues,
    stringConstants: extractStringConstants,
    moduleValueFlow: moduleValueFlowOf,
    attributeReads: extractAttributeReads,
    browserNavigations: extractBrowserNavigations,
    appMount: extractAppMount,
    fileRoutes: placedRoutes,
    pathReferences: (sourceText) => extractPathReferences(sourceText),
    variableAliases: extractJsVariableAliases,
    diBindings: extractJsDiBindings,
    typeAliases: (tree) => extractTsTypeAliases(tree),
    nameAliases: (tree) => extractJsNameAliases(tree),
    // The hook exists exactly where the static manifest says the language states module names (impact asks the flag).
    ...(manifest.statesModuleNames ? { moduleNames: (tree: Tree) => extractJsModuleNames(tree) } : {}),
    topLevelLocalTypes: (tree, sourceText) => topLevelLocalTypes(tree, sourceText),
  };
}

// Domain extractors — ONE instance each, shared by the typescript and
// javascript metas (instance identity = run-once in project-level passes).
const functionsClasses = new JavaScriptExtractor();
const importsExports = new JavaScriptImportExportExtractor();
const dataSources = new JavaScriptDataSourceExtractor();
const dataMutations = new JavaScriptMutationExtractor();
const entities = new JavaScriptEntityExtractor();
const dispatchResolvers = ([new JsComponentEmitResolver(), new VuexDispatchResolver(), new VuexStateWatchResolver(), new JsPropCallbackResolver(), new JsComponentRenderResolver(), new JsComponentRenderResolver(true), new JsProvideInjectResolver(), new JsPropFlowResolver(), new JsStoreWatchResolver(), new JsContextTypeResolver(), new JsParamTypeResolver(), new JsSlotScopeResolver(), new JsLoopItemCallbackResolver(), new JsEventBusResolver(), new JsContractCallResolver(), new JsSubjectResolver(), new JsTemplateRefResolver(), new ScopedHandlerResolver(), new DomBindingResolver(), new JobEventResolver(), new LwcTemplateResolver()]).map(seeingNamespaceTags);
// Before linking: routes generated from a page folder (unplugin-vue-router, vite-plugin-pages), then Angular
// `templateUrl` templates read into their components.
const projectPasses: readonly ProjectPass[] = [
  { label: "file-based routes", run: (analyses, ctx) => detectFileBasedRoutes(analyses, ctx.projectRoot, [...ctx.subProjectRoots]) },
  { label: "angular external templates", run: (analyses, ctx) => resolveAngularExternalTemplates(analyses, ctx.projectRoot) },
];
const routeResolvers = [angularRouterResolver, reactRouterResolver, trpcRouterResolver, convexBuilderResolver, cdkRouteResolver, nestInheritedRoutes, nestInheritedGuards, nestGlobalGuards, nestGlobalInterceptors, koaAppMiddleware, nextMiddlewareGuards, renderModeResolver, astroMiddlewareGuards, screenTableResolver, pathHelperResolver, expressMountedRoutersResolver, expressRouterFunctionResolver];

export const typescriptMeta: LanguagePluginMeta = {
  ...typescriptManifest,
  routes: javascriptRouteExtractor,
  functionsClasses,
  importsExports,
  dataSources,
  dataMutations,
  entities,
  dispatchResolvers,
  routeResolvers,
  recordChoice,
  autoImports: nuxtAutoImports,
  projectPasses,
  // .vue/.svelte/.astro files map to typescript; the SFC preprocess swaps in the
  // <script> block (dispatched by extension).
  // A call's import-type argument the grammar misreads is rewritten over whichever text is parsed.
  // A `.ts` that holds XML is refused before any of them looks at it.
  preprocess: (raw, path) =>
    translationFilePreprocess(raw, path) ??
    withMixinScope(withWiredAdapters(withSubjectTriggers(withImportTypeArgs(markdownPagesPreprocess(raw, path) ?? vuePreprocess(raw, path) ?? sveltePreprocess(raw, path) ?? astroPreprocess(raw, path) ?? templateEscapePreprocess(raw, "typescript"), raw, "typescript"), raw, "typescript"), raw, "typescript"), raw, "typescript", path),
  builtinTypes: TS_BUILTINS,
  typeOperators: TS_TYPE_OPERATORS,
  computedTypeText: TS_COMPUTED_TYPE_TEXT,
  complexity: COMPLEXITY,
  controlFlow: CONTROL_FLOW,
  regexControlFlow: REGEX_CONTROL_FLOW,
  securityRules: SECURITY_RULES,
  securityPostScan: consolePostScan,
  securityInLiteral: jsLiteralAt,
  securityBoundTemplate: jsBoundTemplateAt,
  knownPackages: npmPackages,
  apiCallRoots: API_CALL_ROOTS,
  dbCallRoots: DB_CALL_ROOTS,
  ast: astHooks("typescript", typescriptManifest),
  calls: typescriptCallHooks,
  requestSchema: javascriptRequestSchema,
  grpcStubService: firstStub(jsGrpcStub, jsThriftStub),
  keepUncalledRoutes: jsKeepUncalledRoutes,
  reachability: javascriptReachability,
  componentTags: angularSelectorsOf,
};

export const javascriptMeta: LanguagePluginMeta = {
  ...javascriptManifest,
  routes: javascriptRouteExtractor,
  functionsClasses,
  importsExports,
  dataSources,
  dataMutations,
  entities,
  dispatchResolvers,
  routeResolvers,
  recordChoice,
  autoImports: nuxtAutoImports,
  projectPasses,
  // A committed build (`public/js/app.js` from webpack) is skipped: its
  // modules are the project's own, bundled, and their facts come from the source.
  preprocess: (raw, path) => withMixinScope(withWiredAdapters(auraScriptPreprocess(raw, path) ?? bundlePreprocess(raw) ?? templateEscapePreprocess(raw, "javascript"), raw, "javascript"), raw, "javascript", path),
  builtinTypes: TS_BUILTINS,
  typeOperators: TS_TYPE_OPERATORS,
  computedTypeText: TS_COMPUTED_TYPE_TEXT,
  complexity: COMPLEXITY,
  controlFlow: CONTROL_FLOW,
  regexControlFlow: REGEX_CONTROL_FLOW,
  securityRules: SECURITY_RULES,
  securityPostScan: consolePostScan,
  securityInLiteral: jsLiteralAt,
  securityBoundTemplate: jsBoundTemplateAt,
  knownPackages: npmPackages,
  apiCallRoots: API_CALL_ROOTS,
  dbCallRoots: DB_CALL_ROOTS,
  ast: astHooks("javascript", javascriptManifest),
  calls: javascriptCallHooks,
  requestSchema: javascriptRequestSchema,
  grpcStubService: firstStub(jsGrpcStub, jsThriftStub),
  keepUncalledRoutes: jsKeepUncalledRoutes,
  reachability: javascriptReachability,
  componentTags: angularSelectorsOf,
};
