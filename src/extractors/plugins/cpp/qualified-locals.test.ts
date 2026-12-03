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
