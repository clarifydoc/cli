import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * C#: a type written through its owner (`Left.Builder`) means the class nested in `Left`, never the later of two
 * nested `Builder`s of the file nor a top-level namesake of another file; a type written through its namespaces
 * (`Example.League.Club`) keeps linking to the class the namespace names.
 */
const FILES: Record<string, string> = {
  "Shop.cs": [
    "namespace Example.League",
    "{",
    "  public class Left",
    "  {",
    "    public class Builder",
    "    {",
    "      public int Build() { return 1; }",
    "    }",
    "  }",
    "  public class Right",
    "  {",
    "    public class Builder",
    "    {",
    "      public int Build() { return 2; }",
    "    }",
    "  }",
    "  public class Shop",
    "  {",
    "    public int Go()",
    "    {",
    "      Left.Builder l = new Left.Builder();",
    "      return l.Build();",
    "    }",
    "    public int Take(Left.Builder p)",
    "    {",
    "      return p.Build();",
    "    }",
    "    public int Visit()",
    "    {",
    "      Example.League.Club c = new Example.League.Club();",
    "      return c.Score();",
    "    }",
    "    public int Paint(Vendor.Lib.Widget w)",
    "    {",
    "      return w.Draw();",
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
  "Widget.cs": "namespace Vendor.Lib\n{\n  public class Widget\n  {\n    public int Draw() { return 5; }\n  }\n}\n",
  "Club.cs": "namespace Example.League\n{\n  public class Club\n  {\n    public int Score() { return 3; }\n  }\n}\n",
  "Builder.cs": "namespace Example.Cars\n{\n  public class Builder\n  {\n    public int Build() { return 4; }\n  }\n}\n",
};

describe("C#: a file declaring one class name twice", () => {
  let dir: string;
  let links: Array<{ sourceFile: string; sourceLine: number; callName: string; targetFile: string; targetSymbol: string; targetLine: number }>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-twin-cs-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    links = ((await loadReportSummary(join(dir, "out"))).symbolLinks ?? []) as typeof links;
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const at = (line: number, callName: string) => links.find((l) => l.sourceFile === "Shop.cs" && l.sourceLine === line && l.callName === callName);

  it("lands a typed local's and a parameter's member on the twin its type names", () => {
    expect(at(22, "l.Build")).toMatchObject({ targetFile: "Shop.cs", targetSymbol: "Left.Builder.Build", targetLine: 7 });
    expect(at(26, "p.Build")).toMatchObject({ targetFile: "Shop.cs", targetLine: 7 });
  });

  it("constructs the twin written through its owner", () => {
    expect(at(21, "new Left.Builder")).toMatchObject({ targetFile: "Shop.cs", targetLine: 5 });
  });

  it("never reaches the top-level namesake of another file", () => {
    expect(links.filter((l) => l.sourceFile === "Shop.cs" && l.targetFile === "Builder.cs")).toEqual([]);
  });

  it("keeps a namespace-qualified type linking to the class", () => {
    expect(at(31, "c.Score")).toMatchObject({ targetFile: "Club.cs" });
    expect(at(30, "new Example.League.Club")).toMatchObject({ targetFile: "Club.cs" });
  });

  it("reads a namespace path no class bears out by its leaf for a typed parameter", () => {
    expect(at(35, "w.Draw")).toMatchObject({ targetFile: "Widget.cs", targetSymbol: "Widget.Draw" });
  });
});
