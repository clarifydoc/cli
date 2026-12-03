import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { resolveGdscriptImport } from "./resolve.js";

function analyze(src: string, path = "godot/club.gd"): FileAnalysis {
  return extractWithRegex(src, path, "gdscript");
}
const fn = (a: FileAnalysis, name: string) => [...a.functions, ...a.classes.flatMap((c) => c.methods)].find((f) => f.name === name);
const calls = (a: FileAnalysis, name: string) => fn(a, name)?.calls.map((c) => c.name) ?? [];

describe("GDScript classes, functions, signals and imports", () => {
  const a = analyze([
    "extends Node",
    "class_name Club",
    "# func ghost(): kickoff()",
    "const Player := preload(\"res://scenes/player.gd\")",
    "const Scene = preload(\"res://scenes/club.tscn\")",
    "signal goal_scored(player)",
    "signal red_card",
    "onready var timer = $Timer",
    "",
    "func _ready() -> void:",
    "\tconnect(\"goal_scored\", self, \"_on_goal\")",
    "\tgoal_scored.connect(_on_goal)",
    "\tprint(\"ready\")",
    "\tkickoff(Vector2(1, 2))",
    "",
    "func kickoff(team: Node = null, power := 3, name: String = \"x\") -> int:",
    "\tvar p = Player.new()",
    "\tp.shoot(power)",
    "\tsuper.kickoff(team)",
    "\tget_node(\"Ball\").roll()",
    "\temit_signal(\"goal_scored\", p)",
    "\treturn 1",
    "",
    "static func make(): return Club.new()",
    "",
    "func _on_goal(player):",
    "\tprint(player)",
    "",
    "class Rookie extends Player:",
    "\tsignal debut",
    "\tfunc train():",
    "\t\tkickoff(null)",
  ].join("\n"));

  it("reads the script as a class with its base, its signals and inner classes", () => {
    const club = a.classes.find((c) => c.name === "Club")!;
    expect(club.extends).toBe("Node");
    expect(club.events).toEqual(["goal_scored", "red_card"]);
    expect(club.methods.map((m) => m.name)).toEqual(["_ready", "kickoff", "make", "_on_goal"]);
    const rookie = a.classes.find((c) => c.name === "Rookie")!;
    expect(rookie.extends).toBe("Player");
    expect(rookie.events).toEqual(["debut"]);
    expect(rookie.methods.map((m) => m.name)).toEqual(["train"]);
    expect(a.functions.map((f) => f.name).filter((n) => n !== "<setup>")).toEqual([]);
  });

  it("reads parameters, result type and export marker", () => {
    expect(fn(a, "kickoff")!.params).toEqual([
      { name: "team", type: "Node", defaultValue: "null" },
      { name: "power", type: null, defaultValue: "3" },
      { name: "name", type: "String", defaultValue: "\"x\"" },
    ]);
    expect(fn(a, "kickoff")!.returnType).toBe("int");
    expect(fn(a, "_on_goal")!.isExported).toBe(false);
    expect(fn(a, "make")!.calls.map((c) => c.name)).toEqual(["Club.new"]);
  });

  it("reads calls, never keywords, builtins, constructors, comments or a call's result", () => {
    expect(calls(a, "kickoff")).toEqual(["Player.new", "p.shoot", "super.kickoff"]);
    expect(calls(a, "_ready")).toEqual(expect.arrayContaining(["connect", "goal_scored.connect", "kickoff", "_on_goal"]));
    expect(calls(a, "_ready")).not.toContain("print");
    expect(calls(a, "_ready")).not.toContain("Vector2");
  });

  it("marks a connected handler as handed on", () => {
    expect(fn(a, "_ready")!.calls.filter((c) => c.passed === "argument").map((c) => [c.name, c.line])).toEqual([["_on_goal", 11], ["_on_goal", 12]]);
  });

  it("reads script imports only, bound by their constant", () => {
    expect(a.imports.map((i) => [i.source, i.specifiers])).toEqual([["res://scenes/player.gd", ["Player"]]]);
  });

  it("owns .gd", () => {
    expect(pluginFor("gdscript")?.extensions).toEqual([".gd"]);
  });
});

describe("GDScript handlers, requests and extends paths", () => {
  const b = analyze([
    "extends \"res://base/club.gd\"",
    "",
    "func _ready():",
    "\t$Button.connect(\"pressed\", self, \"_on_pressed\")",
    "\t$Http.request(\"https://example.com/api/v2/clubs\", [], true, HTTPClient.METHOD_POST, body)",
    "\t$Http.request(\"/api/v2/matches\")",
    "\t$Http.request(url, headers)",
    "",
    "func _on_pressed():",
    "\tpass",
  ].join("\n"));

  it("hands a Godot 3 handler name on, and reads literal-URL requests only", () => {
    expect(fn(b, "_ready")!.calls.find((c) => c.name === "_on_pressed")).toMatchObject({ passed: "argument", line: 4 });
    expect(b.dataSources.filter((d) => d.kind === "api-call").map((d) => [d.httpMethod, d.target])).toEqual([["POST", "/api/v2/clubs"], ["GET", "/api/v2/matches"]]);
    expect(b.imports.map((i) => i.source)).toEqual(["res://base/club.gd"]);
  });

  it("resolves res:// from the importing file's folders upward", () => {
    const has = (p: string) => ["game/scenes/player.gd", "scenes/player.gd"].includes(p);
    expect(resolveGdscriptImport("game/ui/hud.gd", "res://scenes/player.gd", undefined, has)).toBe("game/scenes/player.gd");
    expect(resolveGdscriptImport("tools/hud.gd", "res://scenes/player.gd", undefined, has)).toBe("scenes/player.gd");
    expect(resolveGdscriptImport("game/ui/hud.gd", "../scenes/player.gd", undefined, has)).toBe("game/scenes/player.gd");
    expect(resolveGdscriptImport("game/ui/hud.gd", "res://scenes/player.tscn", undefined, has)).toBeNull();
    expect(resolveGdscriptImport("game/ui/hud.gd", "res://scenes/nobody.gd", undefined, has)).toBeNull();
  });
});

describe("GDScript calls across files", () => {
  const files: Record<string, string> = {
    "project.godot": "config_version=4\n",
    "scenes/player.gd": "extends Node\nclass_name Player\n\nfunc shoot(power):\n\treturn power\n",
    "scenes/club.gd": [
      "extends Node",
      "const Player := preload(\"res://scenes/player.gd\")",
      "func kickoff():",
      "\tvar p = Player.new()",
      "\tp.shoot(2)",
      "\tshoot(3)",
      "func shoot(power):",
      "\treturn power",
    ].join("\n"),
    "legacy/player.gd": "extends Node\n\nfunc shoot(power):\n\treturn 0\n",
  };

  it("links a call through the script it preloads, not to a namesake elsewhere", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-gd-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile.startsWith("scenes/") && l.strategy !== "reference")
      .map((l) => `${l.sourceFile}#${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`)
      .sort();
    expect(rows).toContain("scenes/club.gd#kickoff -shoot-> scenes/club.gd#shoot");
    expect(rows).toContain("scenes/club.gd#kickoff -p.shoot-> scenes/player.gd#Player.shoot");
    expect(rows.some((r) => r.includes("legacy/"))).toBe(false);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
