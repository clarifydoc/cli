import { describe, expect, it } from "vitest";
import { LuaLexer } from "./lua/LuaLexer.js";
import { LuaParser } from "./lua/LuaParser.js";
import { parseWithAntlr } from "./run.js";

const SOURCE = `-- league table
local Club = {}
local goals, wins = 0, 1
Club.name = "Rovers"
Club.table[1].points = Club.table[1].points + 3
goals, wins = wins, goals
Club:play(3)
Club.stadium:open "north"
Club.stadium.seats:fill { 1, 2, 3 }
Match.start(Club, function(a)
  return a.name
end)(1).run()
Match.start(Club)(2)
Match.start(Club).result = 4
(Club.captain or Club.vice):cheer()
;(Club.captain or Club.vice).mood = "up"
Referee.whistle(Club):blow().length = 1
print "kickoff"
print { Club }
require("league").setup { teams = { { name = "a" }, { name = "b" } } }
local function score(player) return player.goals end
function Club.sign(player) Club.squad[#Club.squad + 1] = player end
function Club:sell(player) Club.squad[player] = nil end
if goals > 0 then wins = wins + 1 elseif wins then Club.reset() else goto done end
for i = 1, 3 do Club.table[i] = i end
for name, player in pairs(Club.squad) do player:train() end
repeat Club:play(1) until goals > 2
while goals < 5 do goals = goals + 1 end
do local x <const> = 1 end
::done::
return Club
`;

/** Statements the settle declines: an invalid assignment target and calls where only prediction can say. */
const ODD = `local Club = {}
Club.play(1) = 2
(Club.name) = 3
Club.name Club.rank = 4
Club.play(1), Club.stop(2) = 5, 6
`;

function read(settle: boolean, source: string) {
  let parser!: LuaParser;
  const { tree, errors } = parseWithAntlr(
    source,
    (input) => new LuaLexer(input),
    (tokens) => {
      parser = new LuaParser(tokens);
      if (settle) parser.settleStatements();
      return parser;
    },
    (p) => p.start_(),
  );
  return { text: tree.toStringTree(LuaParser.ruleNames, parser), errors };
}

describe("Lua statements settled from tokens", () => {
  it("reads the same tree as prediction", () => {
    const settled = read(true, SOURCE);
    expect(settled.errors).toBe(0);
    expect(settled).toEqual(read(false, SOURCE));
  });

  it("reads an assignment and a call statement apart by the chain's last suffix", () => {
    const { text } = read(true, "Club.table[1].points = 3\nClub.table[1].play(3)\ngoals, wins = 1, 2\nClub:play 'x'\n");
    expect(text.match(/\(stat \(varlist/g)).toHaveLength(2);
    expect(text.match(/\(stat \(functioncall/g)).toHaveLength(2);
  });

  it("leaves invalid statements to prediction and the full-context pass", () => {
    const settled = read(true, ODD);
    expect(settled.errors).toBeGreaterThan(0);
    expect(settled).toEqual(read(false, ODD));
  });
});
