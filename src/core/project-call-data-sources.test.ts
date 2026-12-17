import { describe, it, expect } from "vitest";
import { demoteProjectCallDataSources } from "./project-call-data-sources.js";
import type { DataSourceInfo, FileAnalysis, SymbolLink } from "../types/analysis.js";

const ds = (name: string, line: number): DataSourceInfo =>
  ({ kind: "database", name, target: null, calls: [], line, access: "write" }) as DataSourceInfo;

const file = (filePath: string, over: Partial<FileAnalysis> = {}): FileAnalysis =>
  ({ filePath, functions: [], classes: [], dataSources: [], ...over }) as unknown as FileAnalysis;

const link = (from: string, line: number, callName: string, to: string, symbol: string, over: Partial<SymbolLink> = {}): SymbolLink => ({
  sourceFile: from, sourceSymbol: "caller", sourceLine: line, callName,
  targetFile: to, targetSymbol: symbol, targetLine: 1,
  confidence: "EXTRACTED", strategy: "deep-qualified", ...over,
});

const names = (a: FileAnalysis) => a.dataSources.map((d) => d.name);

describe("demoteProjectCallDataSources", () => {
  it("drops a DB data source whose call resolves into the project's own code", () => {
    // A demo app: `agent.Comments.create(…)` in a browser component is a call
    // into the frontend's HTTP client, not a write to a `Comments` table.
    const page = file("web/CommentInput.js", { dataSources: [ds("agent.Comments.create", 24), ds("prisma.comment.create", 30)] });
    const agent = file("web/agent.js");
    const n = demoteProjectCallDataSources([page, agent], [link("web/CommentInput.js", 24, "agent.Comments.create", "web/agent.js", "Comments.create")]);
    expect(n).toBe(1);
    expect(names(page)).toEqual(["prisma.comment.create"]);
  });

  it("keeps it when the evidence is a heuristic, or the site does not match", () => {
    const mk = () => file("a.ts", { dataSources: [ds("repo.save", 5)] });
    for (const over of [{ confidence: "AMBIGUOUS" as const }, { strategy: "unique-global-blind" as const }, { strategy: "factory-via" as const }]) {
      const a = mk();
      demoteProjectCallDataSources([a, file("b.ts")], [link("a.ts", 5, "repo.save", "b.ts", "Repo.save", over)]);
      expect(names(a)).toEqual(["repo.save"]);
    }
    const a = mk();
    demoteProjectCallDataSources([a, file("b.ts")], [link("a.ts", 6, "repo.save", "b.ts", "Repo.save")]);
    expect(names(a)).toEqual(["repo.save"]);
  });

  it("keeps a call into an ORM entity's method or an interface method — that is where the query is", () => {
    const svc = file("svc.rb", { dataSources: [ds("Player.active", 3), ds("players.findByEmail", 9)] });
    const model = file("player.rb", { classes: [{ name: "Player", decorators: ["ApplicationRecord"], markers: ["entity", "activerecord"], methods: [] }] as any });
    const repo = file("PlayerRepository.java", { classes: [{ name: "PlayerRepository", kind: "interface", decorators: [], methods: [] }] as any });
    const n = demoteProjectCallDataSources([svc, model, repo], [
      link("svc.rb", 3, "Player.active", "player.rb", "Player.active", { strategy: "class-name" }),
      link("svc.rb", 9, "players.findByEmail", "PlayerRepository.java", "PlayerRepository.findByEmail", { strategy: "injection" }),
    ]);
    expect(n).toBe(0);
    expect(names(svc)).toEqual(["Player.active", "players.findByEmail"]);
  });

  it("keeps a table stated in what the call hands a wrapper that names none", () => {
    const row = (name: string, line: number, entity: string): DataSourceInfo => ({ ...ds(name, line), target: entity, entity }) as DataSourceInfo;
    const fn = (name: string, line: number, calls: unknown[]) => ({ name, line, endLine: line, calls });
    const handed = { name: "pool.query", line: 1, kind: "cross-file", argOrigins: [{ index: 0, origin: { kind: "param", name: "sql" } }] };
    const mk = () => file("clubs.js", { dataSources: [row("db.query", 3, "clubs"), row("db.all", 4, "players"), row("clubs.list", 5, "clubs")] });
    const links = [
      link("clubs.js", 3, "db.query", "db.js", "query"),
      link("clubs.js", 4, "db.all", "db.js", "all", { targetLine: 2 }),
      link("clubs.js", 5, "clubs.list", "db.js", "query"),
      link("db.js", 2, "query", "db.js", "query"),
    ];
    const functions = [fn("query", 1, [handed]), fn("all", 2, [{ name: "query", line: 2, kind: "internal" }])] as any;
    const kept = mk();
    demoteProjectCallDataSources([kept, file("db.js", { functions })], links);
    // `clubs.list`: the entity is the call's own name, not a statement it hands on.
    expect(names(kept)).toEqual(["db.query", "db.all"]);

    // `form.save(to)` on a `ClubForm`: the row names the class whose method runs.
    const form = file("clubs.js", { dataSources: [row("form.save", 3, "ClubForm")] });
    demoteProjectCallDataSources([form, file("db.js", { classes: [{ name: "ClubForm", decorators: [], methods: functions }] as any })], [link("clubs.js", 3, "form.save", "db.js", "ClubForm.query")]);
    expect(names(form)).toEqual([]);

    // A function that states a table itself, or passes nothing on, answers for the call.
    const stated = mk();
    demoteProjectCallDataSources([stated, file("db.js", { functions, dataSources: [row("pool.query", 1, "cars")] })], links);
    expect(names(stated)).toEqual([]);
    const pure = mk();
    demoteProjectCallDataSources([pure, file("db.js", { functions: [fn("query", 1, []), fn("all", 2, [])] as any })], links);
    expect(names(pure)).toEqual([]);
  });

  it("drops a db-write mutation made by a call into a project class, keeping one into an entity", () => {
    const coach = file("Coach.java", {
      dataMutations: [
        { kind: "db-write", target: "ClubStore.save(club)", value: null, line: 5 },
        { kind: "db-write", target: "Player.save(p)", value: null, line: 6 },
        { kind: "db-write", target: "jdbc.update(sql)", value: null, line: 7 },
      ],
    });
    const store = file("ClubStore.java", { classes: [{ name: "ClubStore", decorators: [], methods: [] }] as any });
    const player = file("Player.java", { classes: [{ name: "Player", markers: ["entity"], methods: [] }] as any });
    const n = demoteProjectCallDataSources([coach, store, player], [
      link("Coach.java", 5, "ClubStore.save", "ClubStore.java", "ClubStore.save", { strategy: "class-name", confidence: "INFERRED" }),
      link("Coach.java", 6, "Player.save", "Player.java", "Player.save", { strategy: "class-name", confidence: "INFERRED" }),
    ]);
    expect(n).toBe(1);
    expect(coach.dataMutations.map((m) => m.target)).toEqual(["Player.save(p)", "jdbc.update(sql)"]);
  });
});
