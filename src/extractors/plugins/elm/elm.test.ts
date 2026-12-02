import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { FileAnalysis } from "../../../types/analysis.js";

function analyze(src: string, path = "src/Api.elm"): FileAnalysis {
  return extractWithRegex(src, path, "elm");
}
const fn = (a: FileAnalysis, name: string) => a.functions.find((f) => f.name === name);
const calls = (a: FileAnalysis, name: string) => fn(a, name)?.calls.map((c) => c.name) ?? [];
const requests = (a: FileAnalysis) => (a.dataSources ?? []).filter((d) => d.kind === "api-call").map((d) => `${d.name}@${d.line}`);

describe("Elm modules, functions, types and calls", () => {
  const a = analyze([
    "port module League.Table exposing (Club, Standing(..), points, view)",
    "",
    "import League.Match as Match exposing (kickOff, Result(..))",
    "import League.Club",
    "import Html exposing (Html, div)",
    "import Json.Decode as D",
    "",
    "{-| A club.",
    "scoreOf : Club -> Int   -- commented out, never a function",
    "-}",
    "type alias Club =",
    "    { name : String, points : Int }",
    "",
    "type Standing",
    "    = Leader Club",
    "    | Chaser Club",
    "",
    "-- helper : Int -> Int",
    "points : Club -> Int -> Int",
    "points club bonus =",
    "    club.points + bonus + bonusFor club",
    "",
    "bonusFor : Club -> Int",
    "bonusFor club =",
    "    kickOff club |> Match.play |> Maybe.withDefault 0 |> max 1",
    "",
    "view : (Maybe Club -> msg) -> Html msg",
    "view tagger =",
    "    div []",
    "        [ League.Club.badge tagger",
    "        , Html.text (String.fromInt (points x 1))",
    "        , D.field \"points\" D.int |> always (hidden 1)",
    "        ]",
    "",
    "hidden n =",
    "    n",
  ].join("\n"));

  it("reads functions with typed parameters, block ends and exposure", () => {
    expect(a.functions.map((f) => f.name)).toEqual(["points", "bonusFor", "view", "hidden"]);
    expect(fn(a, "points")!.params).toEqual([
      { name: "club", type: "Club", defaultValue: null },
      { name: "bonus", type: "Int", defaultValue: null },
    ]);
    expect(fn(a, "points")!.returnType).toBe("Int");
    expect(fn(a, "points")!.line).toBe(20);
    expect(fn(a, "points")!.endLine).toBe(21);
    expect(fn(a, "view")!.endLine).toBe(33);
    expect(fn(a, "points")!.isExported).toBe(true);
    expect(fn(a, "bonusFor")!.isExported).toBe(false);
  });

  it("reads type aliases and custom types as classes", () => {
    expect(a.classes.map((c) => `${c.name}:${c.kind ?? "class"}`)).toEqual(["Club:class", "Standing:enum"]);
  });

  it("reads imports with the names they bind", () => {
    expect(a.imports.map((i) => `${i.source}:${i.specifiers.join("+")}:${i.isNamespace}`)).toEqual([
      "League.Match:Match:true",
      "League.Match:kickOff+Result:false",
      "League.Club:League.Club:true",
      "Html:Html:true",
      "Html:Html+div:false",
      "Json.Decode:D:true",
    ]);
  });

  it("keeps calls of what the file knows, never a package's or a parameter", () => {
    expect(calls(a, "points")).toEqual(["bonusFor"]);
    expect(calls(a, "bonusFor")).toEqual(["kickOff", "Match.play"]);
    expect(calls(a, "view")).toEqual(["League.Club.badge", "points", "hidden"]);
  });

  it("owns .elm", () => {
    expect(pluginFor("elm")?.extensions).toEqual([".elm"]);
  });
});

describe("Elm HTTP requests", () => {
  const a = analyze([
    "module Api exposing (..)",
    "",
    "import Http",
    "import Http as Wire",
    "import Url.Builder as UB",
    "import Util.Http as Net",
    "",
    "clubsUrl flags =",
    "    flags.apiRoot ++ \"/api/v1/clubs\"",
    "",
    "getClubs flags receive =",
    "    Http.get",
    "        { url = \"/api/v1/clubs?sort=name\"",
    "        , expect = Http.expectJson receive clubsDecoder",
    "        }",
    "",
    "deleteClub flags id receive =",
    "    Net.deleteCar",
    "        { url = flags.apiRoot ++ \"/api/v1/clubs/\" ++ id",
    "        , account = account flags",
    "        , expect = Http.expectJson receive Api.Model.BasicResult.decoder",
    "        }",
    "",
    "putPlayer flags club player receive =",
    "    Http.request",
    "        { method = \"PUT\"",
    "        , headers = []",
    "        , url = clubsUrl flags ++ \"/\" ++ String.fromInt club.id ++ \"/players/\" ++ player",
    "        , body = Http.emptyBody",
    "        , expect = Http.expectWhatever receive",
    "        , timeout = Nothing",
    "        , tracker = Nothing",
    "        }",
    "",
    "saveClub flags club receive =",
    "    let",
    "        params =",
    "            { url = flags.apiRoot ++ path",
    "            , body = Http.jsonBody (encode club)",
    "            , expect = Http.expectJson receive decoder",
    "            }",
    "        path =",
    "            \"/api/v1/clubs/\" ++ club.id",
    "    in",
    "    if club.id == \"\" then",
    "        Net.postCar params",
    "    else",
    "        Net.putCar params",
    "",
    "squadRequest flags club =",
    "    Http.task",
    "        { method = \"GET\"",
    "        , url = UB.absolute [ \"api\", \"v1\", \"clubs\", club.id, \"squad\" ] []",
    "        , resolver = Http.stringResolver identity",
    "        , headers = [], body = Http.emptyBody, timeout = Nothing",
    "        }",
    "",
    "-- A decoy: a path in a record that is no request, a comment, a string",
    "-- Http.get { url = \"/api/v1/ghosts\", expect = x }",
    "menuItem =",
    "    { url = \"/api/v1/menu\", label = \"Menu\" }",
    "",
    "docs =",
    "    Html.a [ Html.Attributes.href \"/api/v1/docs\" ] [ text \"/api/v1/clubs\" ]",
    "",
    "{- Http.post { url = \"/api/v1/ghosts\", expect = x } -}",
    "",
    "unresolved flags path receive =",
    "    Http.get { url = flags.apiRoot ++ path, expect = Http.expectWhatever receive }",
    "",
    "touch model =",
    "    { model | url = \"/api/v1/touched\" }",
  ].join("\n"));

  it("states each request with its verb and URL template, in the helper's call line", () => {
    expect(requests(a)).toEqual([
      "GET /api/v1/clubs@12",
      "DELETE /api/v1/clubs/{id}@18",
      "PUT /api/v1/clubs/{id}/players/{player}@25",
      "POST /api/v1/clubs/{id}@46",
      "PUT /api/v1/clubs/{id}@48",
      "GET /api/v1/clubs/{id}/squad@51",
    ]);
  });

  it("states no row for a path outside a request, a comment, or a URL that is only a name", () => {
    expect(requests(a).join(" ")).not.toMatch(/ghosts|menu|docs|touched/);
    expect((a.dataSources ?? []).length).toBe(6);
  });

  it("carries the column of the call", () => {
    expect((a.dataSources ?? [])[0]!.column).toBe(4);
  });
});

describe("Elm requests join the routes of a backend", () => {
  const files: Record<string, string> = {
    "server/routes.js": [
      "const express = require('express');",
      "const app = express();",
      "app.get('/api/v1/clubs/:clubId', getClub);",
      "app.delete('/api/v1/clubs/:clubId', removeClub);",
      "app.get('/api/v1/ghosts', listGhosts);",
    ].join("\n"),
    "web/src/Api.elm": [
      "module Api exposing (getClub, removeClub)",
      "",
      "import Http",
      "",
      "getClub baseUrl clubId receive =",
      "    Http.get",
      "        { url = baseUrl ++ \"/api/v1/clubs/\" ++ clubId",
      "        , expect = Http.expectWhatever receive",
      "        }",
      "",
      "removeClub baseUrl clubId receive =",
      "    Http.request",
      "        { method = \"DELETE\"",
      "        , url = baseUrl ++ \"/api/v1/clubs/\" ++ clubId",
      "        , headers = [], body = Http.emptyBody, timeout = Nothing, tracker = Nothing",
      "        , expect = Http.expectWhatever receive",
      "        }",
    ].join("\n"),
    "web/src/Main.elm": [
      "module Main exposing (update)",
      "",
      "import Api",
      "",
      "update msg model =",
      "    ( model, Api.getClub model.base model.club Got )",
    ].join("\n"),
  };

  it("links a call to the route it names and one screen file's call to the function it makes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-elm-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const links = (summary.apiRouteLinks ?? []).map((l) => `${l.method} ${l.source}:${l.sourceLine} -> ${l.routePath}`).sort();
    expect(links).toEqual(["DELETE web/src/Api.elm:12 -> /api/v1/clubs/:clubId", "GET web/src/Api.elm:6 -> /api/v1/clubs/:clubId"]);
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile.endsWith(".elm") && l.strategy !== "reference")
      .map((l) => `${l.sourceFile}#${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`);
    expect(rows).toEqual(["web/src/Main.elm#update -Api.getClub-> web/src/Api.elm#getClub"]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});

describe("Elm long lines", () => {
  it("reads a request, imports and calls with a 100,000-space run in each in well under a second", () => {
    const gap = " ".repeat(100_000);
    const src = [
      `import Http${gap}`,
      `import Url.Builder as UB${gap}exposing (absolute)`,
      `getClub flags${gap}=`,
      `    Http.get${gap}`,
      `        { url = flags.base ++${gap}"/api/v1/clubs"${gap}`,
      `        , expect = Http.expectWhatever${gap}x`,
      `        }`,
      `url${gap}= 1`,
    ].join("\n");
    const started = Date.now();
    const a = analyze(src);
    expect(requests(a)).toEqual(["GET /api/v1/clubs@4"]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("Elm imports of project modules", () => {
  it("keeps a bare call of a project module opened whole, never a parameter or a let binding", () => {
    const a = analyze([
      "module Page.Fixture exposing (view)",
      "",
      "import Page.Data exposing (..)",
      "import Html exposing (..)",
      "",
      "view model =",
      "    let",
      "        local =",
      "            1",
      "    in",
      "    kickOff model local",
    ].join("\n"));
    expect(calls(a, "view")).toEqual(["kickOff"]);
    const closed = analyze("module A exposing (f)\n\nimport Html exposing (..)\n\nf x =\n    kickOff x\n");
    expect(calls(closed, "f")).toEqual([]);
  });

  it("drops a call into the compiler's modules only, so Time.Zone and Task.Queue stay", () => {
    const a = analyze([
      "module Page.Clock exposing (f)",
      "",
      "import Time",
      "import Time.Zone",
      "import Task.Queue as Queue",
      "import File.Upload",
      "import Json.Extra as Extra",
      "import Json.Decode as D",
      "",
      "f x =",
      "    Time.now x |> Time.Zone.shift |> Queue.enqueue |> File.Upload.send |> Extra.field |> D.int",
    ].join("\n"));
    expect(calls(a, "f")).toEqual(["Time.Zone.shift", "Queue.enqueue", "File.Upload.send", "Extra.field"]);
  });
});

describe("Elm URL suffixes", () => {
  it("ends the path where a name follows text that is no path segment", () => {
    const a = analyze([
      "module Api exposing (..)",
      "",
      "import Http",
      "",
      "search flags query =",
      "    Http.get",
      "        { url = flags.apiRoot ++ \"/api/v1/cars\" ++ query",
      "        , expect = Http.expectWhatever x",
      "        }",
      "",
      "byId flags id =",
      "    Http.get",
      "        { url = flags.apiRoot ++ \"/api/v1/cars/\" ++ id ++ \"/wheels\" ++ suffix",
      "        , expect = Http.expectWhatever x",
      "        }",
    ].join("\n"));
    expect(requests(a)).toEqual(["GET /api/v1/cars@6", "GET /api/v1/cars/{id}/wheels@12"]);
  });
});

describe("Elm pathological text", () => {
  it("reads unclosed records, comments, triple-quoted strings and thousands of bindings in linear time", () => {
    const records = Array.from({ length: 3000 }, () => "f x = Http.get { url = \"/a\" ++ x").join("\n");
    const bindings = ["g flags =", "    let", ...Array.from({ length: 5000 }, (_, i) => `        b${i} =\n            "/api/v1/cars/" ++ x`), "    in", "    Http.get { url = flags.apiRoot ++ b4999, expect = Http.expectWhatever x }"].join("\n");
    for (const src of [records, `${"{- ".repeat(3000)}\nh = 1`, `${'x = """'.repeat(3000)}\nh = 1`, bindings]) {
      const started = Date.now();
      analyze(src);
      expect(Date.now() - started).toBeLessThan(400);
    }
  });
});

describe("Elm open imports across files", () => {
  it("links a bare call to the function the opened module declares, and none to a namesake elsewhere", async () => {
    const files: Record<string, string> = {
      "web/Page/Data.elm": "module Page.Data exposing (..)\n\nkickOff x =\n    x\n",
      "web/Other/Data.elm": "module Other.Data exposing (..)\n\nkickOff x =\n    x\n",
      "web/Page/Main.elm": "module Page.Main exposing (view)\n\nimport Page.Data exposing (..)\n\nview model =\n    kickOff model\n",
    };
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-elm-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile === "web/Page/Main.elm" && l.strategy !== "reference")
      .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`);
    expect(rows).toEqual(["view -kickOff-> web/Page/Data.elm#kickOff"]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
