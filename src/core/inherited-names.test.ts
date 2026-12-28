import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * Every plain object answers `constructor` and `toString` with what it inherits. A module, package, annotation, class, tag
 * or method of the analyzed source with such a name is none of the engine's tables: it ends no analysis, and no text of a
 * function of the engine gets into an output. `scripts/check-name-tables.mjs` finds the look-ups; this runs some of them.
 */
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league", version: "1.0.0", dependencies: { constructor: "1.0.0", react: "18.0.0" }, scripts: { build: "constructor --all" } }),
  "scripts/season.py": "import constructor\nimport valueOf\nfrom google.constructor import build\n\n\ndef season():\n    return constructor.build(build())\n",
  "src/main/java/league/ClubController.java":
    'package league;\n\nimport org.springframework.web.bind.annotation.*;\n\n@RestController\npublic class ClubController {\n  @GetMapping("/clubs")\n  public String clubs() { return "clubs"; }\n\n  @toString("/players")\n  public String players() { return "players"; }\n}\n',
  "grails-app/controllers/league/MatchController.groovy":
    'package league\n\nimport org.springframework.web.bind.annotation.*\n\n@RestController\nclass MatchController {\n  def restTemplate\n\n  @toString("/matches")\n  def matches() { restTemplate.constructor("https://cup.example.com/matches", null, String) }\n}\n',
  "Garage/Workshop.cs": "namespace Garage {\n  public class Workshop {\n    public void Park(object car) { }\n    public void Open() { Park(new constructor()); Park(new toString()); }\n  }\n}\n",
  "garage/kit.cpp": "class toString { public: int size; };\nvoid wash(int amount) {}\nvoid wash(unsigned int amount) {}\nvoid run() {\n  toString sign;\n  wash(sign);\n}\n",
  "web/index.php": '<?php echo "clubs"; ?>\n<constructor id="save">Save</constructor>\n<form><toString id="load">Load</toString></form>\n',
  "web/index.html": '<html><body><constructor id="save">Save</constructor></body></html>\n',
  "src/clubs.ts": 'import axios from "axios";\n\nexport const client = axios.create({ baseURL: "/api" });\nexport const clubs = () => constructor.get("/clubs");\n',
};

const textsIn = (folder: string): Array<{ path: string; text: string }> =>
  readdirSync(folder, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).map((path) => ({ path, text: readFileSync(path, "utf8") }));

/** The routes of the summary, after a run whose outputs hold no text of the engine's own functions. */
async function routesOf(files: Record<string, string>): Promise<string[]> {
  const scan = await scanFiles(files);
  try {
    expect(textsIn(scan.out).filter(({ text }) => /\[native code\]|\[object Object\]/.test(text)).map(({ path }) => path)).toEqual([]);
    return (scan.summary.routeMap ?? []).map((r) => `${r.httpMethod} ${r.path}`);
  } finally {
    await scan.done();
  }
}

describe("names that every object inherits", () => {
  it.each(Object.keys(FILES))("%s is analyzed to the end", async (path) => {
    await routesOf({ [path]: FILES[path]! });
  }, 60_000);

  it("an annotation so named states no route, and the routes beside it stay", async () => {
    const path = "src/main/java/league/ClubController.java";
    expect(await routesOf({ [path]: FILES[path]! })).toEqual(["GET /clubs"]);
  }, 60_000);

  it("a member of an imported module so named is no value of it, in a request or in a route's path", async () => {
    const files = {
      "package.json": JSON.stringify({ name: "league", version: "1.0.0", dependencies: { axios: "1.0.0", react: "18.0.0", "react-router-dom": "6.0.0" } }),
      "src/urls.ts": 'export const clubs = "/clubs";\n',
      "src/api.ts": 'import axios from "axios";\nimport * as urls from "./urls";\n\nexport const clubs = () => axios.get(urls.clubs);\nexport const none = () => axios.get(urls.toString);\n',
      "src/App.tsx":
        'import { Routes, Route } from "react-router-dom";\nimport * as urls from "./urls";\n\nexport function Club() { return <p>club</p>; }\nexport function App() {\n  return <Routes><Route path={`${urls.clubs}/one`} element={<Club />} /><Route path={`/x/${urls.toString}`} element={<Club />} /><Route path={`/y/${constructor}`} element={<Club />} /></Routes>;\n}\n',
    };
    const paths = await routesOf(files);
    expect(paths.filter((path) => path.includes("clubs"))).toEqual(["null /clubs/one"]);
  }, 60_000);
});
