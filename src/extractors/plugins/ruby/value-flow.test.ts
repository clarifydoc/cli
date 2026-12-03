/**
 * Ruby value flow: `method(:save)` and the values built from it, through locals, parameters, instance variables,
 * returns and handler hashes to the `.call` that runs them — through the real per-file pipeline and the linker.
 * Every case keeps a same-named decoy.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "rb-vf-"));
  const out = await mkdtemp(join(tmpdir(), "rb-vf-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(join(root, dirname(rel)), { recursive: true });
    await writeFile(join(root, rel), src);
  }
  for (const rel of Object.keys(files)) {
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "ruby" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

async function links(files: Record<string, string>): Promise<{ flow: string[]; all: string[] }> {
  const analyses = await analyzeAll(files);
  const found = buildSymbolLinks(analyses);
  const show = (l: (typeof found)[number]): string => `${l.sourceSymbol}@${l.sourceLine} ${l.callName} -> ${l.targetFile}::${l.targetSymbol}`;
  return { flow: found.filter((l) => l.strategy === "value-flow").map(show).sort(), all: found.map((l) => `${show(l)} [${l.strategy}]`).sort() };
}

const rb = (...lines: string[]): string => lines.join("\n") + "\n";
// Decoys: a namesake class with its own `call`, and namesake methods in another file.
const decoy = rb("class Handler", "  def call(x); end", "  def persist; end", "  def save; end", "end");

describe("Ruby value flow: the matrix", () => {
  it("a method value in a local, copied, handed to a wrapper and invoked there", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    f = method(:persist)",
        "    g = f",
        "    run(g)",
        "  end",
        "  def run(cb)",
        "    cb.call(1)",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.run@9 cb.call -> club.rb::Club.persist"]);
  });

  it("an instance variable holding the value, run in another method", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def setup",
        "    @on_save = method(:persist)",
        "  end",
        "  def fire",
        "    @on_save.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.fire@7 on_save.call -> club.rb::Club.persist"]);
  });

  it("a value returned from a factory (explicitly and as the last expression)", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def retire; end",
        "  def make_one",
        "    return method(:persist)",
        "  end",
        "  def make_two",
        "    method(:retire)",
        "  end",
        "  def boot",
        "    a = Club.make_one",
        "    b = Club.make_two",
        "    a.call",
        "    b.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.boot@13 a.call -> club.rb::Club.persist", "Club.boot@14 b.call -> club.rb::Club.retire"]);
  });

  it("a hash of handlers read by key, by element and by block variable", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def retire; end",
        "  def boot(k)",
        "    handlers = { save: method(:persist), drop: method(:retire) }",
        "    handlers[:save].call",
        "    handlers[k].call",
        "    handlers.each do |name, h|",
        "      h.call",
        "    end",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual([
      "Club.boot@6 handlers[:save].call -> club.rb::Club.persist",
      "Club.boot@7 handlers[k].call -> club.rb::Club.persist",
      "Club.boot@7 handlers[k].call -> club.rb::Club.retire",
      "Club.boot@9 h.call -> club.rb::Club.persist",
      "Club.boot@9 h.call -> club.rb::Club.retire",
    ]);
  });

  it("a constant holding handlers, read from a method", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def self.persist; end",
        "  HANDLERS = { save: method(:persist) }",
        "  def fire",
        "    HANDLERS[:save].call(1)",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.fire@5 HANDLERS[:save].call -> club.rb::Club.persist"]);
  });
});

describe("Ruby value flow: blocks, objects and decoys", () => {
  it("a block argument (&m) binds no positional formal: `run(&m)` never reaches `cb.call` of `def run(cb, &blk)`", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def run(cb, &blk)",
        "    cb.call(1)",
        "  end",
        "  def boot",
        "    m = method(:persist)",
        "    run(&m)",
        "    run(&method(:persist))",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual([]);
  });

  it("a block captured with &block is run by block.call, and a value handed as &x is followed into it", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def each_player(&block)",
        "    block.call(1)",
        "  end",
        "  def boot",
        "    each_player(&method(:persist))",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.each_player@4 block.call -> club.rb::Club.persist"]);
  });

  it("`.call` on an object of a stated type is its own method, never an invoke", async () => {
    const { flow, all } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    h = Handler.new",
        "    h.call(1)",
        "    f = method(:persist)",
        "    f.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.boot@7 f.call -> club.rb::Club.persist"]);
    expect(all.some((l) => l.includes("h.call -> decoy.rb::Handler.call"))).toBe(true);
  });

  it("a bare identifier is a call, never a value", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    f = persist",
        "    f.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual([]);
  });

  it("a lambda in a local, handed to a wrapper that runs its parameter", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def refresh_table; end",
        "  def boot",
        "    cb = -> { refresh_table }",
        "    run(cb)",
        "  end",
        "  def run(cb)",
        "    cb.call",
        "  end",
        "end",
      ),
      "other.rb": rb("class Garage", "  def refresh_table; end", "end"),
    });
    expect(flow).toEqual(["Club.run@8 cb.call -> club.rb::Club.refresh_table"]);
  });

  it("an instance variable holding a proc, run in another method; a class call keeps its class", async () => {
    const { flow } = await links({
      "decoy.rb": rb("class Handler", "  def self.close; end", "  def call(x); end", "end"),
      "season.rb": rb("class Season", "  def self.close; end", "end"),
      "club.rb": rb(
        "class Club",
        "  def setup",
        "    @on_done = lambda { Season.close }",
        "  end",
        "  def finish",
        "    @on_done.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.finish@6 on_done.call -> season.rb::Season.close"]);
  });

  it("a hash of lambdas run by key", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def kick_off; end",
        "  def whistle; end",
        "  def boot",
        "    actions = { a: -> { kick_off }, b: proc { whistle } }",
        "    actions[:a].call",
        "  end",
        "end",
      ),
      "other.rb": rb("class Garage", "  def kick_off; end", "end"),
    });
    expect(flow).toEqual(["Club.boot@6 actions[:a].call -> club.rb::Club.kick_off"]);
  });

  it("a factory returning a lambda, run by the caller", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def close_match; end",
        "  def make_handler",
        "    return -> { close_match }",
        "  end",
        "  def boot",
        "    cb = make_handler",
        "    cb.call",
        "  end",
        "end",
      ),
      "other.rb": rb("class Garage", "  def close_match; end", "end"),
    });
    expect(flow).toEqual(["Club.boot@8 cb.call -> club.rb::Club.close_match"]);
  });

  it("a lambda that runs a held value hands on what it holds", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    on_done = method(:persist)",
        "    cb = -> { on_done.call }",
        "    cb.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toContain("Club.boot@6 cb.call -> club.rb::Club.persist");
  });

  it("more than four calls state nothing", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def a1; end", "  def a2; end", "  def a3; end", "  def a4; end", "  def a5; end",
        "  def boot",
        "    cb = -> { a1; a2; a3; a4; a5 }",
        "    cb.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual([]);
  });

  it("a lambda calling four project methods and three library calls links all four", async () => {
    const club = (n: number): string => rb(
      "class Club",
      "  def a1; end", "  def a2; end", "  def a3; end", "  def a4; end", "  def a5; end",
      "  def boot(items, other)",
      `    cb = -> { a1; a2; a3; a4${n === 5 ? "; a5" : ""}; Rails.logger.info('x'); items.map { |i| i }; other.foo }`,
      "    cb.call",
      "  end",
      "end",
    );
    const four = await links({ "decoy.rb": rb("class Other", "  def a1; end", "  def a2; end", "  def a3; end", "  def a4; end", "end"), "club.rb": club(4) });
    expect(four.flow).toEqual(["Club.boot@9 cb.call -> club.rb::Club.a1", "Club.boot@9 cb.call -> club.rb::Club.a2", "Club.boot@9 cb.call -> club.rb::Club.a3", "Club.boot@9 cb.call -> club.rb::Club.a4"]);
    const five = await links({ "decoy.rb": decoy, "club.rb": club(5) });
    expect(five.flow).toEqual([]);
  });

  it("a lambda running three held values and calling a project method is not over the cap", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def a1; end", "  def a2; end", "  def a3; end", "  def a4; end",
        "  def boot",
        "    x = method(:a1)", "    y = method(:a2)", "    z = method(:a3)",
        "    cb = -> { x.call; y.call; z.call; a4 }",
        "    cb.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toContain("Club.boot@11 cb.call -> club.rb::Club.a4");
    expect(flow).toContain("Club.boot@11 cb.call -> club.rb::Club.a1");
  });

  it("a call on the lambda's own parameter, a kernel method and a variable receiver state nothing", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def save; end",
        "  def boot(player)",
        "    a = ->(club) { club.save }",
        "    a.call(1)",
        "    b = -> { puts 'x' }",
        "    b.call",
        "    c = -> { player.save }",
        "    c.call",
        "    d = -> (save) { save }",
        "    d.call(1)",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual([]);
  });

  it("a value nobody stores links nothing", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb("class Club", "  def persist; end", "  def boot(cb)", "    cb.call", "  end", "end"),
    });
    expect(flow).toEqual([]);
  });
});

describe("Ruby value flow: do … end closures held in a value", () => {
  it("`cb = lambda do |x| … end` handed to a wrapper that runs its parameter", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def refresh_table; end",
        "  def boot",
        "    cb = lambda do |x|",
        "      refresh_table",
        "    end",
        "    run(cb)",
        "  end",
        "  def run(cb)",
        "    cb.call(1)",
        "  end",
        "end",
      ),
      "other.rb": rb("class Garage", "  def refresh_table; end", "end"),
    });
    expect(flow).toEqual(["Club.run@10 cb.call -> club.rb::Club.refresh_table"]);
  });

  it("`@on_done = proc do … end` run in another method, a class call keeping its class", async () => {
    const { flow } = await links({
      "decoy.rb": rb("class Handler", "  def self.close; end", "  def call(x); end", "end"),
      "season.rb": rb("class Season", "  def self.close; end", "end"),
      "club.rb": rb(
        "class Club",
        "  def setup",
        "    @on_done = proc do",
        "      Season.close",
        "    end",
        "  end",
        "  def finish",
        "    @on_done.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.finish@8 on_done.call -> season.rb::Season.close"]);
  });

  it("`h = -> do … end` with several body statements, and `Proc.new do`", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def kick_off; end",
        "  def whistle; end",
        "  def boot",
        "    h = -> do",
        "      kick_off",
        "      whistle",
        "    end",
        "    h.call",
        "    g = Proc.new do",
        "      whistle",
        "    end",
        "    g.call",
        "  end",
        "end",
      ),
      "other.rb": rb("class Garage", "  def kick_off; end", "  def whistle; end", "end"),
    });
    expect(flow).toEqual([
      "Club.boot@13 g.call -> club.rb::Club.whistle",
      "Club.boot@9 h.call -> club.rb::Club.kick_off",
      "Club.boot@9 h.call -> club.rb::Club.whistle",
    ]);
  });

  it("a factory returning a lambda do, explicitly and as the last expression", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def close_match; end",
        "  def open_gate; end",
        "  def make_a",
        "    return lambda do",
        "      close_match",
        "    end",
        "  end",
        "  def make_b",
        "    lambda do",
        "      open_gate",
        "    end",
        "  end",
        "  def boot",
        "    a = make_a",
        "    a.call",
        "    b = make_b",
        "    b.call",
        "  end",
        "end",
      ),
      "other.rb": rb("class Garage", "  def close_match; end", "  def open_gate; end", "end"),
    });
    expect(flow).toEqual(["Club.boot@16 a.call -> club.rb::Club.close_match", "Club.boot@18 b.call -> club.rb::Club.open_gate"]);
  });

  it("a lambda do inside a hash, run by key", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def kick_off; end",
        "  def boot",
        "    actions = {",
        "      a: lambda do",
        "        kick_off",
        "      end,",
        "    }",
        "    actions[:a].call",
        "  end",
        "end",
      ),
      "other.rb": rb("class Garage", "  def kick_off; end", "end"),
    });
    expect(flow).toEqual(["Club.boot@9 actions[:a].call -> club.rb::Club.kick_off"]);
  });

  it("a param-headed do closure, blocks handed to methods and loops state nothing; their lines stay the method's own", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def save; end",
        "  def kick_off; end",
        "  def boot(squad)",
        "    a = ->(club) do",
        "      club.save",
        "    end",
        "    a.call(1)",
        "    squad.each do |p|",
        "      kick_off",
        "    end",
        "    transaction do",
        "      save",
        "    end",
        "    i = 0",
        "    while i < 3 do",
        "      kick_off",
        "      i += 1",
        "    end",
        "    b = proc do",
        "      kick_off",
        "    end",
        "    run(b)",
        "  end",
        "  def run(cb)",
        "    cb.call",
        "  end",
        "end",
      ),
    });
    // Only `b` (a no-parameter closure) is a value; its call stands for `kick_off`.
    expect(flow).toEqual(["Club.run@26 cb.call -> club.rb::Club.kick_off"]);
  });
});

describe("Ruby value flow: keyword arguments", () => {
  it("binds a keyword argument to the keyword formal of that name, never by position or to a positional one", async () => {
    const { flow } = await links({
      "club.rb": rb(
        "class Club",
        "  def on_full_time; end",
        "  def on_kickoff; end",
        "  def on_whistle; end",
        "  def plan",
        "    schedule(when: 1, callback: method(:on_full_time))",
        "    schedule_late(callback: method(:on_kickoff), when: 2)",
        "    options(callback: method(:on_whistle))",
        "    positional(callback: method(:on_whistle))",
        "    nothing(unknown: method(:on_whistle))",
        "  end",
        "  def schedule(when: nil, callback: nil)",
        "    callback.call",
        "  end",
        "  def schedule_late(when: nil, callback: nil)",
        "    callback.call",
        "  end",
        "  def options(opts = {})",
        "    opts.call",
        "  end",
        "  def positional(callback = nil)",
        "    callback.call",
        "  end",
        "  def nothing(callback: nil)",
        "    callback.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual([
      "Club.schedule@13 callback.call -> club.rb::Club.on_full_time",
      "Club.schedule_late@16 callback.call -> club.rb::Club.on_kickoff",
    ]);
  });
});

describe("Ruby value flow: a closure written as an argument", () => {
  it("keyword and positional lambdas, procs and do-closures reach the callee's call; a call on the closure's parameter does not", async () => {
    const { flow } = await links({
      "club.rb": rb(
        "class Club",
        "  def on_full_time; end",
        "  def on_kickoff; end",
        "  def on_whistle; end",
        "  def on_penalty; end",
        "  def on_corner; end",
        "  def decoy; end",
        "  def plan(player)",
        "    schedule_a(callback: -> { on_full_time })",
        "    schedule_b(-> { on_kickoff })",
        "    schedule_c(callback: proc { on_whistle })",
        "    schedule_d(callback: lambda do",
        "      on_penalty",
        "    end)",
        "    schedule_e(Proc.new { on_corner })",
        "    schedule_f(callback: ->(p) { p.decoy })",
        "  end",
        "  def schedule_a(callback: nil)",
        "    callback.call",
        "  end",
        "  def schedule_b(callback)",
        "    callback.call",
        "  end",
        "  def schedule_c(callback: nil)",
        "    callback.call",
        "  end",
        "  def schedule_d(callback: nil)",
        "    callback.call",
        "  end",
        "  def schedule_e(callback)",
        "    callback.()",
        "  end",
        "  def schedule_f(callback: nil)",
        "    callback.call(1)",
        "  end",
        "end",
      ),
    });
    expect(flow.map((l) => l.replace(/^Club\.schedule_(\w)@\d+ \S+ -> club\.rb::Club\./, "$1 "))).toEqual(["a on_full_time", "b on_kickoff", "c on_whistle", "d on_penalty", "e on_corner"]);
  });
});

describe("Ruby value flow: one-line and endless methods", () => {
  it("`def run(callback: nil); callback.call; end` and `def run(callback:) = callback.call` run what is handed in", async () => {
    const { flow } = await links({
      "club.rb": rb(
        "class Club",
        "  def on_full_time; end",
        "  def on_kickoff; end",
        "  def on_whistle; end",
        "  def decoy; end",
        "  def plan",
        "    run_a(callback: method(:on_full_time))",
        "    run_b(callback: -> { on_kickoff })",
        "    run_c(method(:on_whistle))",
        "  end",
        "  def run_a(callback: nil); callback.call; end",
        "  def run_b(callback:) = callback.call",
        "  def run_c(callback) callback.call end",
        "  def keep(callback: nil); callback.decoy; end",
        "end",
      ),
    });
    expect(flow.map((l) => l.replace(/^Club\.run_(\w)@(\d+) \S+ -> club\.rb::Club\./, "$1@$2 "))).toEqual(["a@11 on_full_time", "b@12 on_kickoff", "c@13 on_whistle"]);
  });
});

describe("Ruby value flow: block arguments and lists handed to a parameter", () => {
  it("&method(:x) binds the &blk formal; a namesake and &:sym state nothing", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    run(&method(:persist))",
        "    run_sym(&:save)",
        "  end",
        "  def run(&blk)",
        "    blk.call",
        "  end",
        "  def run_sym(&blk)",
        "    blk.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.run@8 blk.call -> club.rb::Club.persist"]);
  });

  it("a literal block is the &blk value: run_drill { kickoff } reaches kickoff only", async () => {
    const { flow } = await links({
      "decoy.rb": rb("class Rival", "  def kickoff; end", "  def whistle; end", "end"),
      "club.rb": rb(
        "class Club",
        "  def kickoff; end",
        "  def whistle; end",
        "  def boot",
        "    run_drill { kickoff }",
        "    run_drill(3) { |n| Club.whistle }",
        "    run_drill { puts 1 }",
        "    run_drill { a; b }",
        "  end",
        "  def run_drill(count = 1, &blk)",
        "    blk.call",
        "  end",
        "  def a; end",
        "  def b; end",
        "end",
      ),
    });
    expect(flow.map((l) => l.replace(/ -> .*::/, " -> "))).toEqual(["Club.run_drill@11 blk.call -> Club.kickoff", "Club.run_drill@11 blk.call -> Club.whistle", "Club.run_drill@11 blk.call -> Club.a", "Club.run_drill@11 blk.call -> Club.b"].sort());
    expect(flow.some((l) => l.includes("Rival"))).toBe(false);
  });

  it("a do … end block of one project call is the &blk value too; one of two statements is not", async () => {
    const { flow } = await links({
      "decoy.rb": rb("class Rival", "  def whistle; end", "end"),
      "club.rb": rb(
        "class Club",
        "  def whistle; end",
        "  def boot",
        "    run_drill do",
        "      whistle",
        "    end",
        "    run_other do |n|",
        "      puts n",
        "      kickoff",
        "    end",
        "  end",
        "  def run_drill(&blk)",
        "    blk.call",
        "  end",
        "  def run_other(&blk)",
        "    blk.call",
        "  end",
        "  def kickoff; end",
        "end",
      ),
    });
    expect(flow.map((l) => l.replace(/ -> .*::/, " -> "))).toEqual(["Club.run_drill@13 blk.call -> Club.whistle"]);
  });

  it("a block run by a builtin iterator, or whose body states no project call, states nothing", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    [1].each { persist }",
        "    run_drill { 1 + 2 }",
        "  end",
        "  def run_drill(&blk)",
        "    blk.call",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual([]);
  });

  it("a held value handed on as &blk and a block run by each", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    f = method(:persist)",
        "    relay(&f)",
        "    each_all([1], &f)",
        "  end",
        "  def relay(&blk)",
        "    run(&blk)",
        "  end",
        "  def run(&inner)",
        "    inner.call",
        "  end",
        "  def each_all(items, &handler)",
        "    items.each(&handler)",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.each_all@15 items.each -> club.rb::Club.persist", "Club.run@12 inner.call -> club.rb::Club.persist"]);
  });

  it("a list of method values passed to a method that loops over it", async () => {
    const { flow } = await links({
      "decoy.rb": decoy,
      "club.rb": rb(
        "class Club",
        "  def persist; end",
        "  def boot",
        "    handlers = [method(:persist)]",
        "    run_all(handlers)",
        "  end",
        "  def run_all(list)",
        "    list.each { |h| h.call }",
        "  end",
        "end",
      ),
    });
    expect(flow).toEqual(["Club.run_all@8 h.call -> club.rb::Club.persist"]);
  });
});

describe("Ruby value flow: yield runs the block a method has no &blk formal for", () => {
  it("a literal block handed to a yielding method reaches the call it makes; a namesake and a block-less method do not", async () => {
    const { flow } = await links({
      "decoy.rb": rb("class Rival", "  def kickoff; end", "  def whistle; end", "end"),
      "club.rb": rb(
        "class Club",
        "  def kickoff; end",
        "  def whistle; end",
        "  def boot",
        "    run_drill { kickoff }",
        "    run_drill(3) { |n| Club.whistle }",
        "    plain_drill { whistle }",
        "  end",
        "  def run_drill(count = 1)",
        "    yield count",
        "  end",
        "  def plain_drill",
        "    puts 1",
        "  end",
        "end",
      ),
    });
    expect(flow.map((l) => l.replace(/ -> .*::/, " -> ")).sort()).toEqual(["Club.run_drill@10 yield -> Club.kickoff", "Club.run_drill@10 yield -> Club.whistle"]);
  });

  it("a method with a &blk formal that also yields runs the same block", async () => {
    const { flow } = await links({
      "decoy.rb": rb("class Rival", "  def kickoff; end", "end"),
      "club.rb": rb(
        "class Club",
        "  def kickoff; end",
        "  def boot",
        "    run_drill { kickoff }",
        "  end",
        "  def run_drill(&blk)",
        "    yield",
        "  end",
        "end",
      ),
    });
    expect(flow.map((l) => l.replace(/ -> .*::/, " -> "))).toEqual(["Club.run_drill@7 yield -> Club.kickoff"]);
  });
});
