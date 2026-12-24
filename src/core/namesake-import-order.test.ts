import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/** Two imports of one file bring in, or seem to bring in, classes of one name: the one binding the name as written is its class. */
describe("a type name two imports of the file could mean", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "package.json": `{ "name": "league" }`,
      "src/v2/fast.ts": "export default class Racer { train() { return 9; } }\n",
      "src/Racer.ts": "export class Racer { train() { return 8; } }\nexport function lap() { return 1; }\n",
      "src/away.ts": "export class Club { train() { return 1; } }\n",
      "src/home.ts": "export class Club { train() { return 2; } }\n",
      "src/default.ts": `import { default as Racer } from "./v2/fast";\nimport { lap } from "./Racer";\nexport function drive(c: Racer) { lap(); c.train(); }\n`,
      "src/both.ts": `import { Club as Side } from "./away";\nimport { Club } from "./home";\nexport function own(c: Club) { c.train(); }\nexport function other(c: Side) { c.train(); }\n`,
    });
  }, 60_000);
  afterAll(async () => { await scan.done(); });
  const trains = (fn: string): string[] => (scan.summary.symbolLinks ?? [])
    .filter((l) => l.sourceSymbol === fn && l.targetSymbol.endsWith(".train")).map((l) => l.targetFile);

  it("is the class of the import that binds it, not of a module whose path ends in it", () => {
    expect(trains("drive")).toEqual(["src/v2/fast.ts"]);
  });

  it("is not the class an import renames away from it", () => {
    expect(trains("own")).toEqual(["src/home.ts"]);
    expect(trains("other")).toEqual(["src/away.ts"]);
  });
});
