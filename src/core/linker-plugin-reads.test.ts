import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "./files-testkit.js";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-linker-plugin-reads.mjs");
const LINKER = "src/core/symbol-linker.ts";

/** Runs the check over a tree holding a linker of `source` and what else `files` names; its exit status and report. */
function check(source: string, { allow = {}, files = {} }: { allow?: Record<string, string>; files?: Record<string, string> } = {}): { status: number | null; report: string } {
  const root = tempTree("linker-plugin-reads-", {
    [LINKER]: source,
    "src/extractors/registry.ts": "",
    "src/types/language-plugin.ts": "",
    "src/types/plugin-facts.ts": 'import type { LanguagePluginManifest } from "./language-plugin.js";\nexport const MANIFEST_HOOKS = ["resolveImport", "childModules"] as const;\nexport const CALL_HOOKS = ["overloadTypeKey"] as const;',
    ...files,
    "allow.json": JSON.stringify(allow),
  });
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

  const DOOR = 'import { factsFor, pluginFor } from "./plugin-facts.js";\n';

  it("fails where a function of a plugin is asked whether it is there, however that is written", () => {
    for (const source of [
      "if (pluginFor(l)?.resolveImport) kickOff();",
      "const has = !pluginFor(l)!.calls!.overloadTypeKey;",
      "const has = late && !!pluginFor(l)?.resolveImport;",
      "const has = pluginFor(l)?.resolveImport !== undefined;",
      'const has = typeof pluginFor(l)?.resolveImport === "function";',
      "const key = pluginFor(l)?.calls?.overloadTypeKey ?? ((t) => t);",
      "const club = pluginFor(l)?.resolveImport ? 1 : 2;",
      "const has = !pluginFor(l)?.structuralMatch;",
      // kept in a constant first
      "const calls = pluginFor(l)?.calls;\nif (!calls) kickOff();",
      "const calls = pluginFor(l)?.calls;\nconst key = calls?.overloadTypeKey;\nif (key) kickOff();",
      "const resolve = late ? pluginFor(l)?.resolveImport : undefined;\nif (resolve) kickOff();",
      "const { resolveImport: resolve } = pluginFor(l)!;\nif (resolve) kickOff();",
      // out of a function, or handed in under its own name
      "const callsOf = (file) => pluginFor(at.get(file))?.calls;\nif (callsOf(file)) kickOff();",
      "function callsOf(file) {\n  return pluginFor(at.get(file))?.calls;\n}\nif (!callsOf(file)?.overloadTypeKey) kickOff();",
      "const passes = (hooks) => !!hooks.resolveImport;",
    ]) {
      const run = check(DOOR + source);
      expect(run.status, source).toBe(1);
      expect(run.report, source).toContain("  presence  ");
      expect(run.report, source).toContain("1 problem(s)");
    }
    const asked = check(`${DOOR}const has = "resolveImport" in pluginFor(l)!;`);
    expect(asked.report).toContain(`${LINKER}:2  in  \`resolveImport\``);
  }, 60_000);

  it("follows a parameter typed by the functions of a plugin", () => {
    const typed = 'import type { CallHooks } from "../types/plugin-facts.js";\ntype KeyHook = NonNullable<CallHooks["overloadTypeKey"]>;\n';
    for (const source of ["function kickOff(rules: CallHooks | undefined) {\n  if (rules) start();\n}", "const kickOff = (key?: KeyHook) => (key ? start() : 0);"]) expect(check(typed + source).report, source).toContain("  presence  ");
    expect(check(`${typed}function kickOff(rules: CallHooks) {\n  start(rules.overloadTypeKey!("club"));\n}\nif (rules) start();`).report).toBe("");
  }, 60_000);

  it("fails where two functions of plugins are compared, or one is a key", () => {
    const calls = `${DOOR}const callsOf = (file) => pluginFor(at.get(file))?.calls;\n`;
    for (const source of ["const same = callsOf(a) === callsOf(b);", "const calls = callsOf(a);\nconst known = typed.get(calls);", "typed.set(callsOf(a)!.overloadTypeKey!, 1);", "if (seen.has(callsOf(a))) kickOff();"]) {
      const run = check(calls + source);
      expect(run.status, source).toBe(1);
      expect(run.report, source).toContain("  identity  `");
    }
    const run = check(`${calls}const known = typed.get(at.get(a).language) ?? kits.get(callsOf(a)!.overloadTypeKey!("club"));\nkickOff(callsOf(a)!);`);
    expect(run.report).toBe("");
  }, 60_000);

  it("takes the flag of the table, and a call that answers undefined where there is no function", () => {
    const run = check(`${DOOR}
      if (factsFor(l)?.has.resolveImport && !pluginFor(l)!.resolveImport!(a)) kickOff();
      const to = pluginFor(l)?.resolveImport?.(a, b) ?? pluginFor(l)?.calls?.overloadTypeKey?.(a);
      const has = !!factsFor(l)?.has.resolveImport;
      const key = has ? pluginFor(l)!.calls!.overloadTypeKey! : undefined;
      const calls = has ? pluginFor(l)!.calls! : undefined;
      if (late && !calls!.overloadTypeKey!(a)) kickOff();
      if (!pluginFor(l)) kickOff();
      if (key!(a) === undefined || "clubs" in at) kickOff();
    `);
    expect(run.report).toBe("");
  }, 60_000);

  it("fails on an allow-list entry nothing needs any more, and on one without a reason", () => {
    const run = check("export const clubs = 1;", { allow: { [`${LINKER}:manifestFor`]: "functions" } });
    expect(run.status).toBe(1);
    expect(run.report).toContain("nothing needs");
    const bare = check('import { manifestFor } from "../extractors/registry.js";', { allow: { [`${LINKER}:manifestFor`]: "" } });
    expect(bare.status).toBe(1);
    expect(bare.report).toContain(`${LINKER}:1  import`);
  });
});
