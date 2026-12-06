import { describe, it, expect, afterAll } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** A closure handed to a plain function at module level runs as the module loads; one handed to a router is registered. */
type L = { sourceFile: string; sourceSymbol: string; sourceLine: number; callName: string; targetSymbol: string };

describe("PHP module-level closures", () => {
  const done: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const d of done) await d();
  });

  it("links the call inside a closure handed to a function, not one handed to a method", async () => {
    const scan = await scanFiles({
      "league.php": "<?php\nfunction referee() { return 1; }\nfunction whistle($x) { return $x; }\n",
      "main.php": [
        "<?php",
        "require 'league.php';",
        "$xs = [1, 2];",
        "$ys = array_map(function ($x) { return referee(); }, $xs);",
        "$zs = array_filter($xs, fn($x) => whistle($x));",
        "$stored = function ($x) { return whistle($x); };",
        "it('plays', function () { whistle(2); });",
        "$router->get('/x', function () { return whistle(1); });",
        "",
      ].join("\n"),
    });
    done.push(scan.done);
    const links = (scan.summary.symbolLinks ?? []) as unknown as L[];
    const at = (line: number, name: string) => links.find((l) => l.sourceFile === "main.php" && l.sourceLine === line && l.callName === name);
    expect(at(4, "referee")).toMatchObject({ sourceSymbol: "<setup>", targetSymbol: "referee" });
    expect(at(5, "whistle")).toMatchObject({ targetSymbol: "whistle" });
    expect(at(6, "whistle")).toBeUndefined();
    // A router closure is the route's own handler, never module code.
    expect(at(8, "whistle")?.sourceSymbol).toBe("route:GET /x");
    // A Pest case is registered for the runner, not run by the module.
    expect(at(7, "whistle")?.sourceSymbol).not.toBe("<setup>");
  }, 120_000);
});
