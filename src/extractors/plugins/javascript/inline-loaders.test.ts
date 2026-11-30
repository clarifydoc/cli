import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

/** webpack inline loaders in an import specifier: the module is what follows the last `!`, without a `?query` (E-377). */
describe("inline-loader import specifiers", () => {
  it("links through both spellings and the require form, never to the decoy, and drops a loaders-only specifier", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cd-js-loader-"));
    const files: Record<string, string> = {
      "src/helper.js": "export function kickoff() { return 1 }\nexport const crest = 1\n",
      "src/decoy.js": "export function kickoff() { return 2 }\n",
      "src/logo.js": "export function paintLogo() { return 3 }\n",
      "src/index.js": `import { kickoff } from 'babel-loader!./helper'
import { crest } from '!!style-loader!css-loader?modules!./helper'
import 'raw-loader!'
const logo = require('url-loader!./logo')
import style from './club-style.css!text'
import './crest.css!'
kickoff()
logo.paintLogo()
console.log(crest, style)
`,
    };
    try {
      for (const [rel, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
        await writeFile(join(dir, "repo", rel), text);
      }
      await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
      const summary = await loadReportSummary(join(dir, "out"));
      const to = (name: string) => summary.symbolLinks.filter((l) => l.callName.endsWith(name)).map((l) => l.targetFile);
      expect(to("kickoff")).toEqual(expect.arrayContaining(["src/helper.js"]));
      expect(to("kickoff")).not.toContain("src/decoy.js");
      expect(to("paintLogo")).toContain("src/logo.js");
      const idx = JSON.parse(await (await import("fs/promises")).readFile(join(dir, "out", "src/index.js.json"), "utf8"));
      expect(idx.imports.map((i: { source: string }) => i.source)).toEqual(["./helper", "./helper", "./logo", "./club-style.css", "./crest.css"]);
      expect(idx.imports.some((i: { unused?: string[] }) => i.unused?.length)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
