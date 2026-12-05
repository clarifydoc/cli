import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * `ImportInfo.aliases` is a plain object keyed by local names the analyzed
 * source chose. A local named after an `Object.prototype` member, handed on in
 * a file that also has an aliased import, used to read the inherited function
 * as the "exported" name and stop the whole run in "Resolving cross-file
 * symbols" (`written.includes is not a function`). Every lookup reads own keys
 * only, also after cached per-file JSON parses back into plain objects.
 */
const NAMES = ["toString", "constructor", "valueOf", "hasOwnProperty"] as const;

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league", version: "1.0.0" }),
  "src/z.ts": "export function kickOff() { return 1; }\nexport function check(x: unknown) { return x; }\n",
};
for (const name of NAMES) {
  FILES[`src/passed-${name}.ts`] =
    `import { kickOff as start, check } from './z';\nimport { vi } from 'vitest';\n` +
    `export function go() { const ${name} = vi.fn(() => 'offside'); return check(${name}); }\n` +
    `export function begin() { return start(); }\n`;
  FILES[`src/shorthand-${name}.ts`] =
    `import { kickOff as start, check } from './z';\nimport { vi } from 'vitest';\n` +
    `export function go() { const ${name} = vi.fn(() => 'offside'); return check({ message: { ${name} } }); }\n` +
    `export function begin() { return start(); }\n`;
}

describe("import alias lookups read own keys only", () => {
  let dir: string;
  const run = (incremental: boolean) =>
    analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false, incremental });
  const startLinks = async () => {
    const summary = await loadReportSummary(join(dir, "out"));
    return summary.symbolLinks
      .filter((l) => l.callName === "start" && l.sourceSymbol === "begin")
      .map((l) => `${l.sourceFile.split("/").pop()} -> ${l.targetFile.split("/").pop()}::${l.targetSymbol}`)
      .sort();
  };
  const expected = NAMES.flatMap((n) => [`passed-${n}.ts -> z.ts::kickOff`, `shorthand-${n}.ts -> z.ts::kickOff`]).sort();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-alias-own-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("a cold run finishes and the aliased call still links", async () => {
    await run(true);
    expect(await startLinks()).toEqual(expected);
    const summary = await loadReportSummary(join(dir, "out"));
    expect(summary.symbolLinks.filter((l) => (NAMES as readonly string[]).includes(l.callName))).toEqual([]);
  }, 120_000);

  it("a run that reads the cached per-file JSON finishes too", async () => {
    const cached = (await readdir(join(dir, "out", "src"))).filter((f) => f.endsWith(".ts.json"));
    expect(cached.length).toBe(NAMES.length * 2 + 1);
    const json = JSON.parse(await readFile(join(dir, "out", "src", "passed-toString.ts.json"), "utf-8")) as { imports: Array<{ aliases?: Record<string, string> }> };
    expect(json.imports.find((i) => i.aliases)?.aliases).toEqual({ start: "kickOff" });
    await writeFile(join(dir, "app", "src", "z.ts"), FILES["src/z.ts"] + "export const whistle = 2;\n");
    await run(true);
    expect(await startLinks()).toEqual(expected);
  }, 120_000);
});

/**
 * The records keyed by names the analyzed source chose are read through
 * `ownValue` (or `Object.hasOwn`), never by a bare index or an `in` test,
 * which both answer `toString`, `constructor` or `valueOf` with what a plain
 * object inherits. A numeric index (an array of the same name), a write and
 * quoted text inside a regex are not reads.
 */
describe("source-keyed records are read by own key", () => {
  const FIELDS = "aliases|injectedAliases|moduleValues|stringConstants|propLocals|httpClientBases|resultHops|fieldValues|eventLiteralsByTag|navigatesVia|passes|spreads";
  const INDEX = new RegExp(`\\b(?:${FIELDS})(?:\\?\\.|!)?\\[(?![\\d'"])`, "g");
  const IN = new RegExp(`[\\w$\\])!] in (?:\\(?[\\w$]+[?!]?\\.)*(?:${FIELDS})\\b`);

  it("no bare index or `in` test on them anywhere in src/", async () => {
    const offenders: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) {
          const lines = (await readFile(p, "utf8")).split("\n");
          lines.forEach((line, i) => {
            const at = `${p.slice(join(__dirname, "..").length + 1).split("\\").join("/")}:${i + 1}`;
            for (const m of line.matchAll(INDEX)) {
              const rest = line.slice(m.index! + m[0].length);
              let depth = 1;
              let j = 0;
              for (; j < rest.length && depth > 0; j++) depth += rest[j] === "[" ? 1 : rest[j] === "]" ? -1 : 0;
              if (!/^\s*(?:=[^=]|\?\?=|\|\|=)/.test(rest.slice(j))) offenders.push(at);
            }
            if (IN.test(line) && !/\bfor \((?:const|let) [\w$]+ in\b/.test(line)) offenders.push(at);
          });
        }
      }
    };
    await walk(join(__dirname, ".."));
    expect(offenders).toEqual([]);
  }, 60_000);
});
