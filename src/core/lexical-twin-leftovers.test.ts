import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A constant read through the namespace the caller opens, in a file declaring two classes of one name: a call on the
 * result of `Table.new` and a bare `Table.make` reach the declaration the nesting names, and a member only the
 * other twin has is never linked.
 */
const FILES: Record<string, string> = {
  "tables.rb": `module Garage
  class Table
    def build; end
  end
end

module League
  class Table
    def build; end
    def self.make; end
  end
end

module Garage
  class Shop
    def open
      Table.new.build
    end
  end
  class Runner
    def go
      Table.make
    end
  end
  class Keeper
    def go
      t = Table.new
      t.build
    end
  end
end
`,
  "base.rb": `class Base
  def self.make; end
  def build; end
end
module Plugin
  def make; end
  def build; end
end
`,
  "inherit.rb": `module Garage
  class Pad < Base
  end
  class Chair
    include Plugin
    extend Plugin
  end
  class Operator
    def go
      Pad.make
      Pad.new.build
      p = Pad.new
      p.build
      Chair.make
      Chair.new.build
    end
  end
end

module League
  class Pad
    def self.make; end
    def build; end
  end
  class Chair
    def self.make; end
    def build; end
  end
end
`,
};

describe("a bare constant in a file declaring two classes of one name", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-ruby-twin-left-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const at = (owner: string, suffix: string) => summary.symbolLinks.find((l) => l.sourceFile === "tables.rb" && l.sourceSymbol.includes(owner) && l.callName.endsWith(suffix));

  it("lands a call on `Table.new`'s result on the nesting's declaration", () => {
    expect(at("Shop.open", ".build"), JSON.stringify(at("Shop.open", ".build"))).toMatchObject({ targetSymbol: "Garage.Table.build", targetLine: 3 });
  });

  it("lands a typed local's member on the nesting's declaration", () => {
    expect(at("Keeper.go", ".build"), JSON.stringify(at("Keeper.go", ".build"))).toMatchObject({ targetSymbol: "Garage.Table.build", targetLine: 3 });
  });

  it("links no member the nesting's declaration lacks", () => {
    expect(at("Runner.go", "Table.make"), JSON.stringify(at("Runner.go", "Table.make"))).toBeUndefined();
  });
});

describe("a twin that inherits or mixes in the member", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-ruby-twin-inh-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const target = (line: number, suffix: string) => {
    const l = summary.symbolLinks.find((x) => x.sourceFile === "inherit.rb" && x.sourceLine === line && x.callName.endsWith(suffix));
    return l ? `${l.targetFile}:${l.targetSymbol}` : null;
  };

  it("reaches the base's or the module's member through the keyed twin, never the other twin's", () => {
    expect(target(10, "Pad.make")).toBe("base.rb:Base.make");
    expect(target(11, "new.build")).toBe("base.rb:Base.build");
    expect(target(13, "p.build")).toBe("base.rb:Base.build");
    expect(target(14, "Chair.make")).toBe("base.rb:Plugin.make");
    expect(target(15, "new.build")).toBe("base.rb:Plugin.build");
  });
});
