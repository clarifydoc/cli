import { readdirSync, readFileSync } from "fs";
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

/**
 * A test that copies a fixture or an analysis into a temp folder and then edits the copy must copy the files, not
 * the links. Node's `cp` / `cpSync` copy a symlinked folder as a symlink unless `dereference: true` is passed, and a
 * checkout may link `test-fixtures/<name>` or `test-output/<name>` into another checkout: the "copy" is then the
 * original, and the test's edits (an appended export, a deleted route file, written docs) land in the real fixtures.
 * Every recursive `cp` / `cpSync` in a test file states `dereference: true`.
 */
const SRC = resolve(__dirname, "..");
const RECURSIVE_COPY = /\bcp(?:Sync)?\([^;]*?\{[^}]*\brecursive:\s*true[^}]*\}/g;

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return testFiles(path);
    return e.name.endsWith(".test.ts") ? [path] : [];
  });
}

function undereferenced(text: string): string[] {
  return [...text.matchAll(RECURSIVE_COPY)].map((m) => m[0]).filter((call) => !/\bdereference:\s*true\b/.test(call));
}

describe("recursive copies in tests dereference symlinks", () => {
  it("every recursive cp / cpSync in a test file passes dereference: true", () => {
    const found: string[] = [];
    // This file's own "would catch one" case holds an undereferenced copy on purpose.
    for (const file of testFiles(SRC).filter((f) => f !== __filename)) {
      // latin1: some sources hold a NUL byte, which is no reason to skip them.
      for (const call of undereferenced(readFileSync(file, "latin1"))) found.push(`${relative(SRC, file)}: ${call}`);
    }
    expect(found).toEqual([]);
  });

  it("would catch one", () => {
    expect(undereferenced('await cp(resolve("test-fixtures/club"), dir, { recursive: true });')).toHaveLength(1);
    expect(undereferenced('cpSync(src, dest, { recursive: true, dereference: true });')).toEqual([]);
    expect(undereferenced('await cp(src, dest, { force: true });')).toEqual([]);
  });
});
