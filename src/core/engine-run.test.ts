import { existsSync } from "fs";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyze } from "./analyzer.js";
import { ENGINE_UNITS, runUnit, takeEngineDifferences } from "./engine-switch.js";
import { extractorStamp, loadManifest } from "./manifest.js";

/**
 * A run of the analysis with made-up units: `inspection`, called for every file, where an error costs the file and not
 * the run; `season`, called once; `programme`, called after the last step the run reports; and `poster`, called after
 * the manifest is written. `planted` names the one whose second implementation is wrong.
 */
const { state, count } = vi.hoisted(() => {
  const state = { planted: "", ran: [] as string[] };
  /** A call of a unit in a pass the analysis can do without. */
  const count = (run: typeof runUnit, unit: string, n: number): void => {
    try {
      const picked = run(unit, n, { ts: (i) => i, rust: (i) => (state.planted === unit ? i + 1 : i) });
      if (picked < 0) throw new Error(`no ${unit}`);
    } catch { /* goes on */ }
  };
  return { state, count };
});
vi.mock("./security-scanner.js", async (original) => {
  const real = await original<typeof import("./security-scanner.js")>();
  const scan = ([text, path, language]: Parameters<typeof real.scanSecurity>) => real.scanSecurity(text, path, language);
  return {
    ...real,
    scanSecurity: (...input: Parameters<typeof real.scanSecurity>) =>
      runUnit("inspection", input, {
        ts: (i) => { state.ran.push("ts"); return scan(i); },
        rust: (i) => { state.ran.push("rust"); return state.planted === "inspection" && i[1].endsWith("bay.ts") ? [{ severity: "low" } as never] : scan(i); },
      }),
  };
});
/** The readers of a file too (file-reader-trees.test.ts): `inspection` stands in what TypeScript does with one. */
vi.mock("./regex-file.js", async (original) => ({
  ...(await original<typeof import("./regex-file.js")>()),
  readEither: ((_file, _bytes, readTs) => readTs()) as typeof import("./regex-file.js").readEither,
}));
/** The linker has its own tests (linker-module.test.ts), and its module may not be built: with a watch TypeScript links. */
vi.mock("./link-chain.js", async (original) => {
  const real = await original<typeof import("./link-chain.js")>();
  return { ...real, linkChain: (...[input]: Parameters<typeof real.linkChain>) => real.linkChain(input, {}) };
});
/** So have the graph insights (graph-insights.test.ts), which are in the same module. */
vi.mock("./graph-insights.js", async (original) => {
  const real = await original<typeof import("./graph-insights.js")>();
  return { ...real, graphInsights: (...[input]: Parameters<typeof real.graphInsights>) => real.insightSteps(input, () => {}) };
});
vi.mock("./health-scorer.js", async (original) => {
  const real = await original<typeof import("./health-scorer.js")>();
  return {
    ...real,
    computeHealthScore: (...[input]: Parameters<typeof real.computeHealthScore>) => {
      count(runUnit, "season", input.analyses.length);
      return real.computeHealthScore(input);
    },
  };
});
vi.mock("./report-payload.js", async (original) => {
  const real = await original<typeof import("./report-payload.js")>();
  return {
    ...real,
    buildReportPayload: (...[summary]: Parameters<typeof real.buildReportPayload>) => {
      count(runUnit, "programme", summary.files.length);
      return real.buildReportPayload(summary);
    },
  };
});
vi.mock("./output-writer.js", async (original) => {
  const real = await original<typeof import("./output-writer.js")>();
  return {
    ...real,
    writeSummaryHead: (...input: Parameters<typeof real.writeSummaryHead>) => {
      count(runUnit, "poster", input[0].files.length);
      return real.writeSummaryHead(...input);
    },
  };
});

const UNITS = ["inspection", "season", "programme", "poster"];
/** The units with a module of their own, which may not be built. No file here is one that they read. */
const BUILT = Object.values(ENGINE_UNITS).map((unit) => ({ unit, asked: unit.require }));

describe("an analysis with units of two implementations", () => {
  let dir: string;
  const saved = process.env.CLARIFYDOC_ENGINE;
  const run = (out: string) => analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, out), lsp: false, incremental: true, gitHistory: false, onProgress: () => {} });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-engines-"));
    await mkdir(join(dir, "app", "src"), { recursive: true });
    await writeFile(join(dir, "app", "src", "garage.ts"), 'import { park } from "./bay.js";\nexport const open = () => park("Ada");\n');
    await writeFile(join(dir, "app", "src", "bay.ts"), "export function park(car: string) { return car; }\n");
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  beforeEach(() => {
    state.planted = "";
    state.ran = [];
    for (const unit of UNITS) ENGINE_UNITS[unit] = { description: "made up", default: "ts" };
    for (const { unit } of BUILT) delete unit.require;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    for (const { unit, asked } of BUILT) if (asked) unit.require = asked;
    for (const unit of UNITS) delete ENGINE_UNITS[unit];
    takeEngineDifferences();
    if (saved === undefined) delete process.env.CLARIFYDOC_ENGINE;
    else process.env.CLARIFYDOC_ENGINE = saved;
    vi.restoreAllMocks();
  });

  it("finishes when the two agree", async () => {
    process.env.CLARIFYDOC_ENGINE = "both";
    expect((await run("agree")).fileCount).toBe(2);
    expect(new Set(state.ran)).toEqual(new Set(["ts", "rust"]));
  });

  it.each(UNITS)("fails when %s differs, though the pass survives the error", async (planted) => {
    process.env.CLARIFYDOC_ENGINE = "both";
    state.planted = planted;
    await expect(run(planted)).rejects.toThrow(`the two engines differ in unit "${planted}"`);
    // No later run reuses what this one wrote.
    if (planted !== "poster") expect(existsSync(join(dir, planted, "manifest.json"))).toBe(false);
    // The next run is not told about this one's.
    state.planted = "";
    await expect(run(planted)).resolves.toMatchObject({ fileCount: 2 });
  }, 60_000);

  it("does not reuse under one setting what was written under the other", async () => {
    const calls = async () => {
      state.ran = [];
      await run("cache");
      return [...new Set(state.ran)];
    };
    expect(await calls()).toEqual(["ts"]);
    expect(await calls()).toEqual([]);
    process.env.CLARIFYDOC_ENGINE = "rust";
    expect(await calls()).toEqual(["rust"]);
    expect((await loadManifest(join(dir, "cache")))?.extractorVersion).toBe(extractorStamp());
    expect(await calls()).toEqual([]);
    process.env.CLARIFYDOC_ENGINE = "both";
    expect(await calls()).toEqual(["ts", "rust"]);
    // As its default, Rust is named by the stamp just the same.
    process.env.CLARIFYDOC_ENGINE = "ts";
    expect(await calls()).toEqual(["ts"]);
    delete process.env.CLARIFYDOC_ENGINE;
    for (const unit of Object.values(ENGINE_UNITS)) unit.default = "rust";
    expect(await calls()).toEqual(["rust"]);
  }, 60_000);
});
