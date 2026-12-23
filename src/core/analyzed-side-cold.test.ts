import { afterAll, expect, it, vi } from "vitest";
import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const dir = mkdtempSync(join(tmpdir(), "clarifydoc-cold-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// `impact` runs in a process that analyzed nothing: no language is loaded but the ones it asks for itself.
it("judges the other files when the change deletes one, with no language loaded yet", async () => {
  const root = join(dir, "app");
  const out = join(dir, "out");
  mkdirSync(root);
  mkdirSync(out);
  const now = "export function club(): number {\n  return 10;\n}\n";
  writeFileSync(join(root, "club.ts"), now);
  writeFileSync(join(out, "club.ts.json"), JSON.stringify({ filePath: "club.ts", language: "typescript", functions: [{ name: "club", line: 1, endLine: 3, params: [] }], classes: [], imports: [], exports: [] }));
  const entry = { sha256: createHash("sha256").update(now).digest("hex"), mtime: 0 };
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ version: 1, entries: { "club.ts": entry } }));
  vi.resetModules();
  const { symbolsOfChange } = await import("./changed-symbols.js");
  const { readFileSides } = await import("./analyzed-side.js");
  const gone = "export function retired(): number {\n  return 9;\n}\n";
  const hunks = Object.assign(new Map<string, Array<[number, number]>>([["gone.ts", [[1, 3]]], ["club.ts", [[2, 2]]]]), {
    pairs: new Map([
      ["gone.ts", [{ old: [1, 3] as [number, number], new: [1, 0] as [number, number] }]],
      ["club.ts", [{ old: [2, 2] as [number, number], new: [2, 2] as [number, number] }]],
    ]),
  });
  const contents = new Map<string, string | null>([["gone.ts", null], ["club.ts", now]]);
  writeFileSync(join(root, "gone.ts"), gone);
  const sides = await readFileSides(root, out, ["gone.ts", "club.ts"], hunks, contents);
  expect([...sides].map(([f, s]) => [f, s.analyzed])).toEqual([["gone.ts", "new"], ["club.ts", "new"]]);
  const found = await symbolsOfChange(root, out, { symbolLinks: [], classGraph: { nodes: [], edges: [] } } as never, ["gone.ts", "club.ts"], hunks, contents);
  expect(found.changed.map((s) => `${s.symbol} ${s.absent ?? ""}`)).toEqual(["club ", "retired removed"]);
});
