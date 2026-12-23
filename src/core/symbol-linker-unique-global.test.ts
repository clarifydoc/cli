import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { CallInfo, FileAnalysis, FunctionInfo, SymbolLink } from "../types/analysis.js";

const call = (name: string, line: number, extra: Partial<CallInfo> = {}): CallInfo => ({ name, kind: "internal", target: null, line, ...extra });

const fn = (name: string, line: number, endLine: number, calls: CallInfo[] = [], extra: Partial<FunctionInfo> = {}): FunctionInfo =>
  ({ name, line, endLine, params: [], calls, returnType: null, isAsync: false, isExported: true, decorators: [], ...extra });

const cls = (name: string, line: number, endLine: number, methods: FunctionInfo[]) =>
  ({ name, kind: "class", extends: null, implements: [], methods, properties: [], decorators: [], line, endLine });

const file = (filePath: string, language: string, opts: { functions?: FunctionInfo[]; classes?: unknown[] }): FileAnalysis =>
  ({
    filePath,
    projectId: "root",
    language,
    functions: opts.functions ?? [],
    classes: opts.classes ?? [],
    imports: [],
    exports: [],
    routes: [],
    dataSources: [],
  } as unknown as FileAnalysis);

const from = (links: SymbolLink[], sourceSymbol: string, callName: string) =>
  links.filter((l) => (l.sourceSymbol === sourceSymbol || l.sourceSymbol.endsWith(`.${sourceSymbol}`)) && l.callName === callName);

describe("symbol-linker — unique-global counts definitions, not files", () => {
  // `sink.add_file()` on an untyped `sink`: `ZipSink` and `FolderSink` override `Sink.add_file` in the same file.
  it("takes the base's method when the namesakes are its overrides in one file", () => {
    const sub = (name: string, line: number, methods: FunctionInfo[]) => ({ ...cls(name, line, line + 2, methods), extends: "Sink" });
    const decl = file("league/export/sinks.py", "python", {
      classes: [
        cls("Sink", 1, 3, [fn("add_file", 2, 2)]),
        sub("ZipSink", 4, [fn("add_file", 5, 5)]),
        sub("FolderSink", 7, [fn("add_file", 8, 8)]),
      ],
    });
    const caller = file("league/export/run.py", "python", {
      functions: [fn("export_all", 1, 3, [call("sink.add_file", 2)])],
    });
    const [link] = from(buildSymbolLinks([decl, caller]), "export_all", "sink.add_file");
    expect(link).toMatchObject({ targetSymbol: "Sink.add_file", targetLine: 2, confidence: "AMBIGUOUS" });
  });

  // `foreach (var p in squad) p.Drill()`: the element's type is not tracked,
  // and the file declaring the name declares it twice.
  it("leaves a call unlinked when two classes of one file declare the method (C#)", () => {
    const decl = file("League/Coaching.cs", "csharp", {
      classes: [cls("Coach", 1, 3, [fn("Drill", 2, 2)]), cls("Player", 4, 6, [fn("Drill", 5, 5)])],
    });
    const caller = file("League/Training.cs", "csharp", {
      classes: [cls("Training", 1, 9, [fn("Run", 2, 8, [call("p.Drill", 6)])])],
    });
    expect(from(buildSymbolLinks([decl, caller]), "Training.Run", "p.Drill")).toEqual([]);
  });

  it("leaves `x.start()` unlinked when two classes of one module declare `start` (Python)", () => {
    const decl = file("machines.py", "python", {
      classes: [cls("Engine", 1, 3, [fn("start", 2, 3)]), cls("Pump", 6, 8, [fn("start", 7, 8)])],
    });
    const caller = file("runner.py", "python", { functions: [fn("run", 4, 5, [call("x.start", 5)])] });
    expect(from(buildSymbolLinks([decl, caller]), "run", "x.start")).toEqual([]);
  });

  // The name is declared by two classes of one file and by a third class elsewhere: three declarations, never unique.
  it("leaves `x.start()` unlinked when two classes of one file and a class of another declare `start`", () => {
    const decl = file("machines.py", "python", {
      classes: [cls("Engine", 1, 3, [fn("start", 2, 3)]), cls("Pump", 6, 8, [fn("start", 7, 8)])],
    });
    const other = file("boats.py", "python", { classes: [cls("Boat", 1, 3, [fn("start", 2, 3)])] });
    const caller = file("runner.py", "python", { functions: [fn("run", 4, 5, [call("x.start", 5)])] });
    expect(from(buildSymbolLinks([decl, other, caller]), "run", "x.start")).toEqual([]);
  });

  it("leaves `x.start()` unlinked when two types of one file and a type of another declare `start` (Go)", () => {
    const decl = file("hash.go", "go", {
      classes: [cls("Engine", 1, 3, [fn("start", 2, 3)]), cls("Pump", 6, 8, [fn("start", 7, 8)])],
    });
    const other = file("boat.go", "go", { classes: [cls("Boat", 1, 3, [fn("start", 2, 3)])] });
    const caller = file("runner.go", "go", { functions: [fn("run", 4, 5, [call("x.start", 5)])] });
    expect(from(buildSymbolLinks([decl, other, caller]), "run", "x.start")).toEqual([]);
  });

  // A file of file-local definitions makes the catalog read a filtered copy of the index; it keeps what the index states.
  it("still counts the several declarers of a file when another file holds local definitions", () => {
    const decl = file("machines.py", "python", {
      classes: [cls("Engine", 1, 3, [fn("start", 2, 3)]), cls("Pump", 6, 8, [fn("start", 7, 8)])],
    });
    const other = file("boats.py", "python", { classes: [cls("Boat", 1, 3, [fn("start", 2, 3)])] });
    const local = { ...file("scratch.py", "python", { functions: [fn("tmp", 1, 2)] }), localDefinitions: true } as FileAnalysis;
    const caller = file("runner.py", "python", { functions: [fn("run", 4, 5, [call("x.start", 5)])] });
    expect(from(buildSymbolLinks([decl, other, local, caller]), "run", "x.start")).toEqual([]);
  });

  // A bare call in a file where several classes declare the name is no call of a free function of another file.
  it("links a bare call to no function of another file where its own file's classes declare the name (C++)", () => {
    const header = file("include/exec.hpp", "cpp", { functions: [fn("require", 3, 5)] });
    const caller = file("src/blocking.cpp", "cpp", {
      classes: [cls("Club", 1, 3, [fn("require", 2, 3)]), cls("Stadium", 4, 6, [fn("require", 5, 6)])],
      functions: [fn("kickoff", 8, 10, [call("require", 9)])],
    });
    expect(from(buildSymbolLinks([header, caller]), "kickoff", "require")).toEqual([]);
  });

  it("still links the one class declaring the method (control)", () => {
    const decl = file("League/Coaching.cs", "csharp", {
      classes: [cls("Coach", 1, 3, [fn("Drill", 2, 2)]), cls("Player", 4, 6, [fn("Sprint", 5, 5)])],
    });
    const caller = file("League/Training.cs", "csharp", {
      classes: [cls("Training", 1, 9, [fn("Run", 2, 8, [call("p.Drill", 6)])])],
    });
    const [link] = from(buildSymbolLinks([decl, caller]), "Training.Run", "p.Drill");
    expect(link).toMatchObject({ targetFile: "League/Coaching.cs", targetSymbol: "Coach.Drill", strategy: "unique-global" });
  });
});

describe("symbol-linker — a receiver's name is evidence only right before the method", () => {
  const decl = file("app/models/club.rb", "ruby", { classes: [cls("Club", 1, 5, [fn("relegated?", 2, 4)])] });

  it("never reads the class off an earlier segment of a chain (`club.league.relegated?`)", () => {
    const caller = file("app/services/table_service.rb", "ruby", {
      classes: [cls("TableService", 1, 5, [fn("check", 2, 4, [call("club.league.relegated?", 3)], { untypedLocals: ["club"] })])],
    });
    expect(from(buildSymbolLinks([decl, caller]), "TableService.check", "club.league.relegated?")).toEqual([]);
  });

  it("still reads it off the receiver itself (control)", () => {
    const caller = file("app/services/table_service.rb", "ruby", {
      classes: [cls("TableService", 1, 5, [fn("check", 2, 4, [call("club.relegated?", 3)], { untypedLocals: ["club"] })])],
    });
    const [link] = from(buildSymbolLinks([decl, caller]), "TableService.check", "club.relegated?");
    expect(link).toMatchObject({ targetSymbol: "Club.relegated?", strategy: "unique-global" });
  });
});

describe("symbol-linker — unique-name fallback stays in the caller's language family", () => {
  it("does not take an Elixir Event.kickoff from an untyped TypeScript receiver (E-376 shape)", () => {
    const elixir = file("lib/league/event.ex", "elixir", {
      classes: [cls("Event", 1, 6, [fn("kickoff", 2, 5)])],
    });
    const ts = file("assets/js/run.ts", "typescript", {
      functions: [fn("run", 1, 3, [call("e.kickoff", 2)])],
    });
    expect(from(buildSymbolLinks([elixir, ts]), "run", "e.kickoff")).toEqual([]);
  });

  it("counts uniqueness per family so a unique Event.kickoff in TypeScript and one in Elixir each still unique-name", () => {
    const elixir = file("lib/league/event.ex", "elixir", {
      classes: [cls("Event", 1, 6, [fn("kickoff", 2, 5)])],
    });
    const elixirCaller = file("lib/league/run.ex", "elixir", {
      functions: [fn("go", 1, 3, [call("e.kickoff", 2)])],
    });
    const tsDecl = file("assets/js/event.ts", "typescript", {
      classes: [cls("Event", 1, 6, [fn("kickoff", 2, 5)])],
    });
    const tsCaller = file("assets/js/run.ts", "typescript", {
      functions: [fn("run", 1, 3, [call("e.kickoff", 2)])],
    });
    const links = buildSymbolLinks([elixir, elixirCaller, tsDecl, tsCaller]);
    const tsHits = from(links, "run", "e.kickoff");
    const exHits = from(links, "go", "e.kickoff");
    expect(tsHits).toMatchObject([{ targetFile: "assets/js/event.ts", targetSymbol: "Event.kickoff" }]);
    expect(exHits).toMatchObject([{ targetFile: "lib/league/event.ex", targetSymbol: "Event.kickoff" }]);
  });

  it("a language with no family does not take another language's unique namesake", () => {
    const py = file("league/event.py", "python", {
      classes: [cls("Event", 1, 6, [fn("kickoff", 2, 5)])],
    });
    const sql = file("league/event.sql", "sql", {
      functions: [fn("run", 1, 3, [call("e.kickoff", 2)])],
    });
    expect(from(buildSymbolLinks([py, sql]), "run", "e.kickoff")).toEqual([]);
  });

  it("still unique-names across Java and Kotlin (jvm family)", () => {
    const java = file("league/Event.java", "java", {
      classes: [cls("Event", 1, 6, [fn("kickoff", 2, 5)])],
    });
    const kt = file("league/Run.kt", "kotlin", {
      functions: [fn("run", 1, 3, [call("e.kickoff", 2)])],
    });
    // The Kotlin file shows the Java class it calls on an untyped local (a type it names).
    kt.typeReferences = [{ rawType: "Event", typeName: "Event", usageKind: "parameter", sourceFile: "league/Run.kt", sourceLine: 1, sourceSymbol: "run" } as never];
    const [link] = from(buildSymbolLinks([java, kt]), "run", "e.kickoff");
    expect(link).toMatchObject({ targetFile: "league/Event.java", targetSymbol: "Event.kickoff", strategy: "unique-global" });
  });

  it("takes no unique name on an untyped JVM local with no class in sight and no naming (control)", () => {
    const java = file("league/Event.java", "java", { classes: [cls("Event", 1, 6, [fn("kickoff", 2, 5)])] });
    const kt = file("elsewhere/Run.kt", "kotlin", { functions: [fn("run", 1, 3, [call("e.kickoff", 2)])] });
    expect(from(buildSymbolLinks([java, kt]), "run", "e.kickoff")).toEqual([]);
  });
});

describe("symbol-linker — a library class head is not a unique project method", () => {
  // `StadiumApp.router()` is a framework named constructor; the project's one `router` method is coincidence
  // (real-repo FP: Flutter `MaterialApp.router`).
  it("does not unique-name a capitalized library head to the one project method of that leaf (Dart)", () => {
    const decl = file("lib/desk.dart", "dart", {
      classes: [cls("Desk", 1, 3, [fn("router", 2, 2)])],
    });
    const caller = file("lib/main.dart", "dart", {
      functions: [fn("build", 1, 3, [call("StadiumApp.router", 2)])],
    });
    expect(from(buildSymbolLinks([decl, caller]), "build", "StadiumApp.router")).toEqual([]);
  });

  it("still unique-names a lowercase receiver to the one project method (control)", () => {
    const decl = file("lib/desk.dart", "dart", {
      classes: [cls("Desk", 1, 3, [fn("router", 2, 2)])],
    });
    const caller = file("lib/main.dart", "dart", {
      functions: [fn("build", 1, 3, [call("desk.router", 2)])],
    });
    const [link] = from(buildSymbolLinks([decl, caller]), "build", "desk.router");
    expect(link).toMatchObject({ targetSymbol: "Desk.router", strategy: "unique-global" });
  });
});

describe("symbol-linker — two namesake classes as near the caller, the one it imports", () => {
  const withPackage = (f: FileAnalysis, packageName: string, imports: Array<{ source: string; specifiers: string[] }> = []): FileAnalysis => {
    Object.assign(f, { packageName, imports: imports.map((i) => ({ ...i, isDefault: false, isNamespace: false, isType: false, line: 1 })) });
    return f;
  };
  const player = (path: string, pkg: string) => withPackage(file(path, "java", { classes: [cls("Player", 1, 5, [fn("create", 2, 4)])] }), pkg);
  it("links `Player.create` to the namesake the caller's import names (Java)", () => {
    const a = player("a/Player.java", "league.a");
    const b = player("b/Player.java", "league.b");
    const caller = withPackage(file("c/Match.java", "java", { classes: [cls("Match", 1, 9, [fn("kickoff", 2, 8, [call("Player.create", 3)])])] }), "league.c", [{ source: "league.b.Player", specifiers: ["Player"] }]);
    const [link] = from(buildSymbolLinks([a, b, caller]), "kickoff", "Player.create");
    expect(link?.targetFile).toBe("b/Player.java");
  });

  // `crest.removeFromParent()` on a value of a library type: the one project definition overrides that library's own member.
  it("never takes an overriding member, unless the receiver is named for its class", () => {
    const decl = (extra: Partial<FunctionInfo>) =>
      file("league/ClubCard.swift", "swift", { classes: [{ ...cls("ClubCard", 1, 3, [fn("removeFromParent", 2, 2, [], extra)]), extends: "UIView" }] });
    const caller = file("league/Board.swift", "swift", {
      functions: [fn("show", 1, 5, [call("crest.removeFromParent", 2), call("clubCard.removeFromParent", 3), call("board.clubCard.removeFromParent", 4)])],
    });
    const callsLinked = (extra: Partial<FunctionInfo>) => buildSymbolLinks([decl(extra), caller]).filter((l) => l.targetSymbol === "ClubCard.removeFromParent").map((l) => l.callName);
    expect(callsLinked({})).toEqual(["crest.removeFromParent", "clubCard.removeFromParent", "board.clubCard.removeFromParent"]);
    expect(callsLinked({ overrides: true })).toEqual(["clubCard.removeFromParent", "board.clubCard.removeFromParent"]);
  });

  it("takes no member of a class marked private in another file, nested by path included", () => {
    const decl = (markers: string[]) =>
      file("league/Table.swift", "swift", {
        classes: [{ ...cls("Whistle", 1, 3, [fn("blow", 2, 2)]), markers }, { ...cls("Table::Row", 4, 6, [fn("shade", 5, 5)]), markers }],
      });
    const caller = file("league/Board.swift", "swift", { functions: [fn("show", 1, 4, [call("item.blow", 2), call("item.shade", 3)])] });
    const sources = (markers: string[]) => buildSymbolLinks([decl(markers), caller]).map((l) => `${l.sourceSymbol} ${l.callName}`).sort();
    expect(sources([])).toEqual(["show item.blow", "show item.shade"]);
    expect(sources(["private"])).toEqual([]);
  });
});
