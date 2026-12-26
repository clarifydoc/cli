import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "./files-testkit.js";

const scripts = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
const script = join(scripts, "check-linker-plugin-reads.mjs");
interface Reads {
  problems: string[];
}
const { linkerPluginReads } = (await import(/* @vite-ignore */ pathToFileURL(script).href)) as { linkerPluginReads: (root: string, allow: object) => Reads };
const { allowList } = (await import(/* @vite-ignore */ pathToFileURL(join(scripts, "lib", "allow-list.mjs")).href)) as { allowList: (path: string) => object };
const LINKER = "src/core/symbol-linker.ts";

/**
 * Runs the check over a tree holding a linker of `source` and what else `files` names; its report, empty where nothing is wrong. The
 * linker reads each function the tree's lists name in a file of its own, so that no list names one nothing reads.
 */
function check(source: string, { allow = {}, files = {} }: { allow?: Record<string, string>; files?: Record<string, string> } = {}): { report: string; count: number } {
  const root = tempTree("linker-plugin-reads-", {
    [LINKER]: `${source}\nimport "./calls.js";`,
    "src/core/calls.ts": 'import { hooksFor } from "./plugin-facts.js";\nhooksFor(l)!.resolveImport!(a);\nhooksFor(l)?.childModules?.(a);\nhooksFor(l)?.calls?.overloadTypeKey?.(a);',
    "src/extractors/registry.ts": "",
    "src/types/language-plugin.ts": "",
    "src/types/plugin-facts.ts": 'import type { LanguagePluginManifest } from "./language-plugin.js";\nexport const MANIFEST_HOOKS = ["resolveImport", "childModules"] as const;\nexport const CALL_HOOKS = ["overloadTypeKey"] as const;',
    ...files,
    "allow.json": JSON.stringify(allow),
  });
  const { problems } = linkerPluginReads(root, allowList(join(root, "allow.json")));
  return { report: problems.join("\n"), count: problems.length };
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
      expect(run.report, source).toContain(`${LINKER}:1  import`);
    }
    expect(check('import type { FragmentClaim } from "../extractors/registry.js";\nimport { type FragmentClaim as Claim } from "../extractors/registry.js";').count).toBe(0);
    expect(check('import { CLUB_LANGUAGES } from "../extractors/registry.js";', { allow: { [`${LINKER}:CLUB_LANGUAGES`]: "asked after the linker" } }).count).toBe(0);
  }, 60_000);

  it("follows what the linker imports inside core, and stops at the table", () => {
    const files = {
      "src/core/clubs.ts": 'import { bays } from "./bays.js";',
      "src/core/bays.ts": 'import { CLUB_LANGUAGES } from "../extractors/registry.js";',
      "src/core/plugin-facts.ts": 'import { manifestFor } from "../extractors/registry.js";',
      "src/core/kits.ts": 'import { CLUB_LANGUAGES } from "../extractors/registry.js";',
    };
    const run = check('import { clubs } from "./clubs.js";\nimport { factsFor } from "./plugin-facts.js";\nimport type { Kit } from "./kits.js";', { files });
    expect(run.report).toContain("src/core/bays.ts:1  import");
    expect(run.count).toBe(1);
  });

  it("fails on the type of a whole plugin, which the types of the table's own lookups are not", () => {
    for (const source of [
      'import type { LanguagePluginManifest } from "../types/language-plugin.js";',
      'import { type LanguagePluginManifest as Club } from "../types/language-plugin.js";',
      'import type * as plugins from "../types/language-plugin.js";',
    ]) {
      const run = check(source);
      expect(run.report, source).toContain(`${LINKER}:1  type`);
    }
    expect(check('import type { PackageRoot } from "../types/language-plugin.js";\nimport type { ManifestHooks } from "../types/plugin-facts.js";').report).toBe("");
    expect(check('import type { LanguagePluginManifest } from "../types/language-plugin.js";', { allow: { [`${LINKER}:LanguagePluginManifest`]: "asked after the linker" } }).report).toBe("");
  }, 60_000);

  const DOOR = 'import { factsFor, hooksFor } from "./plugin-facts.js";\n';

  it("fails where a function of a plugin is asked whether it is there, however that is written", () => {
    for (const source of [
      "if (hooksFor(l)?.resolveImport) kickOff();",
      "const has = !hooksFor(l)!.calls!.overloadTypeKey;",
      "const has = late && !!hooksFor(l)?.resolveImport;",
      "const has = hooksFor(l)?.resolveImport !== undefined;",
      'const has = typeof hooksFor(l)?.resolveImport === "function";',
      "const key = hooksFor(l)?.calls?.overloadTypeKey ?? ((t) => t);",
      "const club = hooksFor(l)?.resolveImport ? 1 : 2;",
      "const has = !hooksFor(l)?.structuralMatch;",
      // kept in a constant first
      "const calls = hooksFor(l)?.calls;\nif (!calls) kickOff();",
      "const calls = hooksFor(l)?.calls;\nconst key = calls?.overloadTypeKey;\nif (key) kickOff();",
      "const resolve = late ? hooksFor(l)?.resolveImport : undefined;\nif (resolve) kickOff();",
      "const { resolveImport: resolve } = hooksFor(l)!;\nif (resolve) kickOff();",
      // out of a function, or handed in under its own name
      "const callsOf = (file) => hooksFor(at.get(file))?.calls;\nif (callsOf(file)) kickOff();",
      "function callsOf(file) {\n  return hooksFor(at.get(file))?.calls;\n}\nif (!callsOf(file)?.overloadTypeKey) kickOff();",
      "const passes = (hooks) => !!hooks.resolveImport;",
    ]) {
      const run = check(DOOR + source);
      expect(run.report, source).toContain("  presence  ");
      expect(run.count, source).toBe(1);
    }
    const asked = check(`${DOOR}const has = "resolveImport" in hooksFor(l)!;`);
    expect(asked.report).toContain(`${LINKER}:2  in  \`resolveImport\``);
  }, 60_000);

  it("follows a parameter typed by the functions of a plugin", () => {
    const typed = 'import type { CallHooks } from "../types/plugin-facts.js";\ntype KeyHook = NonNullable<CallHooks["overloadTypeKey"]>;\n';
    for (const source of ["function kickOff(rules: CallHooks | undefined) {\n  if (rules) start();\n}", "const kickOff = (key?: KeyHook) => (key ? start() : 0);"]) expect(check(typed + source).report, source).toContain("  presence  ");
    expect(check(`${typed}function kickOff(rules: CallHooks) {\n  start(rules.overloadTypeKey!("club"));\n}\nif (rules) start();`).report).toBe("");
  }, 60_000);

  it("fails where two functions of plugins are compared, or one is a key", () => {
    const calls = `${DOOR}const callsOf = (file) => hooksFor(at.get(file))?.calls;\n`;
    for (const source of ["const same = callsOf(a) === callsOf(b);", "const calls = callsOf(a);\nconst known = typed.get(calls);", "typed.set(callsOf(a)!.overloadTypeKey!, 1);", "if (seen.has(callsOf(a))) kickOff();"]) {
      const run = check(calls + source);
      expect(run.report, source).toContain("  identity  `");
    }
    const run = check(`${calls}const known = typed.get(at.get(a).language) ?? kits.get(callsOf(a)!.overloadTypeKey!("club"));\nkickOff(callsOf(a)!);`);
    expect(run.report).toBe("");
  }, 60_000);

  it("fails on a function no list names, and on a listed one no file of the linker reads", () => {
    for (const source of ["hooksFor(l)!.kickOffAt!(club);", "const calls = hooksFor(l)?.calls;\ncalls?.kickOffAt?.(club);", "const { kickOffAt: at } = hooksFor(l)!;\nat!(club);"]) {
      const run = check(DOOR + source);
      expect(run.report, source).toContain("  list  `kickOffAt`");
      expect(run.count, source).toBe(1);
    }
    const lists = 'import type { LanguagePluginManifest } from "./language-plugin.js";\nexport const MANIFEST_HOOKS = ["resolveImport", "childModules", "kickOffAt"] as const;\nexport const CALL_HOOKS = ["overloadTypeKey"] as const;\nexport const NESTED_HOOKS = {\n  structuralMatch: ["typeKey"],\n};';
    // The flag of a function is no read of it, and a name inside a member counts off a plugin only.
    const source = `${DOOR}const has = factsFor(l)?.has.kickOffAt;\nclub.typeKey(a);\n`;
    const run = check(source, { files: { "src/types/plugin-facts.ts": lists } });
    expect(run.report).toContain("src/types/plugin-facts.ts:2  list  `kickOffAt`");
    expect(run.report).toContain("src/types/plugin-facts.ts:5  list  `typeKey`");
    expect(run.count).toBe(2);
    const read = check(`${source}hooksFor(l)!.structuralMatch!.typeKey(a);`, { files: { "src/types/plugin-facts.ts": lists }, allow: { "src/types/plugin-facts.ts:list kickOffAt": "called by the registry" } });
    expect(read.report).toBe("");
  }, 60_000);

  it("fails on a second lookup of a plugin", () => {
    for (const name of ["manifestFor", "pluginFor"]) expect(check(`import { factsFor, ${name} } from "./plugin-facts.js";`).report, name).toContain(`${LINKER}:1  door  \`${name}\``);
  }, 60_000);

  it("takes the flag of the table, and a call that answers undefined where there is no function", () => {
    const run = check(`${DOOR}
      if (factsFor(l)?.has.resolveImport && !hooksFor(l)!.resolveImport!(a)) kickOff();
      const to = hooksFor(l)?.resolveImport?.(a, b) ?? hooksFor(l)?.calls?.overloadTypeKey?.(a);
      const has = !!factsFor(l)?.has.resolveImport;
      const key = has ? hooksFor(l)!.calls!.overloadTypeKey! : undefined;
      const calls = has ? hooksFor(l)!.calls! : undefined;
      if (late && !calls!.overloadTypeKey!(a)) kickOff();
      if (!hooksFor(l)) kickOff();
      if (key!(a) === undefined || "clubs" in at) kickOff();
    `);
    expect(run.report).toBe("");
  }, 60_000);

  it("fails on an allow-list entry nothing needs any more, and on one without a reason", () => {
    const run = check("export const clubs = 1;", { allow: { [`${LINKER}:manifestFor`]: "functions" } });
    expect(run.report).toContain("nothing needs");
    const bare = check('import { manifestFor } from "../extractors/registry.js";', { allow: { [`${LINKER}:manifestFor`]: "" } });
    expect(bare.report).toContain(`${LINKER}:1  import`);
  });
});
