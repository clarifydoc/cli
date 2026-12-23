import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * Classes of one name at several constant paths (`Player`, `Admin::Player`), each declaring the same members: a link says
 * which of them a name was taken for.
 */

/** Scans `files` and reads the targets of a call back: `app/models/player.rb rank`. */
function project(files: Record<string, string>): (symbol: string, callName: string) => string[] {
  let scan: Scan;
  beforeAll(async () => { scan = await scanFiles({ Gemfile: 'source "https://rubygems.org"\n', ...files }); });
  afterAll(() => scan.done());
  return (symbol, callName) => scan.summary.symbolLinks.filter((l) => l.sourceSymbol === symbol && l.callName === callName)
    .map((l) => `${l.targetFile} ${l.targetSymbol.split(".").pop()}`);
}

describe("Ruby: a constant names the class at its path", () => {
  const player = "class Player\n  def initialize(name = nil)\n    @name = name\n  end\n\n  def rank\n    1\n  end\n\n  def self.scout(id)\n    id\n  end\nend\n";
  const nested = (ns: string): string => `module ${ns}\n${player.replace(/^(?=.)/gm, "  ")}end\n`;
  const draft = `class Draft
  # @param player [Player]
  def documented(player)
    player.rank()
  end

  sig { params(player: Player).void }
  def signed(player)
    player.rank()
  end

  def built
    signing = Player.new
    signing.rank()
  end

  # @param player [::Player]
  def documented_from_top(player)
    player.rank()
  end

  def built_from_top
    signing = ::Player.new
    signing.rank()
  end

  def chained_from_top
    ::Player.new.rank()
  end

  def scouted_from_top
    ::Player.scout(1)
  end

  def aliased_from_top
    pool = ::Player
    pool.scout(1)
  end

  def initialize
    @top = ::Player.new
    @near = Player.new
  end

  def member_from_top
    @top.rank()
  end

  def member
    @near.rank()
  end

  sig { returns(::Player) }
  def pick
    1
  end

  def returned_from_top
    pick.rank()
  end
end
`;
  const links = project({
    "app/models/player.rb": player,
    "app/models/admin/player.rb": nested("Admin"),
    "app/models/league/player.rb": nested("League"),
    "app/services/draft.rb": draft,
    "app/services/admin/draft.rb": `module Admin\n${draft}end\n`,
  });
  const top = ["app/models/player.rb rank"];
  const admin = ["app/models/admin/player.rb rank"];

  it("reads a bare name in the namespace it is written in", () => {
    for (const method of ["documented", "signed", "built", "member"]) {
      const call = { built: "signing.rank", member: "near.rank" }[method] ?? "player.rank";
      expect([method, links(`Admin.Draft.${method}`, call)]).toEqual([method, admin]);
      expect([method, links(`Draft.${method}`, call)]).toEqual([method, top]);
    }
  });

  it("reads `::Player` as the top level's, wherever it is written", () => {
    expect(links("Admin.Draft.documented_from_top", "player.rank")).toEqual(top);
    expect(links("Admin.Draft.built_from_top", "signing.rank")).toEqual(top);
    expect(links("Admin.Draft.chained_from_top", "new.rank")).toEqual(top);
    expect(links("Admin.Draft.member_from_top", "top.rank")).toEqual(top);
    expect(links("Admin.Draft.returned_from_top", "pick.rank")).toEqual(top);
    expect(links("Admin.Draft.scouted_from_top", "Player.scout")).toEqual(["app/models/player.rb scout"]);
    expect(links("Admin.Draft.aliased_from_top", "Player.scout")).toEqual(["app/models/player.rb scout"]);
  });

  it("constructs the class of the same path", () => {
    expect(links("Admin.Draft.built_from_top", "Player.new")).toEqual(["app/models/player.rb initialize"]);
    expect(links("Admin.Draft.built", "Player.new")).toEqual(["app/models/admin/player.rb initialize"]);
  });
});

describe("Ruby: a member the typed class lacks", () => {
  const links = project({
    "app/models/transfer.rb": "class Transfer\n  def fee\n    1\n  end\nend\n",
    "lib/ext/transfer.rb": "class Transfer\n  def reopened\n    2\n  end\nend\n",
    "app/components/pages/boxes/transfer.rb": "module Pages\n  module Boxes\n    class Transfer\n      def headline\n        1\n      end\n    end\n  end\nend\n",
    "app/services/board.rb": `class Board
  # @param transfer [Transfer]
  def documented(transfer)
    transfer.headline()
    transfer.fee()
  end

  def built
    signing = Transfer.new
    signing.headline()
    signing.reopened()
  end

  def stated
    signing = Transfer.new
    signing.headline
    signing.fee
  end
end
`,
  });

  it("is no member of a namesake at another constant path", () => {
    expect(links("Board.documented", "transfer.headline")).toEqual([]);
    expect(links("Board.built", "signing.headline")).toEqual([]);
    expect(links("Board.stated", "signing.headline")).toEqual([]);
  });

  it("is the one a file reopening the class at its path adds", () => {
    expect(links("Board.documented", "transfer.fee")).toEqual(["app/models/transfer.rb fee"]);
    expect(links("Board.built", "signing.reopened")).toEqual(["lib/ext/transfer.rb reopened"]);
  });
});

describe("Ruby: what a class descends from, by constant path", () => {
  const scope = "    def visible\n      1\n    end\n";
  const links = project({
    "app/policies/base_policy.rb": `class BasePolicy\n  class Scope\n${scope}  end\nend\n`,
    "app/policies/other_policy.rb": `class OtherPolicy\n  class Scope\n${scope}  end\nend\n`,
    "app/policies/player_policy.rb": "class PlayerPolicy < BasePolicy\n  class Scope < Scope\n    def resolve\n      visible()\n    end\n  end\nend\n",
    "lib/kit/lineup.rb": "module Kit\n  class Lineup\n    def keeper\n      1\n    end\n  end\nend\n",
    "lib/kit/lineup/bench.rb": "module Kit\n  class Lineup\n    def bench\n      1\n    end\n  end\nend\n",
    "lib/kit/away/lineup.rb": "module Kit\n  module Away\n    class Lineup < Kit::Lineup\n      def rows\n        keeper()\n        bench()\n      end\n    end\n  end\nend\n",
    "app/staff/coach.rb": "class Coach\n  def drill\n    1\n  end\nend\n",
    "app/staff/academy/coach.rb": "module Academy\n  class Coach < ::Coach\n    def train\n      drill()\n    end\n  end\nend\n",
    "app/staff/youth/coach.rb": "module Youth\n  class Coach\n    def drill\n      2\n    end\n  end\nend\n",
  });

  it("finds a base the enclosing class inherits (`class Scope < Scope`)", () => {
    expect(links("PlayerPolicy.Scope.resolve", "visible")).toEqual(["app/policies/base_policy.rb visible"]);
  });

  it("finds a base that several files reopen, and each file's members", () => {
    expect(links("Kit.Away.Lineup.rows", "keeper")).toEqual(["lib/kit/lineup.rb keeper"]);
    expect(links("Kit.Away.Lineup.rows", "bench")).toEqual(["lib/kit/lineup/bench.rb bench"]);
  });

  it("reads `< ::Coach` as the top level's", () => {
    expect(links("Academy.Coach.train", "drill")).toEqual(["app/staff/coach.rb drill"]);
  });
});

describe("Ruby: a class another file opens only to nest one", () => {
  const links = project({
    "lib/draw.rb": "class Draw\n  attr_reader :term\n\n  def initialize(term)\n    @term = term\n  end\n\n  def play(rows)\n    rows\n  end\nend\n",
    "lib/draw/round.rb": "class Draw\n  class Round\n    def ties\n      1\n    end\n  end\nend\n",
    "lib/kit/draw.rb": "module Kit\n  class Draw\n    def self.perform(text)\n      draw = ::Draw.new(text)\n      draw.play([])\n    end\n  end\nend\n",
    "lib/season.rb": "module Kit\n  class Season\n    def initialize\n      @injury = Injury.new\n    end\n\n    def each\n      @injury.walk()\n    end\n  end\nend\n",
    "lib/injury.rb": "module Kit\n  class Injury\n    def walk\n      1\n    end\n  end\nend\n",
    "lib/season/injury.rb": "module Kit\n  class Season\n    class Injury\n      def walk\n        2\n      end\n    end\n  end\nend\n",
  });

  it("is the one its own file declares", () => {
    expect(links("Kit.Draw.perform", "draw.play")).toEqual(["lib/draw.rb play"]);
  });

  it("types a member by the class nested in the one that holds it", () => {
    expect(links("Kit.Season.each", "injury.walk")).toEqual(["lib/season/injury.rb walk"]);
  });
});

describe("Ruby: names a body binds anew, and strings", () => {
  const runner = (name: string): string => `class ${name}\n  def rank\n    1\n  end\n\n  def bench\n    2\n  end\nend\n`;
  const links = project({
    "lib/player.rb": runner("Player"),
    "lib/robot.rb": runner("Robot"),
    "lib/failures.rb": "module Kit\n  class Failure < StandardError\n    def explain\n      1\n    end\n  end\n\n  class Outage < StandardError\n    def explain\n      2\n    end\n  end\nend\n",
    "lib/match.rb": `class Match
  def in_block(others)
    player = Player.new
    others.each { |player| player.rank() }
  end

  def in_lambda(others)
    player = Player.new
    run = ->(player) { player.rank() }
    player.bench()
  end

  def in_pattern(robot)
    player = Player.new
    case robot
    in { player: }
      player.rank()
    end
  end

  def in_loop(others)
    player = Player.new
    for player in others
      player.rank()
    end
  end

  def later(others)
    player = Player.new
    run = ->(player) { player.rank() }
    player.rank()
  end

  def again(others)
    player, rest = others
    player = Player.new
    player.rank()
  end

  def rescued
    error = Player.new
    kick
  rescue Kit::Failure => error
    error.explain()
  end

  # @param player [Player]
  def quoted(player)
    text = 'the
      player.rank'
    more = "
      player.rank()
      Player.new
      #{player.bench}
    "
  end
end
`,
  });

  it("takes no type from the outer local", () => {
    for (const method of ["in_block", "in_lambda", "in_pattern", "in_loop"]) expect([method, links(`Match.${method}`, "player.rank")]).toEqual([method, []]);
    expect(links("Match.in_lambda", "player.bench")).toEqual(["lib/player.rb bench"]);
  });

  it("keeps the type where the name is the outer local again", () => {
    expect(links("Match.later", "player.rank")).toEqual(["lib/player.rb rank"]);
    expect(links("Match.again", "player.rank")).toEqual(["lib/player.rb rank"]);
  });

  it("types a rescued error by the class the clause names", () => {
    expect(links("Match.rescued", "error.explain")).toEqual(["lib/failures.rb explain"]);
  });

  it("reads the text of a string over lines as text, an interpolation in it as code", () => {
    expect(links("Match.quoted", "player.rank")).toEqual([]);
    expect(links("Match.quoted", "Player.new")).toEqual([]);
    expect(links("Match.quoted", "player.bench")).toEqual(["lib/player.rb bench"]);
  });
});

describe("Ruby: scripts that each declare the class of one path", () => {
  const script = (rows: number): string => `require_relative "base"

class Imports::League < Imports::Base
  def initialize
    super
    @rows = ${rows}
  end
end

Imports::League.new.perform
`;
  const links = project({
    "script/imports/base.rb": "module Imports\n  class Base\n    def initialize\n      @rows = 0\n    end\n\n    def perform\n      1\n    end\n  end\nend\n",
    "script/imports/league.rb": script(1),
    "script/imports/league_cup.rb": script(2),
  });

  it("constructs the one of the file", () => {
    expect(links("<setup>", "Imports::League.new").sort()).toEqual(["script/imports/league.rb initialize", "script/imports/league_cup.rb initialize"]);
  });
});

describe("Ruby: a local a finder on `::Car` gives", () => {
  const car = (ns: string, n: number): string => `module ${ns}\n  class Car < ActiveRecord::Base\n    def service\n      ${n}\n    end\n  end\nend\n`;
  const links = project({
    "app/models/garage/car.rb": car("Garage", 1),
    "app/models/jobs/garage/car.rb": car("Jobs::Garage", 2),
    "app/jobs/jobs/check.rb": "module Jobs\n  class Check\n    def perform(id)\n      car = ::Garage::Car.find_by(id: id)\n      car.service\n    end\n  end\nend\n",
  });

  it("is the top level's class", () => {
    expect(links("Jobs.Check.perform", "car.service")).toEqual(["app/models/garage/car.rb service"]);
  });
});

describe("Ruby: a class of one name at two paths of a file", () => {
  const links = project({
    "lib/club.rb": "class Club\n  def crest\n    1\n  end\n\n  def rank\n    2\n  end\n\n  def initialize(name)\n    @name = name\n  end\nend\n",
    "lib/tours.rb": `class Club
  def reopened
    1
  end
end

class Late < Club
  def go
    crest
    ::Club.new(1).crest
  end
end

module Tours
  class Club < ::Club
    def initialize(name)
      super
    end

    def rank
      super
    end

    def lone
      super
    end
  end
end

module Cups
  class Club < Tours::Club
    def rank
      super
    end
  end
end
`,
    "lib/desk.rb": "module Tours\n  class Desk\n    def ask\n      home = ::Club.new(1)\n      home.crest()\n    end\n  end\nend\n",
  });

  it("has the members the files reopening it at its path declare", () => {
    expect(links("Late.go", "crest")).toEqual(["lib/club.rb crest"]);
    expect(links("Late.go", "new.crest")).toEqual(["lib/club.rb crest"]);
    expect(links("Tours.Desk.ask", "home.crest")).toEqual(["lib/club.rb crest"]);
  });

  it("answers `super` by the class at the base's path, never by the caller itself", () => {
    expect(links("Tours.Club.initialize", "super")).toEqual(["lib/club.rb initialize"]);
    expect(links("Tours.Club.rank", "super")).toEqual(["lib/club.rb rank"]);
    expect(links("Cups.Club.rank", "super")).toEqual(["lib/tours.rb rank"]);
    expect(links("Tours.Club.lone", "super")).toEqual([]);
  });
});

describe("Ruby: a constant inherited with the class that nests it", () => {
  const table = (n: number, pad: string): string => `${pad}class Table\n${pad}  def top\n${pad}    ${n}\n${pad}  end\n${pad}end\n`;
  const links = project({
    "lib/table.rb": table(9, ""),
    "lib/desk.rb": `class Desk\n${table(1, "  ")}end\n`,
    "lib/ranked.rb": `module Ranked\n${table(2, "  ")}end\n`,
    "lib/away_desk.rb": `class AwayDesk < Desk
  def local
    table = Table.new
    table.top
  end

  def chained
    Table.new.top()
  end

  # @param table [Table]
  def documented(table)
    table.top()
  end

  def absolute
    table = ::Table.new
    table.top
  end
end
`,
    "lib/club.rb": "class Club\n  include Ranked\n\n  def go\n    table = Table.new\n    table.top\n  end\nend\n",
    "lib/lone.rb": "class Lone < Struct\n  def go\n    table = Table.new\n    table.top\n  end\nend\n",
  });

  it("is looked up in the ancestors before the top level", () => {
    expect(links("AwayDesk.local", "table.top")).toEqual(["lib/desk.rb top"]);
    expect(links("AwayDesk.chained", "new.top")).toEqual(["lib/desk.rb top"]);
    expect(links("AwayDesk.documented", "table.top")).toEqual(["lib/desk.rb top"]);
    expect(links("Club.go", "table.top")).toEqual(["lib/ranked.rb top"]);
  });

  it("is the top level's where it is written `::Table` or no ancestor nests one", () => {
    expect(links("AwayDesk.absolute", "table.top")).toEqual(["lib/table.rb top"]);
    expect(links("Lone.go", "table.top")).toEqual(["lib/table.rb top"]);
  });
});

describe("Ruby: a bare name in a file that also nests a class of that name", () => {
  const player = (n: number): string => `class Player\n  def rank\n    ${n}\n  end\nend\n`;
  const pick = "  def pick\n    player = Player.new\n    player.rank\n  end\n";
  const links = project({
    "lib/player.rb": player(1),
    "lib/admin/player.rb": `module Admin\n${player(2).replace(/^(?=.)/gm, "  ")}end\n`,
    "lib/draft.rb": `class Draft
${pick}
  # @param player [Player]
  def documented(player)
    player.rank
  end
end

class Club
${player(3).replace(/^(?=.)/gm, "  ")}
${pick}end

module Admin
  class Desk
${pick.replace(/^(?=.)/gm, "  ")}  end
end
`,
  });

  it("is read from the line that writes it", () => {
    expect(links("Draft.pick", "player.rank")).toEqual(["lib/player.rb rank"]);
    expect(links("Draft.documented", "player.rank")).toEqual(["lib/player.rb rank"]);
    expect(links("Club.pick", "player.rank")).toEqual(["lib/draft.rb rank"]);
    expect(links("Admin.Desk.pick", "player.rank")).toEqual(["lib/admin/player.rb rank"]);
  });
});

describe("Ruby: `class ::Transfer` written in another module", () => {
  const links = project({
    "lib/transfer.rb": "class Transfer\n  def fee\n    1\n  end\nend\n",
    "lib/reopen.rb": "module Loans\n  class ::Transfer\n    def extra\n      1\n    end\n  end\n\n  class Transfer\n    def nested\n      1\n    end\n  end\nend\n",
    "lib/desk.rb": "class Desk\n  # @param transfer [Transfer]\n  def sign(transfer)\n    transfer.fee()\n    transfer.extra()\n    transfer.nested()\n  end\nend\n",
  });

  it("reopens the top level's class", () => {
    expect(links("Desk.sign", "transfer.fee")).toEqual(["lib/transfer.rb fee"]);
    expect(links("Desk.sign", "transfer.extra")).toEqual(["lib/reopen.rb extra"]);
    expect(links("Desk.sign", "transfer.nested")).toEqual([]);
  });
});

describe("Ruby: a parameter and a result typed `::Club`", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      Gemfile: 'source "https://rubygems.org"\n',
      "app/models/club.rb": "class Club\n  def promote\n    1\n  end\nend\n",
      "app/services/season.rb": `module League
  class Season
    extend T::Sig

    def rank(club = ::Club.new)
      club.promote
    end

    sig { params(club: ::Club).returns(::Club) }
    def same(club)
      club.promote
      club
    end
  end
end
`,
    });
  });
  afterAll(() => scan.done());

  it("names its model in the signature", () => {
    const of = (symbol: string) => scan.summary.symbolSignatures?.find((s) => s.symbol === symbol);
    const models = [{ name: "Club", file: "app/models/club.rb" }];
    expect(of("League.Season.rank")?.params[0]?.models).toEqual(models);
    expect(of("League.Season.same")?.params[0]?.models).toEqual(models);
    expect(of("League.Season.same")?.returns?.models).toEqual(models);
  });
});
