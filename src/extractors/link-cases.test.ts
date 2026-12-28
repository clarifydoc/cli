import { readFileSync } from "node:fs";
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

  it("stop at the limits of `symbol-linker.ts`", () => {
    const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf-8");
    const limits = [...source("native/link/link-core/src/basics/limits.rs").matchAll(/^pub\(crate\) const (\w+): (?:usize|[ui]\d+) = ([^;]+);/gm)];
    expect(limits.length).toBeGreaterThan(2);
    const linker = source("src/core/symbol-linker.ts");
    const inTypeScript = (name: string) => linker.match(new RegExp(`^(?:export )?const ${name} = ([^;]+);`, "m"))?.[1];
    expect(limits.map(([, name, limit]) => [name, limit])).toEqual(limits.map(([, name]) => [name, inTypeScript(name)]));
  });
});
