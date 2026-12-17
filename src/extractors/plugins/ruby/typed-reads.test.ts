import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { rubySpec } from "./index.js";
import { withoutMust } from "./typed-reads.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * Calls on receivers the source types. `Mascot` declares the same methods as `Player`, so a link made by name alone
 * would have two answers: every link below comes from the receiver's type.
 */
const FILES: Record<string, string> = {
  "Gemfile": `source "https://rubygems.org"\n`,
  "lib/player.rb": `class Player\n  def sprint\n    1\n  end\n\n  def tackle(hard)\n    hard\n  end\nend\n`,
  "lib/mascot.rb": `class Mascot\n  def sprint\n    2\n  end\n\n  def tackle(hard)\n    hard\n  end\nend\n`,
  "lib/match.rb": `class Match
  extend T::Sig

  sig { returns(Player) }
  attr_reader :captain

  sig { returns(T.nilable(Player)) }
  attr_accessor :keeper

  sig { returns(T.untyped) }
  attr_reader :guest

  sig { params(sub: Player).void }
  def initialize(sub)
    @sub = T.let(sub, T.nilable(Player))
  end

  sig { returns(Player) }
  def striker
    @striker
  end

  def reader_statement
    captain.sprint
  end

  def reader_parens
    captain.sprint()
  end

  def reader_safe
    speed = keeper&.sprint
    speed
  end

  def reader_on_self
    speed = self.captain.sprint
    speed
  end

  def method_return
    striker.tackle(true)
  end

  def must_parens
    T.must(@sub).sprint()
  end

  def must_read
    speed = T.must(@sub).sprint
    speed
  end

  def must_reader
    T.must(keeper).tackle(true)
  end

  def cast_parens(guest)
    T.cast(guest, Player).tackle(true)
  end

  def cast_read(guest)
    speed = T.cast(guest, T.nilable(Player))&.sprint
    speed
  end

  def cast_local(guest)
    winger = T.cast(guest, Player)
    winger.sprint
  end

  def held_read
    speed = @sub&.sprint
    speed
  end

  def untyped_reader
    speed = guest.sprint
    speed + T.unsafe(captain).sprint
  end

  def shadowed_reader(captain)
    speed = captain.sprint
    speed
  end
end
`,
  "app/models/transfer.rb": `class Transfer < ActiveRecord::Base\n  include Ranked\n\n  def fee\n    1\n  end\nend\n`,
  "app/models/ranked.rb": `module Ranked\n  def rank\n    1\n  end\nend\n`,
  "spec/pages/transfer.rb": `module Pages\n  class Transfer\n    def status\n      1\n    end\n  end\nend\n`,
  "app/services/window.rb": `class Window
  # @param transfer [Transfer]
  def column(transfer)
    state = transfer.status
    state
  end

  def column_of_found
    transfer = Transfer.find_by(id: 1)
    state = transfer&.status
    state
  end

  def column_of_cast(deal)
    state = T.cast(deal, Transfer).status
    state
  end

  # @param transfer [Transfer]
  def members(transfer)
    total = transfer.fee
    total + transfer.rank
  end

  def guessed
    transfer = Loan.find_by(id: 1)
    transfer&.only_here
  end
end
`,
  "app/models/registry.rb": `class Registry\n  def only_here\n    1\n  end\nend\n`,
  "lib/training.rb": `class Training
  sig { params(player: Player).returns(Integer) }
  def assigned(player)
    speed = player.sprint
    speed
  end

  sig { params(player: Player).returns(Integer) }
  def returned(player)
    return player.sprint
  end

  sig { params(player: T.nilable(Player)).void }
  def guarded(player)
    player.sprint if player
  end

  sig { params(player: Player).void }
  def safe(player)
    player&.sprint
  end

  sig { params(player: Player).void }
  def no_call(player)
    player.sprint = 3
    puts "player.sprint"
  end

  sig { params(player: Player).void }
  def rebound(player)
    player = substitute
    speed = player.sprint
    speed
  end

  sig { params(player: Player, squad: T.untyped).void }
  def shadowed(player, squad)
    squad.each do |player|
      speed = player.sprint
      speed
    end
  end

  def untyped(player)
    speed = player.sprint
    speed
  end
end

# @param player [Player]
def warm_up(player)
  speed = player.sprint
  speed
end
`,
};

describe("Ruby: calls on receivers Sorbet and YARD type", () => {
  let root: string;
  let result: ProjectAnalysis;
  const reached = (file: string, symbol: string) =>
    (result.symbolLinks ?? []).filter((l) => l.sourceFile === file && l.sourceSymbol === symbol && /\.(?:sprint|tackle)$/.test(l.targetSymbol)).map((l) => l.targetSymbol);

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "cdoc-ruby-typed-reads-"));
    for (const [rel, body] of Object.entries(FILES)) {
      await mkdir(dirname(join(root, "app", rel)), { recursive: true });
      await writeFile(join(root, "app", rel), body);
    }
    await analyze({ projectRoot: join(root, "app"), outputDir: join(root, "out"), lsp: false, gitHistory: false });
    result = await loadReportSummary(join(root, "out"));
  }, 60_000);

  afterAll(async () => { await rm(root, { recursive: true, force: true }); });

  it.each([
    ["reader_statement", "Player.sprint"], ["reader_parens", "Player.sprint"], ["reader_safe", "Player.sprint"],
    ["reader_on_self", "Player.sprint"], ["method_return", "Player.tackle"],
  ])("types a reader or method by what its sig returns: %s", (method, target) => {
    expect(reached("lib/match.rb", `Match.${method}`)).toEqual([target]);
  });

  it.each([
    ["must_parens", "Player.sprint"], ["must_read", "Player.sprint"], ["must_reader", "Player.tackle"],
    ["cast_parens", "Player.tackle"], ["cast_read", "Player.sprint"], ["cast_local", "Player.sprint"],
  ])("reads a call on an assertion as one on the value it hands back: %s", (method, target) => {
    expect(reached("lib/match.rb", `Match.${method}`)).toEqual([target]);
  });

  it("records a paren-less call inside an expression on a typed parameter or instance variable", () => {
    for (const m of ["assigned", "returned", "guarded", "safe"]) expect([m, reached("lib/training.rb", `Training.${m}`)]).toEqual([m, ["Player.sprint"]]);
    expect(reached("lib/match.rb", "Match.held_read")).toEqual(["Player.sprint"]);
    expect(reached("lib/training.rb", "warm_up")).toEqual(["Player.sprint"]);
  });

  it("reads a column of the typed class as no call of a namesake's method, nor of the one class that has the name (real-repo FP)", () => {
    const from = (method: string) => (result.symbolLinks ?? []).filter((l) => l.sourceSymbol === `Window.${method}` && l.callName.includes(".") && !l.callName.startsWith("T.")).map((l) => `${l.targetFile} ${l.targetSymbol}`).sort();
    for (const m of ["column", "column_of_found", "column_of_cast", "guessed"]) expect([m, from(m)]).toEqual([m, []]);
    expect(from("members")).toEqual(["app/models/ranked.rb Ranked.rank", "app/models/transfer.rb Transfer.fee"]);
  });

  it("links nothing where the receiver is untyped, rebound or shadowed", () => {
    for (const m of ["no_call", "rebound", "shadowed", "untyped"]) expect([m, reached("lib/training.rb", `Training.${m}`)]).toEqual([m, []]);
    for (const m of ["untyped_reader", "shadowed_reader"]) expect([m, reached("lib/match.rb", `Match.${m}`)]).toEqual([m, []]);
  });
});

describe("Ruby: what a paren-less read records", () => {
  const callsOf = (src: string) => rubySpec.extractClasses!(src.split("\n"), []).flatMap((c) => c.methods.flatMap((m) => m.calls.map((k) => k.name)));

  it("records none on an untyped receiver, a value class or a duck type", () => {
    const method = (tag: string) => `class Club\n  # @param player [${tag}]\n  def sign(player)\n    fee = player.price\n    fee\n  end\nend`;
    expect(callsOf(method("Player"))).toEqual(["player.price"]);
    for (const tag of ["String", "Hash", "#price", "Array<Player>"]) expect([tag, callsOf(method(tag))]).toEqual([tag, []]);
    expect(callsOf("class Club\n  def sign(player)\n    fee = player.price\n    fee\n  end\nend")).toEqual([]);
  });

  it("unwraps nested `T.must` and leaves an argument it cannot name", () => {
    expect(withoutMust(["T.must(T.must(club).captain).sprint", "T.must(find(1)).sprint", "x"])).toEqual(["club.captain.sprint", "T.must(find(1)).sprint", "x"]);
  });
});
