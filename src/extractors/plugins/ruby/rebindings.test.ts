import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { rubyBlockEnds } from "./blocks.js";
import { rubySpec } from "./index.js";
import { rebindingsOf } from "./rebindings.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/** `Player`, `Mascot` and `Squad` declare the same methods: every link below comes from the receiver's type, and a wrong one shows. */
const runner = (name: string, base = ""): string => `class ${name}${base}\n  def sprint\n    1\n  end\n\n  def rank\n    2\n  end\n\n  def leader\n    3\n  end\nend\n`;

const FILES: Record<string, string> = {
  "Gemfile": `source "https://rubygems.org"\n`,
  "lib/player.rb": runner("Player"),
  "lib/mascot.rb": runner("Mascot"),
  "lib/squad.rb": runner("Squad"),
  "lib/coach.rb": runner("Coach"),
  "lib/referee.rb": runner("Referee"),
  "lib/logs.rb": `class BaseLog\n  def write(text)\n    text\n  end\nend\n\nclass FileLog < BaseLog\n  def write(text)\n    text\n  end\n\n  def rotate\n    1\n  end\nend\n`,
  "lib/match.rb": `class Match
  extend T::Sig

  def initialize
    @captain = Squad.new
    @logger = T.let(FileLog.new, FileLog)
  end

  sig { returns(Player) }
  def captain
    @captain.leader
  end

  sig { returns(BaseLog) }
  attr_reader :logger

  def variable_parens
    @captain.rank()
  end

  def variable_statement
    @captain.rank
  end

  def variable_read
    pace = @captain.rank
    pace
  end

  def method_read
    pace = captain.rank
    pace
  end

  def variable_log
    @logger.rotate()
    @logger.write("x")
  end

  def reader_log
    logger.write("x")
  end
end
`,
  "lib/club.rb": `class Club
  extend T::Sig

  sig { returns(Player) }
  attr_reader :player

  def plain
    player.sprint()
  end

  def lambda_argument(list)
    list.map(&->(player) { player.sprint() })
  end

  def lambda_value
    by_rank = ->(player) { player.rank }
    by_rank.call(Mascot.new)
  end

  def lambda_bare
    by_rank = -> player { player.rank }
    by_rank
  end

  def lambda_do
    run ->(list, player) do
      player.sprint()
    end
  end

  def pattern_key(event)
    case event
    in { player: }
      player.sprint()
    end
  end

  def pattern_class(event)
    case event
    in Mascot => player
      player.sprint()
    end
  end

  def pattern_list(event)
    case event
    in [player, *]
      player.sprint()
    end
  end

  def pattern_statement(event)
    event => { player: }
    player.sprint()
  end

  def named_group(text)
    if /(?<player>\\w+)/ =~ text
      pace = player.sprint
    end
    pace
  end

  def block_over_lines(list)
    list.each do |index,
                  player|
      player.sprint()
    end
  end

  def bench
    1
  end

  def splat_formal(*bench)
    @bench = bench
  end

  def own_beside_splat(*bench)
    self.bench.pick?(*bench)
  end

  def block_formal(&player)
    pace = player.sprint
    pace
  end
end
`,
  "lib/warm_up.rb": `# @param player [Player]
def top_block(player, mascots)
  mascots.each { |player| pace = player.sprint }
end

# @param player [Player]
def top_block_parens(player, mascots)
  mascots.each { |player| player.sprint() }
end

# @param player [Player]
def top_lambda(player, mascots)
  mascots.each(&->(player) { pace = player.sprint })
end

# @param player [Player]
def top_condition(player)
  if (player = other)
    pace = player.sprint
  end
  pace
end

# @param player [Player]
def top_several(player)
  player, pace = Mascot.new, 1
  pace = player.sprint
  pace
end

def top_default(player = Player.new)
  player = Mascot.new if late?
  pace = player.sprint
  pace
end

# @param player [Player]
def top_outside(player, mascots)
  mascots.each do |player|
    player.rank()
  end
  mascots.each { |player|
    player.rank()
  }
  pace = player.sprint
  pace
end
`,
  "lib/trial.rb": `class Trial
  def same_class(late)
    player = Player.new
    if (player = Player.new)
      player.sprint
    end
  end

  # @param player [Player]
  def same_class_arguments(player)
    return unless (player = Player.new("a", [1]))
    player.sprint()
  end

  def other_class(late)
    player = Player.new
    if (player = Mascot.new)
      player.sprint
    end
  end

  def result_of_new(late)
    player = Player.new
    if (player = Player.new.captain)
      player.sprint
    end
  end
end
`,
  "lib/training.rb": `class Training
  def both_spellings
    coach = Academy::Coach.new
    return 1 if coach&.rank && coach.rank
  end

  # @param coach [Academy::Coach]
  def inherited(coach)
    pace = coach.rank
    pace
  end

  def let_text
    open = T.let(find("("), Player)
    open.sprint()
    shut = T.let(find(")"), Player)
    shut.sprint()
  end

  def call_on_let(x)
    other = T.let(x, Player).swap(League::Mascot)
    other.sprint()
    another = T.cast(x, Player).swap(League::Mascot)
    another.sprint()
  end

  def cast_pair(a, b)
    T.cast(a, Player).rank <=> T.cast(b, Mascot).rank
  end

  # @param player [Player]
  def targets(player, other)
    player.leader, other.leader = 1, 2
  end

  sig { params(blk: T.proc.returns(Player)).returns(Mascot) }
  def worker(&blk)
    blk.call
  end

  def worker_read
    pace = worker.sprint
    pace
  end
end
`,
  "lib/academy.rb": `module Academy
  class Coach < ::Coach
    def promote
      1
    end
  end

  class Referee
    def rank
      1
    end
  end

  class Desk
    def cast_absolute(x)
      T.cast(x, ::Referee).rank()
    end

    def cast_absolute_local(x)
      referee = T.cast(x, ::Referee)
      referee.rank()
    end

    def cast_nested(x)
      T.cast(x, Referee).rank()
    end
  end
end
`,
  "lib/away/base.rb": `module Away\n  class Base\n    def label\n      1\n    end\n  end\nend\n`,
  "lib/home/base.rb": `module Home\n  class Base\n    def label\n      1\n    end\n  end\nend\n`,
  "lib/home/pitch.rb": `module Home\n  class Pitch < Base\n  end\nend\n`,
  "app/models/transfer.rb": `class Transfer < ActiveRecord::Base\nend\n`,
  "lib/pages.rb": `module Pages\n  class Transfer\n    def fee_label\n      1\n    end\n  end\nend\n`,
  "lib/groundsman.rb": `class Groundsman
  # @param pitch [Home::Pitch]
  def inherited_label(pitch)
    text = pitch.label
    text
  end

  def cast_column(x)
    T.cast(x, Transfer).fee_label()
  end
end
`,
};

describe("Ruby: a typed name the body binds anew", () => {
  let root: string;
  let result: ProjectAnalysis;
  const reached = (symbol: string) =>
    [...new Set((result.symbolLinks ?? []).filter((l) => l.sourceSymbol === symbol && /\.(?:sprint|rank|leader|write|rotate|label|fee_label)$/.test(l.callName)).map((l) => l.targetSymbol))].sort();

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "cdoc-ruby-rebindings-"));
    for (const [rel, body] of Object.entries(FILES)) {
      await mkdir(dirname(join(root, "app", rel)), { recursive: true });
      await writeFile(join(root, "app", rel), body);
    }
    await analyze({ projectRoot: join(root, "app"), outputDir: join(root, "out"), lsp: false, gitHistory: false });
    result = await loadReportSummary(join(root, "out"));
  }, 60_000);

  afterAll(async () => { await rm(root, { recursive: true, force: true }); });

  it.each([
    ["variable_parens", ["Squad.rank"]], ["variable_statement", ["Squad.rank"]], ["variable_read", ["Squad.rank"]],
    ["method_read", ["Player.rank"]], ["variable_log", ["FileLog.rotate", "FileLog.write"]], ["reader_log", ["FileLog.write"]],
  ])("types `@name` by what the variable holds and the method of that name by its sig: %s", (method, targets) => {
    expect(reached(`Match.${method}`)).toEqual(targets);
  });

  it("links a reader its sig types, and nothing where a lambda, a pattern, a block or a named group binds the name", () => {
    expect(reached("Club.plain")).toEqual(["Player.sprint"]);
    for (const m of ["lambda_argument", "lambda_value", "lambda_bare", "lambda_do", "pattern_key", "pattern_class", "pattern_list", "pattern_statement", "named_group", "block_over_lines", "block_formal"]) {
      expect([m, reached(`Club.${m}`)]).toEqual([m, []]);
      expect([m, (result.symbolLinks ?? []).filter((l) => l.sourceSymbol === `Club.${m}` && l.targetSymbol === "Club.player").length]).toEqual([m, 0]);
    }
  });

  it("reads a splat parameter as the local, and `self.name` beside it as the method (real-repo FP)", () => {
    const own = (m: string) => (result.symbolLinks ?? []).filter((l) => l.sourceSymbol === `Club.${m}` && l.targetSymbol === "Club.bench").length;
    expect([own("splat_formal"), own("own_beside_splat")]).toEqual([0, 1]);
  });

  it("reads a parameter of a top-level method as the block's inside the block, and as its own outside", () => {
    for (const f of ["top_block", "top_block_parens", "top_lambda", "top_condition", "top_several", "top_default"]) expect([f, reached(f)]).toEqual([f, []]);
    expect(reached("top_outside")).toEqual(["Player.sprint"]);
  });

  it("keeps the type of a name bound again to an object of the same class, and of no other", () => {
    expect(["same_class", "same_class_arguments", "other_class", "result_of_new"].map((m) => [m, reached(`Trial.${m}`)]))
      .toEqual([["same_class", ["Player.sprint"]], ["same_class_arguments", ["Player.sprint"]], ["other_class", []], ["result_of_new", []]]);
  });

  it("keeps the plain call of a line that also reads the member with `&.`", () => {
    expect(reached("Training.both_spellings")).toEqual(["Coach.rank"]);
  });

  it("answers a paren-less read by an ancestor whose short name another class has", () => {
    expect(reached("Training.inherited")).toEqual(["Coach.rank"]);
    expect(reached("Groundsman.inherited_label")).toEqual(["Home.Base.label"]);
  });

  it("types `T.let` whose value holds a parenthesis in a string", () => {
    expect((result.symbolLinks ?? []).filter((l) => l.sourceSymbol === "Training.let_text" && l.targetSymbol === "Player.sprint").map((l) => l.callName).sort()).toEqual(["open.sprint", "shut.sprint"]);
  });

  it("types no local by a call made on an assertion", () => {
    expect(reached("Training.call_on_let")).toEqual([]);
  });

  it("takes `::Referee` from the top level and `Referee` from the namespace around it", () => {
    const files = (m: string) => (result.symbolLinks ?? []).filter((l) => l.sourceSymbol === `Academy.Desk.${m}` && l.callName.endsWith(".rank")).map((l) => l.targetFile);
    expect(files("cast_absolute")).toEqual(["lib/referee.rb"]);
    expect(files("cast_absolute_local")).toEqual(["lib/referee.rb"]);
    expect(files("cast_nested")).toEqual(["lib/academy.rb"]);
  });

  it("reads each of two assertions on a line, and no namesake's method off an asserted class", () => {
    expect(reached("Training.cast_pair")).toEqual(["Mascot.rank", "Player.rank"]);
    expect(reached("Groundsman.cast_column")).toEqual([]);
  });

  it("reads no call in the target of a multiple assignment, nor a parameter's `returns` as the method's", () => {
    expect(reached("Training.targets")).toEqual([]);
    expect(reached("Training.worker_read")).toEqual(["Mascot.sprint"]);
  });
});

describe("Ruby: what a body binds", () => {
  const named = (src: string) => {
    const lines = src.split("\n");
    return rebindingsOf(lines.map((l, i) => [i, l] as const), lines, () => rubyBlockEnds(lines)).map((r) => `${r.name} ${r.from}-${r.to > 1000 ? "end" : r.to}${r.kind === "assign" ? " assign" : ""}`);
  };

  it.each<[string, string[]]>([
    ["list.each { |a, (b, *c), d = 1, e: 2, &f| a }", ["a 0-0", "b 0-0", "c 0-0", "d 0-0", "e 0-0", "f 0-0"]],
    ["list.each do |a|\n  a\n  a\nend\na", ["a 1-2"]],
    ["list.map { |a|\n  { b: a }\n}\na", ["a 1-1"]],
    ["run ->(a,\n  b) {\n  a\n}", ["a 2-2", "b 2-2"]],
    ["case x\nin { a:, b: Integer => c, d: 1 } if e\nend", ["a 1-end", "c 1-end"]],
    ["case x\nin [^a, B(b), *c]\nend", ["b 1-end", "c 1-end"]],
    ["x => { a: }", ["a 0-end"]],
    ["{\n  x => a,\n  y => a\n}", []],
    ["a, @b, *c = pair", ["a 1-end", "c 1-end"]],
    ["while (a = pop)", ["a 0-end"]],
    ["a = pop\na = a.reload\na == 1\na ||= 2", ["a 1-end assign"]],
    ["for a in [b]", ["a 1-end"]],
    ["for a, b in pairs\na.kick\nend", ["a 1-end", "b 1-end"]],
    ["for a in [b] do a.kick end", ["a 0-end"]],
    ["others.each { |a|\na.kick }\nb", ["a 1-1"]],
    ["others.each do |a|\na.kick end\nb", ["a 1-1"]],
    ["others.each { |a|\na.kick\n}\nb", ["a 1-1"]],
    ["go if (a = a.reload)", []],
    ["go if (a = a.reload.captain)", ["a 0-end"]],
    ["call [\nothers => a\n]", []],
    ["others => { a: }", ["a 0-end"]],
    ["call(a, b: c, d => e)", []],
  ])("%s", (src, expected) => {
    expect(named(src)).toEqual(expected);
  });

  it("looks for a file's assertions once, however many classes it holds", () => {
    const looks = (classes: number): number => {
      const lines = Array.from({ length: classes }, (_, i) => `class Player${i}\n  def go(x)\n    T.must(x).sprint()\n  end\nend`).join("\n").split("\n");
      const includes = vi.spyOn(String.prototype, "includes");
      try {
        rubySpec.extractClasses!(lines, []);
        return includes.mock.calls.filter(([text]) => text === "T.must(").length;
      } finally {
        includes.mockRestore();
      }
    };
    expect(looks(80)).toBeLessThan(3 * looks(40));
  });
});
