import { readdirSync, readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import * as importDirectories from "../core/import-directories.js";
import * as importIndex from "../core/import-index.js";
import * as facts from "../core/plugin-facts.js";
import * as components from "./plugins/javascript/dispatch.js";
import * as propValues from "./plugins/javascript/vuex.js";
import * as pathUtils from "./plugins/shared/path-utils.js";
import * as reachability from "./plugins/shared/reachability-kit.js";
import * as registry from "./registry.js";
import * as linkScoring from "./shared/link-scoring.js";
import * as lists from "../types/plugin-facts.js";

const script = new URL("../../native/link/link-plugins/tests/answers.mjs", import.meta.url).href;
interface AnswerFile {
  path: string;
  written: string;
  committed: string;
}

/**
 * The crates of native/link are ported from the functions here, and their tests ask the same questions. Their answers are
 * in `cases.json`, the hooks of every language in `plugins.json`; here the functions say whether those still hold.
 */
describe("the answers of the ported functions", () => {
  it("are those of these functions", async () => {
    const { answerFiles } = (await import(/* @vite-ignore */ script)) as { answerFiles: (ts: object) => Promise<AnswerFile[]> };
    const files = await answerFiles({ registry, facts, lists, linkScoring, pathUtils, reachability, importIndex, importDirectories, components, propValues });
    expect(files.length).toBeGreaterThan(3);
    // A file is stale after a change of a plugin's hooks, of a ported function or of its questions: run
    // `node native/link/link-plugins/tests/answers.mjs`, then `node scripts/check-rust.mjs` with what it wrote.
    const stale = files.filter(({ written, committed }) => written !== committed);
    expect(stale.map(({ path }) => path.slice(path.lastIndexOf("native")))).toEqual([]);
  });

  it("read the endings of scripts as `link-scoring.ts` does", () => {
    const rust = readFileSync(new URL("../../native/link/link-shared/src/file_path_map.rs", import.meta.url), "utf-8");
    const inRust = (name: string) => rust.split(`fn ${name}()`)[1]?.match(/js_regex!\(r"([^"]*)"\)/)?.[1];
    const { COMPILED_EXTENSION, ALIASED_EXTENSION } = linkScoring;
    expect([inRust("compiled_extension"), inRust("aliased_extension")]).toEqual([COMPILED_EXTENSION.source, ALIASED_EXTENSION.source]);
    expect(COMPILED_EXTENSION.flags + ALIASED_EXTENSION.flags).toBe("");
  });

  it("stop at the limits of `symbol-linker.ts` and `value-flow.ts`", () => {
    const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf-8");
    const linker = source("src/core/symbol-linker.ts") + source("src/core/value-flow.ts");
    const inTypeScript = new Map([...linker.matchAll(/^(?:export )?const (\w+) = (\d[\d_]*);/gm)].map(([, name, limit]) => [name, limit]));
    // Wherever a constant stands in the ported linker, one that has the name of a limit there is that limit.
    const core = "native/link/link-core/src";
    const files = readdirSync(new URL(`../../${core}`, import.meta.url), { recursive: true, encoding: "utf-8" }).filter((file) => file.endsWith(".rs"));
    const constants = files.flatMap((file) =>
      [...source(`${core}/${file}`).matchAll(/\bconst (\w+): (?:usize|[ui]\d+) = ([^;]+);/g)].map(([, name, limit]) => ({ name, limit, file })),
    );
    const limits = constants.filter(({ name }) => inTypeScript.has(name));
    // Fewer than these: a limit has another name on one side, and nothing compares it any more.
    expect(limits.length).toBeGreaterThanOrEqual(17);
    expect(limits).toEqual(limits.map((limit) => ({ ...limit, limit: inTypeScript.get(limit.name) })));
  });
});
