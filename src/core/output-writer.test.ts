import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { atomicWrite } from "./atomic-write.js";
import { beginOutputRun, outputBatches, sweepPartialFiles, writeOutputFile, writeOutputFilesSync, writeTextFile, type OutputFile } from "./output-writer.js";

describe("writeTextFile", () => {
  it("writes the bytes writeFile would, with a surrogate pair on a slice boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "write-text-"));
    try {
      const slice = 1 << 23;
      // A pair straddling the first slice end, a lone high surrogate at the second, a pair at the very end.
      const text = "a".repeat(slice - 1) + "\u{1F3C6}" + "b".repeat(slice - 2) + "\ud83c" + "c".repeat(100) + "\u{26BD}\u{1F697}";
      const path = join(dir, "big.json");
      await writeTextFile(path, text);
      expect(Buffer.compare(readFileSync(path), Buffer.from(text, "utf-8"))).toBe(0);
      await writeTextFile(path, "");
      expect(readFileSync(path).length).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("outputBatches", () => {
  const files = (n: number): OutputFile[] => Array.from({ length: n }, (_, i) => ({ key: `club${i}.ts`, path: `/stadium/club${i}.json`, data: new Uint8Array() }));

  it("gives each writer one share", () => {
    expect(outputBatches(files(10), 4).map((b) => b.length)).toEqual([3, 3, 3, 1]);
    expect(outputBatches(files(2), 4).map((b) => b.length)).toEqual([1, 1]);
    expect(outputBatches([], 4)).toEqual([]);
  });

  it("splits a share further before one deadline would have to cover too many files", () => {
    const batches = outputBatches(files(9000), 4);
    expect(batches.map((b) => b.length)).toEqual([2000, 2000, 2000, 2000, 1000]);
    expect(batches.flat().map((f) => f.key)).toEqual(files(9000).map((f) => f.key));
  });
});

describe("atomic output writes", () => {
  it("leaves the previous file whole when the writer stops between write and rename", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-"));
    try {
      const path = join(dir, "club.json");
      await writeOutputFile(path, '{"club":"old"}');
      await expect(
        atomicWrite(path, async (partial) => {
          writeFileSync(partial, '{"club":"ne');
          throw new Error("killed");
        }),
      ).rejects.toThrow("killed");
      expect(readFileSync(path, "utf-8")).toBe('{"club":"old"}');
      expect(readdirSync(dir)).toEqual(["club.json"]);
      await writeOutputFile(path, '{"club":"new"}');
      expect(readFileSync(path, "utf-8")).toBe('{"club":"new"}');
      expect(readdirSync(dir)).toEqual(["club.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes through the worker writer and a new directory without a leftover", () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-sync-"));
    try {
      const path = join(dir, "league", "match.json");
      expect(writeOutputFilesSync([{ key: "m", path, data: Buffer.from("{}") }])).toEqual({ unwritten: [] });
      expect(readFileSync(path, "utf-8")).toBe("{}");
      expect(readdirSync(join(dir, "league"))).toEqual(["match.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sweeps partial files older than the run's start and keeps newer ones and real files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-sweep-"));
    try {
      mkdirSync(join(dir, "src"));
      const stale = join(dir, "src", "garage.ts.json.4242.partial");
      const fresh = join(dir, "report.html.99.partial");
      const notes = join(dir, "notes.partial");
      const noPid = join(dir, "club.json.partial");
      const odd = join(dir, "club.txt.123.partial");
      const owned = join(dir, "club.json.123-4.partial");
      for (const f of [notes, noPid, odd, owned]) writeFileSync(f, "x");
      for (const f of [notes, noPid, odd, owned]) utimesSync(f, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
      writeFileSync(stale, "{");
      writeFileSync(fresh, "<");
      writeFileSync(join(dir, "src", "garage.ts.json"), "{}");
      const old = new Date(Date.now() - 60_000);
      utimesSync(stale, old, old);
      expect(await sweepPartialFiles(dir, Date.now() - 30_000)).toBe(2);
      expect(existsSync(owned)).toBe(false);
      for (const f of [notes, noPid, odd]) expect(existsSync(f)).toBe(true);
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(join(dir, "src", "garage.ts.json"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads only the top level after a clean run, the whole tree after a killed one, and takes the legacy name at the top", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-run-"));
    try {
      mkdirSync(join(dir, "src"));
      const old = new Date(Date.now() - 60_000);
      const deep = join(dir, "src", "garage.ts.json.7.partial");
      const top = join(dir, "report-data.json.8.partial");
      const legacy = join(dir, "project-summary.json.partial");
      const nested = join(dir, "src", "project-summary.json.partial");
      for (const f of [deep, top, legacy, nested]) {
        writeFileSync(f, "x");
        utimesSync(f, old, old);
      }
      const end = await beginOutputRun(dir, Date.now()); // no marker: the last run ended cleanly
      expect([top, legacy].map(existsSync)).toEqual([false, false]);
      expect([deep, nested].map(existsSync)).toEqual([true, true]);
      expect(existsSync(join(dir, ".clarifydoc-writing"))).toBe(true);
      const end2 = await beginOutputRun(dir, Date.now()); // marker left behind: the last run was killed
      expect(existsSync(deep)).toBe(false);
      expect(existsSync(nested)).toBe(true); // the legacy name counts at the top level only
      await end();
      await end2();
      expect(existsSync(join(dir, ".clarifydoc-writing"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
