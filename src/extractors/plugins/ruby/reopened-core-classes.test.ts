import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

const linksOf = (summary: ProjectAnalysis, symbol: string, callName: string) =>
  summary.symbolLinks.filter((l) => l.sourceSymbol === symbol && l.callName === callName).map((l) => `${l.targetFile}::${l.targetSymbol}:${l.targetLine}`);

const add = (name: string, ...defs: string[]) => `class ${name}\n${defs.map((d) => `  def ${d}\n    1\n  end\n`).join("")}end\n`;
const caller = (name: string, ...lines: string[]) => `class ${name}\n  def build\n${lines.map((l) => `    ${l}\n`).join("")}  end\nend\n`;

describe("a Ruby class of the language a project file opens again", () => {
  let summary: ProjectAnalysis;
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-ruby-core-classes-"));
    const files: Record<string, string> = {
      Gemfile: 'source "https://rubygems.org"\n',
      "script/squad_seed.rb": add("Array", "pick_one") + add("ArgumentError", "hint"),
      // The constructor is the project's where one of the declarations states it, whichever file that is.
      "lib/a_hash.rb": add("Hash", "shuffle_keys"),
      "lib/b_hash.rb": add("Hash", "initialize(size)"),
      "lib/thread_first.rb": add("Thread", "initialize(size)") + add("Thread", "warm_up"),
      // Project classes: at another constant path, with a base stated in one of two files, and one only a library adds.
      "lib/stadium/time.rb": "module Stadium\n  class Time\n    def kick_off\n      1\n    end\n  end\n\n  class Clock\n    def build\n      Time.new\n    end\n  end\nend\n",
      "lib/range.rb": "class Range < Struct.new(:from, :to)\nend\n",
      "lib/a_range.rb": add("Range", "middle"),
      "lib/set.rb": add("Set", "win"),
      "lib/lineup.rb": "class Lineup < Array\n  def fill\n    1\n  end\nend\n",
      "lib/plain.rb": caller("Plain", "Array.new(3)"),
      "lib/rooted.rb": caller("Rooted", "::Array.new(3)"),
      "lib/blocky.rb": caller("Blocky", "Array.new(3) { |i| i }"),
      "lib/held.rb": caller("Held", "squad = Array.new(3)", "squad.pick_one"),
      "lib/chained.rb": caller("Chained", "Array.new(3).pick_one"),
      "lib/raising.rb": caller("Raising", "raise ArgumentError.new(1)"),
      "lib/hashed.rb": caller("Hashed", "Hash.new(3)"),
      "lib/threaded.rb": caller("Threaded", "Thread.new(3)"),
      "lib/pathed.rb": caller("Pathed", "Stadium::Time.new"),
      "lib/owned.rb": caller("Owned", "Range.new(1, 2)", "Set.new(1)", "Lineup.new"),
    };
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("is not what constructing it runs", () => {
    expect(linksOf(summary, "Plain.build", "Array.new")).toEqual([]);
    expect(linksOf(summary, "Rooted.build", "Array.new")).toEqual([]);
    expect(linksOf(summary, "Blocky.build", "Array.new")).toEqual([]);
    expect(linksOf(summary, "Held.build", "Array.new")).toEqual([]);
    expect(linksOf(summary, "Chained.build", "Array.new")).toEqual([]);
    expect(linksOf(summary, "Raising.build", "ArgumentError.new")).toEqual([]);
  });

  it("keeps the methods the project adds, and the constructor where a declaration states it", () => {
    expect(linksOf(summary, "Held.build", "squad.pick_one")).toEqual(["script/squad_seed.rb::Array.pick_one:2"]);
    expect(linksOf(summary, "Chained.build", "new.pick_one")).toEqual(["script/squad_seed.rb::Array.pick_one:2"]);
    expect(linksOf(summary, "Hashed.build", "Hash.new")).toEqual(["lib/b_hash.rb::Hash.initialize:2"]);
    expect(linksOf(summary, "Threaded.build", "Thread.new")).toEqual(["lib/thread_first.rb::Thread.initialize:2"]);
  });

  it("leaves the project's own classes of such a name alone", () => {
    expect(linksOf(summary, "Stadium.Clock.build", "Time.new")).toEqual(["lib/stadium/time.rb::Stadium.Time:2"]);
    expect(linksOf(summary, "Pathed.build", "Stadium::Time.new")).toEqual(["lib/stadium/time.rb::Stadium.Time:2"]);
    expect(linksOf(summary, "Owned.build", "Range.new")).toEqual(["lib/range.rb::Range:1"]);
    expect(linksOf(summary, "Owned.build", "Set.new")).toEqual(["lib/set.rb::Set:1"]);
    expect(linksOf(summary, "Owned.build", "Lineup.new")).toEqual(["lib/lineup.rb::Lineup:1"]);
  });
});
