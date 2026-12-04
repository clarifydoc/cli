import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { readdir, readFile } from "fs/promises";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A method read off an element of a typed collection (`hats[0].trim()`) has the element's declared type: the
 * call states the element read (`CallInfo.receiverIsElement`), which keeps a project method of the same name (on another class) from
 * being taken by its name alone.
 * Each reader states the element read (`CallInfo.receiverIsElement`); the linker never re-reads the `[]` of the name.
 */
const PROJECTS: Record<string, Record<string, string>> = {
  go: {
    "tidy.go": "package league\n\ntype Tidy struct{}\n\nfunc (t Tidy) Trim() {}\n\ntype Hat struct{}\n\nfunc (h Hat) Wear() {}\n",
    "use.go": "package league\n\nfunc Run(hats []Hat) {\n\thats[0].Trim()\n}\n",
  },
  rust: {
    "src/tidy.rs": "pub struct Tidy;\nimpl Tidy {\n    pub fn trim(&self) {}\n}\npub struct Hat;\nimpl Hat {\n    pub fn wear(&self) {}\n}\n",
    "src/use_it.rs": "use crate::tidy::Hat;\npub fn run(hats: Vec<Hat>) {\n    hats[0].trim();\n}\n",
  },
  dart: {
    "lib/tidy.dart": "class Tidy {\n  void trim() {}\n}\nclass Hat {\n  void wear() {}\n}\n",
    "lib/use_it.dart": "import 'tidy.dart';\nclass Runner {\n  List<Hat> hats = [];\n  void run() {\n    hats[0].trim();\n  }\n}\n",
  },
  swift: {
    "Tidy.swift": "class Tidy {\n  func trim() {}\n  func tune() {}\n}\nclass Hat {\n  func wear() {}\n}\n",
    "Use.swift": "class Runner {\n  var hats: [Hat] = []\n  func run() {\n    hats[0].trim()\n    hats[0].tune { }\n  }\n}\n",
  },
};

/** The path segments of a file's per-file JSON under the output directory. */
async function jsonOf(root: string, rel: string): Promise<string[]> {
  const found: string[][] = [];
  const walk = async (dir: string, trail: string[]): Promise<void> => {
    for (const e of await readdir(join(dir), { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(dir, e.name), [...trail, e.name]);
      else if (e.name === `${rel.split("/").pop()}.json`) found.push([...trail, e.name]);
    }
  };
  await walk(root, []);
  return found[0] ?? [];
}

describe.each(Object.keys(PROJECTS))("an element read is never linked by the method's name alone (%s)", (lang) => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), `cd-element-veto-${lang}-`));
    for (const [rel, text] of Object.entries(PROJECTS[lang]!)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("states the element read on every call that spells one", async () => {
    const used = Object.keys(PROJECTS[lang]!).find((f) => /use/i.test(f))!;
    const file = join(dir, "out", ...(await jsonOf(join(dir, "out"), used)));
    const parsed = JSON.parse(await readFile(file, "utf8")) as { functions: Array<{ calls: Array<{ name: string; receiverIsElement?: boolean }> }>; classes?: Array<{ methods: Array<{ calls: Array<{ name: string; receiverIsElement?: boolean }> }> }> };
    const calls = [...parsed.functions, ...(parsed.classes ?? []).flatMap((c) => c.methods)].flatMap((f) => f.calls).filter((c) => /\[\]\./.test(c.name) || /^hats\./.test(c.name));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((c) => /\[\]\./.test(c.name)).every((c) => c.receiverIsElement === true)).toBe(true);
    expect(calls.some((c) => /\[\]\./.test(c.name))).toBe(true);
  });

  it("links no Tidy method from the caller", () => {
    const used = Object.keys(PROJECTS[lang]!).find((f) => /use/i.test(f))!;
    const links = (summary.symbolLinks ?? []).filter((l) => l.sourceFile === used && /\.(?:trim|tune)$/i.test(l.callName) && l.relation !== "reference");
    expect(links.map((l) => `${l.callName} -> ${l.targetSymbol}`)).toEqual([]);
  });
});
