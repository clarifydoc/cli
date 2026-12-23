import { describe, it, expect } from "vitest";
import { extractSecurityRules, springSecurityResolver, SPRING_SECURITY_FACT } from "./security-dsl.js";
import { createEmptyAnalysis, type FileAnalysis, type RouteInfo } from "../../../../types/analysis.js";
import type { ProjectContext } from "../../../../types/project.js";

const CONFIG = `@Configuration
public class SecurityConfig {
  @Bean
  SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
    http
      .csrf(csrf -> csrf.disable())
      .authorizeHttpRequests(auth -> auth
        // static files first
        .requestMatchers(PathRequest.toStaticResources().atCommonLocations()).permitAll()
        .requestMatchers("/api/public/**", "/actuator/health").permitAll()
        .requestMatchers(HttpMethod.DELETE, "/api/cars/**").hasRole("ADMIN")
        .requestMatchers("/api/admin/*").hasAnyAuthority("SCOPE_admin", "ROLE_OPS")
        .anyRequest().authenticated());
    return http.build();
  }
}`;

const listed = (source: string, kotlin = false) =>
  extractSecurityRules(source, kotlin).map((r) => `${r.scope ? `[${r.scope.join(",")}] ` : r.scope === null ? "[?] " : ""}${r.method ?? "*"} ${r.patterns.join(",") || "<any>"} ${r.rule}`);

const route = (httpMethod: string, path: string, auth?: RouteInfo["auth"]): RouteInfo => ({ path, httpMethod, kind: "api", handler: null, calls: [], middleware: [], line: 1, ...(auth ? { auth } : {}) });

describe("Spring Security DSL", () => {
  it("reads the matchers in order, with their method, patterns and rule; skips matchers it cannot read", () => {
    expect(extractSecurityRules(CONFIG).map((r) => `${r.method ?? "*"} ${r.patterns.join(",") || "<any>"} ${r.rule}`)).toEqual([
      "* /api/public/**,/actuator/health permitAll",
      "DELETE /api/cars/** hasRole(\"ADMIN\")",
      "* /api/admin/* hasAnyAuthority(\"SCOPE_admin\", \"ROLE_OPS\")",
      "* <any> authenticated",
    ]);
  });

  it("reads the Kotlin DSL", () => {
    const kt = `http { authorizeHttpRequests { authorize("/admin/**", hasRole("ADMIN")); authorize(HttpMethod.GET, "/docs", permitAll); authorize(anyRequest, authenticated) } }`;
    expect(extractSecurityRules(kt).map((r) => `${r.method ?? "*"} ${r.patterns.join(",") || "<any>"} ${r.rule}`)).toEqual([
      "* /admin/** hasRole(\"ADMIN\")",
      "GET /docs permitAll",
      "* <any> authenticated",
    ]);
  });

  it("gives each route the first rule it matches, keeping a method annotation's own auth", () => {
    const config: FileAnalysis = { ...createEmptyAnalysis("src/SecurityConfig.java", "java"), routeFacts: [{ kind: SPRING_SECURITY_FACT, line: 1, data: { rules: extractSecurityRules(CONFIG) } }] };
    const ctl: FileAnalysis = {
      ...createEmptyAnalysis("src/CarController.java", "java"),
      routes: [
        route("GET", "/api/public/catalog"),
        route("GET", "/api/public"),
        route("DELETE", "/api/cars/{id}"),
        route("GET", "/api/cars/{id}"),
        route("POST", "/api/admin/players"),
        route("POST", "/api/admin/players/{id}/lock"),
        route("GET", "/api/me", { policies: ["isAuthenticated()"], roles: [], schemes: [], anonymous: false, inherited: false }),
      ],
    };
    springSecurityResolver.resolve([config, ctl], {} as ProjectContext);
    expect(ctl.routes.map((r) => `${r.httpMethod} ${r.path} [${r.middleware.join(",")}] ${r.auth ? (r.auth.anonymous ? "anonymous" : [...r.auth.roles, ...r.auth.policies].join("+")) : "-"}`)).toEqual([
      "GET /api/public/catalog [permitAll] anonymous",
      "GET /api/public [permitAll] anonymous",
      "DELETE /api/cars/{id} [hasRole(\"ADMIN\")] ADMIN",
      "GET /api/cars/{id} [authenticated] authenticated",
      "POST /api/admin/players [hasAnyAuthority(\"SCOPE_admin\", \"ROLE_OPS\")] SCOPE_admin+ROLE_OPS",
      "POST /api/admin/players/{id}/lock [authenticated] authenticated",
      "GET /api/me [authenticated] isAuthenticated()",
    ]);
  });

  it("reads a pattern's own comment marks as text, and skips a real comment whatever brackets it holds", () => {
    const source = `class Config {
  SecurityFilterChain chain(HttpSecurity http) {
    // it's open :-(
    http.authorizeHttpRequests(auth -> auth
        .requestMatchers("/open/**").permitAll()
        /* .requestMatchers("/old/**").denyAll( */
        .requestMatchers("/kits/**" /* see ) */, "//cdn").hasAnyRole("KIT", // the kit man )
            "COACH")
        .anyRequest().authenticated());
    return http.build();
  }
  /** Reads {@code /open/**} again. */
  char close() { return ')'; }
  /** .anyRequest().denyAll() */
}`;
    expect(listed(source)).toEqual(['* /open/** permitAll', '* /kits/**,//cdn hasAnyRole("KIT", "COACH")', "* <any> authenticated"]);
    expect(extractSecurityRules(source).map((r) => r.line)).toEqual([5, 7, 9]);
    // Kotlin nests its comments, and a raw string's backslash escapes nothing.
    const kotlin = `val root = """C:\\"""
http { authorizeHttpRequests {
  /* was /* authorize("/old", denyAll) */ authorize("/older", denyAll) */
  authorize("""/open/**""", permitAll)
  authorize(HttpMethod.PUT, "/kits/**", access("hasRole('KIT')"))
} }
/** The end. */`;
    expect(listed(kotlin, true)).toEqual(["* /open/** permitAll", "PUT /kits/** access(\"hasRole('KIT')\")"]);
  });

  it("a rule whose argument holds brackets or a function still decides before the rules after it", () => {
    const source = `http.authorizeExchange(spec -> spec
      .pathMatchers("/ops/**").access("hasRole('OPS') and hasIpAddress('10.0.0.1')")
      .pathMatchers("/api/**").access(new MatchAuthorizationManager(roles()))
      .pathMatchers("/gate").access((who, context) -> who.map(w -> allowed(w)))
      .anyExchange().permitAll());`;
    expect(listed(source)).toEqual([
      "* /ops/** access(\"hasRole('OPS') and hasIpAddress('10.0.0.1')\")",
      "* /api/** access(new MatchAuthorizationManager(roles()))",
      "* /gate access",
      "* <any> permitAll",
    ]);
    const config: FileAnalysis = { ...createEmptyAnalysis("src/Config.java", "java"), routeFacts: [{ kind: SPRING_SECURITY_FACT, line: 1, data: { rules: extractSecurityRules(source) } }] };
    const ctl: FileAnalysis = { ...createEmptyAnalysis("src/ClubController.java", "java"), routes: [route("POST", "/api/clubs"), route("GET", "/ops/cars"), route("GET", "/clubs")] };
    springSecurityResolver.resolve([config, ctl], {} as ProjectContext);
    expect(ctl.routes.map((r) => [r.auth?.anonymous, r.auth?.policies])).toEqual([
      [false, ["access"]],
      [false, ["hasRole('OPS') and hasIpAddress('10.0.0.1')"]],
      [true, []],
    ]);
  });

  it("limits a chain to the paths its securityMatcher names, asked before the chain of every request", () => {
    const chain = (matcher: string, rules: string) => `SecurityFilterChain c${rules.length}(HttpSecurity http) { ${matcher ? `http.${matcher};` : ""} http.authorizeHttpRequests(r -> r${rules}); return http.build(); }`;
    const all = chain("", '.requestMatchers("/open/**").permitAll().anyRequest().authenticated()');
    const ops = chain('securityMatcher("/ops", "/ops/**")', '.anyRequest().hasRole("OPS")');
    expect(listed(`class A { ${all} ${ops} }`)).toEqual(["* /open/** permitAll", "* <any> authenticated", '[/ops,/ops/**] * <any> hasRole("OPS")']);
    expect(listed(`class A { ${chain('securityMatchers(m -> m.requestMatchers("/ops/**"))', ".anyRequest().denyAll()")} }`)).toEqual(["[/ops/**] * <any> denyAll"]);
    expect(listed('http { securityMatcher("/ops/**")\n authorizeHttpRequests { authorize(anyRequest, denyAll) } }', true)).toEqual(["[/ops/**] * <any> denyAll"]);
    // A lambda with a block or its parameter in brackets, a matcher from a builder and any of several paths are paths too.
    const written = [
      'securityMatchers((matchers) -> matchers.requestMatchers("/ops/**"))', 'securityMatchers((RequestMatchers m) -> { m.requestMatchers("/ops/**"); })',
      'securityMatcher(PathPatternRequestMatcher.withDefaults().matcher("/ops/**"))', 'securityMatcher(new OrRequestMatcher(new AntPathRequestMatcher("/ops" + "/**")))',
    ];
    for (const matcher of written) expect(listed(`class A { ${chain(matcher, ".anyRequest().denyAll()")} }`)).toEqual(["[/ops/**] * <any> denyAll"]);
    expect(listed('fun c(http: HttpSecurity) { http.securityMatchers { it.requestMatchers("/ops/**") }\n http.authorizeHttpRequests { it.anyRequest().denyAll() } }', true)).toEqual(["[/ops/**] * <any> denyAll"]);
    // A chain whose paths are not written says so.
    const unread = ['securityMatcher(EndpointRequest.toAnyEndpoint())', 'securityMatcher(new NegatedRequestMatcher(new AntPathRequestMatcher("/ops/**")))', "securityMatcher(OPS)", 'securityMatcher(OPS + "/**")', 'securityMatcher(new AntPathRequestMatcher("/ops/**", "GET"))', 'securityMatchers(m -> m.requestMatchers(HttpMethod.GET, "/ops/**"))'];
    for (const matcher of unread) expect(listed(`class A { ${chain(matcher, '.requestMatchers("/kits").permitAll().anyRequest().denyAll()')} }`)).toEqual(["[?] * /kits permitAll", "[?] * <any> denyAll"]);
    // A method of that name is no chain's.
    expect(listed(`class A { RequestMatcher securityMatcher() { return null; } ${ops.replace(/http\.securityMatcher\([^)]*\);/, "")} }`)).toEqual(['* <any> hasRole("OPS")']);

    const fact = (path: string, source: string): FileAnalysis => ({ ...createEmptyAnalysis(path, "java"), routeFacts: [{ kind: SPRING_SECURITY_FACT, line: 1, data: { rules: extractSecurityRules(source) } }] });
    const ctl: FileAnalysis = { ...createEmptyAnalysis("src/ClubController.java", "java"), routes: [route("GET", "/ops/cars"), route("GET", "/open/clubs"), route("GET", "/clubs")] };
    springSecurityResolver.resolve([fact("src/WebConfig.java", `class A { ${all} }`), fact("src/OpsConfig.java", `class B { ${ops} }`), ctl], {} as ProjectContext);
    expect(ctl.routes.map((r) => r.middleware.join())).toEqual(['hasRole("OPS")', "permitAll", "authenticated"]);
  });

  /** The rule each path gets from configurations written as `[project, rules of its chains]`: a chain is its matcher and its rules. */
  const guarded = (paths: string[], ...configs: Array<[project: string, ...chains: Array<[matcher: string, rules: string]>]>): string[] => {
    const files = configs.map(([projectId, ...chains], i): FileAnalysis => {
      const beans = chains.map(([matcher, rules], n) => `SecurityFilterChain c${n}(HttpSecurity http) { http${matcher}.authorizeHttpRequests(r -> r${rules}); return http.build(); }`);
      return { ...createEmptyAnalysis(`${projectId}/Config${i}.java`, "java"), projectId, routeFacts: [{ kind: SPRING_SECURITY_FACT, line: 1, data: { rules: extractSecurityRules(`class A { ${beans.join(" ")} }`) } }] };
    });
    const ctl: FileAnalysis = { ...createEmptyAnalysis("league/ClubController.java", "java"), projectId: "league", routes: paths.map((p) => route("GET", p)) };
    springSecurityResolver.resolve([...files, ctl], {} as ProjectContext);
    return ctl.routes.map((r) => r.middleware.join());
  };

  it("a chain limited to paths silences the open chains of its own project only", () => {
    const limited: [string, string] = ['.securityMatcher("/api/**")', ".anyRequest().permitAll()"];
    const open: [string, string] = ["", ".anyRequest().authenticated()"];
    expect(guarded(["/api/clubs", "/clubs"], ["league", limited], ["league", open])).toEqual(["permitAll", "authenticated"]);
    expect(guarded(["/api/clubs", "/clubs"], ["garage", limited], ["league", open])).toEqual(["", "authenticated"]);
  });

  it("a chain whose paths are not written leaves a differing catch-all in doubt", () => {
    const unread: [string, string] = [".securityMatcher(API)", '.requestMatchers("/api/open").permitAll().anyRequest().authenticated()'];
    const paths = ["/api/open", "/api/clubs", "/docs"];
    expect(guarded(paths, ["league", unread, ["", '.requestMatchers("/docs").denyAll().anyRequest().permitAll()']])).toEqual(["permitAll", "", "denyAll"]);
    expect(guarded(paths, ["league", unread], ["league", ["", ".anyRequest().authenticated()"]])).toEqual(["", "authenticated", "authenticated"]);
    // Alone it says nothing of a path it does not name.
    expect(guarded(paths, ["league", unread])).toEqual(["permitAll", "", ""]);
  });

  it("asks a version variable as the versions a chain is limited to", () => {
    expect(guarded(["/api/v{version}/clubs"], ["league", ['.securityMatcher("/api/v1/**")', ".anyRequest().authenticated()"], ["", ".anyRequest().permitAll()"]])).toEqual(["authenticated"]);
  });

  it("reads literals joined with + as one pattern, and none out of a value it only sees a part of", () => {
    const source = 'http.authorizeHttpRequests(r -> r.requestMatchers("/open" + "/**", "/docs").permitAll().requestMatchers(API + "/**").denyAll().requestMatchers(HttpMethod.GET, open ? "/a" : "/**").permitAll().anyRequest().authenticated())';
    expect(listed(source)).toEqual(["* /open/**,/docs permitAll", "* <any> authenticated"]);
    const kotlin = 'http { authorizeHttpRequests { authorize("/open" + "/**", permitAll)\n authorize("/kits" + REST, denyAll)\n authorize(anyRequest, authenticated) } }';
    expect(listed(kotlin, true)).toEqual(["* /open/** permitAll", "* <any> authenticated"]);
  });

  it("asks for a route's version variable as each version the rules name", () => {
    const guards = (rules: string): string[] => {
      const config: FileAnalysis = { ...createEmptyAnalysis("src/Config.java", "java"), routeFacts: [{ kind: SPRING_SECURITY_FACT, line: 1, data: { rules: extractSecurityRules(`http.authorizeHttpRequests(r -> r${rules}.anyRequest().authenticated())`) } }] };
      const ctl: FileAnalysis = { ...createEmptyAnalysis("src/ClubController.java", "java"), routes: [route("GET", "/api/v{version}/clubs/{id}"), route("GET", "/api/v{version}/kits")] };
      springSecurityResolver.resolve([config, ctl], {} as ProjectContext);
      return ctl.routes.map((r) => r.middleware.join());
    };
    expect(guards('.requestMatchers("/api/v1/clubs/**").permitAll()')).toEqual(["permitAll", "authenticated"]);
    // One version is open and the other is not: the route says neither.
    expect(guards('.requestMatchers("/api/v1/clubs/**").permitAll().requestMatchers("/api/v2/clubs/**").denyAll()')).toEqual(["", "authenticated"]);
    // A version at another place of the path (`/v3/docs`) is none of the route's.
    expect(guards('.requestMatchers("/v3/docs/**", "/open/**").permitAll().requestMatchers("/api/v1/clubs/**").permitAll()')).toEqual(["permitAll", "authenticated"]);
    expect(guards('.requestMatchers("/open/**").permitAll()')).toEqual(["authenticated", "authenticated"]);
  });
});
