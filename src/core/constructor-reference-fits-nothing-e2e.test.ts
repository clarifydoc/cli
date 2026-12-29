import { describe, expect, it } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A reference to a constructor (`Club::new`) that is handed the elements of a stream, where no constructor of the class
 * takes such an element. The overload choice then has no candidate left to read a type of.
 */
const FILES: Record<string, string> = {
  "src/Garage.java": "class Garage { }\n",
  "src/Stand.java": "class Stand { }\n",
  "src/Club.java": "class Club {\n  Club(Garage g) { }\n  Club(Garage g, Stand s) { }\n}\n",
  "src/League.java": [
    "import java.util.List;",
    "class League {",
    "  List<Club> misfits(List<Integer> names) { return names.stream().map(Club::new).toList(); }",
    "  List<Club> fits(List<Garage> garages) { return garages.stream().map(Club::new).toList(); }",
    "}",
  ].join("\n"),
};

describe("a constructor reference that every constructor misfits", () => {
  it("ends no analysis, and the one that fits reaches its constructor", async () => {
    const scan = await scanFiles(FILES);
    await scan.done();
    const reached = (symbol: string) =>
      (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === symbol && l.targetFile === "src/Club.java").map((l) => `${l.targetSymbol}:${l.targetLine} ${l.confidence}`).sort();
    expect(reached("League.fits")).toEqual(["Club.Club(Garage):2 INFERRED"]);
    // Which one runs is not known: a tie of both.
    expect(reached("League.misfits")).toEqual(["Club.Club(Garage):2 AMBIGUOUS"]);
  }, 60_000);
});
