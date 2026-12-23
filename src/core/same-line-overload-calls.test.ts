import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { expectCarets } from "./caret-testkit.js";
import { analyzeEach, scanFiles } from "./scan-testkit.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import { computeParamColumns } from "./param-columns.js";
import { computeParamOrigins } from "./param-origins.js";
import { expandChannelFactories } from "./channel-factories.js";
import { buildSequence } from "./sequence.js";
import { sequenceReading } from "./sequence-frames.js";
import type { FileAnalysis, ProjectAnalysis, SymbolLink } from "../types/analysis.js";

/**
 * Two calls of one overloaded name on one line are two calls: each chooses its own overload (`w.note(player); w.note(club)`),
 * exactly as they would on two lines, and calls that choose the same one stay one link.
 */
const FILES: Record<string, string> = {
  "java/Desk.java": `package com.example.league;
class Player {}
class Club {}
class Whistle {
  void note(Player p) {}
  void note(Club c) {}
  void note(Player p, int minute) {}
}
interface Shelf {
  void put(Player p);
  void put(Club c);
}
class WallShelf implements Shelf {
  public void put(Player p) {}
  public void put(Club c) {}
}
class Desk {
  Shelf shelf;
  int score(Player p) { return 1; }
  int score(Club c) { return 2; }
  void file(Whistle w, Player p, Club c) { w.note(p); w.note(c); }
  void counted(Whistle w, Player p) { w.note(p, 90); w.note(p); }
  void alike(Whistle w, Player p, Player q) { w.note(p); w.note(q); }
  void half(Whistle w, Player p) { w.note(p, 90); w.note(Referee.pick()); }
  void again(Whistle w, Player p, Club c) { w.note(p); w.note(c); w.note(p); }
  int total(Player p, Club c) { return score(p) + score(c); }
  void stack(Player p, Club c) { shelf.put(p); shelf.put(c); }
  void load(Player p) { load(p, 1); load(2, p); }
  void load(Player p, int bay) {}
  void load(int bay, Player p) {}
}
abstract class Board {
  abstract void post(Player p);
  abstract void post(Club c);
  void all(Player p, Club c) { post(p); post(c); }
}
class CorkBoard extends Board {
  void post(Player p) {}
  void post(Club c) {}
}
`,
  "java/ClubController.java": `package com.example.league;
import org.springframework.web.bind.annotation.*;
@RestController
class ClubController {
  private final ClubStore store;
  ClubController(ClubStore store) { this.store = store; }
  @GetMapping("/clubs")
  String find(@RequestParam String name) {
    store.search(name, 1); store.search(7);
    return "ok";
  }
  @GetMapping("/seasons")
  String season(@RequestParam String name) {
    store.season(name, 1); store.season(name);
    return "ok";
  }
}
`,
  "java/ClubStore.java": `package com.example.league;
import java.sql.*;
class ClubStore {
  private Statement statement;
  void search(String name, int page) throws SQLException {
    statement.executeQuery("SELECT * FROM clubs WHERE name = '" + name + "'");
  }
  void search(int id) throws SQLException {
    statement.executeQuery("SELECT * FROM clubs WHERE id = 1");
  }
  void season(String name, int page) throws SQLException {
    statement.executeQuery("SELECT * FROM seasons WHERE name = '" + name + "'");
  }
  void season(String name) throws SQLException {
    statement.executeQuery("SELECT * FROM seasons WHERE title = '" + name + "'");
  }
}
`,
  "java/TicketEndpoint.java": `package com.example.league;
import org.springframework.web.reactive.function.server.*;
class TicketEndpoint {
  RouterFunction<ServerResponse> endpoint() {
    return RouterFunctions.route()
        .POST("/tickets", request -> request.formData()
            .map(Claim::new)
            .flatMap(claim -> ServerResponse.ok().build()))
        .build();
  }
  static class Claim {
    private final Object form;
    Claim(Object form) { this.form = form; }
    Claim(Object form, int seat) { this.form = form; }
  }
}
`,
  "cpp/match.h": `#pragma once
namespace league {
struct Keeper {};
struct Garage {};
struct Horn {
  void sound(const Keeper& k) { }
  void sound(const Garage& g) { }
};
inline int rank(const Keeper& k) { return 1; }
inline int rank(const Garage& g) { return 2; }
inline int sum(Horn& h, Keeper k, Garage g) { h.sound(k); h.sound(g); return rank(k) + rank(g); }
template <class... Rest>
void pass(Horn& h, Keeper k, Rest... rest) { h.sound(k); h.sound(rest...); }
}
`,
  "cpp/shard.cc": `struct Shard {
  static bool late(unsigned int kick) { return kick > 90; }
  static bool late(const char* kick) { return kick != 0; }
  void run() {
    LEAGUE_EACH_KICK(kick) {
      unsigned int minute = kick + 1;
      if (late(minute)) continue;
    }
  }
};
`,
  "cs/Bench.cs": `namespace League {
  public class Coach {}
  public class Mechanic {}
  public class Badge {
    public Badge(Coach c) {}
    public Badge(Mechanic m) {}
  }
  public class Bench {
    public void Seat(Coach c, Mechanic m) { Wear(new Badge(c), new Badge(m)); }
    void Wear(Badge a, Badge b) {}
  }
}
`,
  "kt/Turnpike.kt": `package com.example.turnpike
class Fan
class Steward
class Gate {
  fun open(f: Fan) {}
  fun open(s: Steward) {}
}
class Fence {
  fun open(f: Fan) {}
}
class Turnpike(val gate: Gate, val fence: Fence) {
  fun walk(g: Gate, f: Fan, s: Steward) { g.open(f); g.open(s) }
  fun round(f: Fan, s: Steward) { gate.open(f); gate.open(s); fence.open(f) }
  fun safe(g: Gate?, f: Fan, s: Steward) { g!!.open(f); g!!.open(s); g?.open(f) }
}
`,
  "scala/Pitch.scala": `package league
class Ball
class Flag
class Line {
  def cross(b: Ball): Int = 1
  def cross(f: Flag): Int = 2
}
class Pitch {
  def both(l: Line, b: Ball, f: Flag): Int = l.cross(b) + l.cross(f)
}
`,
};

describe("two calls of one overloaded name on one line", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
    summary = scan.summary;
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  const reached = (caller: string, call: string): string[] =>
    summary.symbolLinks
      .filter((l) => l.sourceSymbol.replace(/\(.*$/s, "") === caller && l.callName === call && l.relation !== "reference")
      .map((l) => `${l.targetSymbol} ${l.confidence}${l.overloadsFit ? ` of ${l.overloadsFit}` : ""}`)
      .sort();

  it("Java: each call reaches the overload it passes", () => {
    expect(reached("Desk.file", "w.note")).toEqual(["Whistle.note(Club) INFERRED", "Whistle.note(Player) INFERRED"]);
    expect(reached("Desk.counted", "w.note")).toEqual(["Whistle.note(Player) INFERRED", "Whistle.note(Player,int) INFERRED"]);
    expect(reached("Desk.total", "score")).toEqual(["Desk.score(Club) EXTRACTED", "Desk.score(Player) EXTRACTED"]);
    expect(reached("Desk.load", "load")).toEqual(["Desk.load(Player,int) EXTRACTED", "Desk.load(int,Player) EXTRACTED"]);
  });

  it("Java: calls that choose one overload are one link", () => {
    expect(reached("Desk.alike", "w.note")).toEqual(["Whistle.note(Player) INFERRED"]);
    expect(reached("Desk.again", "w.note")).toEqual(["Whistle.note(Club) INFERRED", "Whistle.note(Player) INFERRED"]);
  });

  it("Java: a call nothing decides is a tie beside the one that chose", () => {
    const links = reached("Desk.half", "w.note");
    expect(links).toHaveLength(2);
    expect(links).toContain("Whistle.note(Player,int) INFERRED");
    expect(links.filter((l) => l.endsWith(" AMBIGUOUS of 2"))).toHaveLength(1);
  });

  it("Java: each call through an interface is redirected to its own implementation", () => {
    expect(reached("Desk.stack", "shelf.put")).toEqual(["WallShelf.put(Club) INFERRED", "WallShelf.put(Player) INFERRED"]);
  });

  it("Java: two calls of an abstract method each reach the subclass's overload", () => {
    expect(reached("Board.all", "post")).toEqual(["CorkBoard.post(Club) INFERRED", "CorkBoard.post(Player) INFERRED"]);
  });

  it("Java: a route's own links are its method's", () => {
    const targets = (source: string) => summary.symbolLinks.filter((l) => l.sourceSymbol === source && l.callName === "store.search").map((l) => l.targetSymbol).sort();
    expect(targets("route:GET /clubs")).toEqual(["ClubStore.search(String,int)", "ClubStore.search(int)"]);
    expect(targets("route:GET /clubs")).toEqual(targets("ClubController.find"));
  });

  it("request input is followed into the overload its own call reaches", () => {
    const followed = (summary.securityIssues ?? []).filter((i) => i.filePath === "java/ClubStore.java" && i.flow).map((i) => `${i.line} ${/passed in through (\S+)\(\)/.exec(i.message)?.[1]}`);
    expect(followed.sort()).toEqual(["12 store.season", "15 store.season", "6 store.search"]);
  });

  it("Java: a constructor reference in a route's body reaches the constructor the value it is handed fits", () => {
    const links = summary.symbolLinks.filter((l) => l.sourceSymbol.startsWith("route:POST") && /Claim/.test(l.callName));
    expect(links.map((l) => l.targetSymbol)).toEqual(["TicketEndpoint.Claim.Claim(Object)"]);
  });

  it("C++: members and functions, and a call whose arguments are not counted ties", () => {
    expect(reached("sum", "h.sound").map((l) => l.replace(/^.*\((?:const )?(\w+)&?\) /, "$1 "))).toEqual(["Garage INFERRED", "Keeper INFERRED"]);
    expect(reached("sum", "rank")).toHaveLength(2);
    const pack = reached("pass", "h.sound");
    expect(pack).toHaveLength(2);
    expect(pack.filter((l) => l.endsWith(" AMBIGUOUS of 2"))).toHaveLength(1);
  });

  it("C++: a call read twice, in its function and in a macro's block of it, chooses once", () => {
    const links = summary.symbolLinks.filter((l) => l.callName === "late");
    expect(new Set(links.map((l) => `${l.targetLine} ${l.confidence}`)).size).toBe(1);
    expect(links[0]!.targetLine).toBe(2);
    expect(links.some((l) => l.confidence === "AMBIGUOUS")).toBe(false);
  });

  it("C#, Kotlin and Scala: the same", () => {
    expect(reached("Bench.Seat", "new Badge")).toEqual(["Badge.Badge(Coach) EXTRACTED", "Badge.Badge(Mechanic) EXTRACTED"]);
    expect(reached("Turnpike.walk", "g.open")).toEqual(["Gate.open(Fan) INFERRED", "Gate.open(Steward) INFERRED"]);
    expect(reached("Pitch.both", "l.cross")).toEqual(["Line.cross(Ball) INFERRED", "Line.cross(Flag) INFERRED"]);
  });

  it("each link says where on the line its calls start, only where the line holds another's", () => {
    const columns = (caller: string): Array<[string, number[] | undefined]> =>
      summary.symbolLinks.filter((l) => l.sourceSymbol === caller && l.callName === "w.note").map((l) => [l.targetSymbol, l.callColumns] as [string, number[] | undefined]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const line = (marker: string): string => FILES["java/Desk.java"]!.split("\n").find((l) => l.includes(marker))!;
    const again = line("void again(");
    expect(columns("Desk.again")).toEqual([
      ["Whistle.note(Club)", [again.indexOf("w.note(c)")]],
      ["Whistle.note(Player)", [again.indexOf("w.note(p)"), again.lastIndexOf("w.note(p)")]],
    ]);
    expect(columns("Desk.alike")).toEqual([["Whistle.note(Player)", undefined]]);
  });

  it("a name written with two operators is one name: the row left states both calls", () => {
    const line = FILES["kt/Turnpike.kt"]!.split("\n").find((l) => l.includes("fun safe("))!;
    const rows = summary.symbolLinks.filter((l) => l.sourceSymbol === "Turnpike.safe").map((l) => [l.targetSymbol, l.callColumns]);
    expect(rows.sort()).toEqual([
      ["Gate.open(Fan)", [line.indexOf("g!!.open(f)"), line.indexOf("g?.open(f)")]],
      ["Gate.open(Steward)", [line.indexOf("g!!.open(s)")]],
    ]);
  });

  it("a sequence draws each call at its own overload, a repeated one each time", async () => {
    const { frames, sources } = await sequenceReading(scan.root, ["java/Desk.java"]);
    const symbol = summary.symbolLinks.find((l) => l.sourceSymbol.startsWith("Desk.again"))!.sourceSymbol;
    const drawn = buildSequence(summary, { file: "java/Desk.java", symbol, title: "again" }, { frames, sources })
      .split("\n").flatMap((l) => /->>\w+: (note\(.*)$/.exec(l)?.[1] ?? []);
    expect(drawn).toHaveLength(3);
    expect(drawn.map((d) => (d.includes("Club") ? "Club" : "Player"))).toEqual(["Player", "Club", "Player"]);
  });

  it.each([
    ["round", ["Gate Fan", "Gate Steward", "Fence"]],
    ["safe", ["Gate Fan", "Gate Steward", "Gate Fan"]],
  ])("a sequence draws a third call of the name on the line at its own target: %s", async (name, expected) => {
    const file = "kt/Turnpike.kt";
    const { frames, sources } = await sequenceReading(scan.root, [file]);
    const text = buildSequence(summary, { file, symbol: `Turnpike.${name}`, title: name }, { frames, sources });
    const lanes = new Map([...text.matchAll(/participant (\w+) as (.+)/g)].map((m) => [m[1]!, m[2]!.trim()]));
    const drawn = [...text.matchAll(/->>(\w+): open(.*)/g)].map((m) => `${lanes.get(m[1]!)}${/Fan|Steward/.exec(m[2]!)?.[0].replace(/^/, " ") ?? ""}`);
    expect(drawn).toEqual(expected);
  });
});

/** The interface and its implementation in files of their own, so the call keeps its link to the interface too. */
describe("a call through an interface and its implementation, one of two on its line or alone", () => {
  const linksOf = async (caller: string, files: Record<string, string>): Promise<SymbolLink[]> =>
    buildSymbolLinks(await analyzeEach({ "Player.java": "package league;\nclass Player { void wear() {} }\nclass Club {}\n", ...files }, { language: "java" })).filter((l) => l.sourceSymbol === caller);

  it("the call nothing decides rests on one overload on both sides, whatever its neighbour chose", async () => {
    const links = await linksOf("Stand.half", {
      "Fan.java": "package league;\ninterface Fan {\n  void cheer(Club c);\n  void cheer(Player p);\n}\n",
      "LoudFan.java": "package league;\nclass LoudFan implements Fan {\n  public void cheer(Player p) {}\n  public void cheer(Club c) {}\n}\n",
      "Stand.java": `package league;\nimport java.util.Map;\nclass Stand {\n  void half(Fan fan, Map<String, Object> seats, Club c) { fan.cheer(seats.get("north")); fan.cheer(c); }\n}\n`,
    });
    const chosen = links.filter((l) => l.callName === "fan.cheer").map((l) => `${l.targetFile}:${l.targetLine} ${l.confidence}`);
    expect(chosen.sort()).toEqual(["Fan.java:3 INFERRED", "Fan.java:4 AMBIGUOUS", "LoudFan.java:3 AMBIGUOUS", "LoudFan.java:4 INFERRED"]);
  });

  it("a lone call read again to type a lambda's parameter states no column", async () => {
    const links = await linksOf("Hallway.first", {
      "Locker.java": "package league;\nimport java.util.Optional;\ninterface Locker {\n  <E> Optional<E> open(Class<E> kind, String name);\n  Optional<Object> open(Club c, String name);\n}\n",
      "SteelLocker.java": "package league;\nimport java.util.Optional;\nclass SteelLocker implements Locker {\n  public <E> Optional<E> open(Class<E> kind, String name) { return null; }\n  public Optional<Object> open(Club c, String name) { return null; }\n}\n",
      "Hallway.java": "package league;\nclass Hallway {\n  private final Locker locker;\n  Hallway(Locker locker) { this.locker = locker; }\n  void first(String name) {\n    locker.open(Player.class, name).ifPresent(x -> { x.wear(); });\n  }\n}\n",
    });
    const opened = links.filter((l) => l.callName === "locker.open");
    expect(opened.map((l) => `${l.targetFile}:${l.targetLine}`).sort()).toEqual(["Locker.java:4", "SteelLocker.java:4"]);
    expect(opened.filter((l) => l.callColumns)).toEqual([]);
  });
});

describe("readers of two links of one line and name", () => {
  const callable = (name: string, line: number, params: string[], calls: unknown[] = []) =>
    ({ name, params: params.map((p) => ({ name: p, type: null, defaultValue: null })), returnType: null, decorators: [], calls, line, endLine: line + 2 });
  const linkTo = (over: Partial<SymbolLink>): SymbolLink => ({ confidence: "INFERRED", relation: "calls", ...over }) as SymbolLink;

  it("a channel factory publishes on the channel each call names", () => {
    const send = (column: number, args: string[]) => ({ name: "bus.send", kind: "internal", target: null, line: 3, column, args });
    const analyses = [
      { filePath: "Desk.java", language: "java", functions: [callable("kickoff", 2, [], [send(4, [`"match-start"`]), send(30, [`"match-end"`, "score"])])], classes: [], dataSources: [] },
      { filePath: "Bus.java", language: "java", functions: [], classes: [{ name: "Bus", line: 1, endLine: 20, methods: [callable("send", 2, ["channel"])] }, { name: "ScoreBus", line: 21, endLine: 40, methods: [callable("send", 22, ["channel", "score"])] }], dataSources: [3, 23].map((line) => ({ kind: "queue-publish", name: "kafka.send", target: null, line, calls: [], channelParameter: "channel" })) },
    ] as unknown as FileAnalysis[];
    const link = (targetSymbol: string, targetLine: number, callColumns: number[]) => linkTo({ sourceFile: "Desk.java", sourceSymbol: "kickoff", sourceLine: 3, callName: "bus.send", targetFile: "Bus.java", targetSymbol, targetLine, callColumns });
    expandChannelFactories(analyses, [link("Bus.send", 2, [4]), link("ScoreBus.send", 22, [30])]);
    expect(analyses[0]!.dataSources.map((d) => d.target)).toEqual(["match-start", "match-end"]);
  });

  it("a URL's parameter comes from the call that reaches its function, not its neighbour's", () => {
    const handed = (column: number, value: string) => ({ name: "api.load", kind: "cross-file", target: null, line: 4, column, argOrigins: [{ index: 0, origin: { kind: "literal", value } }] });
    const request = (target: string, line: number) => ({ kind: "api-call", name: "http.get", target, line, calls: [] });
    const analyses = [
      { filePath: "Page.kt", language: "kotlin", functions: [callable("page", 3, [], [handed(4, "club"), handed(24, "season")])], classes: [], dataSources: [], imports: [], exports: [] },
      { filePath: "Api.kt", language: "kotlin", functions: [callable("loadClub", 1, ["id"]), callable("loadSeason", 5, ["year"])], classes: [], dataSources: [request("/clubs/${id}", 2), request("/seasons/${year}", 6)], imports: [], exports: [] },
    ] as unknown as FileAnalysis[];
    const link = (targetSymbol: string, targetLine: number, callColumns: number[]) => linkTo({ sourceFile: "Page.kt", sourceSymbol: "page", sourceLine: 4, callName: "api.load", targetFile: "Api.kt", targetSymbol, targetLine, callColumns });
    const api = (url: string, sourceLine: number) => ({ source: "Api.kt", sourceLine, method: "GET", url, target: "Clubs.kt", targetLine: sourceLine, handler: "get", routePath: url, confidence: "EXTRACTED" });
    const rows = computeParamOrigins({ analyses, symbolLinks: [link("loadClub", 1, [4]), link("loadSeason", 5, [24])], apiRouteLinks: [api("/clubs/${id}", 2), api("/seasons/${year}", 6)] as never, routes: [], screens: [] });
    expect(rows.map((r) => `${r.sink.slot} ${"value" in r.origin ? r.origin.value : r.origin.kind}`).sort()).toEqual(["id club", "year season"]);
  });

  it("a caret names the overload its own call reaches", async () => {
    const line = "  void file(Whistle w, Player p, Club c) { w.note(p); w.note(c); }";
    const first = line.indexOf("note(p)");
    const second = line.indexOf("note(c)");
    const caret = (at: number, target: string): string => `//${" ".repeat(at - 2)}^^^^ call -> Desk.java::Whistle.note(${target})`;
    await expectCarets({
      "Desk.java": ["class Player {}", "class Club {}", "class Whistle {", "  void note(Player p) {}", "  void note(Club c) {}", "}", "class Desk {", line, caret(first, "Player"), caret(second, "Club"), "}", ""].join("\n"),
    });
  }, 60_000);

  it("a route's parameter reaches the columns of the overload it is handed to, not its neighbour's", () => {
    const handed = (column: number, name: string) => ({ name: "store.find", kind: "internal", target: null, line: 4, column, argOrigins: [{ index: 0, origin: { kind: "route-param", name } }] });
    const route = {
      kind: "api", path: "/clubs/:slug/:season", httpMethod: "GET", handler: null, line: 3, filePath: "routes.ts",
      params: [{ name: "slug", type: null, binding: "route" }, { name: "season", type: null, binding: "route" }],
      calls: [handed(4, "slug"), handed(22, "season")],
    };
    const find = (param: string, line: number) => ({ name: "find", params: [{ name: param, type: null, defaultValue: null }], returnType: null, decorators: [], calls: [], line, endLine: line + 2 });
    const where = (field: string, param: string, line: number) => ({ kind: "database", name: "db.club.find", target: null, entity: "club", access: "read", line, calls: [], whereFields: [{ field, origin: { kind: "param", name: param, index: 0 } }] });
    const analyses = [
      { filePath: "routes.ts", language: "typescript", functions: [], classes: [], dataSources: [], routes: [route], imports: [], exports: [] },
      { filePath: "store.ts", language: "typescript", functions: [], classes: [{ name: "Store", line: 1, endLine: 10, methods: [find("slug", 2), find("season", 6)] }], dataSources: [where("slug", "slug", 3), where("year", "season", 7)], routes: [], imports: [], exports: [] },
    ] as unknown as FileAnalysis[];
    const link = (targetLine: number, callColumns: number[]): SymbolLink =>
      ({ sourceFile: "routes.ts", sourceSymbol: "route:GET /clubs/:slug/:season", sourceLine: 4, callName: "store.find", targetFile: "store.ts", targetSymbol: "Store.find", targetLine, confidence: "INFERRED", relation: "calls", callColumns });
    const rows = computeParamColumns({ analyses, symbolLinks: [link(2, [4]), link(6, [22])], routes: [route] } as never);
    expect(rows.map((r) => `${r.route.param} ${r.column.field}`).sort()).toEqual(["season year", "slug slug"]);
  });
});
