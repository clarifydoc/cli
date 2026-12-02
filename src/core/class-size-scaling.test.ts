import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * One class of thousands of methods (a generated test class) costs each method a constant, not the class: the
 * Ruby per-method passes read the class's method list once, and the symbol linker finds a call's enclosing
 * method by name, not by scanning the class. 8,000 methods took 11 s and more before.
 */
const METHODS = 8000;
describe("a class of thousands of methods", () => {
  let dir: string;
  let ms = 0;
  let links: string[] = [];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-class-size-"));
    await mkdir(join(dir, "app"), { recursive: true });
    let body = 'require_relative "garage"\nclass CarTest\n';
    for (let i = 0; i < METHODS; i++) body += `  def test_${i}\n    Garage.new.park\n  end\n`;
    await writeFile(join(dir, "app", "car_test.rb"), `${body}end\n`);
    await writeFile(join(dir, "app", "garage.rb"), "class Garage\n  def park\n    1\n  end\nend\n");
    const start = Date.now();
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    ms = Date.now() - start;
    links = (await loadReportSummary(join(dir, "out"))).symbolLinks.filter((l) => l.targetSymbol === "Garage.park").map((l) => l.sourceSymbol);
  }, 120_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("links every method to the call it makes, in under five seconds", () => {
    expect(links).toContain("CarTest.test_0");
    expect(links).toContain(`CarTest.test_${METHODS - 1}`);
    expect(ms).toBeLessThan(5000);
  });
});
