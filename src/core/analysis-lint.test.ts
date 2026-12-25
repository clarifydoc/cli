import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "fs";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { denormalizeProject } from "./element-registry.js";
import { lintAnalysis, loadFileAnalyses, type LintFinding } from "./analysis-lint.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

/** `LINT_OUTPUT_DIR` points the gate at a freshly generated set (the committed one lags the extractors between regenerations). */
const OUT = process.env.LINT_OUTPUT_DIR ?? resolve(__dirname, "..", "..", "test-output");

/** The plain loader the fixture tests use: no LSP delta merged (that one can swap in stale symbolLinks). */
function load(dir: string): { project: ProjectAnalysis; files: Map<string, FileAnalysis> } {
  const project = denormalizeProject(JSON.parse(readFileSync(join(dir, "project-summary.json"), "utf-8")));
  const files = new Map<string, FileAnalysis>();
  for (const f of project.files ?? []) {
    const p = join(dir, `${f}.json`);
    if (existsSync(p)) files.set(f, JSON.parse(readFileSync(p, "utf-8")) as FileAnalysis);
  }
  return { project, files };
}

const fixtures = existsSync(OUT) ? readdirSync(OUT).filter((d) => existsSync(join(OUT, d, "project-summary.json"))) : [];

describe("loadFileAnalyses", () => {
  it("lists the files in the order asked for, whichever is read first", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-lint-"));
    try {
      const paths = Array.from({ length: 24 }, (_, i) => `club${i}.ts`);
      // The first ones are the largest, so their reads end last.
      await Promise.all(paths.map((p, i) => writeFile(join(dir, `${p}.json`), JSON.stringify({ path: p, pad: "x".repeat(i < 4 ? 4_000_000 : 1) }))));
      expect([...(await loadFileAnalyses(dir, [...paths, "missing.ts"])).keys()]).toEqual(paths);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("lintAnalysis rules", () => {
  const base = { files: ["a.ts", "b.ts"], subProjects: [{ id: "root" }], fileProjects: { "a.ts": "root" }, routeMap: [], apiCalls: [], symbolLinks: [] } as unknown as ProjectAnalysis;
  const rules = (p: Partial<ProjectAnalysis>) => lintAnalysis({ ...base, ...p }).map((f) => f.rule);

  it("is silent on a consistent summary", () => {
    expect(rules({})).toEqual([]);
  });

  it("flags a file assigned to a missing sub-project", () => {
    expect(rules({ fileProjects: { "a.ts": "ghost" } })).toEqual(["file-project-missing"]);
  });

  it("flags two routes with one identity, not two methods or two projects", () => {
    const r = (o: object) => ({ path: "/clubs", httpMethod: "GET", kind: "api", filePath: "a.ts", line: 1, projectId: "p", ...o });
    expect(rules({ routeMap: [r({}), r({ line: 5 })] as never })).toEqual(["route-duplicate-key"]);
    expect(rules({ routeMap: [r({}), r({ httpMethod: "POST" }), r({ projectId: "q" })] as never })).toEqual([]);
  });

  it("flags an api link whose route or call the summary lacks", () => {
    const link = { source: "a.ts", sourceLine: 3, method: "GET", url: "/clubs", target: "b.ts", targetLine: 1, handler: null, routePath: "/clubs" };
    expect(rules({ apiRouteLinks: [link] as never }).sort()).toEqual(["api-link-call-missing", "api-link-route-missing"]);
    expect(
      rules({
        apiRouteLinks: [link] as never,
        routeMap: [{ path: "/clubs", filePath: "b.ts", line: 1 }] as never,
        apiCalls: [{ filePath: "a.ts", line: 3 }] as never,
      }),
    ).toEqual([]);
  });

  it("flags an entity relation to a missing entity and a screen outside the analysis", () => {
    const graph = { nodes: [{ id: "a.ts::Club", name: "Club", filePath: "a.ts", line: 1 }], edges: [{ source: "a.ts::Club", target: "a.ts::Player" }] };
    expect(rules({ entityGraph: graph as never })).toEqual(["entity-edge-node-missing"]);
    expect(rules({ screens: [{ name: "Table", filePath: "x.ts" }] as never })).toEqual(["screen-file-missing"]);
  });

  it("checks symbol links against the per-file functions and line counts", () => {
    const fa = (o: object) => ({ filePath: "a.ts", functions: [{ name: "play", line: 2, calls: [] }], classes: [], routes: [], dataSources: [], lineCount: 10, ...o }) as unknown as FileAnalysis;
    const link = (o: object) => ({ sourceFile: "a.ts", sourceSymbol: "play", sourceLine: 3, callName: "x", targetFile: "b.ts", targetSymbol: "Club.sign", targetLine: 1, confidence: "EXTRACTED", ...o });
    const files = new Map([["a.ts", fa({})], ["b.ts", fa({ filePath: "b.ts", functions: [], classes: [{ name: "Club", methods: [{ name: "sign", line: 1, calls: [] }] }] })]]);
    expect(lintAnalysis({ ...base, symbolLinks: [link({})] as never }, files)).toEqual([]);
    const bad = lintAnalysis({ ...base, symbolLinks: [link({ sourceSymbol: "ghost", sourceLine: 99, confidence: "SURE", targetFile: "zz.ts" })] as never }, files);
    expect(bad.map((f) => f.rule).sort()).toEqual(["invalid-confidence", "line-out-of-range", "symbol-link-file-missing", "symbol-link-symbol-missing"]);
  });

  it("takes a callback written in place under the id its owner path gives it", () => {
    const fa = { filePath: "a.ts", functions: [{ name: "renderTable", line: 1, endLine: 10, calls: [] }, { name: "<TableHeader:actions[].onPress@4>", line: 4, endLine: 4, calls: [] }, { name: "<TableHeader:actions[].onPress@4#2>", line: 4, endLine: 4, calls: [] }, { name: "<ClubCard:onPick@9>", line: 9, endLine: 9, calls: [] }], classes: [], routes: [], dataSources: [], lineCount: 10 } as unknown as FileAnalysis;
    const link = (o: object) => ({ sourceFile: "a.ts", sourceSymbol: "renderTable", sourceLine: 4, callName: "x", targetFile: "a.ts", targetSymbol: "renderTable.<TableHeader:actions[].onPress@4>", targetLine: 4, confidence: "EXTRACTED", ...o });
    const files = new Map([["a.ts", fa]]);
    // The id keeps a dotted label whole, as it does a dotless one and the second of one line.
    expect(lintAnalysis({ ...base, symbolLinks: [link({}), link({ targetSymbol: "renderTable.<TableHeader:actions[].onPress@4#2>" }), link({ targetSymbol: "renderTable.<ClubCard:onPick@9>", targetLine: 9 })] as never }, files)).toEqual([]);
    // A label no function of the file has still counts as missing.
    expect(lintAnalysis({ ...base, symbolLinks: [link({ targetSymbol: "renderTable.<TableHeader:actions[].onPress@7>" })] as never }, files).map((f) => f.rule)).toEqual(["symbol-link-symbol-missing"]);
  });
});

/**
 * Known defects the lint found in today's fixtures that are not fixed yet, as `fixture rule message-prefix`.
 * Empty means every fixture is clean.
 */
const ALLOWED: string[] = [
  // A binary .dfm form is read through a text rendering whose line numbers are synthetic (dfm-binary.ts), so a
  // link into it can name a line past the binary file's physical end. Not small: the viewer would need the rendering.
  "sample-delphi line-out-of-range symbol link <component> -> TAboutBox.btnOKClick",
];

describe("test-output summaries lint clean", () => {
  const all: Array<LintFinding & { fixture: string }> = [];
  for (const fx of fixtures) {
    const { project, files } = load(join(OUT, fx));
    for (const f of lintAnalysis(project, files)) all.push({ ...f, fixture: fx });
  }
  it("has no finding beyond the allow-list", () => {
    const left = all.filter((f) => !ALLOWED.some((a) => `${f.fixture} ${f.rule} ${f.message}`.startsWith(a)));
    expect(left.map((f) => `${f.fixture} ${f.rule} ${f.message}`)).toEqual([]);
  });
});
