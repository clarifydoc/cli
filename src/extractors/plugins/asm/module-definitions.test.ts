import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { moduleExports, programLookup } from "./module-definitions.js";

describe("moduleExports", () => {
  it("lists outer and inner names, and stops at the next statement", () => {
    const text = 'LIBRARY WHISTLE\nEXPORTS BlowWhistle @1\n  KickOff = IKickOff @2 RESIDENTNAME ; first\n  "Data" @3\n  Code @4\nIMPORTS\n  LEAGUE.LoadSquad\n';
    expect([...moduleExports(text)!]).toEqual(["blowwhistle", "kickoff", "ikickoff", "data", "code"]);
  });

  it("is null for a .def of C macros", () => {
    expect(moduleExports("CLUB(home, 1)\nCLUB(away, 2)\n")).toBeNull();
  });
});

describe("programLookup", () => {
  it("answers the nearest folder at or above that holds a definition file", async () => {
    const root = await mkdtemp(join(tmpdir(), "clarifydoc-asm-"));
    try {
      await mkdir(join(root, "match/src/deep"), { recursive: true });
      await mkdir(join(root, "inc"));
      await writeFile(join(root, "match/MATCH.DEF"), "NAME MATCH\nEXPORTS\n  KickOff\n");
      await writeFile(join(root, "inc/clubs.def"), "CLUB(home, 1)\n");
      const programOf = programLookup(root);
      const program = await programOf("match/src/deep");
      expect(program?.folder).toBe("match");
      expect([...program!.exports]).toEqual(["kickoff"]);
      expect(await programOf("match")).toBe(program);
      expect(await programOf("inc")).toBeNull();
      expect(await programOf("")).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
