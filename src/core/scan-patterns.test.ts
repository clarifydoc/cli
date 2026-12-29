import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const RUST = new URL("../../native/file/file-core/src/", import.meta.url);
const SCANS = ["security-scanner.ts", "security-rules.ts", "generated-file-detector.ts"];
/** A slash is escaped in one language and not in the other. */
const plain = (pattern: string) => pattern.replaceAll("\\/", "/");
/** The flags without `g`, which says how a pattern is used and not what it finds. */
const which = (flags: string) => [...flags].filter((flag) => flag !== "g").sort().join("");

/**
 * The scans of a file's text are written twice, here and in native/file/file-core. A change of a pattern here is seen by
 * `scripts/ported-functions.mjs`, which has a hash of every function and of every constant. That the patterns are the
 * same ones to begin with is seen here.
 */
describe("the patterns of the scans in Rust", () => {
  const ours = plain(SCANS.map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n"));
  const files = ["flags", "security"].flatMap((folder) => readdirSync(new URL(folder, RUST)).map((file) => ({ file, text: readFileSync(new URL(`${folder}/${file}`, RUST), "utf8") })));
  const patterns = files.flatMap(({ file, text }) =>
    [...text.matchAll(/js_regex!\(\s*r(#*)"([\s\S]*?)"\1\s*(?:,\s*"(\w*)"\s*)?\)/g)].map(([, , pattern, flags = ""]) => ({ file, pattern: `/${plain(pattern!)}/`, flags: which(flags) })),
  );

  it("are all read", () => {
    expect(patterns).toHaveLength(files.reduce((sum, { text }) => sum + text.split("js_regex!(").length - 1, 0));
    expect(patterns.length).toBeGreaterThan(40);
  });

  it("are those of the TypeScript, from the first sign to the flags", () => {
    const flagsOf = (pattern: string) => ours.split(pattern).slice(1).map((rest) => which(/^\w*/.exec(rest)![0]));
    expect(patterns.filter(({ pattern, flags }) => !flagsOf(pattern).includes(flags))).toEqual([]);
  });
});
