/** The graph insights in Rust are those of TypeScript, and a project whose module fails gets those of TypeScript. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Confidence, FileReference, LinkInfo, SymbolLink } from "../types/analysis.js";
import { takeEngineDifferences } from "./engine-switch.js";
import { graphInsights, insightSteps, type GraphInput } from "./graph-insights.js";
import { insightsWithModule } from "./graph-module.js";
import { hasNativeModule } from "./native-module.js";

afterEach(() => {
  vi.unstubAllEnvs();
  takeEngineDifferences();
});

/** Numbers that a seed decides. */
function dice(seed: number): { below(count: number): number; often(share: number): boolean; pick<T>(list: readonly T[]): T } {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (count: number): number => Math.floor(next() * count);
  return { below, often: (share) => next() < share, pick: (list) => list[below(list.length)]! };
}

/** Names that an object lists by their number, that UTF-8 sorts otherwise than UTF-16, and that every object has. */
const ODD = ["7", "10", "0", "007", "4294967294", "4294967295", "-1", "1.5", "constructor", "toString", "valueOf", "squad/Müller.ts", "squad/\u{1F3C6}.ts", "squad/\uFF5E.ts", "squad/é.ts", 'pit/"stop".ts', "pit/a\\b.ts", "pit::stop", ""];
const REASONS = ["imports", "import (alias)", "calls • stop()", "same package", ""];
const SYMBOLS = ["kick", "Club.kick", "stop::kick", "Größe", "toString", "7", "kick()"];

function graphOf(seed: number, size: number): GraphInput {
  const { below, often, pick } = dice(seed);
  const odd = often(0.5) ? 0.3 : 0;
  const all = [...new Set(Array.from({ length: size + below(4) }, (_, at) => (often(odd) ? pick(ODD) : `${pick(["squad", "pit", "Pit"])}/${pick(["match", "car", "Club"])}${at}.ts`)))];
  // A file that is in a graph need not be an analyzed one.
  const paths = all.slice(0, size);
  const clubs = 1 + below(Math.min(8, 1 + size / 3));
  const partner = (from: number): string => {
    const at = below(all.length);
    return often(0.8) ? all[at - (at % clubs) + (from % clubs)] ?? all[at]! : all[at]!;
  };
  /** From, to: some with a hub that many go to. */
  const pairs = (count: number): Array<[string, string]> =>
    all.length === 0 ? [] : Array.from({ length: count }, () => {
      const from = below(all.length);
      return [all[from]!, often(0.15) ? all[0]! : partner(from)];
    });
  const dense = pick([0, 0.5, 1, 1, 2, 2, 4, 8]);
  const linkGraph = pairs(Math.round(size * dense)).map(([source, target]): LinkInfo => {
    const confidence = pick<Confidence | undefined>([undefined, "EXTRACTED", "EXTRACTED", "INFERRED", "AMBIGUOUS"]);
    return { source, target, proximity: pick([1, 1, 2, 3]), reason: pick(REASONS), calls: [], ...(confidence || often(0.5) ? { confidence } : {}) } as LinkInfo;
  });
  const componentGraph: Record<string, string[]> = {};
  for (const path of all) if (often(0.7)) componentGraph[path] = [];
  for (const [source, target] of often(0.5) ? linkGraph.map((link): [string, string] => [link.source, link.target]) : pairs(Math.round(size * dense))) {
    const targets = (Object.hasOwn(componentGraph, source) ? componentGraph[source] : (componentGraph[source] = []))!;
    if (often(0.1) || !targets.includes(target)) targets.push(target);
  }
  const fileReferences: Record<string, FileReference[]> = {};
  for (const [source, target] of pairs(often(0.4) ? below(6) : 0)) {
    const from = often(0.5) ? `Dockerfile${below(3)}` : source;
    const list = (Object.hasOwn(fileReferences, from) ? fileReferences[from] : (fileReferences[from] = []))!;
    list.push({ to: often(0.2) ? "garage.env" : target, construct: pick(["copy", "run", "prerequisite"]), resolved: often(0.8) });
  }
  const symbolLinks = pairs(Math.round(size * pick([0, 1, 3]))).map(
    ([sourceFile, targetFile]) =>
      ({ sourceFile, sourceLine: 1 + below(4), targetFile, targetSymbol: pick(SYMBOLS), ...(often(0.1) ? { navigational: true } : {}) }) as SymbolLink,
  );
  return {
    files: paths.map((path) => ({ path, lineCount: often(0.9) ? below(400) : undefined })),
    linkGraph, componentGraph, symbolLinks,
    fileReferences: often(0.2) ? undefined : fileReferences,
  };
}

/** What both give for it, as texts: a text shows the order of the keys and the last digit of a number. */
function both(input: GraphInput): [string, string] {
  const before = JSON.stringify(input);
  const texts = [insightSteps, insightsWithModule].map((run) => JSON.stringify(run(input, () => {}), (_, value: unknown) => (value === undefined ? "none" : value)));
  expect(JSON.stringify(input)).toBe(before);
  return texts as [string, string];
}

describe.skipIf(!hasNativeModule("linker"))("the graph insights in Rust", () => {
  it.each([
    ["no more than one file", 60, () => 1],
    ["a few files", 2400, (n: number) => 2 + (n % 13)],
    ["some dozens", 500, (n: number) => 20 + (n % 60)],
    ["hundreds", 40, (n: number) => 200 + 10 * n],
    ["more than the bridges are looked for in", 6, (n: number) => 1001 + 100 * n],
  ])("are those of TypeScript for graphs of %s", (_, count, size) => {
    for (let n = 0; n < count; n++) {
      const [ts, rust] = both(graphOf(n * 7919 + size(n), n % 10 === 9 && count === 60 ? 0 : size(n)));
      expect(rust, `graph ${n}`).toBe(ts);
    }
  }, 120_000);

  /** Clubs of six files that all name each other, and files alone up to `count`; the first of each club names one of each of the next two. */
  function league(count: number, clubs: number): GraphInput {
    const paths = Array.from({ length: count }, (_, at) => `league/${String((at * 7919) % count).padStart(4, "0")}.ts`);
    const pairs: Array<[number, number]> = [];
    for (let club = 0; club < clubs; club++) {
      for (let a = 0; a < 6; a++) for (let b = 0; b < a; b++) pairs.push([club * 6 + a, club * 6 + b]);
      for (const next of [1, 2]) pairs.push([club * 6, ((club + next) % clubs) * 6 + next]);
    }
    const componentGraph: Record<string, string[]> = {};
    for (const [from, to] of pairs) (componentGraph[paths[from]!] ??= []).push(paths[to]!);
    return {
      files: paths.map((path) => ({ path, lineCount: 10 })),
      linkGraph: pairs.map(([from, to]) => ({ source: paths[from]!, target: paths[to]!, proximity: 1, reason: "imports", calls: [] })),
      componentGraph, symbolLinks: [],
    };
  }

  it("change their way above 1000 and above 5000 files, as TypeScript does", () => {
    const at = (count: number) => {
      const [ts, rust] = both(league(count, 5));
      expect(rust, `${count} files`).toBe(ts);
      const { communities, suggestedQuestions } = JSON.parse(rust) as ReturnType<typeof insightSteps>;
      return { communities: Object.keys(communities).length, bridges: suggestedQuestions.filter(({ type }) => type === "bridge-node").map(({ why }) => /\((.*?)\)/.exec(why)![1]) };
    };
    // Up to 1000 files a bridge is what most paths lead over, behind that what most links meet: a whole number.
    expect(at(1000).bridges).not.toEqual(at(1001).bridges);
    expect(at(1001)).toEqual({ communities: 5 + 1001 - 30, bridges: ["7.000", "7.000", "7.000"] });
    // Behind 5000 files there are no communities, and no bridge between them.
    expect(at(5000)).toEqual({ communities: 5 + 5000 - 30, bridges: ["7.000", "7.000", "7.000"] });
    expect(at(5001)).toEqual({ communities: 0, bridges: [] });
  });

  it("leave a community whole that is too large and has no parts, as TypeScript does", () => {
    // More than ten files are too many here. Graphs above have such communities that come apart.
    for (const count of [10, 11, 12, 40]) {
      const paths = Array.from({ length: count }, (_, at) => `club${at}.ts`);
      const linkGraph = paths.slice(1).map((source): LinkInfo => ({ source, target: paths[0]!, proximity: 1, reason: "imports", calls: [] }));
      const [ts, rust] = both({ files: paths.map((path) => ({ path })), linkGraph, componentGraph: {}, symbolLinks: [] });
      expect(rust, `${count} files`).toBe(ts);
      expect((JSON.parse(rust) as ReturnType<typeof insightSteps>).communities).toEqual({ 0: paths.sort() });
    }
  });

  it.each([
    ["club", "home::goal", "club::home", "goal"],
    ["club", ":kick", "club:", "kick"],
  ])("count a place once for %s, %s and %s, %s, as TypeScript does", (file, symbol, other, otherSymbol) => {
    const use = (targetFile: string, targetSymbol: string) => ({ sourceFile: "car.ts", sourceLine: 1, targetFile, targetSymbol }) as SymbolLink;
    const uses = [use(file, symbol), use(other, otherSymbol)];
    for (const symbolLinks of [uses, [...uses].reverse()]) {
      const [ts, rust] = both({ files: [file, other, "car.ts"].map((path) => ({ path })), linkGraph: [], componentGraph: { "car.ts": [file, other] }, symbolLinks });
      expect(rust).toBe(ts);
      const { blastRadius } = JSON.parse(rust) as ReturnType<typeof insightSteps>;
      const usedBy = (path: string) => blastRadius.find((row) => row.filePath === path)!.exportedSymbols.map((used) => used.usedByCount);
      expect(symbolLinks.map((link) => usedBy(link.targetFile))).toEqual([[1], [0]]);
    }
  });

  it("know a file of the name __proto__ as TypeScript does", () => {
    // An object that was read from JSON has the name as a key of its own.
    const componentGraph = JSON.parse('{"__proto__": ["club.ts"], "club.ts": ["__proto__"]}') as Record<string, string[]>;
    const copy: FileReference = { to: "pit.ts", construct: "copy", resolved: true };
    const fileReferences = JSON.parse(`{"__proto__": [${JSON.stringify(copy)}], "club.ts": [${JSON.stringify(copy)}]}`) as Record<string, FileReference[]>;
    const [ts, rust] = both({ files: [{ path: "__proto__" }, { path: "club.ts" }], linkGraph: [], componentGraph, symbolLinks: [], fileReferences });
    expect(rust).toBe(ts);
  });
});

describe("graphInsights", () => {
  const input = (): GraphInput => ({
    files: [{ path: "club.ts", lineCount: 3 }, { path: "car.ts" }],
    linkGraph: [{ source: "club.ts", target: "car.ts", proximity: 1, reason: "imports", calls: [] }],
    componentGraph: { "club.ts": ["car.ts"], "car.ts": [] },
    symbolLinks: [],
  });
  const run = (own: GraphInput, engine: string) => {
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    const [said, warnings]: [string[], string[]] = [[], []];
    return { insights: graphInsights(own, (message) => said.push(message), (message) => warnings.push(message)), said, warnings };
  };
  const STATUS = ["Detecting communities...", "Computing topology insights...", "Computing blast radius and health score..."];

  it("says each step once, in TypeScript", () => {
    expect(run(input(), "ts")).toMatchObject({ said: STATUS, warnings: [], insights: { godNodes: [{ degree: 1 }, { degree: 1 }] } });
  });

  it.skipIf(!hasNativeModule("linker"))("says each step once in Rust, where both run, and where Rust fails", () => {
    const { insights } = run(input(), "ts");
    for (const engine of ["rust", "both"]) expect(run(input(), engine)).toEqual({ said: STATUS, warnings: [], insights });
    const odd = input();
    odd.symbolLinks = [{ sourceFile: "club.ts", sourceLine: 1.5, targetFile: "car.ts", targetSymbol: "start" } as SymbolLink];
    const failed = run(odd, "rust");
    expect(failed.said).toEqual(STATUS);
    expect(failed.warnings).toEqual(["The graph insights in Rust failed, so TypeScript works them out for this project: 1.5 is no whole number of four bytes"]);
    expect(failed.insights).toEqual(run(odd, "ts").insights);
    expect(() => run(odd, "both")).toThrow('the two engines differ in unit "graph": only Rust fails');
  });
});
