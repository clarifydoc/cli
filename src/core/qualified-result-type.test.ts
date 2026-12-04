import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/**
 * A declared result written with its package (`models.Label`) names the type of the directory the declaring file
 * imports — not a file of another language whose folder shares the last name (real-repo FP: a generated client's
 * Python `models/` folder tied with the Go package and the link was lost).
 */
const FILES: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "pkg/models/label.go": `package models

type Label map[string]string

func (l Label) Clone() Label { return l }
`,
  "client/py/league/models/_models.py": `class Label(_Model):
    """A club label."""
    name: str
`,
  "league/club/reader.go": `package club

import "example.com/league/pkg/models"

type Label map[string]string

type Reader interface {
	GetLabel() models.Label
}
`,
  "league/club/charges/use.go": `package charges

import "example.com/league/league/club"

func Copy(r club.Reader) { r.GetLabel().Clone() }
`,
};

describe("a result written with its package", () => {
  let dir = "";
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-qualified-result-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), text);
    }
    await analyze({ projectRoot: dir, outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("takes the type from the folder the import names, not a same-named folder of another language", () => {
    const hit = summary.symbolLinks.filter((l) => l.sourceSymbol === "Copy" && l.callName.endsWith(".Clone")).map((l) => `${l.targetFile}:${l.targetSymbol}`);
    expect(hit).toEqual(["pkg/models/label.go:Label.Clone"]);
  });

  it("still links across one language family (TypeScript naming a JavaScript module's class)", async () => {
    const d2 = await mkdtemp(join(tmpdir(), "cd-qualified-family-"));
    try {
      const files: Record<string, string> = {
        "models/club.js": "export class Club { rename() {} }\n",
        "svc/reader.ts": 'import * as models from "../models";\nexport interface Reader { get(): models.Club }\n',
        "svc/use.ts": 'import { Reader } from "./reader";\nexport function run(r: Reader) { r.get().rename(); }\n',
      };
      for (const [rel, text] of Object.entries(files)) {
        await mkdir(dirname(join(d2, rel)), { recursive: true });
        await writeFile(join(d2, rel), text);
      }
      await analyze({ projectRoot: d2, outputDir: join(d2, "out"), lsp: false, gitHistory: false });
      const s2 = await loadReportSummary(join(d2, "out"));
      const hit = s2.symbolLinks.filter((l) => l.callName.endsWith(".rename")).map((l) => l.targetFile);
      expect(hit).toEqual(["models/club.js"]);
    } finally {
      await rm(d2, { recursive: true, force: true });
    }
  });
});
