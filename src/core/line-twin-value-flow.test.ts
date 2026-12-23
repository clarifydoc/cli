import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";
import { LineTwins } from "./line-twins.js";
import type { FileAnalysis, FunctionInfo } from "../types/analysis.js";

/**
 * Two functions of one name on one line of a minified bundle hold values of their own: what one is handed, returns or calls is
 * never read as the other's (`LineTwins`).
 */
const linksOf = async (files: Record<string, string>): Promise<string[]> => {
  const scan = await scanFiles(files);
  try {
    return scan.summary.symbolLinks.map((l) => `${l.sourceSymbol} ${l.callName}>${l.targetSymbol}@${l.targetLine} ${l.confidence}`).sort();
  } finally {
    await scan.done();
  }
};
const from = (links: string[], start: string): string[] => links.filter((l) => l.startsWith(start));

describe("value flow through same-named functions on one line", () => {
  it("runs in each one what its own caller hands it (real-repo FP)", async () => {
    const links = await linksOf({
      "match.js": [
        "function kick(){return 1}",
        "function pass(){return 2}",
        "function shoot(){return 3}",
        "function home(){function e(t){t()}e(kick)}function away(){function e(t){t()}e(pass)}function bench(){function e(){shoot()}e()}",
        "home();away();bench();",
      ].join("\n") + "\n",
    });
    expect(links.filter((l) => l.includes(" t>"))).toEqual(["away.e t>pass@2 INFERRED", "home.e t>kick@1 INFERRED"]);
    expect(from(links, "bench.e ")).toEqual(["bench.e shoot>shoot@3 EXTRACTED"]);
  });

  it("hands on each of the two where one function takes both", async () => {
    const links = await linksOf({
      "match.js": [
        "function run(t){t()}",
        "function home(){function e(){return 1}run(e)}function away(){function e(){return 2}run(e)}",
        "home();away();",
      ].join("\n") + "\n",
    });
    expect(from(links, "run t>")).toEqual(["run t>away.e@2 INFERRED", "run t>home.e@2 INFERRED"]);
  });

  it("leaves every call of a handed value to that value, the second on the line too", async () => {
    const links = await linksOf({
      "bundle.js": [
        "var t=make();function reset(){t=make()}",
        "function home(){function e({t}){t(1);t(2)}return e}function away(){function e(){return 3}return e}",
        "function bench(){return function(){function t(){return 1}return t()}}",
      ].join("\n") + "\n",
    });
    expect(from(links, "home.e t>")).toEqual([]);
  });
});

describe("the first link a file makes", () => {
  it("still says which of the functions on the line it lands on", async () => {
    const links = await linksOf({
      "match.js": "function home(){function e(){return 1}return e}function away(){function e(){return 2}e()}\n",
    });
    expect(from(links, "away e>")).toEqual(["away e>away.e@1 EXTRACTED"]);
  });
});

describe("LineTwins", () => {
  const fn = (name: string, line: number, column?: number, endColumn?: number, calls: string[] = []): FunctionInfo =>
    ({ name, line, endLine: line, column, endColumn, params: [], calls: calls.map((c) => ({ name: c, kind: "internal", target: null, line })) }) as unknown as FunctionInfo;
  const home = fn("e", 1, 10, 30, ["kick"]);
  const away = fn("e", 1, 40, 60, ["pass"]);
  const alone = fn("run", 1, 70, 80);
  const plain = [fn("save", 2), fn("save", 2)];
  const twins = new LineTwins([{ filePath: "match.js", functions: [home, away, alone, ...plain], classes: [] } as unknown as FileAnalysis]);

  it("gives an id with the place only to functions of one name whose lines meet", () => {
    expect(twins.idOf("e", home)).toBe("e#1:10");
    expect(twins.idOf("e", away)).toBe("e#1:40");
    expect(twins.idOf("run", alone)).toBe("run");
    expect(twins.idOf("save", plain[0]!)).toBe("save");
  });

  it("places a call by its column, and one without a column by the calls each makes", () => {
    expect(twins.idsAt("match.js", "e", 1, 45, "pass")).toEqual(["e#1:40"]);
    expect(twins.idsAt("match.js", "e", 1, undefined, "kick")).toEqual(["e#1:10"]);
    expect(twins.idsAt("match.js", "run", 1, 75, "kick")).toEqual(["run"]);
  });
});
