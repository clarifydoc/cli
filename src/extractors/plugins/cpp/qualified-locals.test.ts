import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const readers = {
  antlr: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" }),
  regex: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" }),
};

const linksOf = (read: (src: string, rel: string) => FileAnalysis, files: Record<string, string>) =>
  buildSymbolLinks(Object.entries(files).map(([rel, src]) => read(src, rel)))
    .map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)
    .sort();

const files = {
  "src/player.h": `#pragma once
namespace club {
class Player {
public:
  int score();
};
}
namespace league {
class Player {
public:
  int score();
};
}
`,
  "src/player.cpp": `#include "player.h"
int club::Player::score() { return 1; }
int league::Player::score() { return 2; }
`,
  "src/main.cpp": `#include "player.h"
int kick() {
  club::Player p;
  return p.score();
}
int pass() {
  league::Player* q = new league::Player();
  return q->score();
}
int rooted() {
  ::league::Player r;
  return r.score();
}
int viaParam(club::Player& p) {
  return p.score();
}
namespace club {
int inside() {
  Player p;
  return p.score();
}
}
`,
};

describe.each(Object.entries(readers))("C++ locals declared with a namespace-qualified type (%s)", (_reader, read) => {
  it("links each call to the member of the namespace the type is written through", () => {
    const links = linksOf(read, files).filter((l) => l.includes("score"));
    expect(links).toContain("kick p.score -> src/player.cpp:club::Player.score");
    expect(links).toContain("pass q.score -> src/player.cpp:league::Player.score");
    expect(links).toContain("rooted r.score -> src/player.cpp:league::Player.score");
    expect(links).toContain("viaParam p.score -> src/player.cpp:club::Player.score");
    expect(links).toContain("inside p.score -> src/player.cpp:club::Player.score");
    expect(links.filter((l) => l.startsWith("kick ") && l.includes("league"))).toEqual([]);
  });
});

describe.each(Object.entries(readers))("C++ a bare type found only by its last name (%s)", (_reader, read) => {
  it("never takes a namesake of a namespace the code neither sits in nor uses", () => {
    const two = {
      "src/player.h": files["src/player.h"],
      "src/player.cpp": files["src/player.cpp"],
      "src/ref.cpp": '#include "player.h"\nnamespace referee {\nint check() {\n  Player p;\n  return p.score();\n}\n}\n',
    };
    expect(linksOf(read, two).filter((l) => l.startsWith("check "))).toEqual([]);
  });
  it("a namespace the code sits in, or a using, explains it", () => {
    const using = {
      "src/player.h": files["src/player.h"],
      "src/player.cpp": files["src/player.cpp"],
      "src/use.cpp": '#include "player.h"\nusing namespace league;\nint check() {\n  Player p;\n  return p.score();\n}\n',
    };
    expect(linksOf(read, using).filter((l) => l.startsWith("check ") && l.includes("score"))).toEqual(["check p.score -> src/player.cpp:league::Player.score"]);
  });
  it("looks a written path up from the enclosing namespace outward", () => {
    const nested = {
      "src/a.h": "#pragma once\nnamespace club {\nclass Player {\npublic:\n  int score();\n};\n}\nnamespace league {\nnamespace club {\nclass Player {\npublic:\n  int score();\n};\n}\n}\n",
      "src/a.cpp": '#include "a.h"\nint club::Player::score() { return 1; }\nint league::club::Player::score() { return 2; }\n',
      "src/use.cpp": '#include "a.h"\nnamespace league {\nint check() {\n  club::Player p;\n  return p.score();\n}\n}\n',
    };
    expect(linksOf(read, nested).filter((l) => l.startsWith("check ") && l.includes("score"))).toEqual(["check p.score -> src/a.cpp:league::club::Player.score"]);
  });
});

describe.each(Object.entries(readers))("C++ `new` written through a namespace (%s)", (_reader, read) => {
  const split = {
    "src/club.h": "#pragma once\nnamespace club {\nclass Player {\npublic:\n  Player();\n};\n}\n",
    "src/club.cpp": '#include "club.h"\nclub::Player::Player() {}\n',
    "src/league.h": "#pragma once\nnamespace league {\nclass Player {\npublic:\n  Player();\n};\n}\n",
    "src/league.cpp": '#include "league.h"\nleague::Player::Player() {}\n',
    "src/main.cpp": '#include "club.h"\n#include "league.h"\nvoid pass() {\n  league::Player* q = new league::Player();\n  delete q;\n}\nvoid kick() {\n  auto* p = new club::Player();\n  delete p;\n}\n',
  };
  it("links the constructor of the namespace written, never a namesake's", () => {
    const links = linksOf(read, split).filter((l) => l.startsWith("pass ") || l.startsWith("kick "));
    expect(links.filter((l) => l.startsWith("pass "))).not.toContainEqual(expect.stringContaining("club"));
    expect(links.filter((l) => l.startsWith("kick "))).not.toContainEqual(expect.stringContaining("league"));
    expect(links).toContain("pass Player -> src/league.cpp:Player.Player");
    expect(links).toContain("kick Player -> src/club.cpp:Player.Player");
  });
});

describe.each(Object.entries(readers))("C++ `new` of a class split over its header and body file (%s)", (_reader, read) => {
  it("still links the constructor", () => {
    const parts = {
      "src/match.h": "#pragma once\nnamespace league {\nclass Match {\npublic:\n  explicit Match(int goals);\n  int kickoff();\n};\n}\n",
      "src/match.cc": '#include "match.h"\nnamespace league {\nMatch::Match(int goals) {}\nint Match::kickoff() { return 1; }\n}\n',
      "src/run.cc": '#include "match.h"\nvoid play() {\n  league::Match* m = new league::Match(3);\n  delete m;\n}\n',
    };
    expect(linksOf(read, parts).filter((l) => l.startsWith("play Match "))).toHaveLength(1);
  });
});
