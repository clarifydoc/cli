import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-linker-plugin-reads.mjs");
const LINKER = "src/core/symbol-linker.ts";

/** Runs the check over a tree holding a linker of `source` and what else `files` names; its exit status and report. */
function check(source: string, { allow = {}, files = {} }: { allow?: Record<string, string>; files?: Record<string, string> } = {}): { status: number | null; report: string } {
  const root = mkdtempSync(join(tmpdir(), "linker-plugin-reads-"));
  const all: Record<string, string> = {
    [LINKER]: source,
    "src/extractors/registry.ts": "",
    "src/types/language-plugin.ts": "",
    "src/types/plugin-facts.ts": 'import type { LanguagePluginManifest } from "./language-plugin.js";',
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  writeFileSync(join(root, "allow.json"), JSON.stringify(allow));
  const run = spawnSync("node", [script, root, join(root, "allow.json")], { encoding: "utf8" });
  return { status: run.status, report: run.stderr };
}

describe("check-linker-plugin-reads", () => {
  it("passes on the sources as they are", () => {
    expect(execFileSync("node", [script], { encoding: "utf8" })).toContain("all through the table");
  }, 60_000);

  it("fails on an import from the registry nothing excuses, however it is spelled", () => {
    for (const source of [
      'import { CLUB_LANGUAGES } from "../extractors/registry.js";',
      'import * as registry from "../extractors/registry.js";',
      'export { CLUB_LANGUAGES } from "../extractors/registry.js";',
      'const registry = await import("../extractors/registry.js");',
    ]) {
      const run = check(source);
      expect(run.status, source).toBe(1);
      expect(run.report, source).toContain(`${LINKER}:1  import`);
    }
    expect(check('import type { FragmentClaim } from "../extractors/registry.js";\nimport { type FragmentClaim as Claim } from "../extractors/registry.js";').status).toBe(0);
    expect(check('import { CLUB_LANGUAGES } from "../extractors/registry.js";', { allow: { [`${LINKER}:CLUB_LANGUAGES`]: "asked after the linker" } }).status).toBe(0);
  }, 60_000);

  it("follows what the linker imports inside core, and stops at the table", () => {
    const files = {
      "src/core/clubs.ts": 'import { bays } from "./bays.js";',
      "src/core/bays.ts": 'import { CLUB_LANGUAGES } from "../extractors/registry.js";',
      "src/core/plugin-facts.ts": 'import { manifestFor } from "../extractors/registry.js";',
      "src/core/kits.ts": 'import { CLUB_LANGUAGES } from "../extractors/registry.js";',
    };
    const run = check('import { clubs } from "./clubs.js";\nimport { factsFor } from "./plugin-facts.js";\nimport type { Kit } from "./kits.js";', { files });
    expect(run.status).toBe(1);
    expect(run.report).toContain("src/core/bays.ts:1  import");
    expect(run.report).toContain("1 problem(s)");
  });

  it("fails on the type of a whole plugin, which the types of the table's own lookups are not", () => {
    for (const source of [
      'import type { LanguagePluginManifest } from "../types/language-plugin.js";',
      'import { type LanguagePluginManifest as Club } from "../types/language-plugin.js";',
      'import type * as plugins from "../types/language-plugin.js";',
    ]) {
      const run = check(source);
      expect(run.status, source).toBe(1);
      expect(run.report, source).toContain(`${LINKER}:1  type`);
    }
    expect(check('import type { PackageRoot } from "../types/language-plugin.js";\nimport type { ManifestHooks } from "../types/plugin-facts.js";').report).toBe("");
    expect(check('import type { LanguagePluginManifest } from "../types/language-plugin.js";', { allow: { [`${LINKER}:LanguagePluginManifest`]: "asked after the linker" } }).report).toBe("");
  }, 60_000);

  it("fails on an allow-list entry nothing needs any more", () => {
    const run = check("export const clubs = 1;", { allow: { [`${LINKER}:manifestFor`]: "functions" } });
    expect(run.status).toBe(1);
    expect(run.report).toContain("nothing needs");
  });
});
