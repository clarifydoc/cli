import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Two functions of one name on one line of a minified bundle keep their own ids: `Match.e` and `Club.e` are two symbols,
 * each caller reaches its own `e`, and each function keeps a complexity row of its own.
 */
const FILES: Record<string, string> = {
  "bundle.js": `(function(){var k={};function match(){function e(){return 1}function kick(){e()}return kick}function club(){function e(){return 2}function pass(){e()}return pass}k.match=match;k.club=club})();\n`,
  "plain.js": `function match(){function e(){return 1}function kick(){return e()}return kick}\nfunction club(){function e(){return 2}function pass(){return e()}return pass}\n`,
};

describe("same-named functions on one line", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });
  const callsOfE = (file: string): string[] =>
    scan.summary.symbolLinks.filter((l) => l.sourceFile === file && l.callName === "e").map((l) => `${l.sourceSymbol}>${l.targetSymbol}`).sort();

  it("links each caller to the e of its own scope", () => {
    expect(callsOfE("bundle.js")).toEqual(["club.pass>club.e", "match.kick>match.e"]);
  });

  it("keeps the ids a file with the twins on their own lines already had", () => {
    expect(callsOfE("plain.js")).toEqual(["club.pass>club.e", "match.kick>match.e"]);
  });

  it("gives each twin a complexity row under its own id", () => {
    const rows = scan.summary.complexity?.find((c) => c.filePath === "bundle.js")?.functions.map((f) => f.functionName) ?? [];
    expect(rows).toEqual(expect.arrayContaining(["club.e", "match.e"]));
    expect(new Set(rows).size).toBe(rows.length);
  });

  it("leaves no column on a link", () => {
    for (const l of scan.summary.symbolLinks) {
      expect(l).not.toHaveProperty("sourceColumn");
      expect(l).not.toHaveProperty("targetColumn");
    }
  });
});
