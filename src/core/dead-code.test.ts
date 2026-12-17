import { describe, it, expect } from "vitest";
import { conventionRoots, analyzeUnusedCode, analyzeReachability, atLeastConfidence, parseConfidence, vendoredRoots, dropVendoredFacts, type ReachabilityInput } from "./dead-code.js";
import { createEmptyAnalysis, type ExportInfo, type FileAnalysis } from "../types/analysis.js";
import type { ReachabilityModel } from "../types/language-plugin.js";
import { ownFileUses } from "../extractors/plugins/javascript/own-file-uses.js";

describe("conventionRoots", () => {
  it("marks generated/vendored dirs by path convention (pit-stop FPs)", () => {
    const roots = conventionRoots([
      "dsps-server/src/main/java/dk/innobeat/dsps/jooq/generated/sps/tables/Student.java",
      "dsps-web/LEGACY/vendor/laravel/framework/src/Foo.php",
      "web/node_modules/lodash/index.js",
      "api/third_party/grpc/client.py",
    ]);
    expect(roots).toContain("dsps-server/src/main/java/dk/innobeat/dsps/jooq/generated");
    expect(roots).toContain("dsps-web/LEGACY/vendor");
    expect(roots).toContain("web/node_modules");
    expect(roots).toContain("api/third_party");
  });

  it("marks plugins/lib dirs only under static-asset containers", () => {
    const roots = conventionRoots([
      "dsps-web/public/js/plugins/ckeditor/ckeditor.js",
      "site/wwwroot/lib/bootstrap/bootstrap.js",
      // authored code named plugins/lib — NOT vendored
      "src/extractors/plugins/csharp/index.ts",
      "dsps_app/lib/util/ApiConnection.dart",
    ]);
    expect(roots).toContain("dsps-web/public/js/plugins");
    expect(roots).toContain("site/wwwroot/lib");
    expect(roots).not.toContain("src/extractors/plugins");
    expect(roots).not.toContain("dsps_app/lib");
  });

  it("never marks a root from the file segment itself", () => {
    expect(conventionRoots(["src/vendor.ts", "src/generated.py"])).toHaveLength(0);
  });
});

describe("vendored roots", () => {
  it("are the copied-in libraries, not codegen output", () => {
    expect(vendoredRoots([
      "league/src/main/java/com/example/league/jooq/generated/tables/Club.java",
      "league-web/public/js/plugins/editor/editor.js",
      "league-web/public/js/plugins/editor/samples/index.html",
      "garage/third_party/tyres/client.py",
      "garage/src/api/__generated__/cars.ts",
      "league-web/resources/js/pages/Fixtures.vue",
      "engine/vendored/zstd/zstd.c",
    ])).toEqual(["engine/vendored", "garage/third_party", "league-web/public/js/plugins"]);
  });

  it("include a deps folder bundling one library per subfolder, never one of the project's own modules", () => {
    // A server's bundled libraries and a fetched Erlang tree: code in two or more subfolders. A web app's own `deps/` holds its
    // request dependencies directly in it, or in one package.
    expect(vendoredRoots([
      "club-server/src/deps/tyres/tyres.c",
      "club-server/src/deps/tyres/include/tyres.h",
      "club-server/src/deps/engine/engine.c",
      "club-server/src/deps/linenoise.c",
      "league-api/app/api/deps/auth.py",
      "league-api/app/api/deps/session.py",
      "match-api/app/deps/clubs/lookup.py",
      "match-api/app/deps/clubs/page.py",
    ])).toEqual(["club-server/src/deps"]);
  });

  it("contribute no screens, routes, calls or data, and keep their structure", () => {
    const sample = createEmptyAnalysis("web/public/js/plugins/editor/samples/index.html", "html");
    sample.routes = [{ path: "/samples/index.html", kind: "frontend", calls: [], line: 1 } as never];
    sample.dataSources = [{ kind: "database", name: "find", target: "CLUB", calls: [], line: 3 }];
    sample.functions = [{ name: "boot" } as never];
    const page = createEmptyAnalysis("web/src/pages/Fixtures.js", "javascript");
    page.dataSources = [{ kind: "api-call", name: "get", target: "/api/fixtures", calls: [], line: 2 }];
    const vendored = dropVendoredFacts([sample, page]);
    expect([...vendored]).toEqual(["web/public/js/plugins/editor/samples/index.html"]);
    expect([sample.routes, sample.dataSources, sample.functions.length]).toEqual([[], [], 1]);
    expect(page.dataSources).toHaveLength(1);
  });

  it("include a library its banner marks, when such files are a small minority", () => {
    const lib = createEmptyAnalysis("webapp/js/jquery/jquery-ui.js", "javascript");
    lib.vendored = true;
    lib.dataSources = [{ kind: "api-call", name: "ajax", target: "${url}", calls: [], line: 9000 }];
    const own = Array.from({ length: 5 }, (_, i) => createEmptyAnalysis(`webapp/js/league/fixtures${i}.js`, "javascript"));
    expect([...dropVendoredFacts([lib, ...own])]).toEqual(["webapp/js/jquery/jquery-ui.js"]);
    expect(lib.dataSources).toEqual([]);
  });

  it("never an API contract its license header marks (real-repo FP: every rpc row lost)", () => {
    const proto = createEmptyAnalysis("pb/league.proto", "protobuf");
    proto.vendored = true;
    proto.routes = [{ path: "/league.MatchService/GetMatch", httpMethod: "POST", kind: "api", handler: "GetMatch", calls: [], middleware: [], line: 20 }];
    const own = Array.from({ length: 5 }, (_, i) => createEmptyAnalysis(`src/web/page${i}.ts`, "typescript"));
    expect([...dropVendoredFacts([proto, ...own])]).toEqual([]);
    expect(proto.routes).toHaveLength(1);
  });
});

describe("analyzeUnusedCode — convention merge", () => {
  const analysis = (filePath: string): FileAnalysis =>
    ({ filePath, exports: [], imports: [] }) as unknown as FileAnalysis;

  it("returns convention roots even with no barrels present", () => {
    const { generatedRoots } = analyzeUnusedCode(
      [analysis("app/jooq/generated/Tables.java"), analysis("app/src/Main.java")],
      {},
    );
    expect(generatedRoots).toEqual(["app/jooq/generated"]);
  });

  it("keeps only the shallowest root when nested", () => {
    const { generatedRoots } = analyzeUnusedCode(
      [
        analysis("web/node_modules/pkg/index.js"),
        analysis("web/node_modules/pkg/vendor/dep.js"),
      ],
      {},
    );
    expect(generatedRoots).toEqual(["web/node_modules"]);
  });
});

describe("analyzeReachability", () => {
  type Spec = Partial<FileAnalysis> & { filePath: string };
  const file = (s: Spec): FileAnalysis =>
    ({
      language: "typescript", projectId: "root", imports: [], exports: [], functions: [], classes: [],
      routes: [], subComponents: [], templateTree: [], ...s,
    }) as unknown as FileAnalysis;
  const imp = (source: string, specifiers: string[] = [], extra: Record<string, unknown> = {}) =>
    ({ source, specifiers, isDefault: false, isNamespace: false, isType: false, line: 1, ...extra });
  const exp = (name: string, extra: Partial<ExportInfo> = {}): ExportInfo => ({ name, kind: "function", line: 1, ...extra });

  /** A stub model: "./x" → "x.ts"; entries by name; `?alias` is an unknown. */
  const stubModel = (entries: string[] = [], manifest: string[] = []): ReachabilityModel => ({
    manifestEntries: manifest.map((f) => ({ file: f, reason: "package.json main" })),
    entryReason: (a) => (entries.includes(a.filePath) ? "convention" : null),
    resolve: (_from, src) => (src.startsWith("?") ? null : src.startsWith("./") ? [`${src.slice(2)}.ts`] : []),
    resolvePath: (_from, ref) => [ref.replace(/^\//, "")],
  });

  const run = (analyses: FileAnalysis[], model: ReachabilityModel, extra: Partial<ReachabilityInput> = {}) =>
    analyzeReachability({
      analyses,
      componentGraph: {},
      symbolLinks: [],
      models: new Map([["typescript", model]]),
      frameworks: new Set(),
      projectRoots: new Map([["root", ""], ["lib", "lib"]]),
      isTest: (f) => f.endsWith(".test.ts"),
      isUnauthored: () => false,
      readSource: () => undefined,
      ...extra,
    })!;

  it("does not judge a project nothing anchors, even if tests reach into it", () => {
    const r = run(
      [
        file({ filePath: "main.ts", imports: [imp("./used", ["a"])] }),
        file({ filePath: "used.ts", exports: [exp("a")] }),
        file({ filePath: "lib/x.ts", projectId: "lib" }),
        file({ filePath: "lib/x.test.ts", projectId: "lib", imports: [imp("./lib/x", ["x"])] }),
      ],
      stubModel(["main.ts"]),
    );
    expect(r.skippedProjects).toEqual([{ root: "lib", files: 1, languages: ["typescript"], reason: "no entry point found" }]);
    expect(r.files).toEqual([]);
    expect(r.judgedFiles).toBe(2);
  });

  it("anchors a handler a serverless descriptor routed onto, and reports a sibling orphan", () => {
    const r = run(
      [
        file({
          filePath: "src/handler.ts",
          exports: [exp("handler")],
          routes: [{
            path: "/clubs", httpMethod: "GET", kind: "api", handler: "handler", calls: [], line: 1,
            resolvedBy: "serverless-handler-anchor",
          } as never],
        }),
        file({ filePath: "src/orphan.ts", exports: [exp("unused")] }),
      ],
      stubModel([]),
    );
    expect(r.skippedProjects ?? []).toEqual([]);
    expect(r.entries).toEqual([{ filePath: "src/handler.ts", reason: "serverless handler" }]);
    expect(r.files.map((f) => f.filePath)).toEqual(["src/orphan.ts"]);
    expect(r.judgedFiles).toBe(2);
  });

  it("keeps test-only code alive, but reports what nothing reaches", () => {
    const r = run(
      [
        file({ filePath: "main.ts" }),
        file({ filePath: "tested.ts" }),
        file({ filePath: "tested.test.ts", imports: [imp("./tested", ["t"])] }),
        file({ filePath: "orphan.ts", imports: [imp("./orphan-dep", ["d"])] }),
        file({ filePath: "orphan-dep.ts" }),
      ],
      stubModel(["main.ts"]),
    );
    expect(r.files.map((f) => [f.filePath, f.deadImporters, f.confidence])).toEqual([
      ["orphan-dep.ts", 1, "INFERRED"],
      ["orphan.ts", 0, "INFERRED"],
    ]);
  });

  it("marks findings AMBIGUOUS behind an unresolved local import or a matching name", () => {
    const r = run(
      [
        file({ filePath: "main.ts", imports: [imp("?alias/thing", ["x"])] }),
        file({ filePath: "dead.ts" }),
      ],
      stubModel(["main.ts"]),
    );
    expect(r.unresolvedImports).toBe(1);
    expect(r.files[0]).toMatchObject({ filePath: "dead.ts", confidence: "AMBIGUOUS" });

    const named = run(
      [
        file({ filePath: "main.ts", functions: [{ name: "go", calls: [{ name: "formatPrice" }] }] as never }),
        file({ filePath: "utils/formatPrice.ts" }),
      ],
      stubModel(["main.ts"]),
    );
    expect(named.files[0]).toMatchObject({ filePath: "utils/formatPrice.ts", confidence: "AMBIGUOUS" });
  });

  it("follows names through re-exports; `export *` never forwards default", () => {
    const r = run(
      [
        file({ filePath: "main.ts", imports: [imp("./barrel", ["renamed", "fromStar", "default"], { isDefault: true })] }),
        file({
          filePath: "barrel.ts",
          exports: [
            exp("renamed", { kind: "re-export", source: "./impl", sourceName: "original" }),
            exp("*", { kind: "re-export", source: "./star" }),
            exp("default", { kind: "default" }),
          ],
        }),
        file({ filePath: "impl.ts", exports: [exp("original"), exp("other")] }),
        file({ filePath: "star.ts", exports: [exp("fromStar"), exp("default", { kind: "default" }), exp("spare")] }),
      ],
      stubModel(["main.ts"]),
    );
    expect(r.exports.map((e) => `${e.filePath} ${e.name}`)).toEqual([
      "impl.ts other",
      "star.ts default",
      "star.ts spare",
    ]);
  });

  it("never judges exports behind a namespace import, a page script, or an edge it cannot name", () => {
    const r = run(
      [
        file({ filePath: "main.ts", imports: [imp("./ns", ["ns"], { isNamespace: true })] }),
        file({ filePath: "ns.ts", exports: [exp("a")] }),
        file({ filePath: "index.html", language: "html" as never, imports: [imp("/page.ts")] }),
        file({ filePath: "page.ts", exports: [exp("b")] }),
        file({ filePath: "heuristic.ts", exports: [exp("c"), exp("d")] }),
        file({ filePath: "linked.ts", exports: [exp("e"), exp("f")] }),
      ],
      stubModel(["main.ts"]),
      {
        componentGraph: { "main.ts": ["heuristic.ts", "linked.ts"] },
        symbolLinks: [{ sourceFile: "main.ts", targetFile: "linked.ts", targetSymbol: "e" }] as never,
      },
    );
    // page.ts is anchored by the page that loads it.
    expect(r.files).toEqual([]);
    // linked.ts: the link names `e`, so only `f` is unused.
    expect(r.exports.map((e) => `${e.filePath} ${e.name}`)).toEqual(["linked.ts f"]);
  });

  it("reads every export of a module a `require` binds whole, one with a default too", () => {
    const whole = (extra: Record<string, unknown>) => run(
      [
        file({ filePath: "main.ts", imports: [imp("./season", ["season"], { isDefault: true, ...extra })] }),
        file({ filePath: "season.ts", exports: [exp("default"), exp("finish")] }),
      ],
      stubModel(["main.ts"]),
    ).exports.map((e) => `${e.filePath} ${e.name}`);
    expect(whole({ commonJs: true })).toEqual([]);
    // `import season from "./season"` binds the default alone.
    expect(whole({})).toEqual(["season.ts finish"]);
  });

  it("treats a package entry's re-exports as used and never judges its own exports", () => {
    const r = run(
      [
        file({ filePath: "index.ts", exports: [exp("api", { kind: "re-export", source: "./api" }), exp("VERSION")] }),
        file({ filePath: "api.ts", exports: [exp("api"), exp("internal")] }),
      ],
      stubModel([], ["index.ts"]),
    );
    expect(r.entryFiles).toBe(1);
    expect(r.exports.map((e) => `${e.filePath} ${e.name}`)).toEqual(["api.ts internal"]);
  });

  it("never reports what an unreadable file may load, nor test fixture data", () => {
    const r = run(
      [
        file({ filePath: "main.ts", imports: [imp("./security/scanner", ["scan"])] }),
        // scanner.ts was skipped as credential-looking: its imports are unknown.
        file({ filePath: "security/entropy.ts", exports: [exp("entropy")] }),
        file({ filePath: "elsewhere/dead.ts" }),
        file({ filePath: "test-fixtures/mini-repo/src/foo.ts" }),
      ],
      {
        ...stubModel(["main.ts"]),
        resolve: (_from, src) => (src === "./security/scanner" ? ["security/scanner.ts"] : []),
      },
      { opaqueFiles: ["security/scanner.ts"] },
    );
    expect(r.files.map((f) => f.filePath)).toEqual(["elsewhere/dead.ts"]);
    expect(r.exports).toEqual([]);
    expect(r.judgedFiles).toBe(3);
  });

  it("reads a sample folder of the repository, not a route segment below a routing root", () => {
    const r = run(
      [
        file({ filePath: "main.ts" }),
        file({ filePath: "web/pages/demo/stale.ts" }),
        file({ filePath: "examples/demo-app/pages/stale.ts" }),
      ],
      stubModel(["main.ts"]),
    );
    expect(r.files.map((f) => f.filePath)).toEqual(["web/pages/demo/stale.ts"]);
  });

  it("anchors per language: one language's entry points do not judge another's files", () => {
    const py = { ...stubModel(["app.py"]), judgeExports: false };
    const r = run(
      [
        file({ filePath: "app.py", language: "python" as never }),
        file({ filePath: "stale.py", language: "python" as never }),
        file({ filePath: "generated/types.ts" }),
      ],
      stubModel(),
      { models: new Map([["typescript", stubModel()], ["python", py]]) as never },
    );
    expect(r.files.map((f) => f.filePath)).toEqual(["stale.py"]);
    expect(r.skippedProjects).toEqual([{ root: "", files: 1, languages: ["typescript"], reason: "no entry point found" }]);
  });

  it("reaches by name from any reachable text, and anchors what configuration names", () => {
    const named: ReachabilityModel = {
      ...stubModel(["Program.cs"]),
      judgeExports: false,
      declaredNames: (a) => a.classes.map((c) => c.name),
      configMentions: new Set(["AuditPlugin"]),
    };
    const sources: Record<string, string> = {
      "Program.cs": "builder.Services.AddScoped<CarService>();",
      "CarService.cs": "class CarService { }",
      "LegacyPricing.cs": "class LegacyPricing { PricingRules r; }",
      "PricingRules.cs": "class PricingRules { }",
      "AuditPlugin.cs": "class AuditPlugin { }",
    };
    const cs = (filePath: string, name?: string) =>
      file({ filePath, language: "csharp" as never, classes: name ? ([{ name, methods: [] }] as never) : [] });
    const r = run(
      [cs("Program.cs"), cs("CarService.cs", "CarService"), cs("LegacyPricing.cs", "LegacyPricing"), cs("PricingRules.cs", "PricingRules"), cs("AuditPlugin.cs", "AuditPlugin")],
      named,
      { models: new Map([["csharp", named]]) as never, readSource: (f) => sources[f] },
    );
    expect(r.files.map((f) => [f.filePath, f.deadImporters])).toEqual([
      ["LegacyPricing.cs", 0],
      ["PricingRules.cs", 1],
    ]);
    expect(r.entryFiles).toBe(2); // Program.cs + AuditPlugin (named in configuration)
  });

  it("reaches a whole compilation unit through any of its files", () => {
    const go: ReachabilityModel = {
      ...stubModel(["main.go"]),
      judgeExports: false,
      resolve: (_f, src) => (src === "store" ? ["store/a.go"] : []),
      unitOf: (f) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ""),
    };
    const g = (filePath: string, imports: ReturnType<typeof imp>[] = []) => file({ filePath, language: "go" as never, imports });
    const r = run([g("main.go", [imp("store", ["store"])]), g("store/a.go"), g("store/b.go"), g("legacy/x.go"), g("legacy/y.go")], go, {
      models: new Map([["go", go]]) as never,
    });
    expect(r.files.map((f) => [f.filePath, f.deadImporters])).toEqual([
      ["legacy/x.go", 0],
      ["legacy/y.go", 0],
    ]);
  });

  it("treats the project root's directory as a unit too", () => {
    const go: ReachabilityModel = {
      ...stubModel(["main.go"]),
      judgeExports: false,
      resolve: () => [],
      unitOf: (f) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ""),
    };
    const g = (filePath: string) => file({ filePath, language: "go" as never });
    // `helpers.go` sits beside `main.go` in the root package: compiled with it, never imported.
    const r = run([g("main.go"), g("helpers.go"), g("legacy/x.go")], go, { models: new Map([["go", go]]) as never });
    expect(r.files.map((f) => f.filePath)).toEqual(["legacy/x.go"]);
  });

  it("returns nothing when no language declares a model", () => {
    expect(
      analyzeReachability({
        analyses: [file({ filePath: "a.ts" })],
        componentGraph: {},
        symbolLinks: [],
        models: new Map(),
        frameworks: new Set(),
        projectRoots: new Map(),
        isTest: () => false,
        isUnauthored: () => false,
        readSource: () => undefined,
      }),
    ).toBeUndefined();
  });
});

describe("analyzeUnusedCode — barrels that are not codegen", () => {
  const barrel = (dir: string): FileAnalysis =>
    ({
      filePath: `${dir}/index.ts`,
      imports: [],
      exports: ["a", "b", "c", "d", "e"].map((n) => ({ name: n, kind: "re-export", line: 1, source: `./${n}` })),
    }) as unknown as FileAnalysis;
  const leaf = (filePath: string): FileAnalysis => ({ filePath, imports: [], exports: [] }) as unknown as FileAnalysis;

  it("keeps a package's public entry barrel and a project-wired feature folder authored", () => {
    const analyses = [barrel("src"), barrel("src/feature"), leaf("src/feature/a.ts"), barrel("src/gen"), { ...leaf("src/gen/a.ts"), generated: true } as FileAnalysis];
    const graph = {
      // The feature folder reaches across the project; the generated tree only
      // into its own files and one custom client.
      "src/feature/a.ts": ["src/core/x.ts", "src/core/y.ts", "src/types.ts"],
      "src/gen/a.ts": ["src/gen/b.ts", "src/http/client.ts"],
    };
    const { generatedRoots } = analyzeUnusedCode(analyses, graph, new Set(["src/index.ts"]));
    expect(generatedRoots).toEqual(["src/gen"]);
  });

  it("does not take a self-contained authored barrel for codegen", () => {
    // `src/shared` re-exports its own utilities and depends on nothing else —
    // shaped like codegen output, but no file under it says it was generated.
    const analyses = [barrel("src/shared"), leaf("src/shared/a.ts"), leaf("src/app.ts")];
    const graph = { "src/shared/a.ts": ["src/shared/b.ts"], "src/app.ts": ["src/shared/index.ts"] };
    expect(analyzeUnusedCode(analyses, graph).generatedRoots).toEqual([]);
  });
});

describe("unused export confidence and reasons", () => {
  const file = (s: Partial<FileAnalysis> & { filePath: string }): FileAnalysis =>
    ({ language: "typescript", projectId: "root", imports: [], exports: [], functions: [], classes: [], routes: [], subComponents: [], templateTree: [], ...s }) as unknown as FileAnalysis;
  const exp = (name: string, line: number, extra: Partial<ExportInfo> = {}): ExportInfo => ({ name, kind: "function", line, ...extra });
  const model: ReachabilityModel = {
    manifestEntries: [],
    entryReason: (a) => (a.filePath === "main.ts" ? "convention" : null),
    resolve: (_from, src) => (src.startsWith("?") ? null : src.startsWith("./") ? [`${src.slice(2)}.ts`] : []),
    resolvePath: (_from, ref) => [ref.replace(/^\//, "")],
    ownFileUses,
  };
  const run = (analyses: FileAnalysis[], extra: Partial<ReachabilityInput> = {}, source?: string) =>
    analyzeReachability({
      analyses, componentGraph: {}, symbolLinks: [], models: new Map([["typescript", model]]), frameworks: new Set(),
      projectRoots: new Map([["root", ""]]), isTest: () => false, isUnauthored: () => false, readSource: () => source, ...extra,
    })!;
  const row = (r: ReturnType<typeof run>, name: string) => r.exports.find((e) => e.name === name)!;

  it("states why an unused export is clear-cut or not", () => {
    const r = run(
      [
        file({ filePath: "main.ts", imports: [{ source: "./club", specifiers: ["keep"], isDefault: false, isNamespace: false, isType: false, line: 1 } as never] }),
        file({ filePath: "club.ts", exports: [exp("keep", 1), exp("bench", 3), exp("helper", 5), exp("dead", 7)] }),
        file({ filePath: "barrel.ts", imports: [], exports: [exp("bench", 1, { kind: "re-export", source: "./club" })] }),
        file({ filePath: "main2.ts", imports: [], functions: [{ name: "go", calls: [{ name: "helper", line: 2 }] } as never] }),
      ],
      {},
      "export function keep() {}\n\nexport function bench() {}\n\nexport function helper() { return localUse(); }\n\nexport function dead() {}\nhelper();\n",
    );
    expect(row(r, "dead")).toMatchObject({ confidence: "INFERRED" });
    expect(row(r, "dead")).not.toHaveProperty("reasons");
    expect(row(r, "bench").reasons).toContain("re-exported");
    expect(row(r, "bench").confidence).toBe("INFERRED");
    expect(row(r, "helper")).toMatchObject({ confidence: "AMBIGUOUS", reasons: ["own-file-only", "name-referenced"] });
  });

  it("reads a name in a comment as no use, and keeps a real same-file use", () => {
    const analyses = [
      file({ filePath: "main.ts", imports: [{ source: "./club", specifiers: ["keep"], isDefault: false, isNamespace: false, isType: false, line: 1 } as never] }),
      file({ filePath: "club.ts", exports: [exp("keep", 2), exp("transferFee", 5), exp("kickoff", 8)] }),
    ];
    const source = [
      "/** Use `transferFee` for the fee. */", "export function keep() {}", "kickoff();", "// transferFee is documented above",
      "export function transferFee() { return 1; }", "", "", "export function kickoff() { return 2; }", "",
    ].join("\n");
    const blanking = analyzeReachability({
      analyses, componentGraph: {}, symbolLinks: [], models: new Map([["typescript", model]]), frameworks: new Set(),
      projectRoots: new Map([["root", ""]]), isTest: () => false, isUnauthored: () => false, readSource: () => source,
    })!;
    expect(row(blanking, "transferFee")).not.toHaveProperty("reasons");
    expect(row(blanking, "kickoff").reasons).toEqual(["own-file-only"]);
    // A name read on another export's line (`export const A: B = …`) is a use.
    const typed = [...analyses.slice(0, 1), file({ filePath: "club.ts", exports: [exp("keep", 1), exp("Squad", 3), exp("SQUAD", 4)] })];
    const typedSource = "export function keep() {}\n\nexport interface Squad {}\nexport const SQUAD: Squad = {};\n";
    expect(row(run(typed, {}, typedSource), "Squad").reasons).toEqual(["own-file-only"]);
    expect(row(run(typed, {}, typedSource), "SQUAD")).not.toHaveProperty("reasons");
    // A model without the own-file scan reports no own-file use.
    const bare = analyzeReachability({
      analyses, componentGraph: {}, symbolLinks: [], models: new Map([["typescript", { ...model, ownFileUses: undefined }]]), frameworks: new Set(),
      projectRoots: new Map([["root", ""]]), isTest: () => false, isUnauthored: () => false, readSource: () => source,
    })!;
    expect(row(bare, "kickoff")).not.toHaveProperty("reasons");
  });

  it("is ambiguous when the project has an import it cannot resolve", () => {
    const r = run([
      file({ filePath: "main.ts", imports: [
        { source: "?alias/x", specifiers: ["x"], isDefault: false, isNamespace: false, isType: false, line: 1 } as never,
        { source: "./club", specifiers: ["other"], isDefault: false, isNamespace: false, isType: false, line: 2 } as never,
      ] }),
      file({ filePath: "club.ts", exports: [exp("dead", 1), exp("other", 3)] }),
    ]);
    expect(row(r, "dead")).toMatchObject({ confidence: "AMBIGUOUS", reasons: ["unresolved-imports"] });
  });

  it("treats a file a deployment names as an entry point", () => {
    const analyses = [file({ filePath: "main.ts" }), file({ filePath: "jobs/trainer.ts", exports: [exp("train", 1)] })];
    expect(run(analyses).files.map((f) => f.filePath)).toEqual(["jobs/trainer.ts"]);
    const r = run(analyses, { deployEntries: [{ filePath: "jobs/trainer.ts", reason: "Procfile worker process" }] });
    expect(r.files).toEqual([]);
    expect(r.entries).toContainEqual({ filePath: "jobs/trainer.ts", reason: "Procfile worker process" });
  });

  it("keeps a file a pipeline runs alive without anchoring a project", () => {
    const ci = { passiveEntries: [{ filePath: "nightly.ts", reason: "run by .github/workflows/n.yml" }] };
    const nightly = file({ filePath: "nightly.ts", imports: [{ source: "./kit", specifiers: ["k"], isDefault: false, isNamespace: false, isType: false, line: 1 } as never] });
    const kit = file({ filePath: "kit.ts", exports: [exp("k", 1)] });
    // Anchored by `main.ts`: the script and what it imports are not reported, the stray file is.
    const anchored = run([file({ filePath: "main.ts" }), nightly, kit, file({ filePath: "stray.ts", exports: [exp("s", 1)] })], ci);
    expect(anchored.files.map((f) => f.filePath)).toEqual(["stray.ts"]);
    // Its only "entry" is the script: no starting point, so the project is not judged.
    const alone = run([nightly, kit, file({ filePath: "stray.ts", exports: [exp("s", 1)] })], ci);
    expect(alone.files).toEqual([]);
    expect(alone.skippedProjects?.length).toBeGreaterThan(0);
    // A file the model already calls an entry stays one, whatever runs it.
    const entry = run([file({ filePath: "main.ts" }), file({ filePath: "stray.ts", exports: [exp("s", 1)] })], { passiveEntries: [{ filePath: "main.ts", reason: "run by a pipeline" }] });
    expect(entry.entries).toContainEqual({ filePath: "main.ts", reason: "convention" });
    expect(entry.files.map((f) => f.filePath)).toEqual(["stray.ts"]);
  });

  it("filters by minimum confidence, reading an absent confidence as inferred", () => {
    expect(parseConfidence("Ambiguous")).toBe("AMBIGUOUS");
    expect(parseConfidence("sure")).toBeUndefined();
    expect(atLeastConfidence({ confidence: "AMBIGUOUS" }, "INFERRED")).toBe(false);
    expect(atLeastConfidence({}, "INFERRED")).toBe(true);
    expect(atLeastConfidence({ confidence: "INFERRED" }, "EXTRACTED")).toBe(false);
    expect(atLeastConfidence({ confidence: "AMBIGUOUS" }, undefined)).toBe(true);
  });
});
