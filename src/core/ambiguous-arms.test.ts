import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractGoModuleValues } from "../extractors/plugins/go/module-values.js";
import { goFunctions } from "../extractors/plugins/go/path-arg-calls.js";
import { extractGoRoutes } from "../extractors/plugins/go/routes.js";
import { extractXormDataSources } from "../extractors/plugins/go/xorm.js";
import { extractGroovyRoutes } from "../extractors/plugins/groovy/routes.js";
import { EXTENSION_TO_LANGUAGE, loadAllPlugins } from "../extractors/registry.js";
import type { FileAnalysis } from "../types/analysis.js";
import { analyzeFile } from "./file-analyzer.js";

/**
 * A repeated group whose arms begin alike reads each item of a line in two ways, and a line that does not match is
 * then tried in every combination. The counts below cost such a pattern five seconds and more.
 */
const LIMIT = 2000;
const timed = <T>(run: () => T): T => {
  const started = Date.now();
  const result = run();
  expect(Date.now() - started).toBeLessThan(LIMIT);
  return result;
};

/** A string that an apostrophe opens and nothing closes, with an escape before each quote. */
const OPEN_STRING = `// The kit's card: {${'\\"a\\": '.repeat(14)}`;

describe("a string left open in a line is read once", () => {
  it("in the routes of a Go function", () => {
    const lines = ["package main", 'import "github.com/gin-gonic/gin"', "func Serve(r *gin.Engine) {", '\tcup := r.Group("/cup")', "\t{", `\t\t${OPEN_STRING}`, '\t\tcup.GET("/clubs", ListClubs)', "\t}", "}"];
    expect(timed(() => extractGoRoutes(lines)).map((r) => r.path)).toEqual(["/cup/clubs"]);
  });

  it("in the string values of a Go package", () => {
    const lines = ["package main", "func topic() string {", `\t${OPEN_STRING}}`, '\treturn "goals"', "}", "var Topic = topic()"];
    expect(timed(() => extractGoModuleValues(lines))).toEqual({ Topic: "goals" });
  });

  it("in the functions of a Go file", () => {
    const lines = ["package main", "func Serve(path string) {", `\t${OPEN_STRING}}`, "\tkick(path)", "}", "func Rest() {}"];
    expect(timed(() => goFunctions(lines)).map((f) => [f.name, f.start, f.end])).toEqual([["Serve", 1, 4], ["Rest", 5, 5]]);
  });

  it("in the url mappings of Groovy", () => {
    const lines = ["class UrlMappings {", "  static mappings = {", `    ${OPEN_STRING}}`, '    "/clubs"(controller: "club", action: "list")', "  }", "}"];
    expect(timed(() => extractGroovyRoutes(lines, [], "grails-app/controllers/UrlMappings.groovy")).map((r) => r.path)).toEqual(["/clubs"]);
  });

  it("a raw string of Go knows no escape: a backslash at its end closes nothing less", () => {
    const lines = ["package main", "func Serve(path string) {", "\tkick(`{\\`, `}`)", "\tkick(`\\`, '{', \"\\\"{\")", "}", "func Rest() {}"];
    expect(goFunctions(lines).map((f) => [f.name, f.start, f.end])).toEqual([["Serve", 1, 4], ["Rest", 5, 5]]);
  });
});

describe("a list whose items a pattern read in two ways is read once", () => {
  let root: string;
  beforeAll(async () => {
    await loadAllPlugins();
    root = mkdtempSync(join(tmpdir(), "clarifydoc-arms-"));
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const analyze = async (name: string, text: string): Promise<FileAnalysis> => {
    const absolutePath = join(root, name);
    writeFileSync(absolutePath, text);
    const language = EXTENSION_TO_LANGUAGE[name.slice(name.lastIndexOf("."))]!;
    const started = Date.now();
    const outcome = await analyzeFile({ file: { absolutePath, relativePath: name, language }, frameworkIds: [], projectId: "root", outputOpts: { outputDir: root, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(), deferWrite: true });
    expect(Date.now() - started).toBeLessThan(LIMIT);
    return JSON.parse(new TextDecoder().decode(outcome!.json)) as FileAnalysis;
  };

  it("the slices and pointers before an element type (Go)", () => {
    const rows = (type: string): string[] => ["package main", 'import "xorm.io/xorm"', "func All(sess *xorm.Session) {", `\tvar clubs ${type}`, "\tsess.Find(&clubs)", "}"];
    expect(timed(() => extractXormDataSources(rows(`${"[]*".repeat(28)}club`))).map((s) => s.target ?? null)).not.toContain("Club");
    expect(extractXormDataSources(rows("[]*[]Club")).map((s) => s.target)).toEqual(["Club"]);
  });

  it("the fields of one declaration, each with a value and a space behind it (D)", async () => {
    const list = Array.from({ length: 27 }, (_, i) => `a${i} = ${i} `).join(", ");
    const { classes } = await analyze("club.d", `class Club {\n  int goals = 1 , points , away = 3 ;\n  int ${list}\n    + 1;\n}\n`);
    expect(classes[0]!.properties.map((p) => p.name)).toEqual(expect.arrayContaining(["goals", "points", "away"]));
  });

  it("the function pointers of a parameter list (C++)", async () => {
    const { functions } = await analyze("club.cpp", `void warm(int (*lap) (int), char (&name)[8]) {\n}\nvoid kick(${"(*a)".repeat(41)}\n`);
    expect(functions.map((f) => f.name)).toContain("warm");
  });

  it("the qualifiers behind a type (Objective-C)", async () => {
    const { classes } = await analyze("Club.m", `@implementation Club {\n  Bay *_home;\n}\n- (void)kick {\n  Bay * const _Nonnull bay = 1;\n  _home = bay;\n  Bay ${"const ".repeat(27)}(bay);\n}\n@end\n`);
    expect(classes[0]!.methods.map((m) => m.name)).toContain("kick");
  });

  it("the parts of a qualified name (Raku)", async () => {
    const { functions } = await analyze("Club.raku", `sub kick() {\n  League::Match-day::start(1);\n  ${"League::".repeat(28)}Cup - kick(1);\n}\n`);
    expect(functions[0]!.calls.map((c) => c.name)).toContain("League::Match-day::start");
  });
});
