import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { loadCodeOwners, ownersOf } from "./code-owners.js";

describe("CODEOWNERS", () => {
  it("reads .github/CODEOWNERS and lets the last matching rule win", () => {
    const root = mkdtempSync(join(tmpdir(), "codeowners-"));
    try {
      mkdirSync(join(root, ".github"));
      writeFileSync(join(root, ".github", "CODEOWNERS"), [
        "# owners",
        "*            @org/everyone",
        "/api/        @org/backend",
        "*.vue        @org/frontend  # inline comment",
        "/api/vendor/",
        "[Docs]",
        "docs/**      jane@example.com",
      ].join("\n"));
      const co = loadCodeOwners(root)!;
      expect(co.file).toBe(".github/CODEOWNERS");
      expect(ownersOf(co.rules, "api/players.ts")).toEqual(["@org/backend"]);
      expect(ownersOf(co.rules, "web/src/App.vue")).toEqual(["@org/frontend"]);
      expect(ownersOf(co.rules, "api/vendor/lib.js")).toEqual([]);
      expect(ownersOf(co.rules, "docs/a/b.md")).toEqual(["jane@example.com"]);
      expect(ownersOf(co.rules, "README.md")).toEqual(["@org/everyone"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("matches the forges' documented rule shapes", () => {
    const rules = [
      { pattern: "*", owners: ["@league/default"] },
      { pattern: "*.js", owners: ["@league/scripts"] },
      { pattern: "/build/logs/", owners: ["@league/ops"] },
      { pattern: "docs/*", owners: ["@league/docs"] },
      { pattern: "apps/", owners: ["@league/apps"] },
      { pattern: "/garage/*", owners: ["@league/garage"] },
      { pattern: "pitch*", owners: ["@league/pitch"] },
      { pattern: "/stands/seat*", owners: ["@league/stands"] },
    ];
    expect(ownersOf(rules, "README.md")).toEqual(["@league/default"]);
    expect(ownersOf(rules, "web/src/kickoff.js")).toEqual(["@league/scripts"]);
    expect(ownersOf(rules, "build/logs/match.txt")).toEqual(["@league/ops"]);
    expect(ownersOf(rules, "build/logs/2026/match.txt")).toEqual(["@league/ops"]);
    expect(ownersOf(rules, "other/build/logs/match.txt")).toEqual(["@league/default"]);
    expect(ownersOf(rules, "docs/top.md")).toEqual(["@league/docs"]);
    expect(ownersOf(rules, "docs/a/b.md")).toEqual(["@league/default"]);
    expect(ownersOf(rules, "docs/a/b/c.md")).toEqual(["@league/default"]);
    expect(ownersOf(rules, "apps/club/src/x.go")).toEqual(["@league/apps"]);
    expect(ownersOf(rules, "garage/car.ts")).toEqual(["@league/garage"]);
    expect(ownersOf(rules, "garage/old/car.ts")).toEqual(["@league/default"]);
    // another wildcard keeps gitignore semantics: a matched directory owns its subtree
    expect(ownersOf(rules, "stands/seats-north/row/a.ts")).toEqual(["@league/stands"]);
    expect(ownersOf(rules, "pitch-west/grass/a.ts")).toEqual(["@league/pitch"]);
  });

  it("a later rule overrides an earlier one, and `docs/**` still owns the subtree", () => {
    const rules = [
      { pattern: "docs/*", owners: ["@league/docs"] },
      { pattern: "docs/**", owners: ["@league/writers"] },
      { pattern: "docs/*.md", owners: ["@league/editors"] },
    ];
    expect(ownersOf(rules, "docs/a/b.txt")).toEqual(["@league/writers"]);
    expect(ownersOf(rules, "docs/top.md")).toEqual(["@league/editors"]);
    expect(ownersOf(rules, "docs/a/top.md")).toEqual(["@league/writers"]);
  });

  it("`**` before the final `*` reaches every depth, and `**/x/*` is the direct children of any x", () => {
    expect(ownersOf([{ pattern: "docs/**/*", owners: ["@a"] }], "docs/x/y.md")).toEqual(["@a"]);
    expect(ownersOf([{ pattern: "docs/**/*", owners: ["@a"] }], "docs/top.md")).toEqual(["@a"]);
    expect(ownersOf([{ pattern: "docs/**/*", owners: ["@a"] }], "src/top.md")).toEqual([]);
    expect(ownersOf([{ pattern: "**/*", owners: ["@a"] }], "a/b/c.md")).toEqual(["@a"]);
    const rule = [{ pattern: "**/pitch/*", owners: ["@a"] }];
    expect(ownersOf(rule, "club/pitch/grass.md")).toEqual(["@a"]);
    expect(ownersOf(rule, "club/pitch/north/stand/pitch/line.md")).toEqual(["@a"]);
    expect(ownersOf(rule, "club/pitch/north/line.md")).toEqual([]);
    expect(ownersOf([{ pattern: "/*", owners: ["@a"] }], "a/b.md")).toEqual([]);
    expect(ownersOf([{ pattern: "/*", owners: ["@a"] }], "b.md")).toEqual(["@a"]);
  });

  it("reads a `[set]` or a backslash in the front through gitignore, not as literal text", () => {
    expect(ownersOf([{ pattern: "docs[ab]/*", owners: ["@a"] }], "docsa/x.md")).toEqual(["@a"]);
    expect(ownersOf([{ pattern: "docs[ab]/*", owners: ["@a"] }], "docsc/x.md")).toEqual([]);
  });

  it("matches a front of several `**` in time proportional to its size", () => {
    const deep = `${Array.from({ length: 60 }, (_, i) => `d${i}`).join("/")}/file.md`;
    const started = Date.now();
    expect(ownersOf([{ pattern: "**/**/**/**/**/x/*", owners: ["@a"] }], deep)).toEqual([]);
    expect(ownersOf([{ pattern: "**/**/**/**/**/d59/*", owners: ["@a"] }], deep)).toEqual(["@a"]);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
