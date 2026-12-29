import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const at = (path: string) => new URL(`../../native/file/file-core/src/${path}`, import.meta.url);
/** A slash is escaped in one language and not in the other. */
const plain = (pattern: string) => pattern.replaceAll("\\/", "/");

/**
 * The scans of a file's text are written twice, here and in native/file/file-core. `scripts/ported-functions.mjs` sees a
 * function that changed; a pattern stands outside of every function, so a change of one is seen here.
 */
describe("the patterns of the scans in Rust", () => {
  const ours = plain(["security-scanner.ts", "security-rules.ts", "generated-file-detector.ts"].map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n"));
  const files = ["flags", "security"].flatMap((folder) => readdirSync(at(folder)).map((file) => `${folder}/${file}`));
  const patterns = files.flatMap((file) =>
    [...readFileSync(at(file), "utf8").matchAll(/js_regex!\(\s*r(#*)"([\s\S]*?)"\1\s*[,)]/g)].map(([, , pattern]) => ({ file, pattern: plain(pattern!) })),
  );

  it("are all read", () => {
    const calls = files.map((file) => readFileSync(at(file), "utf8").split("js_regex!(").length - 1);
    expect(patterns).toHaveLength(calls.reduce((sum, count) => sum + count, 0));
    expect(patterns.length).toBeGreaterThan(40);
  });

  it("are those of the TypeScript", () => {
    expect(patterns.filter(({ pattern }) => !ours.includes(pattern))).toEqual([]);
  });
});
