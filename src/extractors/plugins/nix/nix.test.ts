import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { FileAnalysis } from "../../../types/analysis.js";

function analyze(src: string, path = "nix/league.nix"): FileAnalysis {
  return extractWithRegex(src, path, "nix");
}
const fn = (a: FileAnalysis, name: string) => a.functions.find((f) => f.name === name);
const calls = (a: FileAnalysis, name: string) => fn(a, name)?.calls.map((c) => c.name) ?? [];

describe("Nix bindings, imports and calls", () => {
  const a = analyze([
    "# mkTable = x: ghost x;",
    "{ pkgs, club ? \"United\", ... }:",
    "let",
    "  pitch = import ./pitch.nix { inherit pkgs; };",
    "  inherit (import ./kit.nix { }) wearKit;",
    "  squad = callPackage ./squad.nix { };",
    "  stadium = import ./stadium;",
    "  mkPlayer = name: number: {",
    "    inherit name number;",
    "    kit = wearKit name;",
    "  };",
    "  mkTable = { teams, points ? 3, ... }@args:",
    "    let total = builtins.length teams; in",
    "    map (t: mkPlayer t total) teams;",
    "  notAFunction = { home = 1; away = 2; };",
    "  site = http://example.com/league;",
    "  script = ''",
    "    echo ${mkPlayer} mkTable here",
    "  '';",
    "in {",
    "  table = mkTable { teams = [ \"a\" ]; };",
    "  boots = pkgs.callPackage ./boots.nix { };",
    "  grass = pitch.laySod { };",
    "  names = lib.concatStringsSep \", \" [ pkgs.hello mkPlayer ];",
    "}",
  ].join("\n"));

  it("reads function bindings with parameters and block ends", () => {
    expect(a.functions.map((f) => f.name).sort()).toEqual(["<setup>", "mkPlayer", "mkTable"]);
    expect(fn(a, "mkPlayer")!.params.map((p) => p.name)).toEqual(["name", "number"]);
    expect(fn(a, "mkPlayer")!.line).toBe(8);
    expect(fn(a, "mkPlayer")!.endLine).toBe(11);
    expect(fn(a, "mkTable")!.params).toEqual([
      { name: "teams", type: null, defaultValue: null },
      { name: "points", type: null, defaultValue: "3" },
    ]);
    expect(fn(a, "mkTable")!.endLine).toBe(14);
  });

  it("keeps calls of what the file knows, never builtins, pkgs or lib", () => {
    expect(calls(a, "mkPlayer")).toEqual(["wearKit"]);
    expect(calls(a, "mkTable")).toEqual(["mkPlayer"]);
    const setup = calls(a, "<setup>");
    expect(setup).toEqual(expect.arrayContaining(["mkTable", "pitch.laySod"]));
    expect(setup).not.toContain("pkgs.callPackage");
    expect(setup).not.toContain("lib.concatStringsSep");
    expect(setup).not.toContain("builtins.length");
  });

  it("reads imports, a directory as its default.nix, and no string content", () => {
    expect(a.imports.map((i) => i.source)).toEqual(["./pitch.nix", "./kit.nix", "./squad.nix", "./stadium/default.nix", "./boots.nix"]);
    expect(a.imports[0]!.specifiers).toEqual(["pitch"]);
    expect(a.imports[1]!.specifiers).toEqual(["wearKit"]);
  });

  it("owns .nix", () => {
    expect(pluginFor("nix")?.extensions).toEqual([".nix"]);
  });
});

describe("Nix file inputs and inherit", () => {
  const b = analyze([
    "{ common, pkgs, kit }:",
    "let",
    "  inherit (kit) wearKit;",
    "  mkClub = name: common.mkBadge { inherit name wearKit; };",
    "in",
    "kit.pkgs.lib.mapAttrs mkClub { };",
  ].join("\n"));

  it("counts a call on a file input, not an inherit list, and never on pkgs", () => {
    expect(calls(b, "mkClub")).toEqual(["common.mkBadge"]);
    expect(calls(b, "<setup>")).toEqual(["mkClub"]);
  });
});

describe("Nix binding shapes", () => {
  it("ends a binding past hyphenated and dotted names that spell let or in", () => {
    const a = analyze([
      "{ common }:",
      "{",
      "  mkClub = x:",
      "    let sub-in = 1;",
      "        in-use = 2;",
      "    in common.build-in x;",
      "  mkCup = x: cup.in x;",
      "  other = y: y;",
      "}",
    ].join("\n"));
    expect(fn(a, "mkClub")!.endLine).toBe(6);
    expect(fn(a, "mkCup")!.endLine).toBe(7);
    expect(fn(a, "other")!.line).toBe(8);
  });

  it("reads a head that starts on the line after the equals sign", () => {
    const a = analyze([
      "{ common }:",
      "{",
      "  signNew =",
      "    x: common.mkBadge x;",
      "  signOld =",
      "    { a, b ? 2 }:",
      "    common.mkBadge a;",
      "  plain =",
      "    common;",
      "}",
    ].join("\n"));
    expect(a.functions.map((f) => f.name).filter((n) => n !== "<setup>").sort()).toEqual(["signNew", "signOld"]);
    expect(fn(a, "signNew")!.endLine).toBe(4);
    expect(fn(a, "signOld")!.params.map((p) => p.name)).toEqual(["a", "b"]);
    expect(fn(a, "signOld")!.endLine).toBe(7);
    expect(calls(a, "signOld")).toEqual(["common.mkBadge"]);
  });

  it("reads a # inside a URL as text and import ./. as the directory", () => {
    const a = analyze(["{", "  url = http://example.com/page#top;", "  f = x: g x;", "  g = y: y;", "  d = import ./.;", "}"].join("\n"));
    expect(fn(a, "f")!.calls.map((c) => c.name)).toEqual(["g"]);
    expect(a.imports.map((i) => i.source)).toEqual(["./default.nix"]);
  });
});

describe("Nix calls across files", () => {
  const files: Record<string, string> = {
    "nix/pitch.nix": "{ pkgs }:\n{\n  laySod = size: pkgs.runCommand \"sod\" { } size;\n  mowLines = size: laySod size;\n}\n",
    "legacy/pitch.nix": "{ pkgs }:\n{\n  laySod = size: old;\n}\n",
    "nix/default.nix": [
      "{ pkgs ? import <nixpkgs> { } }:",
      "let",
      "  pitch = import ./pitch.nix { inherit pkgs; };",
      "  build = size: pitch.laySod size;",
      "in { grass = build 3; }",
    ].join("\n"),
  };

  it("links a call through the file it imports, not to a same-named function elsewhere", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-nix-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile.startsWith("nix/") && l.strategy !== "reference")
      .map((l) => `${l.sourceFile}#${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`)
      .sort();
    expect(rows).toEqual([
      "nix/default.nix#<setup> -build-> nix/default.nix#build",
      "nix/default.nix#build -pitch.laySod-> nix/pitch.nix#laySod",
      "nix/pitch.nix#mowLines -laySod-> nix/pitch.nix#laySod",
    ]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
