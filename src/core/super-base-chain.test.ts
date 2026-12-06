/**
 * `super` walks the base chain without binding what the call does not mean: an overloaded base keeps the overload picker's
 * say, `super(Named, self)` starts at the bases of the class it names, a base written fully qualified is no project class of
 * the same last name, and a class beside its extension is one type, not twin nested classes.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";

async function analyze(language: string, rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "super-chain-"));
  const out = await mkdtemp(join(tmpdir(), "super-chain-out-"));
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: language as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const show = (a: FileAnalysis[], callName: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName).map((l) => `${l.sourceSymbol} -> ${l.targetFile}:${l.targetSymbol}@${l.targetLine}`);

describe("super into a base that overloads the name", () => {
  it("a Swift super.init is left to the overload picker, not the last declared of the base", async () => {
    const a = await analyze("swift", "Kit.swift", `import UIKit
class Cell: UIView {
    override init(frame: CGRect) { super.init(frame: frame) }
    required init?(coder: NSCoder) { super.init(coder: coder) }
}
extension Cell {
    func paint() {}
}
class Tile: Cell {
    override init(frame: CGRect) { super.init(frame: frame) }
}
class Banner: UIView {
    func apply(_ a: Int) {}
}
class Sign: Banner {
    func render() { super.apply(1) }
}
`);
    const links = show([a], "super.init").filter((l) => l.startsWith("Tile."));
    expect(links).toHaveLength(1);
    expect(links[0]).toMatch(/Cell\.init.*@3$/);
    // the base declaring one method of the name is still reached directly
    expect(show([a], "super.apply")).toEqual(["Sign.render -> Kit.swift:Banner.apply@13"]);
  });
});

describe("Python two-argument super", () => {
  it("super(Named, self) starts the walk at the bases of Named", async () => {
    const a = await analyze("python", "league.py", `class Table:
    def rank(self):
        return 1


class Season(Table):
    def rank(self):
        return 2


class Cup(Season):
    def rank(self):
        return super(Season, self).rank()
`);
    expect(show([a], "super(Season, self).rank")).toEqual(["Cup.rank -> league.py:Table.rank@2"]);
  });
});

describe("Java base written fully qualified", () => {
  it("a library type of a project class's name is not that class", async () => {
    const user = await analyze("java", "src/main/java/com/example/league/domain/Player.java", `package com.example.league.domain;
public class Player {
    public boolean equals(Object o) { return true; }
}
`);
    const sub = await analyze("java", "src/main/java/com/example/league/security/Squad.java", `package com.example.league.security;
import com.example.league.domain.Player;
public class Squad extends org.example.lib.Player {
    public boolean equals(Object o) { return super.equals(o); }
    Player own;
}
`);
    expect(show([user, sub], "super.equals")).toEqual([]);
    const plain = await analyze("java", "src/main/java/com/example/league/security/Bench.java", `package com.example.league.security;
import com.example.league.domain.Player;
public class Bench extends com.example.league.domain.Player {
    public boolean equals(Object o) { return super.equals(o); }
}
`);
    expect(show([user, plain], "super.equals")).toHaveLength(1);
  });
});

describe("a class beside its extension", () => {
  it("one caller reaching a member the type and its extension both declare keeps one link", async () => {
    const a = await analyze("swift", "Club.swift", `class Club {
    func tick() {}
    func play(_ a: Int) { tick() }
    func play(_ a: String) { tick() }
}
extension Club {
    func tick(_ n: Int) {}
}
`);
    expect(show([a], "tick")).toHaveLength(1);
  });

  it("a C++ class and its out-of-line members are one type", async () => {
    const a = await analyze("cpp", "club.cc", `class Club {
 public:
  void tick();
  void play(int a);
  void play(const char* a);
};
void Club::tick() {}
void Club::play(int a) { tick(); }
void Club::play(const char* a) { tick(); }
`);
    expect(show([a], "tick")).toHaveLength(1);
  });
});
