import { extractJavaKotlinFilePathReads } from "./file-path-reads.js";
import { scopeTestMarks } from "../shared/test-attributes.js";
import { kotestSupportHooks } from "./kotest.js";
import { markKotlinTestConstructors } from "./test-constructor.js";
import { extractJvmScheduledJobs } from "./scheduled-jobs.js";
import { extractRetrofitClients } from "./retrofit.js";
import { screenClassResolver } from "../shared/screen-classes.js";
import { AndroidManifestComponentsResolver } from "./android-manifest-components.js";
import { AopAdviceResolver } from "./aop-advice.js";
import { androidNavGraphResolver } from "./routes/android-nav-graph.js";
import { androidLauncherResolver } from "./routes/android-launcher.js";

/** One instance for the Java and Kotlin metas: the registry runs a shared resolver once. */
const androidManifestComponents = new AndroidManifestComponentsResolver();
const aopAdvice = new AopAdviceResolver();

/** Android's screen classes: an Activity or a Fragment, by the platform classes a project's own derive from. */
const androidScreenClasses = screenClassResolver("android-screen-classes", ["java", "kotlin"], new Set([
  "Activity", "AppCompatActivity", "ComponentActivity", "FragmentActivity", "ListActivity", "PreferenceActivity",
  "Fragment", "DialogFragment", "AppCompatDialogFragment", "BottomSheetDialogFragment", "ListFragment", "PreferenceFragmentCompat",
]), (base) => (base.endsWith("Activity") ? "AndroidActivity" : "AndroidFragment"));
import { javaTaint, kotlinTaint } from "./taint.js";
import { kotlinFacadeClass, kotlinFacadeFunctions } from "./kotlin-facade.js";
import { kotlinPackageHeads } from "./package-heads.js";
import { haloGvkResolver } from "./routes/halo.js";
import { jaxrsSubResourceResolver } from "./routes/jaxrs-resolver.js";
import { ktorRouteFnResolver } from "./routes/ktor.js";
import { springSecurityResolver } from "./routes/security-dsl.js";
import { cxfAddressResolver } from "./routes/cxf-addresses.js";
import { cxfServiceBeanResolver } from "./routes/service-beans.js";
import type { Language } from "../../../types/analysis.js";
import { jvmRequestSchema } from "./request-schema.js";
import {
  extendControlFlow,
  BRACE_REGEX_CONTROL_FLOW,
} from "../../shared/control-flow-defaults.js";
import type { LanguagePluginMeta, CallExtractionHooks } from "../../../types/language-plugin.js";
import { javaManifest, kotlinManifest } from "./manifest.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { extractJavaKotlinTypeReferences } from "./type-references.js";
import { javaCallHooks, kotlinCallHooks } from "./call-hooks.js";
import { jvmPackageName } from "./package-name.js";
import { kotlinLocalTypeNames } from "./local-types.js";
import type { Tree } from "web-tree-sitter";
import { jvmPackages } from "./packages.js";
import { JavaKotlinExtractor, kotlinModuleBindings, kotlinModuleValues } from "./functions-classes.js";
import { JavaKotlinImportExportExtractor } from "./imports-exports.js";
import { JavaKotlinDataSourceExtractor, extractJavaPathArgCalls } from "./data-sources.js";
import { JavaKotlinMutationExtractor } from "./data-mutations.js";
import { JavaKotlinEntityExtractor } from "./entities.js";
import { javaKotlinRouteExtractor } from "./routes/index.js";
import { javaKotlinReachability } from "./reachability.js";
import { extractJvmDiBindings } from "./di-bindings.js";
import { extractJavaClientProxies } from "./client-proxies.js";
import { joinWrappedConstructors, terminateAnnotatedDeclarations } from "./kotlin-preprocess.js";
import { JVM_SECURITY_RULES, jvmSecurityPostScan } from "./security-rules.js";
import { jvmGrpcStub, jvmGrpcService } from "../shared/grpc-stubs.js";
import { firstService, firstStub, jvmThriftStub, thriftServiceOf } from "../shared/thrift-stubs.js";
import { inheritedClassGuards } from "../shared/class-guards.js";
import { inheritedControllerRoutes } from "../shared/inherited-routes.js";

/** Spring: handlers a controller inherits from a base class, served under its own `@RequestMapping`. */
const springInheritedRoutes = inheritedControllerRoutes("spring-inherited-routes", ["java", "kotlin"], { overrideKeepsRoute: true });
/** Spring / JAX-RS / Micronaut: a class-level guard a controller inherits from its base class. */
const springInheritedGuards = inheritedClassGuards("jvm-inherited-guards", ["java", "kotlin"]);

const JAVA_BUILTINS: ReadonlySet<string> = new Set<string>([
  ...COMMON_PRIMITIVES,
  "var", "T", "E", "K", "V",
  "Integer", "Long", "Short", "Byte", "Float", "Double", "Character", "Boolean",
  "List", "ArrayList", "LinkedList",
  "Map", "HashMap", "TreeMap", "LinkedHashMap",
  "Set", "HashSet", "TreeSet", "LinkedHashSet",
  "Collection", "Iterable", "Iterator", "Stream", "Optional",
  "String", "StringBuilder", "StringBuffer",
  "Exception", "RuntimeException", "Throwable", "Error",
  "Object", "Class", "Comparable", "Comparator",
  "Date", "LocalDate", "LocalDateTime", "Instant", "Duration",
  // Spring framework common
  "ResponseEntity", "RequestEntity", "HttpStatus",
]);

const KOTLIN_BUILTINS: ReadonlySet<string> = new Set<string>([
  ...COMMON_PRIMITIVES,
  "Int", "Long", "Short", "Byte", "Float", "Double", "Char",
  "List", "MutableList", "Set", "MutableSet", "Map", "MutableMap",
  "Array", "IntArray", "LongArray", "ByteArray",
  "String", "CharSequence", "Sequence",
  "Pair", "Triple", "Result",
  "Unit", "Throwable", "Exception", "Any", "Nothing",
  "Iterable", "Iterator", "Collection",
]);

const JVM_DB_ROOTS = ["JdbcTemplate", "entityManager", "session", "repository"];
/** `session` is Hibernate's (or MyBatis', Mongo's) only when declared so: a framework's `FooSession session` is not. */
const JVM_DB_ROOT_TYPES = { session: /^(?:Session|StatelessSession|SqlSession|ClientSession)$/ };

// Domain extractors — ONE instance each, shared by the java and kotlin metas
// (instance identity = run-once in project-level passes).
const jvmFunctionsClasses = new JavaKotlinExtractor();
const jvmImportsExports = new JavaKotlinImportExportExtractor();
const jvmDataSources = new JavaKotlinDataSourceExtractor();
const jvmDataMutations = new JavaKotlinMutationExtractor();
const jvmEntities = new JavaKotlinEntityExtractor();

function jvmMeta(language: Language, opts: {
  builtinTypes: ReadonlySet<string>;
  branchNodes: string[];
  /** Lambda / nested-function node types that deepen cognitive nesting. */
  nestingNodes: string[];
  /** The node types holding a function's parameters (a lambda default there is a function of its own). */
  parameterLists?: string[];
  /**
   * Control-flow tables. Java and Kotlin share this factory but not their
   * grammars' shapes, so each supplies its own (or none, when its grammar
   * cannot support a graph honestly).
   */
  controlFlow?: LanguagePluginMeta["controlFlow"];
  apiCallRoots: string[];
  calls: CallExtractionHooks;
  preprocess?: LanguagePluginMeta["preprocess"];
}): LanguagePluginMeta {
  return {
    ...(language === "java" ? javaManifest : kotlinManifest),
    ...(opts.preprocess ? { preprocess: opts.preprocess } : {}),
    routes: javaKotlinRouteExtractor,
    // Spring Security's authorizeHttpRequests rules, on the routes they match.
    routeResolvers: [springInheritedRoutes, springInheritedGuards, jaxrsSubResourceResolver, springSecurityResolver, cxfServiceBeanResolver, cxfAddressResolver, ktorRouteFnResolver, androidScreenClasses, androidLauncherResolver, androidNavGraphResolver, haloGvkResolver],
    // Components an AndroidManifest.xml starts by name, and the Spring AOP advice a pointcut matches onto its join points.
    dispatchResolvers: [androidManifestComponents, aopAdvice],
    functionsClasses: jvmFunctionsClasses,
    requestSchema: jvmRequestSchema,
    grpcStubService: firstStub(jvmGrpcStub, jvmThriftStub),
    grpcServiceOf: firstService(jvmGrpcService, thriftServiceOf),
    importsExports: jvmImportsExports,
    dataSources: jvmDataSources,
    dataMutations: jvmDataMutations,
    entities: jvmEntities,
    builtinTypes: opts.builtinTypes,
    complexity: {
      branchNodes: new Set(opts.branchNodes),
      logicalOps: new Set(["&&", "||"]),
      nestingNodes: new Set(opts.nestingNodes),
      ...(opts.parameterLists ? { parameterListNodes: new Set(opts.parameterLists) } : {}),
    },
    regexControlFlow: BRACE_REGEX_CONTROL_FLOW,
    controlFlow: opts.controlFlow,
    knownPackages: jvmPackages,
    apiCallRoots: opts.apiCallRoots,
    dbCallRoots: JVM_DB_ROOTS,
    dbRootTypes: JVM_DB_ROOT_TYPES,
    ast: {
      typeReferences: (tree, filePath) => extractJavaKotlinTypeReferences(tree, language, filePath),
      ...(language === "kotlin" ? { facadeClass: kotlinFacadeClass, facadeFunctions: (tree, _text, filePath) => kotlinFacadeFunctions(tree, filePath), moduleValues: (tree) => kotlinModuleValues(tree), moduleBindings: (tree) => kotlinModuleBindings(tree) } : {}),
      // `package com.example.league;` — what an `import com.example.league.Club` names, whatever directory holds the file.
      packageName: (tree) => jvmPackageName(tree),
      ...(language === "kotlin" ? { localTypes: (tree: Tree) => kotlinLocalTypeNames(tree), packageHeads: kotlinPackageHeads } : {}),
      // JUnit/TestNG marks are kept for test files only, nested classes under their owners (see ../shared/test-attributes.ts).
      testCases: (fns, classes, isTest) => {
        scopeTestMarks(fns, classes, isTest);
        if (language === "kotlin" && isTest) {
          kotestSupportHooks(classes);
          markKotlinTestConstructors(classes);
        }
      },
      filePathReads: (tree, sourceText) => extractJavaKotlinFilePathReads(tree, sourceText),
      // Spring / Guice / Dagger-Hilt / CDI / Koin registrations (see di-bindings.ts).
      diBindings: (tree, sourceText) => extractJvmDiBindings(tree, sourceText, language === "kotlin" ? "kotlin" : "java"),
      // `RestClient.createClient(X.class, url)` and other proxy factories.
      // Proxy factories (Java) and Retrofit's builders (both): the base each client is made with.
      httpClientRegistrations: (tree, sourceText) => [...(language === "java" ? extractJavaClientProxies(tree, sourceText) : []), ...extractRetrofitClients(sourceText)],
      // Request input followed through a Spring / JAX-RS handler (Java's grammar only).
      taint: language === "java" ? javaTaint : kotlinTaint,
      // `@Scheduled` methods and Quartz jobs: entry points a clock runs.
      entryPoints: (_tree, sourceText) => extractJvmScheduledJobs(sourceText, language === "kotlin" ? "kotlin" : "java"),
      // `post("/auth", body)` into a helper requesting `apiUrl + API_PATH + path`.
      ...(language === "java" ? { pathArgCalls: (tree: Parameters<typeof extractJavaPathArgCalls>[0], sourceText: string) => (/"\/|"[\w.-]+\//.test(sourceText) ? extractJavaPathArgCalls(tree) : []) } : {}),
    },
    calls: opts.calls,
    securityRules: JVM_SECURITY_RULES,
    securityPostScan: jvmSecurityPostScan,
    // ONE instance for both members: core loads it once.
    reachability: javaKotlinReachability,
  };
}

export const javaMeta: LanguagePluginMeta = jvmMeta("java", {
  builtinTypes: JAVA_BUILTINS,
  branchNodes: [
    "if_statement", "while_statement", "for_statement", "enhanced_for_statement",
    "catch_clause", "ternary_expression", "switch_block_statement_group",
  ],
  nestingNodes: ["lambda_expression"],
  parameterLists: ["formal_parameters"],
  // Java is the closest of any grammar here to the C-family defaults; what it
  // adds is the enhanced `for`, the `switch` spelled as an expression node
  // even in statement position, and try-with-resources.
  controlFlow: extendControlFlow([
    ["enhanced_for_statement", "loop"],
    ["switch_expression", "switch"],
    ["switch_block", "block"],
    ["switch_block_statement_group", "case"],
    ["switch_label", "case-label"],
    ["switch_rule", "case"],
    ["try_with_resources_statement", "try"],
    ["resource_specification", "ignore"],
    ["synchronized_statement", "wrapper"],
    ["lambda_expression", "nested-function"],
    ["method_declaration", "nested-function"],
    ["constructor_declaration", "nested-function"],
    ["compact_constructor_declaration", "nested-function"],
    ["static_initializer", "nested-function"],
    ["line_comment", "ignore"],
    ["block_comment", "ignore"],
  ]),
  apiCallRoots: ["RestTemplate", "WebClient", "HttpClient", "OkHttp", "Retrofit"],
  calls: javaCallHooks,
});

export const kotlinMeta: LanguagePluginMeta = jvmMeta("kotlin", {
  builtinTypes: KOTLIN_BUILTINS,
  branchNodes: [
    "if_expression", "while_statement", "for_statement",
    "catch_block", "when_entry",
  ],
  nestingNodes: ["lambda_literal", "anonymous_function"],
  parameterLists: ["function_value_parameters"],
  // tree-sitter-kotlin names no fields at all and writes every jump as one
  // `jump_expression`, so this spec leans on both escape hatches: `shapes` for
  // which named child is the condition and which is the body, and `jumpRoles`
  // for which keyword a jump carries.
  controlFlow: extendControlFlow(
    [
      ["statements", "block"],
      ["control_structure_body", "wrapper"],
      ["function_body", "wrapper"],
      ["if_expression", "branch"],
      ["while_statement", "loop"],
      ["for_statement", "loop"],
      ["do_while_statement", "post-test-loop"],
      ["when_expression", "switch"],
      ["when_entry", "case"],
      ["when_condition", "case-label"],
      ["when_subject", "ignore"],
      ["try_expression", "try"],
      ["catch_block", "catch"],
      ["finally_block", "finally"],
      ["jump_expression", "jump"],
      ["lambda_literal", "nested-function"],
      ["anonymous_function", "nested-function"],
      ["function_declaration", "nested-function"],
      ["getter", "nested-function"],
      ["setter", "nested-function"],
      ["line_comment", "ignore"],
      ["multiline_comment", "ignore"],
    ],
    {
      // `when` runs exactly one arm; `else ->` is its catch-all.
      fallthrough: false,
      shapes: {
        if_expression: { condition: 0, consequence: 1, alternative: 2 },
        while_statement: { condition: 0, body: -1 },
        do_while_statement: { body: 0, condition: -1 },
        for_statement: { body: -1 },
        when_expression: { value: 0 },
        when_entry: { body: -1 },
        try_expression: { body: 0 },
        catch_block: { body: -1 },
        finally_block: { body: -1 },
        // Where a declaration keeps its body, for the resolver that has to
        // find the function before it can draw anything.
        function_declaration: { body: -1 },
        getter: { body: -1 },
        setter: { body: -1 },
        anonymous_function: { body: -1 },
        lambda_literal: { body: -1 },
      },
      jumpRoles: { return: "return", break: "break", continue: "continue", throw: "throw" },
    },
  ),
  apiCallRoots: ["RestTemplate", "WebClient", "HttpClient", "OkHttp", "Retrofit", "ktor"],
  calls: kotlinCallHooks,
  // tree-sitter-kotlin misreads about half of all annotated top-level
  // declarations as annotated expressions (the class, its routes and its
  // `@Binds` vanish); joining the annotations onto the keyword line and a
  // terminating `;` make every measured layout parse (see kotlin-preprocess.ts).
  // Rows at and after each declaration keyword are unchanged. A primary
  // constructor wrapped onto its own line (`class X\n@Inject\nconstructor(`)
  // is joined onto the class's line first, or the class loses its body.
  preprocess: (rawSource) => {
    const joined = joinWrappedConstructors(rawSource);
    const fixed = terminateAnnotatedDeclarations(joined ?? rawSource) ?? joined;
    return fixed === null ? null : { sourceText: fixed, language: "kotlin" };
  },
});
