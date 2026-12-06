import { describe, it, expect, afterAll } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * A call of a parameter of a lambda written in place is a call of the value handed in: the module function of the
 * same name is nobody's guess for it. A lambda bound to a name keeps the linker's own parameter reading.
 */
type L = { sourceFile: string; sourceSymbol: string; sourceLine: number; callName: string; targetSymbol: string };

const FILES: Record<string, string> = {
  "league.py": ["def referee():", "    return 1", "", "def whistle(x):", "    return x", ""].join("\n"),
  "match.py": [
    "from league import whistle, referee",
    "",
    "def plain(xs):",
    "    return list(map(lambda x: referee(), xs))",
    "def own(xs):",
    "    return list(map(lambda referee: referee(), xs))",
    "def defaulted(xs):",
    "    return sorted(xs, key=lambda x, referee=whistle: referee(x))",
    "def nested(xs):",
    "    return [(lambda x: (lambda referee: referee(x))(x)) for x in xs]",
    "def bound(xs):",
    "    k = lambda referee: referee()",
    "    return k(whistle)",
    "def beside(xs):",
    "    return list(map(lambda referee: whistle(referee), xs))",
    "def fromDefault(xs):",
    "    return list(map(lambda referee=referee(): referee, xs))",
    "",
  ].join("\n"),
};

describe("Python lambda parameters", () => {
  const done: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const d of done) await d();
  });

  it("a parameter of a lambda written in place links no module function of its name", async () => {
    const scan = await scanFiles(FILES);
    done.push(scan.done);
    const links = (scan.summary.symbolLinks ?? []) as unknown as L[];
    const at = (symbol: string, name: string) => links.find((l) => l.sourceFile === "match.py" && l.sourceSymbol === symbol && l.callName === name);
    expect(at("plain", "referee")).toMatchObject({ targetSymbol: "referee" });
    expect(at("own", "referee")).toBeUndefined();
    expect(at("defaulted", "referee")).toBeUndefined();
    expect(at("nested", "referee")).toBeUndefined();
    expect(at("bound", "referee")).toBeUndefined();
    // A module function called by its own name beside a lambda that has another parameter still links.
    // A default value runs where the lambda is written, so its call is the module function's.
    expect(at("fromDefault", "referee")).toMatchObject({ targetSymbol: "referee" });
    expect(at("beside", "whistle")).toMatchObject({ targetSymbol: "whistle" });
  }, 120_000);

  it("a lambda handed to a call at module level contributes its calls to the module", async () => {
    const scan = await scanFiles({
      "league.py": "def referee():\n    return 1\n\ndef whistle(x):\n    return x\n",
      "main.py": [
        "from league import referee, whistle",
        "",
        "xs = [1, 2]",
        "ys = list(map(lambda x: referee(), xs))",
        "own = list(map(lambda referee: referee(), xs))",
        "stored = lambda x: whistle(x)",
        "table = {'a': lambda x: whistle(x)}",
        "",
      ].join("\n"),
    });
    done.push(scan.done);
    const links = (scan.summary.symbolLinks ?? []) as unknown as L[];
    const from = (line: number) => links.filter((l) => l.sourceFile === "main.py" && l.sourceLine === line);
    expect(from(4).find((l) => l.callName === "referee")).toMatchObject({ sourceSymbol: "<setup>", targetSymbol: "referee" });
    // The lambda's own parameter is the value handed in.
    expect(from(5).find((l) => l.callName === "referee")).toBeUndefined();
  }, 120_000);
});
