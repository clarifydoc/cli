import { FILES } from "../../link-plugins/tests/answers.mjs";

const files = [
  { path: "src/match.cbl" },
  { path: "src/KIT.CPY" },
  { path: "src/table.cpy" },
  { path: "test/TABLE.cpy" },
  { path: "src/club.cob" },
  { path: "db/club.dcl" },
  { path: "db/Player.Dcl" },
  { path: "match.cpy" },
  { path: "copy/two.part.cpy" },
  { path: "copy/größe.cpy" },
  { path: "copy/.cpy" },
  { path: "copy/line.cpy\nend.cpy" },
  { path: "copy/pitch.copy", language: "cobol" },
  { path: "copy/league.txt", language: "cobol" },
];

/** By the name in any case, with an ending, with a path before it; names of two files, of the importing file and of none. */
const SOURCES = [
  ...["KIT", "kit", "Kit.cpy", "KIT.CPY", "KIT.cbl", "KIT.copy", "KIT.COPY", "KIT.txt", "KIT.cpy.cpy", "KIT.", "src/KIT", "copy/KIT.CPY", "copy\\KIT.CPY", "a\\b/KIT", "a/b\\KIT", "/KIT", "KIT/", "KIT\\", " KIT"],
  ...["TABLE", "table.cpy", "CLUB", "club.dcl", "PLAYER", "MATCH", "match.cbl", "TWO.PART", "TWO", "two.part.cpy", "GRÖSSE", "größe", "PITCH", "pitch.copy", "LEAGUE", "", ".cpy", "/", "LINE.CPY\nEND", "END", "NONE"],
];

export const worlds = [
  { files, ask: [["resolveImport", FILES, SOURCES, [null, "KIT"]]] },
  { files: [{ path: "KIT.cpy" }], ask: [["resolveImport", FILES, ["KIT", "CLUB"], [null]]] },
];
