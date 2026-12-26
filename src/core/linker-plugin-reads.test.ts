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
    "src/types/plugin-facts.ts": 'export const MANIFEST_FACTS = ["companionPairs"] as const;\nexport const LOADED_FACTS = ["nestedTypePaths"] as const;\nexport const CALL_FACTS = ["noOverloads"] as const;\nexport const MIXED_FACTS = { valueOut: ["index"], resultApplication: ["members"] } as const;',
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

const DOORS = 'import { manifestFor, pluginFor } from "../extractors/registry.js";\n';
const allow = { [`${LINKER}:manifestFor`]: "functions", [`${LINKER}:pluginFor`]: "functions" };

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
  });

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

  it("fails on a fact read off the plugin, through a variable too, and passes a function read off it", () => {
    for (const read of [
      "manifestFor(a.language)?.companionPairs;",
      "pluginFor(a.language)!.nestedTypePaths;",
      "if (a && !pluginFor(a.language)!.nestedTypePaths.length) go();",
      "pluginFor(a.language as Language)?.calls?.noOverloads;",
      "const plugin = a && manifestFor(a.language);\nif (plugin?.companionPairs) go();",
      "const calls = a ? pluginFor(a.language)?.calls : undefined;\nconst f = () => calls?.noOverloads;",
      "const { noOverloads } = pluginFor(a.language)?.calls ?? {};",
      "const callsOf = (file: string) => pluginFor(languageOf(file))?.calls;\ncallsOf(file)?.noOverloads;",
      "manifestFor(a.language)?.valueOut?.index;",
      "const applied = pluginFor(a.language)?.calls?.resultApplication;\napplied?.members.length;",
      "let plugin;\nif (a) { plugin = manifestFor(a.language); }\nplugin?.companionPairs;",
    ]) {
      const run = check(DOORS + read, { allow });
      expect(run.status, read).toBe(1);
      expect(run.report, read).toContain("off the plugin");
    }
    for (const read of [
      "manifestFor(a.language)?.resolveImport?.(file);",
      "manifestFor(a.language)?.valueOut?.takes(hop);",
      "const calls = pluginFor(a.language)?.calls;\ncalls?.overloadTypeKey?.(type);",
      "factsFor(a.language)?.companionPairs;",
      "const calls = pluginFor(a.language)?.calls;\nconst count = (calls: { noOverloads: number }) => calls.noOverloads;",
      "{ const plugin = pluginFor(a.language); plugin?.resolveImport; }\nconst plugin = { companionPairs: 1 };\nplugin.companionPairs;",
    ])
      expect(check(DOORS + read, { allow }).report, read).toBe("");
  });

  it("reads the lookup by the name the file gives it", () => {
    const run = check('import { manifestFor as clubOf, pluginFor } from "../extractors/registry.js";\nclubOf(a.language)?.companionPairs;', { allow });
    expect(run.report).toContain(`${LINKER}:2  read`);
  });

  it("fails on an allow-list entry nothing needs any more", () => {
    const run = check("export const clubs = 1;", { allow: { [`${LINKER}:manifestFor`]: "functions" } });
    expect(run.status).toBe(1);
    expect(run.report).toContain("nothing needs");
  });
});
