import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * A file declaring one class name twice, once inside a namespace (`League.Club` and `League.Kit.Club`): a call that
 * writes the class path (`League.Club.make()`) reaches the member of the class at that path, whether the namespace
 * comes before or after the class, never the other twin's member the plain `Club.make` key holds.
 */
describe("a qualified call reaches the twin class its written path names", () => {
  let dir = "";
  let links: string[] = [];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-qualified-twin-"));
    const root = join(dir, "repo");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "league", version: "1.0.0", dependencies: { typescript: "5" } }));
    // The namespace before the class.
    await writeFile(
      join(root, "src", "league.ts"),
      [
        "export namespace League {",
        "  export namespace Kit {",
        "    export class Club {",
        "      static make(): Club { return new Club(); }",
        "    }",
        "  }",
        "  export class Club {",
        "    static make(): Club { return new Club(); }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    // The namespace after the class.
    await writeFile(
      join(root, "src", "cup.ts"),
      [
        "export namespace Cup {",
        "  export class Club {",
        "    static make(): Club { return new Club(); }",
        "  }",
        "  export namespace Kit {",
        "    export class Club {",
        "      static make(): Club { return new Club(); }",
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    // Top-level class, then a namespace holding its namesake; reached through a namespace import.
    await writeFile(
      join(root, "src", "garage.ts"),
      [
        "export class Car {",
        "  static make(): Car { return new Car(); }",
        "}",
        "export namespace Kit {",
        "  export class Car {",
        "    static make(): Car { return new Car(); }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    await writeFile(
      join(root, "src", "main.ts"),
      [
        'import { League } from "./league";',
        'import { Cup } from "./cup";',
        'import * as Garage from "./garage";',
        "export function play(): void {",
        "  League.Club.make();",
        "  League.Kit.Club.make();",
        "  Cup.Club.make();",
        "  Cup.Kit.Club.make();",
        "  Garage.Car.make();",
        "  Garage.Kit.Car.make();",
        "}",
        "",
      ].join("\n"),
    );
    const out = join(dir, "out");
    await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    const summary = (await loadReportSummary(out)) as Record<string, any>;
    links = (summary.symbolLinks as any[])
      .filter((l) => l.sourceFile === "src/main.ts" && l.callName.endsWith(".make"))
      .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
      .sort();
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("namespace before the class: each path reaches its own class", () => {
    expect(links).toContain("League.Club.make -> src/league.ts::League.Club.make");
    expect(links).toContain("League.Kit.Club.make -> src/league.ts::League.Kit.Club.make");
  });

  it("namespace after the class: each path reaches its own class", () => {
    expect(links).toContain("Cup.Club.make -> src/cup.ts::Cup.Club.make");
    expect(links).toContain("Cup.Kit.Club.make -> src/cup.ts::Cup.Kit.Club.make");
  });

  it("through a namespace import: the top-level class and the namespaced twin", () => {
    expect(links).toContain("Garage.Car.make -> src/garage.ts::Car.make");
    expect(links).toContain("Garage.Kit.Car.make -> src/garage.ts::Kit.Car.make");
    expect(links).toHaveLength(6);
  });
});
