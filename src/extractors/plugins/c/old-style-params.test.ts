import { beforeAll, describe, expect, it } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readC } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["c"]);
});

const params = (text: string) =>
  (extractWithRegex(text, "match/match.c", "c", undefined, readC(text)) as FileAnalysis).functions.map((f) => [f.name, f.params.map((p) => [p.name, p.type])]);

describe("the parameters of old-style definitions", () => {
  it("takes the names from the list and the types from the declarations below it", () => {
    expect(params("int pick(club, seat, laps)\nstruct club *club;   /* the one, picked; */\nint seat;\n{\n    return seat;\n}\n")).toEqual([
      ["pick", [["club", "struct club"], ["seat", "int"], ["laps", null]]],
    ]);
  });

  it("reads several names of one declaration, and a list over several lines", () => {
    expect(params("void swap(home,\n          away, field)\nCLUB home, *away;\nPITCH *field;\n{\n    play(home);\n}\n")).toEqual([
      ["swap", [["home", "CLUB"], ["away", "CLUB"], ["field", "PITCH"]]],
    ]);
  });

  it("leaves a list of types and a typed list to the usual reading", () => {
    const typed = params("int pick(CLUB *club, int seat)\n{\n    return seat;\n}\nint count(CLUB)\n{\n    return 1;\n}\n");
    expect(typed[0]).toEqual(["pick", [["club", "CLUB"], ["seat", "int"]]]);
    expect(typed[1]![0]).toBe("count");
    expect(params("int count(club) UNUSED;\nint pick(int seat)\n{\n    int club;\n    return seat;\n}\n").find(([n]) => n === "pick")).toEqual(["pick", [["seat", "int"]]]);
  });
});
