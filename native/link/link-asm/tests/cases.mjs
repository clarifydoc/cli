import { FILES } from "../../link-plugins/tests/answers.mjs";

const files = [
  { path: "match/src/kick.asm" },
  { path: "match/src/club.inc", language: "asm" },
  { path: "match/inc/LEAGUE.INC", language: "asm" },
  { path: "match/inc/deep/club.inc", language: "asm" },
  { path: "training/inc/league.inc", language: "asm" },
  { path: "training/inc/club.inc", language: "asm" },
  { path: "training/drill.asm" },
  { path: "pitch/Twin.inc", language: "asm" },
  { path: "pitch/twin.inc", language: "asm" },
  { path: "home/ball.inc", language: "asm" },
  { path: "away/ball.inc", language: "asm" },
  { path: "größe.inc", language: "asm" },
  { path: "top.asm" },
];

/** Beside the including file, above it, by the end of a path and in another case; two of one name. */
const SOURCES = [
  ...["club.inc", "CLUB.INC", "./club.inc", "../inc/league.inc", "inc/league.inc", "../../inc/league.inc", "../../../../inc/League.Inc", "league.inc", "deep/club.inc", "eague.inc"],
  ...["twin.inc", "pitch/twin.inc", "Twin.inc", "ball.inc", "home/ball.inc", "GRÖSSE.INC", "GRÖßE.INC", "kick.asm", "top.asm", "../top.asm"],
  ...["", ".", "..", "/", "inc/", "/inc/league.inc", "c:/inc/league.inc", "c:league.inc", "none.inc", "a/../ball.inc", "inc/../inc/league.inc"],
];

export const worlds = [{ files, ask: [["resolveImport", FILES, SOURCES, [null, "*"]]] }];
