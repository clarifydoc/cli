import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analysisReader } from "./changed-symbols.js";
import { scanFiles, type Scan } from "./scan-testkit.js";
import { sequenceReading } from "./sequence-frames.js";
import { diffSequences, sequenceTree, type SequenceStep } from "./sequence-diff.js";
import { buildSequence, sequenceFiles, sequenceRows, sequenceSeed } from "./sequence.js";
import type { ProjectAnalysis, SymbolLink } from "../types/analysis.js";

const model = (name: string) => `class ${name}\n  def self.${{ League: "store", Card: "stamp", Shelf: "enter", Season: "open" }[name]}(n)\n    n\n  end\nend\n`;

const RAILS: Record<string, string> = {
  "Gemfile": `source "https://rubygems.org"\ngem "rails"\n`,
  "config/routes.rb": `Rails.application.routes.draw do
  post "/clubs/sign", to: "clubs#sign"
  post "/players/rank", to: "players#rank"
end
`,
  "app/controllers/clubs_controller.rb": `class ClubsController < ActionController::Base
  before_action :check_season

  def sign
    League.store(Card.stamp(1))
    Shelf.enter(2)
    Club.create!(name: "a")
  end

  def check_season
    Season.open(1)
  end
end
`,
  "app/controllers/players_controller.rb": `class PlayersController < ActionController::Base
  include Ranking
  before_action :check_card

  def check_card
    Card.stamp(4)
  end
end
`,
  // The action stands in a module: the filter of the controller including it is the route's, not the action's.
  "app/controllers/concerns/ranking.rb": `module Ranking
  def rank
    League.store(5)
  end
end
`,
  "app/models/club.rb": "class Club < ApplicationRecord\nend\n",
  "app/models/league.rb": model("League"),
  "app/models/card.rb": model("Card"),
  "app/models/shelf.rb": model("Shelf"),
  "app/models/season.rb": model("Season"),
};

const SPRING: Record<string, string> = {
  "src/main/java/com/example/GarageController.java": `package com.example;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/garages")
public class GarageController {
  private final BayService bays;

  public GarageController(BayService bays) {
    this.bays = bays;
  }

  @PostMapping("/open")
  public String open() {
    bays.reserve(1);
    return bays.label();
  }

  @PutMapping("/change")
  public void change(@RequestBody BayForm form) {
    bays.change(
${Array.from({ length: 13 }, (_, i) => `      form.part${i}()`).join(",\n")});
  }
}
`,
  "src/main/java/com/example/BayForm.java": `package com.example;

public class BayForm {
${Array.from({ length: 13 }, (_, i) => `  public int part${i}() {\n    return ${i};\n  }\n`).join("")}}
`,
  "src/main/java/com/example/BayService.java": `package com.example;

import org.springframework.stereotype.Service;

@Service
public class BayService {
  public void reserve(int n) {
    label();
  }

  public String label() {
    return "bay";
  }

  public void change(int... parts) {
    label();
  }
}
`,
};

const EXPRESS: Record<string, string> = {
  "package.json": `{ "dependencies": { "express": "4" } }`,
  "src/app.js": `const express = require("express");
const { stamp, store } = require("./league");
const app = express();
function list(req, res) {
  store(stamp(1));
}
app.get("/clubs", stamp, list);
app.get("/cards", (req, res) => {
  const note = () => store(2);
  note();
  store(3);
});
`,
  "src/league.js": `function stamp(n) { return n; }
function store(n) { return n; }
module.exports = { stamp, store };
`,
};

/** The arrows of a diagram without its returns, lanes by the name they show. */
async function drawn(scan: Scan, route: string, depth?: number): Promise<string[]> {
  const seed = sequenceSeed(scan.summary, { route });
  const rows = sequenceRows(scan.summary);
  const reading = await sequenceReading(scan.root, sequenceFiles(scan.summary, seed, {}, rows), analysisReader(scan.out));
  return buildSequence(scan.summary, seed, { ...reading, ...(depth ? { depth } : {}) }, rows)
    .split("\n")
    .flatMap((l) => /^ {2}(?!Client|participant)(\w+)(?:->>|-\))(\w+: .+)$/.exec(l)?.slice(1).join(" > ") ?? []);
}

const steps = (tree: SequenceStep): string[] => tree.children.flatMap((c) => [c.name, ...steps(c)]);

describe("a route and the handler whose calls it carries", () => {
  let rails: Scan, spring: Scan, express: Scan;
  beforeAll(async () => {
    rails = await scanFiles(RAILS);
    spring = await scanFiles(SPRING);
    express = await scanFiles(EXPRESS);
  }, 60_000);
  afterAll(() => Promise.all([rails, spring, express].map((s) => s.done())));

  it("draws the calls and the data of a controller's action inside the action, once and in run order", async () => {
    expect(await drawn(rails, "POST /clubs/sign")).toEqual([
      "clubs_controller_rb > ClubsController: sign()",
      "ClubsController > DB_Club: Club.create!",
      "ClubsController > ClubsController: check_season()",
      "ClubsController > Season: open()",
      "ClubsController > Card: stamp()",
      "ClubsController > League: store()",
      "ClubsController > Shelf: enter()",
    ]);
  });

  it("calls a filter of the action's own class once", () => {
    const calls = rails.summary.symbolLinks!.filter((l) => l.sourceSymbol === "ClubsController.sign" && l.targetSymbol === "ClubsController.check_season");
    expect(calls).toHaveLength(1);
  });

  it("reaches as deep behind a handler as the route's own calls did", async () => {
    // The way into the action is no hop: at depth 1 its calls are drawn, and nothing they call.
    const first = await drawn(rails, "POST /clubs/sign", 1);
    expect(first).toContain("ClubsController > Shelf: enter()");
    expect(first).not.toContain("ClubsController > Season: open()");
    const seed = sequenceSeed(rails.summary, { route: "POST /clubs/sign" });
    const tree = steps(sequenceTree(rails.summary, seed, { depth: 1 }));
    expect(tree).toContain("Shelf.enter()");
    expect(tree).not.toContain("Season.open()");
    expect(sequenceFiles(rails.summary, seed, { depth: 1 })).toContain("app/models/card.rb");
  });

  it("keeps a filter the action has no call for at the route", async () => {
    expect(await drawn(rails, "POST /players/rank")).toEqual([
      "ranking_rb > PlayersController: check_card()",
      "PlayersController > Card: stamp()",
      "ranking_rb > Ranking: rank()",
      "Ranking > League: store()",
    ]);
  });

  it("draws the calls of an annotated method once", async () => {
    expect(await drawn(spring, "POST /garages/open")).toEqual([
      "GarageController_java > GarageController: open()",
      "GarageController > BayService: reserve()",
      "BayService > BayService: label()",
      "GarageController > BayService: label()",
    ]);
  });

  it("draws the call a handler runs after more others than a diagram has room for, as the route's own copy did", async () => {
    const steps = await drawn(spring, "PUT /garages/change");
    expect(steps.filter((s) => s.includes("BayForm: "))).toHaveLength(12);
    expect(steps.slice(-2)).toEqual(["GarageController > BayService: change()", "BayService > BayService: label()"]);
  });

  it("keeps the calls of an inline handler and the middleware before a named one", async () => {
    expect((await drawn(express, "GET /clubs")).sort()).toEqual(["app_js > app_js: list()", "app_js > league_js: stamp()", "app_js > league_js: stamp()", "app_js > league_js: store()"]);
    expect(await drawn(express, "GET /cards")).toContain("app_js > league_js: store()");
  });

  it("holds the steps of a checked flow once too, and reads them the same from both sides", () => {
    const seed = sequenceSeed(rails.summary, { route: "POST /clubs/sign" });
    const tree = sequenceTree(rails.summary, seed);
    expect(tree.children.map((c) => c.name)).toEqual(["ClubsController.sign()"]);
    expect(steps(tree).filter((n) => n === "League.store()")).toHaveLength(1);
    expect(diffSequences(tree, sequenceTree(rails.summary, seed))).toEqual([]);
  });
});

describe("the rows a route leaves to its handler", () => {
  const link = (sourceSymbol: string, sourceLine: number, callName: string, targetSymbol: string, targetFile = "club.rb"): SymbolLink =>
    ({ sourceFile: "club.rb", sourceSymbol, sourceLine, callName, targetFile, targetSymbol, targetLine: 4, confidence: "INFERRED", relation: "calls" }) as SymbolLink;
  const rowsOf = (symbolLinks: SymbolLink[], routes: Array<{ line: number; handler: string | null }>, symbolDataAccess: unknown[] = []) =>
    sequenceRows({ symbolLinks, symbolDataAccess, routeMap: routes.map((r) => ({ path: "/clubs", httpMethod: "GET", kind: "api", filePath: "club.rb", ...r })) } as unknown as ProjectAnalysis);
  const route = "route:GET /clubs";
  const ofRoute = (rows: ReturnType<typeof rowsOf>) => rows.calls.get(`club.rb::${route}`)!.map((l) => `${l.sourceLine} ${l.targetSymbol}`);

  it("are those of the same call only: another line, another target and a route without a named handler keep theirs", () => {
    const links = [
      link(route, 4, "Club#sign", "Club.sign"),
      link(route, 5, "store", "League.store", "league.rb"),
      link(route, 6, "store", "League.store", "league.rb"),
      link(route, 7, "stamp", "Card.stamp", "card.rb"),
      link("Club.sign", 5, "store", "League.store", "league.rb"),
      link("Club.sign", 7, "stamp", "Ticket.stamp", "ticket.rb"),
    ];
    expect(ofRoute(rowsOf(links, [{ line: 4, handler: "Club#sign" }]))).toEqual(["4 Club.sign", "6 League.store", "7 Card.stamp"]);
    expect(ofRoute(rowsOf(links, [{ line: 4, handler: null }]))).toHaveLength(4);
    // A name that only ends like the handler's, and a call on another line than the route's, are not the way to it.
    expect(ofRoute(rowsOf(links, [{ line: 4, handler: "resign" }]))).toHaveLength(4);
    expect(ofRoute(rowsOf(links, [{ line: 3, handler: "Club#sign" }]))).toHaveLength(4);
    expect(ofRoute(rowsOf(links, []))).toHaveLength(4);
  });

  it("are found behind a handler named with its parameters, and one the linker found without a row", () => {
    const store = [link(route, 5, "store", "League.store", "league.rb"), link("Club.sign", 5, "store", "League.store", "league.rb")];
    expect(ofRoute(rowsOf([link(route, 4, "sign", "Club.sign"), ...store], [{ line: 4, handler: "Club.sign(List<Card>, int)" }]))).toEqual(["4 Club.sign"]);
    // A parameter's type is no name of the handler.
    expect(ofRoute(rowsOf([link(route, 4, "Card", "Club.sign"), ...store], [{ line: 4, handler: "Club.sign(Card)" }]))).toHaveLength(2);
    const scanned = { ...link(route, 9, "sign", "Club.sign"), strategy: "route-scan" } as SymbolLink;
    expect(ofRoute(rowsOf([scanned, ...store], []))).toEqual(["9 Club.sign"]);
  });

  it("never hold the way to a handler that calls itself on its first line", () => {
    const links = [link(route, 4, "sign", "Club.sign"), link("Club.sign", 4, "sign", "Club.sign")];
    expect(ofRoute(rowsOf(links, [{ line: 4, handler: "Club#sign" }]))).toEqual(["4 Club.sign"]);
  });

  it("bring the room they had at the route, and a handler walked for itself has its own only", () => {
    const calls = Array.from({ length: 15 }, (_, i) => link("Club.sign", 5 + i, `step${i}`, `League.step${i}`, "league.rb"));
    const summary = { symbolLinks: [link(route, 4, "Club#sign", "Club.sign"), { ...calls[14]!, sourceSymbol: route }, ...calls], routeMap: [{ path: "/clubs", httpMethod: "GET", kind: "api", filePath: "club.rb", line: 4, handler: "Club#sign" }] } as unknown as ProjectAnalysis;
    const steps = (symbol: string) => buildSequence(summary, { file: "club.rb", symbol, title: "x" }).split("\n").flatMap((l) => /League: (step\d+)|: (\+\d+ more calls)/.exec(l)?.slice(1).filter(Boolean) ?? []);
    const first = Array.from({ length: 12 }, (_, i) => `step${i}`);
    expect(steps(route)).toEqual([...first, "step14", "+2 more calls"]);
    expect(steps("Club.sign")).toEqual([...first, "+3 more calls"]);
  });

  it("leave the way to the handler no hop where only a data access is shared", () => {
    const access = (symbol: string) => ({ file: "club.rb", symbol, symbolLine: 4, entity: "Club", entityMatched: true, datastore: null, sites: [{ name: "Club.find", line: 5 }] });
    const summary = { symbolLinks: [link(route, 4, "Club#sign", "Club.sign")], symbolDataAccess: [access(route), access("Club.sign")], routeMap: [{ path: "/clubs", httpMethod: "GET", kind: "api", filePath: "club.rb", line: 4, handler: "Club#sign" }] } as unknown as ProjectAnalysis;
    const text = buildSequence(summary, { file: "club.rb", symbol: route, title: "x" }, { depth: 1 });
    expect(text.match(/: Club\.find$/gm)).toHaveLength(1);
  });

  it("leave a data access the action states otherwise", () => {
    const access = (symbol: string, line: number, name: string) => ({ file: "club.rb", symbol, symbolLine: 4, entity: "Club", entityMatched: true, datastore: null, sites: [{ name, line }] });
    const links = [link(route, 4, "Club#sign", "Club.sign")];
    const of = (...rows: unknown[]) => (rowsOf(links, [{ line: 4, handler: "Club#sign" }], rows).access.get(`club.rb::${route}`) ?? []).map((d) => d.sites[0]!.name);
    expect(of(access(route, 5, "Club.find"), access("Club.sign", 5, "Club.find"))).toEqual([]);
    expect(of(access(route, 4, "Club.update"), access("Club.sign", 5, "Club.find"))).toEqual(["Club.update"]);
  });
});
