import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";

/** Half of a character as `JSON.stringify` writes it: the escape of one surrogate. A whole character is never escaped. */
const ESCAPED_HALF = /(?<!\\)(?:\\\\)*\\ud[89a-f][0-9a-f]{2}/;
const HALF = /\p{Cs}/u;
/** `count` characters of two units each: whichever limit cuts the run, it cuts inside a character in one of two alignments. */
const cups = (count: number): string => "🏆".repeat(count);

/** One project file per place that shortens text, written twice: with the run at an even and at an odd position. */
const sources = (pad: string, n: number): Record<string, string | Buffer> => ({
  [`src/doc${n}.ts`]: `/** Starts the match ${pad}${cups(150)} */\nexport function kickoff() { return 1; }\n/** Leads the match ${pad}${cups(150)} */\nexport class Referee {}\n`,
  [`src/deco${n}.ts`]: `export function Captain(name: string) { return (target: unknown) => target; }\n\n@Captain("${pad}${cups(150)}")\nexport class Club {}\n`,
  [`src/player${n}.ts`]: `export class Player {\n  name = "";\n  rename() {\n    this.name = "${pad}${cups(60)}";\n  }\n}\n`,
  [`src/todo${n}.js`]: `// TODO: replay ${pad}${cups(80)}\nfunction goal(text) {\n  return eval(text); // ${pad}${cups(80)}\n}\n`,
  [`src/server${n}.js`]: `const express = require("express");\nconst { exec } = require("child_process");\nconst app = express();\napp.get("/match${n}", (req, res) => { exec("echo ${pad}${cups(60)}" + req.query.name); res.send("ok"); });\n`,
  [`api/Cors${n}.cs`]: `namespace League;\npublic class Cors {\n  public void Set(CorsPolicyBuilder b) {\n    b.AllowAnyOrigin(); /* ${pad}${cups(60)} */\n    b.AllowCredentials();\n  }\n}\n`,
  [`api/Reader${n}.java`]: `package com.example.league;\nimport javax.xml.parsers.*;\npublic class Reader {\n  public void read() throws Exception {\n    DocumentBuilderFactory f = DocumentBuilderFactory.newInstance(); /* ${pad}${cups(60)} */\n  }\n}\n`,
  [`web/page${n}.html`]: `<html><body><a href="/clubs">${pad}${cups(40)} clubs</a></body></html>\n`,
  [`clj/routes${n}.clj`]: `(ns league.routes${n}\n  (:require [compojure.core :refer [defroutes GET]]))\n\n(defroutes club-routes\n  (GET "/clubs${n}" [] (list-clubs)))\n\n(def app\n  (-> club-routes\n      (wrap-authentication (backend "${pad}${cups(60)}"))))\n`,
  [`scala/Routes${n}.scala`]: `package league\n\nimport org.http4s._\nimport org.http4s.dsl.io._\nimport org.http4s.server.Router\n\nobject Routes${n} {\n  val clubs = HttpRoutes.of[IO] { case GET -> Root / "clubs" => Ok("x") }\n  val app = Router(prefixOf("${pad}${cups(60)}") -> clubs).orNotFound\n}\n`,
  [`.github/workflows/deploy${n}.yml`]: `name: deploy\non: push\njobs:\n  ship:\n    runs-on: ubuntu-latest\n    steps:\n      - run: kubectl apply -f garage.yml ${pad}${cups(80)}\n      - run: docker push registry.example.com/club:${n} ${pad}${cups(80)}\n`,
  // A half that stands in the input: here in a form's text; `fixed` has it in a template, in JSON, in a map and in a UTF-16 file.
  [`pascal/Bench${n}.pas`]: `unit Bench${n};\ninterface\nuses Forms;\ntype\n  TBench${n} = class(TForm)\n  end;\nimplementation\n{$R *.dfm}\nend.\n`,
  [`pascal/Bench${n}.dfm`]: `object Bench${n}Form: TBench${n}\n  Caption = 'Bench ${pad}'#55356' of the club'\n  object Swap: TButton\n    Caption = #99999999'Swap'\n    OnClick = SwapClick\n  end\nend\n`,
});

/** A BMS map whose caption runs over column 71 with a two-unit character across it. */
const card = `LINEUP  DFHMDF POS=(5,10),LENGTH=60,INITIAL='${"x".repeat(25)}🏆-`;
/** A request whose path is a local template: the call is written with that template in the local's place. */
const request = (name: string, path: string): string =>
  `export async function ${name}(id: string) {\n  const path = \`${path}\`;\n  return axios.get(withBase(path));\n}\n`;
const fixed: Record<string, string | Buffer> = {
  "src/ticket.ts": `import axios from "axios";\nimport { withBase } from "@league/urls";\n${request("loadTicket", "/tickets/\\ud83c/${id}")}${request("loadCup", "/cups/\\ud83c${`\\udfc6/${id}`}")}`,
  "maps/SQUAD.bms": `SQUAD   DFHMSD TYPE=&SYSPARM,MODE=INOUT\nPITCH   DFHMDI SIZE=(24,80),LINE=1\n${card}\n               more'\n        DFHMSD TYPE=FINAL\n        END\n`,
  "src/halftime.ts": Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('/** Half \ud83c of the match. */\nexport function halftime() { return "\ud83c"; }\n', "utf16le")]),
  "openapi.json": '{"openapi":"3.0.0","info":{"title":"League","version":"1"},"paths":{"/cups/{id}":{"get":{"operationId":"cup\\ud83c","summary":"Cup \\ud83c","tags":["\\udfc6 cups"],"responses":{"200":{"description":"ok"}}}}}}',
  "notes/match.ipynb": '{"cells":[{"cell_type":"code","metadata":{},"outputs":[],"source":["def warmup():\\n","    \\"\\"\\"Warm up \\ud83c.\\"\\"\\"\\n","    return 1\\n"]}],"metadata":{"language_info":{"name":"python"}},"nbformat":4,"nbformat_minor":5}',
  "package.json": '{"name":"league","version":"1.0.0","description":"\\ud83c","scripts":{"test":"vitest \\ud83c"},"dependencies":{"express":"4.0.0"}}',
};

const sarif = JSON.stringify({
  version: "2.1.0",
  runs: ["", "x"].map((pad) => ({
    tool: { driver: { name: "Linesman", rules: [{ id: "offside", shortDescription: { text: "Offside 🏆 \ud83c" } }] } },
    results: [
      {
        ruleId: "offside",
        level: "error",
        message: { text: `${pad}${cups(300)}` },
        locations: [{ physicalLocation: { artifactLocation: { uri: "src/player0.ts" }, region: { startLine: 2, snippet: { text: `${pad}${cups(150)}` } } } }],
        codeFlows: [
          {
            threadFlows: [
              {
                locations: [1, 2].map((startLine) => ({
                  location: { message: { text: `${pad}${cups(150)}` }, physicalLocation: { artifactLocation: { uri: "src/player0.ts" }, region: { startLine } } },
                })),
              },
            ],
          },
        ],
      },
      // No message of its own: the rule's description stands for it, and that one holds a half.
      { ruleId: "offside", locations: [{ physicalLocation: { artifactLocation: { uri: "src/player0.ts" }, region: { startLine: 3, snippet: { text: "🏆" } } } }] },
    ],
  })),
});

describe("an analysis holds no half of a character", () => {
  let root = "";
  const texts = new Map<string, string>();
  let summary: Record<string, any> = {};
  const file = (path: string): Record<string, any> => JSON.parse(texts.get(`${path}.json`)!);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "whole-characters-"));
    const project = join(root, "league");
    const all: Record<string, string | Buffer> = { ...sources("", 0), ...sources("x", 1), ...fixed };
    for (const [path, content] of Object.entries(all)) {
      await mkdir(dirname(join(project, path)), { recursive: true });
      await writeFile(join(project, path), content);
    }
    await writeFile(join(root, "linesman.sarif"), sarif);
    const git = (...args: string[]) => execFileSync("git", ["-C", project, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "ignore" });
    const key = (pad: string, id: string) => `export const key${id} = "AKIA4Q2W7XZPLM3NB6R${id}"; // ${pad}${cups(100)}\n`;
    git("init", "-q");
    await writeFile(join(project, "src", "keys.ts"), key("", "T") + key("x", "U"));
    git("add", ".");
    git("commit", "-qm", "add keys");
    await writeFile(join(project, "src", "keys.ts"), "export const key = process.env.CLUB_KEY;\n");
    git("add", ".");
    git("commit", "-qm", "read the key from env");
    await analyze({ projectRoot: project, outputDir: join(root, "out"), lsp: false, historySecrets: true, importSarif: [join(root, "linesman.sarif")] });
    for (const entry of await readdir(join(root, "out"), { recursive: true, withFileTypes: true }))
      if (entry.isFile() && entry.name.endsWith(".json")) {
        const path = join(entry.parentPath, entry.name);
        texts.set(path.slice(join(root, "out").length + 1).replaceAll("\\", "/"), await readFile(path, "utf8"));
      }
    summary = JSON.parse(texts.get("project-summary.json")!);
  }, 60_000);
  afterAll(() => rm(root, { recursive: true, force: true }));

  it("in no file it writes", () => {
    expect(texts.size).toBeGreaterThan(25);
    expect([...texts].filter(([, text]) => ESCAPED_HALF.test(text)).map(([path, text]) => `${path}: ${text.slice(Math.max(0, text.search(ESCAPED_HALF) - 60)).slice(0, 70)}`)).toEqual([]);
  });

  /** The two alignments of one place; both were shortened, and both end on a whole character. */
  const places: [string, () => unknown[]][] = [
    ["a doc comment", () => [0, 1].flatMap((n) => [file(`src/doc${n}.ts`).functions[0].doc, file(`src/doc${n}.ts`).classes[0].doc])],
    ["a decorator", () => summary.symbolLinks.map((l: any) => l.decorator).filter(Boolean)],
    ["an assigned value", () => [0, 1].map((n) => file(`src/player${n}.ts`).dataMutations[0].value)],
    ["the line of a finding", () => summary.securityIssues.filter((i: any) => !i.tool).map((i: any) => i.snippet)],
    ["a link's caption", () => [0, 1].map((n) => file(`web/page${n}.html`).interactiveElements[0].caption)],
    ["a middleware form", () => summary.routeMap.filter((r: any) => /^\/clubs[01]$/.test(r.path)).flatMap((r: any) => r.middleware)],
    ["a mount path", () => summary.routeMap.map((r: any) => r.prefixUnresolved).filter(Boolean)],
    ["a deploy command", () => summary.ciDeploys.map((d: any) => d.via)],
    ["a line of the git history", () => summary.historySecrets.findings.map((f: any) => f.snippet)],
    ["another tool's finding", () => summary.securityIssues.filter((i: any) => i.tool).flatMap((i: any) => [i.message, i.snippet, ...(i.flow ?? []).map((s: any) => s.note)])],
  ];
  it.each(places)("in %s, at either alignment", (_, values) => {
    const found = values() as string[];
    expect(found.length).toBeGreaterThanOrEqual(2);
    for (const value of found) {
      expect(value).toContain("🏆");
      expect(HALF.test(value), value.slice(-10)).toBe(false);
    }
  });

  it("marks a half that stands in the input", () => {
    expect(file("src/halftime.ts").functions[0].doc).toBe("Half \ufffd of the match.");
    expect(file("maps/SQUAD.bms").screens[0].components[0].caption).toBe(`${"x".repeat(25)}\ufffdmore`);
    expect(file("notes/match.ipynb").functions[0].doc).toBe("Warm up \ufffd.");
    expect(file("openapi.json").routes[0].handler).toBe("cup\ufffd");
    expect(texts.get("pascal/Bench0.dfm.json")).toContain("Bench \ufffd of the club");
    expect(summary.securityIssues.filter((i: any) => i.tool && i.line === 3).map((i: any) => i.message)).toContain("Offside 🏆 \ufffd");
  });

  it("marks half of an escaped character in a rebuilt template, and keeps one whose halves stand on either side of a hole", () => {
    expect(file("src/ticket.ts").dataSources.map((s: any) => s.target)).toEqual(["withBase(`/tickets/\ufffd/${id}`)", "withBase(`/cups/🏆/${id}`)"]);
  });

  it("reads a form whose text names a character that does not exist", () => {
    for (const n of [0, 1]) expect(texts.get(`pascal/Bench${n}.dfm.json`)).toContain("\ufffdSwap");
  });
});
