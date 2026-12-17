/**
 * clarifydoc_rename_plan: exact spans for a definition and its callers, and a refusal (no partial plan) when
 * a caller line is not certain, an override stands in the way, or the name is taken.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { buildMcpServer } from "./server.js";
import { Sources, registrationSpan } from "./tools/rename-plan.js";

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league", version: "1.0.0" }),
  "src/club.ts": [
    "export class Club {",
    "  signPlayer(name: string) {",
    "    return name;",
    "  }",
    "}",
    "export class YouthClub extends Club {",
    "  signPlayer(name: string) {",
    "    return name + '!';",
    "  }",
    "}",
    "export function playMatch(home: string) {",
    "  return home;",
    "}",
    "export function playTwice(home: string) {",
    "  return home;",
    "}",
    "",
  ].join("\n"),
  "src/season.ts": [
    "import { playMatch, playTwice } from './club';",
    "export function openSeason() {",
    "  const first = playMatch('A');",
    "  return playMatch('B') + first;",
    "}",
    "export function openCup() {",
    "  // playTwice is only named in this comment",
    "  return playTwice('C') + playTwice('D');",
    "}",
    "export function twice() {",
    "  return playTwice('E') + playMatch('F');",
    "}",
    "",
  ].join("\n"),
  "src/senior.js": "function blowWhistle(club) { return club; }\nmodule.exports = { blowWhistle };\n",
  "src/youth.js": "function blowWhistle() { return 'youth'; }\nmodule.exports = { blowWhistle };\n",
  "src/whistles.js": [
    "function youth(list) {",
    "  const { blowWhistle } = require('./youth');",
    "  return list.map(blowWhistle);",
    "}",
    "function senior(list) {",
    "  const { blowWhistle } = require('./senior');",
    "  return list.map(blowWhistle);",
    "}",
    "module.exports = { youth, senior };",
    "",
  ].join("\n"),
};

let dir = "";
let server: ReturnType<typeof buildMcpServer>["server"];

async function plan(args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const res = (await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clarifydoc_rename_plan", arguments: args } })) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  return { text: res.result.content[0]!.text, isError: !!res.result.isError };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarifydoc-rename-"));
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  server = buildMcpServer({ projectRoot: dir, analysisDir: join(dir, "out"), allowAnalyze: true, analyzeSettings: { gitHistory: false }, log: () => {} }).server;
  await server.handleMessage({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "clarifydoc_analyze", arguments: {} } });
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("clarifydoc_rename_plan", () => {
  it("lists the definition and each caller at the columns of the name", async () => {
    const { text, isError } = await plan({ symbol: "playMatch", to: "hostMatch" });
    expect(isError).toBe(false);
    expect(text).toContain("Nothing is written");
    const spans = [...text.matchAll(/^- (\S+?):(\d+):(\d+)-(\d+)$/gm)];
    expect(spans.length).toBeGreaterThanOrEqual(3);
    for (const [, file, line, start, end] of spans) {
      const row = readFileSync(join(dir, file!), "utf-8").split("\n")[Number(line) - 1]!;
      expect(row.slice(Number(start) - 1, Number(end) - 1)).toBe("playMatch");
    }
    expect(text).toMatch(/Imports and exports naming it/);
    expect(text).toContain("Dynamic uses");
  });

  it("refuses with the rows when a caller line holds the name twice", async () => {
    const { text } = await plan({ symbol: "playTwice", to: "playCup" });
    expect(text).toContain("Refused — no plan");
    expect(text).toContain("src/season.ts:8");
    expect(text).toContain("written 2 times");
    expect(text).not.toContain("Callers (");
  });

  it("refuses a method an override stands behind", async () => {
    const { text } = await plan({ symbol: "Club.signPlayer", to: "recruit" });
    expect(text).toContain("Refused — no plan");
    expect(text).toMatch(/overrides or implements it|declared above it/);
  });

  it("refuses a name that is not an identifier, and a name already taken", async () => {
    expect((await plan({ symbol: "playMatch", to: "host match" })).isError).toBe(true);
    const taken = await plan({ symbol: "playMatch", to: "playTwice" });
    expect(taken.text).toContain("already exists beside it");
  });

  it("leaves out the import of another module's function of the name", async () => {
    const { text } = await plan({ symbol: "blowWhistle", file: "src/senior.js", to: "soundWhistle" });
    expect(text).toContain("src/whistles.js:6");
    expect(text).not.toContain("src/whistles.js:2");
  });

  it("says when nothing is named so", async () => {
    const { text, isError } = await plan({ symbol: "relegate", to: "demote" });
    expect(isError).toBe(false);
    expect(text).toContain("No function, method or class named `relegate`");
  });
});

describe("clarifydoc_rename_plan — route registrations", () => {
  const ROUTES: Record<string, string> = {
    "package.json": JSON.stringify({ name: "league-api", version: "1.0.0", dependencies: { express: "4.18.0" } }),
    "src/handlers.ts": [
      "export function playFriendly(req: any, res: any) {",
      "  res.json([]);",
      "}",
      "export function playCup(req: any, res: any) {",
      "  res.json([]);",
      "}",
      "",
    ].join("\n"),
    "src/routes.ts": [
      "import express from 'express';",
      "import { playFriendly, playCup as cup } from './handlers';",
      "const router = express.Router();",
      "router.get('/friendly', playFriendly);",
      "router.get('/cup', cup);",
      "export default router;",
      "",
    ].join("\n"),
  };
  let routesDir = "";
  let routes: ReturnType<typeof buildMcpServer>["server"];
  const ask = async (args: Record<string, unknown>): Promise<string> => {
    const res = (await routes.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clarifydoc_rename_plan", arguments: args } })) as { result: { content: Array<{ text: string }> } };
    return res.result.content[0]!.text;
  };

  beforeAll(async () => {
    routesDir = mkdtempSync(join(tmpdir(), "clarifydoc-rename-routes-"));
    for (const [name, text] of Object.entries(ROUTES)) {
      mkdirSync(dirname(join(routesDir, name)), { recursive: true });
      writeFileSync(join(routesDir, name), text);
    }
    routes = buildMcpServer({ projectRoot: routesDir, analysisDir: join(routesDir, "out"), allowAnalyze: true, analyzeSettings: { gitHistory: false }, log: () => {} }).server;
    await routes.handleMessage({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "clarifydoc_analyze", arguments: {} } });
  }, 120_000);
  afterAll(() => rmSync(routesDir, { recursive: true, force: true }));

  it("lists the route line that registers the handler in its own section, at the name", async () => {
    const text = await ask({ symbol: "playFriendly", to: "hostFriendly" });
    expect(text).toContain("Nothing is written");
    expect(text).toContain("## Route registrations (1)");
    const [, file, line, start, end] = text.match(/^- (src\/routes\.ts):(\d+):(\d+)-(\d+)$/m)!;
    expect(readFileSync(join(routesDir, file!), "utf-8").split("\n")[Number(line) - 1]!.slice(Number(start) - 1, Number(end) - 1)).toBe("playFriendly");
    expect(text).toContain("the definition, 0 call sites and 1 route registration");
  });

  it("finds the name inside a string, picks the one after `#`, and says when the line holds none", async () => {
    const rails = mkdtempSync(join(tmpdir(), "clarifydoc-rename-lines-"));
    try {
      mkdirSync(join(rails, "config"), { recursive: true });
      writeFileSync(join(rails, "config/routes.rb"), [
        "  get 'friendlies', to: 'clubs#friendly'",
        "  get 'friendly/friendly', to: 'clubs#friendly'",
        "  get 'friendly', post 'friendly'",
        "  resources :clubs",
        "  resources :clubs, only: [:friendly]",
        "",
      ].join("\n"));
      const sources = new Sources(rails);
      const at = async (line: number) => registrationSpan(sources, "config/routes.rb", line, "friendly");
      expect(await at(1)).toMatchObject({ span: { col: 32, end: 40 }, inString: true });
      expect(await at(2)).toMatchObject({ span: { col: 39, end: 47 } });
      expect((await at(3)).why).toMatch(/times on the route line|does not spell/);
      expect((await at(4)).why).toMatch(/does not spell `friendly`/);
      expect(await at(5)).toMatchObject({ span: { col: 29, end: 37 }, inString: false });
    } finally {
      rmSync(rails, { recursive: true, force: true });
    }
  });
});

describe("clarifydoc_rename_plan — a Rails-shaped project analyzed here", () => {
  let dir = "";
  let rails: ReturnType<typeof buildMcpServer>["server"];
  const ask = async (args: Record<string, unknown>): Promise<string> => {
    const res = (await rails.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clarifydoc_rename_plan", arguments: args } })) as { result: { content: Array<{ text: string }> } };
    return res.result.content[0]!.text;
  };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "clarifydoc-rename-rails-"));
    const files: Record<string, string> = {
      "Gemfile": "source 'https://rubygems.org'\ngem 'rails', '7.1.0'\n",
      "config/routes.rb": [
        "Rails.application.routes.draw do",
        "  get 'clubs', to: 'clubs#index'",
        "  resources :players",
        "  resources :coaches, only: [:index, :show]",
        "  post 'transfers' => 'clubs#create'",
        "  controller :clubs do",
        "    get 'archive', action: :archive",
        "  end",
        "  get 'rosters', to: 'rosters#index'",
        "  resources :stadiums, only: [:index], path: 'index'",
        "end",
        "",
      ].join("\n"),
      "app/controllers/clubs_controller.rb": [
        "class ClubsController < ApplicationController",
        "  def index",
        "    render json: []",
        "  end",
        "  def create",
        "    render json: {}",
        "  end",
        "  def archive",
        "    render json: []",
        "  end",
        "end",
        "",
      ].join("\n"),
      "app/controllers/players_controller.rb": ["class PlayersController < ApplicationController", "  def show", "    render json: {}", "  end", "end", ""].join("\n"),
      "app/controllers/coaches_controller.rb": ["class CoachesController < ApplicationController", "  def index", "    render json: []", "  end", "  def show", "    render json: {}", "  end", "end", ""].join("\n"),
      "app/controllers/rosters_controller.rb": ["class RostersController < ApplicationController", "  def index", "    render json: []", "  end", "end", ""].join("\n"),
      "app/controllers/stadiums_controller.rb": ["class StadiumsController < ApplicationController", "  def index", "    render json: []", "  end", "end", ""].join("\n"),
    };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    rails = buildMcpServer({ projectRoot: dir, analysisDir: join(dir, "out"), allowAnalyze: true, analyzeSettings: { gitHistory: false }, log: () => {} }).server;
    await rails.handleMessage({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "clarifydoc_analyze", arguments: {} } });
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("spells `index` once inside the 'clubs#index' string of the analyzed routes file", async () => {
    const at = await registrationSpan(new Sources(dir), "config/routes.rb", 2, "index");
    expect(at).toMatchObject({ span: { line: 2, col: 27, end: 32 }, inString: true });
    const row = readFileSync(join(dir, "config/routes.rb"), "utf-8").split("\n")[1]!;
    expect(row.slice(26, 31)).toBe("index");
    // `resources :players` spells no `show`: that line refuses.
    expect((await registrationSpan(new Sources(dir), "config/routes.rb", 3, "show")).why).toMatch(/does not spell `show`/);
  });

  const spanTexts = (text: string): string[] =>
    [...text.matchAll(/^- (config\/routes\.rb):(\d+):(\d+)-(\d+)/gm)].map(([, f, l, c, e]) => readFileSync(join(dir, f!), "utf-8").split("\n")[Number(l) - 1]!.slice(Number(c) - 1, Number(e) - 1) + `@${l}`);

  it("lists the routes.rb spans that name a controller action, in strings and as symbols", async () => {
    const text = await ask({ symbol: "index", file: "app/controllers/clubs_controller.rb", to: "list" });
    expect(text).toContain("## Route registrations (1)");
    expect(spanTexts(text)).toEqual(["index@2"]);
    expect(spanTexts(await ask({ symbol: "create", file: "app/controllers/clubs_controller.rb", to: "make" }))).toEqual(["create@5"]);
    const arch = await ask({ symbol: "archive", file: "app/controllers/clubs_controller.rb", to: "old" });
    expect(spanTexts(arch)).toEqual(["archive@7"]);
  });

  it("lists the symbol in an `only:` list, and leaves a same-named action of another controller alone", async () => {
    const text = await ask({ symbol: "index", file: "app/controllers/coaches_controller.rb", to: "list" });
    expect(spanTexts(text)).toEqual(["index@4"]);
    expect(text).not.toMatch(/routes\.rb:[29]:/);
    const rosters = await ask({ symbol: "index", file: "app/controllers/rosters_controller.rb", to: "list" });
    expect(spanTexts(rosters)).toEqual(["index@9"]);
  });

  it("refuses a `resources` line that names no action", async () => {
    const text = await ask({ symbol: "show", file: "app/controllers/players_controller.rb", to: "renamed" });
    expect(text).toContain("Refused");
    expect(text).toMatch(/config\/routes\.rb:3 — route registration of GET \/players\/:id: .*does not spell `show`/);
  });

  it("picks the symbol over a path option that reads the same", async () => {
    const stadium = await ask({ symbol: "index", file: "app/controllers/stadiums_controller.rb", to: "list" });
    expect(stadium).toContain("- config/routes.rb:10:32-37");
  });
});

describe("clarifydoc_rename_plan — a namesake exported beside a caller", () => {
  const LEDGER: Record<string, string> = {
    "CMakeLists.txt": "project(league)\n",
    "garage/ledger.h": [
      "#pragma once",
      "#include <cstdint>",
      "namespace league {",
      "bool Stamp(uint64_t tag, uint32_t value, char* buf);",
      "inline bool Stamp(uint64_t tag, int32_t value, char* buf) {",
      "  return Stamp(tag, static_cast<uint32_t>(value), buf);",
      "}",
      "}  // namespace league",
      "",
    ].join("\n"),
    "garage/ledger.cc": [
      "#include \"garage/ledger.h\"",
      "namespace league {",
      "bool Stamp(uint64_t tag, uint32_t value, char* buf) { return tag > value; }",
      "}  // namespace league",
      "",
    ].join("\n"),
  };
  let ledgerDir = "";
  let ledger: ReturnType<typeof buildMcpServer>["server"];

  beforeAll(async () => {
    ledgerDir = mkdtempSync(join(tmpdir(), "clarifydoc-rename-ledger-"));
    for (const [name, text] of Object.entries(LEDGER)) {
      mkdirSync(dirname(join(ledgerDir, name)), { recursive: true });
      writeFileSync(join(ledgerDir, name), text);
    }
    ledger = buildMcpServer({ projectRoot: ledgerDir, analysisDir: join(ledgerDir, "out"), allowAnalyze: true, analyzeSettings: { gitHistory: false }, log: () => {} }).server;
    await ledger.handleMessage({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "clarifydoc_analyze", arguments: {} } });
  }, 120_000);
  afterAll(() => rmSync(ledgerDir, { recursive: true, force: true }));

  it("refuses, never lists the caller file's own overload as exporting it", async () => {
    const res = (await ledger.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "clarifydoc_rename_plan", arguments: { symbol: "Stamp", file: "garage/ledger.cc", to: "Seal" } } })) as { result: { content: Array<{ text: string }> } };
    const text = res.result.content[0]!.text;
    // Line 5 is the header's inline overload, not the definition renamed.
    expect(text).not.toMatch(/ledger\.h:5 exports it/);
    expect(text).toContain("Refused");
    expect(text).toMatch(/garage\/ledger\.h:5 — .*another definition/);
  });
});
