import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze } from "./analyzer.js";

/**
 * Thousands of functions nested in one function must cost what they hold, not their square: every call looked up
 * its enclosing function and its enclosing scopes by scanning the file's whole function list.
 */
const SHAPES = {
  "a.lua": (n: number) => `local function big(x)\n${Array.from({ length: n }, (_, i) => `  local function f${i}(y) return f${Math.max(i - 1, 0)}(y) end`).join("\n")}\nend\n`,
  "a.nix": (n: number) => `{ lib }: { big = x: {\n${Array.from({ length: n }, (_, i) => `  f${i} = y: f${Math.max(i - 1, 0)} y;`).join("\n")}\n}; }\n`,
};

async function seconds(file: string, text: string): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), "clarifydoc-nested-"));
  try {
    await mkdir(join(dir, "app"));
    await writeFile(join(dir, "app", file), text);
    const start = performance.now();
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    return (performance.now() - start) / 1000;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("nested functions are read in linear time", () => {
  for (const [file, make] of Object.entries(SHAPES)) {
    it(`${file}: 16,000 nested functions cost far less than 16 times 1,000`, async () => {
      await seconds(file, make(200)); // load the plugin and the linker first
      const small = await seconds(file, make(1000));
      const large = await seconds(file, make(16_000));
      // Linear is 16 times; the scan per call made it about 256. The floor keeps a fast small run from deciding.
      expect(large).toBeLessThan(Math.max(small, 0.5) * 40);
      expect(large).toBeLessThan(10);
    }, 120_000);
  }
});
