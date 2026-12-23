import { extractAndroidNavigation } from "./android-nav.js";
import type { Tree } from "web-tree-sitter";
import type { RouteFact, RouteInfo } from "../../../../types/analysis.js";
import type { RouteExtractor } from "../../../routes/base.js";
import { FUNCTIONAL_ROUTER_GATE_RE, classRequestMappingTemplate, declarationHasAnnotation, extractClassRequestMappingPath, extractSpringRoutes, extractSpringRoutesRegex } from "./spring.js";
import { extractJaxrsMicronautRoutes } from "./jaxrs.js";
import { extractKotlinRouterDsl } from "./functional-routes.js";
import { extractKtorRoutes } from "./ktor.js";
import { extractJavalinSparkRoutes } from "./javalin-spark.js";
import { GRAPHQL_GATE_RE, extractJvmGraphqlRoutes } from "./graphql.js";
import { extractActuatorEndpoints } from "./actuator.js";
import { extractHaloExtensionRoutes } from "./halo.js";
import { collectSecurityRules } from "./security-dsl.js";
import { collectServiceBeans } from "./service-beans.js";
import { extractComposeDestinations } from "./compose-nav.js";
import { guardsOn } from "./meta-annotations.js";
import { collectClassGuardFacts } from "../../shared/class-guards.js";
import { collectInheritedRouteFacts } from "../../shared/inherited-routes.js";

/**
 * Java / Kotlin route extraction — Spring (@GetMapping/@RequestMapping),
 * JAX-RS (@Path + @GET markers), Micronaut (@Controller + @Get), the Ktor
 * routing DSL and Javalin / Spark route calls. Each family is gated on a cheap substring so annotation-free
 * files skip the full-tree walks entirely.
 */
/** A class-level guard annotation (meta-annotations.ts `guardOf`). */
const CLASS_GUARD_GATE = /@(?:PreAuthorize|PostAuthorize|PreFilter|PostFilter|Secured|RolesAllowed|PermitAll|Anonymous|DenyAll|Authenticated)\b/;

export const javaKotlinRouteExtractor: RouteExtractor = {
  languages: ["java", "kotlin"],

  extractRoutes(tree: Tree, sourceText: string, filePath?: string, facts?: RouteFact[]): RouteInfo[] {
    const routes: RouteInfo[] = [];

    // Annotation routes name a `*Mapping`; functional endpoints build on `route()`.
    if (sourceText.includes("Mapping") || FUNCTIONAL_ROUTER_GATE_RE.test(sourceText)) {
      extractSpringRoutes(tree.rootNode, routes);
      // Recover routes from files the grammar misparsed into a routeless tree.
      if (routes.length === 0) extractSpringRoutesRegex(sourceText, routes);
    }

    // A JAX-RS interface under a client/ package is an OUTBOUND proxy
    // definition (CXF/RESTEasy client), not a served resource — extracting it
    // as a route would invert the call direction.
    const isClientFile = !!filePath && /(^|\/)clients?\//i.test(filePath.replace(/\\/g, "/"));
    // A sub-resource may carry verb markers only (`@POST void report(…)`), mounted by a locator elsewhere.
    if (!isClientFile && (/@(Path|Controller)\b/.test(sourceText) || (/\b(?:javax|jakarta)\.ws\.rs\b/.test(sourceText) && /@(?:GET|POST|PUT|DELETE|PATCH)\b/.test(sourceText)))) {
      extractJaxrsMicronautRoutes(tree.rootNode, routes, facts);
    }

    // Kotlin's `router { }` / `coRouter { }` DSL (WebFlux and MVC functional endpoints).
    if (/\b(?:coRouter|router)\s*\{/.test(sourceText) && /springframework\.web\.(?:reactive|servlet)\.function\.server/.test(sourceText)) {
      extractKotlinRouterDsl(tree.rootNode, routes);
    }

    // Halo extensions: CRUD routes generated from `@GVK` (see halo.ts).
    extractHaloExtensionRoutes(sourceText, routes, facts);

    // Spring Boot actuator endpoints the project declares.
    if (sourceText.includes("Endpoint(")) extractActuatorEndpoints(sourceText, routes);

    // Ktor verbs are maximally generic (`get`), so the DSL walk only runs in
    // files that actually import io.ktor.
    if (sourceText.includes("io.ktor")) {
      extractKtorRoutes(tree.rootNode, routes, facts);
    }

    // Javalin and Spark: routes registered by calls (`app.get("/x", ctx -> …)`, ApiBuilder, Spark's static verbs).
    if (sourceText.includes("io.javalin") || sourceText.includes("spark.")) {
      extractJavalinSparkRoutes(tree.rootNode, sourceText, routes);
    }

    // GraphQL controllers (Spring for GraphQL, Netflix DGS): the root fields they serve.
    if (GRAPHQL_GATE_RE.test(sourceText)) extractJvmGraphqlRoutes(tree.rootNode, routes);

    // Activities and fragments a file opens by class (the screen-class pass makes the classes screens).
    routes.push(...extractAndroidNavigation(sourceText));

    // Jetpack Compose navigation graphs: their destinations are the app's screens.
    if (sourceText.includes("NavHost") || sourceText.includes("androidx.navigation")) {
      extractComposeDestinations(tree.rootNode, routes);
    }

    // Spring Security's URL rules, applied to every route by springSecurityResolver.
    collectSecurityRules(sourceText, facts, /\.kts?$/.test(filePath ?? ""));

    // CXF service beans, whose jar interfaces become contract rows in cxfServiceBeanResolver.
    collectServiceBeans(sourceText, facts);

    // Class-level guards a controller's base class declares in another file (shared/class-guards.ts).
    if (facts && (routes.some((r) => r.kind === "api") || CLASS_GUARD_GATE.test(sourceText)) && /\bclass\b/.test(sourceText)) {
      const classes = tree.rootNode.descendantsOfType("class_declaration").flatMap((node) => {
        const name = node.childForFieldName("name")?.text ?? node.namedChildren.find((c) => c.type === "type_identifier")?.text;
        const derived = !!node.childForFieldName("superclass") || node.namedChildren.some((c) => c.type === "delegation_specifier" || c.type === "delegation_specifiers");
        return name ? [{ node, name, guards: guardsOn(node), derived }] : [];
      });
      collectClassGuardFacts(classes, routes, facts);
    }

    // Handlers a controller inherits from a base class, served under its own `@RequestMapping` (shared/inherited-routes.ts).
    if (facts && sourceText.includes("org.springframework") && (routes.some((r) => r.kind === "api") || /@(?:Rest)?Controller\b/.test(sourceText))) {
      const classes = tree.rootNode.descendantsOfType("class_declaration").flatMap((node) => {
        const name = node.childForFieldName("name")?.text ?? node.namedChildren.find((c) => c.type === "type_identifier")?.text;
        if (!name) return [];
        const derived = !!node.childForFieldName("superclass") || node.namedChildren.some((c) => c.type === "delegation_specifier" || c.type === "delegation_specifiers");
        const prefix = extractClassRequestMappingPath(node);
        const template = prefix ? null : classRequestMappingTemplate(node);
        return [{
          node,
          name,
          controller: ["RestController", "Controller", "RequestMapping"].some((a) => declarationHasAnnotation(node, a)),
          abstract: node.children.some((c) => c.type === "modifiers" && /\babstract\b/.test(c.text.replace(/@\w+(?:\([^)]*\))?/g, ""))),
          // A class of functional routes (`RouterFunctions.route()`) holds rows no annotation explains: `mountsOwnRows` keeps them (an abstract or copied-from non-controller still drops).
          mountsOwnRows: true,
          prefix: prefix ?? "",
          ...(template !== null ? { prefixIsRef: true } : {}),
          guards: guardsOn(node),
          versions: [],
          derived,
        }];
      });
      collectInheritedRouteFacts(classes, routes, facts);
    }

    // `@GetMapping("${service.prefix}public/user-types")`: the property's value is a prefix
    // the code does not state — the rest is the known tail a caller's URL ends with.
    for (const r of routes) {
      const m = /^\/?(\$\{[^}]+\})\/?/.exec(r.path);
      if (!m || r.prefixUnresolved) continue;
      r.path = `/${r.path.slice(m[0].length)}`.replace(/(?<!\/)\/+$/, "") || "/";
      r.prefixUnresolved = `property:${m[1]}`;
    }

    return routes;
  },
};
