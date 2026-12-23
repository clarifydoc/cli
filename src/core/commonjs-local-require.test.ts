import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { FileAnalysis, ProjectAnalysis } from "../types/analysis.js";

/**
 * A `require` inside a function binds in that function alone, and a call on the file's own export object
 * (`exports.kickOff()`, `module.exports.kickOff()`) is of that file's export. `training.js` is the namesake decoy.
 */
const FILES: Record<string, string> = {
  "package.json": `{ "name": "league-tools", "version": "1.0.0" }\n`,
  "src/match.js": `function kickOff(club) { return club; }
function finalWhistle() { return 1; }
module.exports = { kickOff, finalWhistle };
`,
  "src/training.js": `function kickOff() { return "training"; }
function warmUp() { return 2; }
module.exports = { kickOff, warmUp };
`,
  "src/referee.js": `function startMatch() {
  const { kickOff } = require("./match");
  return kickOff("a");
}
function sibling() {
  return kickOff("b");
}
function wholeModule() {
  const match = require("./match");
  return match.finalWhistle();
}
function handedIn(match) {
  return match.finalWhistle();
}
function renamed() {
  const { kickOff: begin } = require("./match");
  return begin();
}
function memberOf() {
  const blow = require("./match").finalWhistle;
  return blow();
}
module.exports = { startMatch, sibling, wholeModule, handedIn, renamed, memberOf };
`,
  "src/two.js": `function playMatch() {
  const { kickOff } = require("./match");
  return kickOff();
}
function playTraining() {
  const { kickOff } = require("./training");
  return kickOff();
}
module.exports = { playMatch, playTraining };
`,
  "src/nested.js": `function season(friendly) {
  if (friendly) {
    const { kickOff } = require("./training");
    return kickOff();
  }
  const { finalWhistle } = require("./match");
  function closure() {
    return finalWhistle();
  }
  function shadowed() {
    const finalWhistle = closure();
    return finalWhistle();
  }
  function taken(finalWhistle) {
    return finalWhistle();
  }
  return [closure, shadowed, taken, kickOff()];
}
module.exports = season;
`,
  "src/squad.js": `class Squad { relegatePlayer(id) { return id; } }
module.exports = { Squad };
`,
  "src/late.js": `function warm(player) {
  return player.relegatePlayer(1);
}
function build() {
  const { Squad } = require("./squad");
  return new Squad();
}
async function lazy() {
  const { warmUp } = await import("./training");
  return warmUp();
}
module.exports = { warm, build, lazy };
`,
  "src/top.js": `const { kickOff } = require("./match");
function first() { return kickOff("a"); }
function second() { return kickOff("b"); }
module.exports = { first, second };
`,
  "src/oneline.js": `function a() { const { kickOff } = require("./match"); return kickOff(); } function b() { const { kickOff } = require("./training"); return kickOff(); }
module.exports = { a, b };
`,
  "src/store.js": `function listClubs() {
  const db = require("./clubs-db");
  return db.club.findMany();
}
function listCars() {
  const db = require("./cars-db");
  return db.car.findMany();
}
function listHanded(db) {
  return db.player.findMany();
}
module.exports = { listClubs, listCars, listHanded };
`,
  "src/clubs-db.js": `module.exports = { query(sql) { return sql; } };\n`,
  "src/cars-db.js": `module.exports = { query(sql) { return sql; } };\n`,
  "src/club.js": `exports.kickOff = function () { return 1; };
module.exports.save = function (player) { return player; };
exports.season = function () {
  exports.kickOff();
  module.exports.save();
  exports.finalWhistle();
};
`,
  "src/wrapped.js": `define(function (require, exports, module) {
  function kickOff() { return 1; }
  function season() { return exports.kickOff(); }
  function friendly() {
    const { warmUp } = require("./training");
    return warmUp();
  }
  exports.kickOff = kickOff;
  exports.season = season;
});
`,
  "src/bundle.js": `define("league/referee", ["require", "exports"], function (require, exports) {
  function Referee(name) { this.name = name; }
  exports.Referee = Referee;
});
define("league/fixture", ["require", "exports"], function (require, exports) {
  var Referee = require("./referee").Referee;
  function Fixture() {}
  Fixture.prototype.appoint = function () { return new Referee("a"); };
  exports.first = new Referee("b");
});
`,
  "src/emitter.js": `define("league/emitter", ["require", "exports"], function (require, exports) {
  var blowWhistle = function () { this.blown = true; };
  var stopClock = function () { this.stopped = true; };
  exports.emit = function (e) { e.blowWhistle = blowWhistle; e.stopClock = stopClock; };
});
define("league/event", ["require", "exports"], function (require, exports) {
  function showCard() { return "red"; }
  function bookPlayer() { return "yellow"; }
  exports.endMatch = function (e) {
    exports.blowWhistle(e);
    exports.stopClock(e);
    exports.bookPlayer(e);
    return exports.showCard();
  };
  exports.blowWhistle = function (e) { return e; };
  exports.stopClock = function (e) { return e; };
  exports.bookPlayer = function (e) { return bookPlayer(e); };
  exports.showCard = showCard;
});
`,
  "src/table.js": `bundle({
  1: [function (require, module, exports) {
    function Coach(name) { this.name = name; }
    exports.Coach = Coach;
  }, {}],
  2: [function (require, module, exports) {
    var Coach = require("./coach").Coach;
    exports.hired = new Coach("a");
  }, { "./coach": 1 }],
});
`,
  "src/transfers.js": `function has(id) { return id; }
function local() {
  const exports = new Map();
  return exports.has(1);
}
function handed(exports) {
  return exports.has(1);
}
module.exports = { has, local, handed };
`,
  "src/wingers.js": `class Winger { cross(ball) { return ball; } }
function signWinger() { return 1; }
const sellWinger = () => 2;
const caps = 3;
module.exports = { winger: Winger, begin: signWinger, caps: caps };
module.exports.finish = sellWinger;
exports.seal = sellWinger;
`,
  "src/winger-decoy.js": `class Winger { cross(ball) { return ball; } }
function begin() { return 3; }
function finish() { return 4; }
module.exports = { Winger, begin, finish };
`,
  "src/transfer-desk.js": `const { winger: TopWinger, finish } = require("./wingers");
function local() {
  const { winger: Winger, begin } = require("./wingers");
  new Winger();
  return begin();
}
function top() {
  new TopWinger();
  return finish();
}
module.exports = { local, top };
`,
  "src/captain.js": `const board = require("./board");
function begin() { return "private"; }
function tossCoin() { return 1; }
function pickSide() { return 2; }
module.exports = { begin: tossCoin, pickSide: board.chooseSide };
`,
  "src/board.js": `function chooseSide() { return 3; }
module.exports = { chooseSide };
`,
  "src/captain-user.js": `const captain = require("./captain");
const { begin, pickSide } = require("./captain");
function whole() { captain.pickSide(); return captain.begin(); }
function named() { return begin(); }
function other() { return pickSide(); }
module.exports = { whole, named, other };
`,
  "src/assigned.js": `let match, warmUp, either;
match = require("./match");
try { ({ warmUp } = require("./training")); } catch (e) {}
if (match) { either = require("./match"); } else { either = require("./training"); }
function play() { return match.kickOff(); }
function prepare() { return warmUp(); }
function undecided() { return either.kickOff(); }
module.exports = { play, prepare, undecided };
`,
  "src/lone.js": `module.exports = function blowWhistle() { return 1; };
`,
  "src/assigned-lone.js": `let lone;
function load() { if (!lone) lone = require("./lone"); return lone(); }
module.exports = { load };
`,
  "src/garage.js": `function openGarage() { return 1; }
module.exports = {
  openGarage,
  repair() { return 4; },
  run() {
    module.exports.openGarage();
    return module.exports.repair();
  },
};
`,
};

let root: string;
let result: ProjectAnalysis;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "commonjs-local-require-"));
  for (const [rel, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), content);
  }
  const out = join(root, ".out");
  await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false });
  result = await loadReportSummary(out);
}, 60_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const calls = (file: string, symbol: string): string[] =>
  result.symbolLinks!
    .filter((l) => l.sourceFile === `src/${file}` && l.sourceSymbol === symbol && l.relation === "calls")
    .map((l) => `${l.callName} -> ${l.targetFile.slice(4)}:${l.targetSymbol} ${l.confidence}`)
    .sort();

describe("a require inside a function", () => {
  it("binds the caller's call with certainty and no sibling's", () => {
    expect(calls("referee.js", "startMatch")).toEqual(["kickOff -> match.js:kickOff EXTRACTED"]);
    expect(calls("referee.js", "sibling")).toEqual([]);
  });
  it("binds the whole module, a renamed member and a member read off it", () => {
    expect(calls("referee.js", "wholeModule")).toEqual(["match.finalWhistle -> match.js:finalWhistle EXTRACTED"]);
    expect(calls("referee.js", "renamed")).toEqual(["begin -> match.js:kickOff EXTRACTED"]);
    expect(calls("referee.js", "memberOf")).toEqual(["blow -> match.js:finalWhistle EXTRACTED"]);
  });
  it("leaves another function's parameter of the module's name alone", () => {
    expect(calls("referee.js", "handedIn")).toEqual([]);
  });
  it("keeps two functions binding one name to two modules apart", () => {
    expect(calls("two.js", "playMatch")).toEqual(["kickOff -> match.js:kickOff EXTRACTED"]);
    expect(calls("two.js", "playTraining")).toEqual(["kickOff -> training.js:kickOff EXTRACTED"]);
  });
  it("reaches closures, not a nearer local or parameter of the name", () => {
    expect(calls("nested.js", "season.closure")).toEqual(["finalWhistle -> match.js:finalWhistle EXTRACTED"]);
    expect(calls("nested.js", "season.shadowed").filter((c) => c.startsWith("finalWhistle"))).toEqual([]);
    expect(calls("nested.js", "season.taken")).toEqual([]);
  });
  it("binds in its block where a nested block holds it", () => {
    expect(calls("nested.js", "season")).toEqual(["kickOff -> training.js:kickOff EXTRACTED"]);
  });
  it("links neither of two functions of one line that bind a name apart", () => {
    expect([...calls("oneline.js", "a"), ...calls("oneline.js", "b")]).toEqual([]);
  });
  it("names the module each function reads its data through", async () => {
    const store = JSON.parse(await readFile(join(root, ".out", "src/store.js.json"), "utf8")) as FileAnalysis;
    expect(store.dataSources.map((d) => [d.name, d.target])).toEqual([
      ["db.club.findMany", "./clubs-db"],
      ["db.car.findMany", "./cars-db"],
      ["db.player.findMany", null],
    ]);
  });
  it("is relative to the file in a lone wrapped module, and to the module's id in a bundle", () => {
    expect(calls("wrapped.js", "friendly")).toEqual(["warmUp -> training.js:warmUp EXTRACTED"]);
    expect(calls("bundle.js", "<setup>")).toEqual(["Referee -> bundle.js:Referee EXTRACTED"]);
    expect(calls("table.js", "<setup>")).toEqual(["Coach -> table.js:Coach EXTRACTED"]);
  });
  it("leaves a dynamic import's binding and what the file loads at all as evidence", () => {
    expect(calls("late.js", "lazy")).toEqual(["warmUp -> training.js:warmUp EXTRACTED"]);
    // The file loads squad.js in some function: evidence for a guess in any other, whichever call is resolved first.
    expect(calls("late.js", "warm")).toEqual(["player.relegatePlayer -> squad.js:Squad.relegatePlayer AMBIGUOUS"]);
  });
  it("leaves a top-level require binding file-wide", () => {
    expect(calls("top.js", "first")).toEqual(["kickOff -> match.js:kickOff EXTRACTED"]);
    expect(calls("top.js", "second")).toEqual(["kickOff -> match.js:kickOff EXTRACTED"]);
  });
});

describe("a module's own class or function exported under another name", () => {
  const reached = (symbol: string): string[] =>
    result.symbolLinks!
      .filter((l) => l.sourceFile === "src/transfer-desk.js" && l.sourceSymbol === symbol && (l.relation === "calls" || l.relation === "instantiates"))
      .map((l) => `${l.callName} -> ${l.targetFile.slice(4)}:${l.targetSymbol} ${l.confidence}`)
      .sort();
  it("is reached through a function's own require and a top-level one alike (real-repo FP)", () => {
    expect(reached("local")).toEqual(["Winger -> wingers.js:Winger INFERRED", "begin -> wingers.js:signWinger EXTRACTED"]);
    expect(reached("top")).toEqual(["TopWinger -> wingers.js:Winger INFERRED", "finish -> wingers.js:sellWinger EXTRACTED"]);
  });
});

describe("a module's private function beside another value exported under its name", () => {
  it("is not what a requirer calls, by the name or on the whole module", () => {
    expect(calls("captain-user.js", "whole")).toEqual(["captain.begin -> captain.js:tossCoin EXTRACTED"]);
    expect(calls("captain-user.js", "named")).toEqual(["begin -> captain.js:tossCoin EXTRACTED"]);
    expect(calls("captain-user.js", "other")).toEqual([]);
  });
});

describe("a require assigned to a variable declared before", () => {
  it("binds the variable, whole or destructured", () => {
    expect(calls("assigned.js", "play")).toEqual(["match.kickOff -> match.js:kickOff EXTRACTED"]);
    expect(calls("assigned.js", "prepare")).toEqual(["warmUp -> training.js:warmUp EXTRACTED"]);
  });
  it("is what a bare call of the variable runs", () => {
    expect(calls("assigned-lone.js", "load")).toEqual(["lone -> lone.js:blowWhistle EXTRACTED"]);
  });
  it("binds neither of two modules", () => {
    expect(calls("assigned.js", "undecided")).toEqual([]);
  });
});

describe("a call on the file's own export object", () => {
  it("is the file's export, and never a namesake elsewhere", () => {
    expect(calls("club.js", "season")).toEqual([
      "exports.kickOff -> club.js:kickOff EXTRACTED",
      "module.exports.save -> club.js:save EXTRACTED",
    ]);
  });
  it("is the wrapper's parameter in a wrapped module", () => {
    expect(calls("wrapped.js", "season")).toEqual(["exports.kickOff -> wrapped.js:kickOff INFERRED"]);
  });
  it("is what its own module of a bundle states, never another module's local of the name (real-repo FP)", () => {
    const own = result.symbolLinks!.filter((l) => l.sourceFile === "src/emitter.js" && l.callName.startsWith("exports."));
    expect(own.map((l) => `${l.callName} -> ${l.targetFile}:${l.targetLine} ${l.confidence}`)).toEqual(["exports.showCard -> src/emitter.js:7 INFERRED"]);
  });
  it("is no local or parameter that happens to be called exports", () => {
    expect([...calls("transfers.js", "local"), ...calls("transfers.js", "handed")]).toEqual([]);
  });
  it("reaches what an object literal exports", () => {
    expect(calls("garage.js", "run")).toEqual([
      "module.exports.openGarage -> garage.js:openGarage INFERRED",
      "module.exports.repair -> garage.js:repair EXTRACTED",
    ]);
  });
});
