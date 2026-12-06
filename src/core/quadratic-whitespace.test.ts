import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { analyzeFile } from "./file-analyzer.js";
import { EXTENSION_TO_LANGUAGE, loadAllPlugins } from "../extractors/registry.js";
import { stripHashComment } from "../extractors/plugins/shared/text-scan.js";
import { parseSource } from "../parsers/parser-manager.js";
import { negatedGuard } from "../extractors/plugins/shared/handler-taint.js";
import { stripHashLines } from "../extractors/plugins/shared/graphql-sdl.js";
import { extractCFamilyLocalTypes, keepTypeScopes } from "../extractors/plugins/shared/c-family-locals.js";

/**
 * A long whitespace run must be read once. A pattern that starts an attempt at every position of the run, and
 * lets each attempt read the run to its end, costs seconds on one 100,000-character line or 50,000 blank lines,
 * and the worker deadline then drops the file.
 */
const RUN = 100_000;
const PROBES = {
  spaces: `x = 1${" ".repeat(RUN)}\n  .to_s\n`,
  onlySpaces: `${" ".repeat(RUN)}\n`,
  star: `func main() {\n${" ".repeat(RUN)}*\n}\n`,
  blanks: `import os\n${"\n".repeat(RUN / 2)}x = 1\n`,
  tabs: `x = 1${"\t".repeat(RUN)}# c\n`,
} as const;

const LANGUAGES = [".rb", ".go", ".py", ".pl", ".razor", ".swift", ".v", ".fs", ".php", ".c", ".cpp", ".trigger", ".graphql", ".ahk", ".rs", ".scala", ".cs", ".java", ".elm"];

describe("whitespace runs are read once", () => {
  let root: string;
  let out: string;
  beforeAll(async () => {
    await loadAllPlugins();
    root = mkdtempSync(join(tmpdir(), "clarifydoc-ws-"));
    out = join(root, "out");
    mkdirSync(out);
    // Read one small file per language first, with an import line: the first file to import loads the code
    // that reads imports (about 400 ms for Python under vitest), which is not the whitespace cost this suite
    // times and in a busy full run alone spent the one-second budget.
    for (const ext of LANGUAGES) {
      const rel = `warm${ext}`;
      const abs = join(root, rel);
      writeFileSync(abs, "import os\nx = 1\n");
      await analyzeFile({ file: { absolutePath: abs, relativePath: rel, language: EXTENSION_TO_LANGUAGE[ext]! }, frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map() } as never);
    }
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  for (const ext of LANGUAGES) {
    for (const [name, body] of Object.entries(PROBES)) {
      it(`${ext} ${name} under one second`, async () => {
        const language = EXTENSION_TO_LANGUAGE[ext]!;
        const rel = `probe${ext}`;
        const abs = join(root, rel);
        writeFileSync(abs, body);
        const started = Date.now();
        await analyzeFile({ file: { absolutePath: abs, relativePath: rel, language }, frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map() } as never);
        expect(Date.now() - started).toBeLessThan(1000);
      });
    }
  }
});

describe("the linear readings equal the patterns they replace", () => {
  const PIECES = ["a", "b = 1", " ", "  ", "\t", "\n", "\r\n", "#", "# note", "\u2028", "x#y", "\f"];
  const random = (() => { let s = 12345; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
  const sample = (): string => Array.from({ length: Math.floor(random() * 9) }, () => PIECES[Math.floor(random() * PIECES.length)]!).join("");

  it("stripHashComment is replace(/\\s+#.*$/)", () => {
    for (let i = 0; i < 4000; i++) {
      const s = sample();
      expect(stripHashComment(s), JSON.stringify(s)).toBe(s.replace(/\s+#.*$/, ""));
    }
  });

  it("stripHashLines is replace(/^\\s*#.*$/gm)", () => {
    for (let i = 0; i < 4000; i++) {
      const s = sample();
      expect(stripHashLines(s), JSON.stringify(s)).toBe(s.replace(/^\s*#.*$/gm, ""));
    }
  });

  it("keepTypeScopes reads a scope chain as its optional-separator-free spelling did", () => {
    const old = (text: string): string => text
      .replace(/(?:^|(?<=[<,\s(]))::/g, "")
      .replace(/(?<![\w:])((?:[A-Za-z_]\w*\s*(?:<[^<>]*>)?\s*::\s*)+)(~?[A-Za-z_]\w*)/g, (_m, chain: string, leaf: string) => {
        const scopes = chain.split("::").map((x) => x.replace(/<[\s\S]*$/, "").trim()).filter(Boolean);
        const namespaces = /^[A-Z]/.test(leaf) && scopes[0] !== "std";
        return [...scopes.filter((x) => namespaces || /^[A-Z]/.test(x)), leaf].join("::");
      });
    const parts = ["league", "Club", "std", "::", " ", "  ", "\n", "<int>", "<A, B>", "~", "Match", "x", "<", ">"];
    for (let i = 0; i < 4000; i++) {
      const s = Array.from({ length: Math.floor(random() * 9) }, () => parts[Math.floor(random() * parts.length)]!).join("");
      expect(keepTypeScopes(s), JSON.stringify(s)).toBe(old(s));
    }
  });

  it("keepTypeScopes reads a long whitespace run after a name once", () => {
    const started = Date.now();
    keepTypeScopes(`league${" ".repeat(RUN)}x`);
    keepTypeScopes(`league${" ".repeat(RUN)}<int>${" ".repeat(RUN)}x`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("a block-local typedef is read once", () => {
  it("a templated typedef followed by a long whitespace run is read in linear time", () => {
    const started = Date.now();
    extractCFamilyLocalTypes([`typedef A<b>${" ".repeat(20_000)}!`, "Alias x;"], []);
    extractCFamilyLocalTypes([`typedef A<b>${" ".repeat(RUN)}*${" ".repeat(RUN)}!`], []);
    expect(Date.now() - started).toBeLessThan(200);
  });
});

/** A test file of many blocks is read in time linear in its size: a scan per block must read that block's lines only. */
describe("many test blocks in one file", () => {
  const BLOCKS = 20_000;
  const cases: Array<[string, string, string]> = [
    ["a Rails test class", "test/models/car_test.rb", `class CarTest < ActiveSupport::TestCase\n${Array.from({ length: BLOCKS }, (_, i) => `  test "case ${i}" do\n    Car.park(${i})\n  end\n`).join("")}  test "wide"${" ".repeat(RUN)}do\n    Car.park\n  end\nend\n`],
    ["an RSpec group", "spec/models/car_spec.rb", `RSpec.describe Car do\n${Array.from({ length: BLOCKS }, (_, i) => `  it "case ${i}" do\n    Car.park(${i})\n  end\n`).join("")}end\n`],
  ];
  for (const [name, rel, src] of cases) {
    it(`${name} of ${BLOCKS} blocks is read in a few seconds`, async () => {
      await loadAllPlugins();
      const root = mkdtempSync(join(tmpdir(), "clarifydoc-blocks-"));
      try {
        const out = join(root, "out");
        mkdirSync(out);
        mkdirSync(join(root, rel.slice(0, rel.lastIndexOf("/"))), { recursive: true });
        writeFileSync(join(root, rel), src);
        const t0 = Date.now();
        const result = await analyzeFile({ file: { absolutePath: join(root, rel), relativePath: rel, language: EXTENSION_TO_LANGUAGE[".rb"]! }, frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map() } as never);
        const ms = Date.now() - t0;
        const fns = [...(result?.analysis.functions ?? []), ...(result?.analysis.classes ?? []).flatMap((c) => c.methods)].filter((f) => f.testCase?.kind === "case");
        expect(fns.length).toBeGreaterThanOrEqual(BLOCKS);
        expect(ms).toBeLessThan(8000);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000);
  }
});

describe("a guard condition's polarity is read in one pass", () => {
  for (const [name, cond] of [
    ["ten thousand chained guards", Array.from({ length: 10_000 }, (_, i) => `isValidClub${i}(x${i})`).join(" && ")],
    ["spaces", `a &&${" ".repeat(RUN)}isValidClub(x)`],
    ["a negation behind spaces", `!${" ".repeat(RUN)}isValidClub(x)`],
  ] as const) {
    it(`${name} before the call`, async () => {
      const tree = await parseSource(`if (${cond}) {}`, "javascript" as never, "src/routes.js");
      const root = tree!.rootNode.namedChildren[0]!.childForFieldName("condition")!;
      const t0 = Date.now();
      negatedGuard([root], root.text, undefined, "x9999");
      expect(Date.now() - t0).toBeLessThan(500);
    });
  }
});

/**
 * A run directly before `$` with nothing fixing where it starts is retried from every position of a long run
 * that does not reach the end (`/[^/]+$/` on `xxxx…/y`). Each of these reads the run once.
 */
describe("a trailing run is read once", () => {
  const run = 100_000;
  const timed = (fn: () => unknown) => {
    const t = Date.now();
    fn();
    return Date.now() - t;
  };
  it("reads a long folder name before a slash once (PHP page paths)", async () => {
    const { plainPagePath, resolvePageTarget } = await import("../extractors/plugins/php/plain-pages.js");
    const path = `${"d".repeat(run)}/club.php`;
    expect(timed(() => plainPagePath(path))).toBeLessThan(1000);
    expect(timed(() => resolvePageTarget(path, "match.php"))).toBeLessThan(1000);
  });
  it("reads a long punctuation run before a word once (suppression markers)", async () => {
    const { suppressionOf } = await import("./security-rules.js");
    const line = `// clarifydoc-ignore sql-injection${"!".repeat(run)}x`;
    expect(timed(() => suppressionOf(line))).toBeLessThan(1000);
  });
  it("reads a long slash run before a character once", async () => {
    const { trimTrailingSlashes } = await import("../extractors/plugins/shared/path-utils.js");
    const s = `a${"/".repeat(run)}x`;
    expect(timed(() => s.replace(/(?<!\/)\/+$/, ""))).toBeLessThan(1000);
    expect(trimTrailingSlashes(s)).toBe(s);
  });
});

/** The Scala local and route-binding readers (`val x = a.b(…)`, a wrapped generator, a lambda parameter) read a long whitespace run once. */
describe("Scala binding readers read a whitespace run once", () => {
  it("reads a long run in a local's initializer, a wrapped generator and a lambda", async () => {
    const { extractScalaLocalTypes } = await import("../extractors/plugins/scala/di.js");
    const run = " ".repeat(100_000);
    const lines = [`val x = a.b(${run}c)`, `res <- league.update(${run}`, "  club", ")", `${run}pick${run}(x)`, `xs.map(a${run}=>${run}a)`];
    const t = Date.now();
    extractScalaLocalTypes(lines, { name: "f" });
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it("reads a long run after a member's initializer once", async () => {
    const { scalaSpec } = await import("../extractors/plugins/scala/index.js");
    const run = " ".repeat(100_000);
    const line = `  val club = Club.apply(x)${run}tail`;
    const re = scalaSpec.propertyPatterns?.map((p: any) => p.pattern) ?? [];
    const t = Date.now();
    for (const r of re) r.exec(line);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

/** The C++ declared-defaults scanner reads whitespace, parentheses that never close and a long default once. */
describe("C++ declared-defaults scanner is linear", () => {
  it("reads long runs, unclosed parentheses and a 100,000-character default in under a second", async () => {
    const { declarationsWithDefaults } = await import("../extractors/plugins/cpp/declared-defaults.js");
    const run = " ".repeat(100_000);
    const probes = [
      `int sign(int a,${run}int b = 3);`,
      "f(".repeat(100_000),
      `${"(".repeat(200_000)}x = 1`,
      `int sign(int a = ${"(".repeat(50_000)}1);`,
      `int sign(int a${run}= 1)${run};`,
      `${"a = (b,\n".repeat(20_000)}`,
    ];
    const t = Date.now();
    for (const p of probes) declarationsWithDefaults(p);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
