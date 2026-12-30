import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { createRequire } from "module";
import "../extractors/registry.js"; // side effect: registers tree-sitter grammars
import { BASELINE_ONLY_BODY_BYTES, getGrammarParser, isBaselineOnlyGrammar, largestFunctionBody, parseSource } from "./parser-manager.js";

const require = createRequire(import.meta.url);
const grammarBytes = (pkg: string, wasm: string) => readFileSync(require.resolve(`${pkg}/${wasm}`));

const checkPath = "../../scripts/lib/largest-function.mjs";
const { LARGEST_BODY_BYTES, largestBody } = (await import(checkPath)) as { LARGEST_BODY_BYTES: number; largestBody(bytes: Uint8Array): number };

const MB = 1024 * 1024;
const maxRssBytes = () => process.resourceUsage().maxRSS * 1024;

describe("grammars with an outsized lexer", () => {
  it("reads the largest function body of a grammar binary", () => {
    expect(largestFunctionBody(grammarBytes("tree-sitter-swift", "tree-sitter-swift.wasm"))).toBeGreaterThan(300_000);
    expect(largestFunctionBody(grammarBytes("tree-sitter-julia", "tree-sitter-julia.wasm"))).toBeGreaterThan(300_000);
    expect(largestFunctionBody(grammarBytes("tree-sitter-python", "tree-sitter-python.wasm"))).toBeLessThan(60_000);
    expect(largestFunctionBody(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]))).toBe(0);
    expect(largestFunctionBody(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 10, 0xff]))).toBe(0);
  });

  // The build of a module refuses one with such a function (scripts/lib/build-module.mjs).
  it("finds none in a module of native/, by the limit the build of a module has too", () => {
    expect(LARGEST_BODY_BYTES).toBe(BASELINE_ONLY_BODY_BYTES);
    const swift = grammarBytes("tree-sitter-swift", "tree-sitter-swift.wasm");
    expect(largestBody(swift)).toBe(largestFunctionBody(swift));
    const native = new URL("../../native/", import.meta.url);
    const modules = readdirSync(native).filter((name) => name.endsWith(".wasm"));
    expect(modules).toContain("go-reader.wasm");
    for (const name of modules) {
      const largest = largestFunctionBody(readFileSync(new URL(name, native)));
      expect(largest, name).toBeGreaterThan(0);
      expect(largest, name).toBeLessThan(BASELINE_ONLY_BODY_BYTES);
    }
  });

  // V8's optimizing compiler held 3.5 GB (Swift) and 3 GB (Julia) to tier one of these lexers up, which
  // happened within the first line parsed — a four-line file cost a 3.5 GB peak. The compile runs in the
  // background for about half a second, so the test waits past it before reading the peak.
  it("parses Swift and Julia without the optimizing compiler's multi-gigabyte peak", async () => {
    const before = maxRssBytes();
    const swift = Array.from({ length: 40 }, (_, i) => `struct Car${i} {\n  func drive() { park(${i}) }\n  func park(_ gear: Int) {}\n}\n`).join("");
    const julia = Array.from({ length: 40 }, (_, i) => `module Garage${i}\nfunction drive(car)\n    park(car, ${i})\nend\nend\n`).join("");

    const swiftTree = (await getGrammarParser("swift"))(swift)!;
    expect(swiftTree.rootNode.hasError).toBe(false);
    swiftTree.delete();
    const juliaTree = await parseSource(julia, "julia" as never, "garage.jl");
    expect(juliaTree.rootNode.hasError).toBe(false);
    juliaTree.delete();

    expect(isBaselineOnlyGrammar("swift")).toBe(true);
    expect(isBaselineOnlyGrammar("julia")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect((maxRssBytes() - before) / MB).toBeLessThan(500);
  }, 20_000);

  it("keeps the lexers of 80 to 145 KB on the baseline tier too, and lets the smaller ones tier up", async () => {
    (await parseSource("class Garage { fun park(car: Car) = car.stop() }\n", "kotlin" as never, "Garage.kt")).delete();
    (await parseSource("@implementation Garage\n- (void)park { [car stop]; }\n@end\n", "objc" as never, "Garage.m")).delete();
    (await parseSource("class Garage { void Park(Car car) { car.Stop(); } }\n", "csharp" as never, "Garage.cs")).delete();
    expect(isBaselineOnlyGrammar("kotlin")).toBe(true);
    expect(isBaselineOnlyGrammar("objc")).toBe(true);
    expect(isBaselineOnlyGrammar("csharp")).toBe(false);
  });
});
