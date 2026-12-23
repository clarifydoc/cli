import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { analyzeFile } from "./file-analyzer.js";
import { EXTENSION_TO_LANGUAGE, loadAllPlugins } from "../extractors/registry.js";
import { splitLines, MAX_READ_LINE, MAX_READ_RUN } from "../extractors/shared/source-lines.js";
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

/**
 * A minified bundle under the generated-file limit is one line of up to a megabyte. The per-line readers cap a line
 * (`splitLines`, `MAX_READ_LINE`) so none of their patterns reads a run that long (E-649).
 */
describe("a megabyte line is read in under a second", () => {
  const LINE = 1_000_000;
  const LONG = {
    spaces: `x = 1\n${" ".repeat(LINE)}\n`,
    name: `a${" ".repeat(LINE)}!\n`,
    call: `foo(${" ".repeat(LINE)}!\n`,
  } as const;
  const EXTENSIONS = [".sql", ".dart", ".nim", ".rs", ".rb", ".go", ".py", ".php", ".java", ".cs", ".scala", ".swift", ".c", ".cpp", ".fs", ".ex", ".cr", ".zig", ".jl", ".ml", ".html"];
  let root: string;
  let out: string;
  beforeAll(async () => {
    await loadAllPlugins();
    root = mkdtempSync(join(tmpdir(), "clarifydoc-line-"));
    out = join(root, "out");
    mkdirSync(out);
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  for (const ext of EXTENSIONS) {
    for (const [name, body] of Object.entries(LONG)) {
      it(`${ext} ${name}`, async () => {
        const rel = `probe${ext}`;
        const abs = join(root, rel);
        writeFileSync(abs, body);
        const started = Date.now();
        await analyzeFile({ file: { absolutePath: abs, relativePath: rel, language: EXTENSION_TO_LANGUAGE[ext]! }, frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map() } as never);
        expect(Date.now() - started).toBeLessThan(1000);
      });
    }
  }

  it("splitLines cuts a whitespace run past the cap, blanks a line past the line cap, and keeps the line count", () => {
    const run = " ".repeat(MAX_READ_RUN);
    const lines = splitLines(`a\n${"b".repeat(MAX_READ_LINE + 1)}\nx${" ".repeat(5000)}y\n${"c".repeat(MAX_READ_RUN + 1)}\nd${run}e`);
    expect(lines).toEqual(["a", "", `x${run}y`, "c".repeat(MAX_READ_RUN + 1), `d${run}e`]);
  });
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

/** A blanked string literal is a run of spaces: a component's inline SVG path (`d="M7 3…"`) blanks to thousands of them. */
describe("Rust local types read a long blanked string once", () => {
  it.each([
    ["an attribute", (s: string) => `d="${s}"`],
    ["a write", (s: string) => `{ crest = "${s}".into() }`],
    ["a let", (s: string) => `let crest = "${s}";`],
    ["a let left open", (s: string) => `let crest = draw("${s}"`],
    ["an unwrapped let", (s: string) => `let crest = Crest::new("${s}").expect("${s}");`],
    ["a call's result", (s: string) => `let crest = draw("${s}", "${s}")?;`],
  ])("in %s", async (_name, line) => {
    const { extractRustLocalTypes } = await import("../extractors/plugins/rust/locals.js");
    const t = Date.now();
    extractRustLocalTypes([line("M7 3".repeat(5_000))], []);
    expect(Date.now() - t).toBeLessThan(500);
  }, 60_000);

  it("still reads what the initializer constructs, a trailing `;` or spaces after it", async () => {
    const { extractRustLocalTypes } = await import("../extractors/plugins/rust/locals.js");
    expect(extractRustLocalTypes(["{ club = Club::new(\"home\")  }", "let garage = Garage::new(1).unwrap() ;  "], [])).toEqual([
      { name: "garage", type: "Garage" },
    ]);
  });
});

/** The C++ declared-defaults scanner reads whitespace, parentheses that never close and a long default once. */
describe("C++ declared-defaults scanner is linear", () => {
  it("reads long runs, unclosed parentheses and a 100,000-character default in under a second", async () => {
    const { bodylessDeclarations, declarationsWithDefaults } = await import("../extractors/plugins/cpp/declared-defaults.js");
    const run = " ".repeat(100_000);
    const probes = [
      `int sign(int a,${run}int b = 3);`,
      "f(".repeat(100_000),
      `${"(".repeat(200_000)}x = 1`,
      `int sign(int a = ${"(".repeat(50_000)}1);`,
      `int sign(int a${run}= 1)${run};`,
      `${"a = (b,\n".repeat(20_000)}`,
      "operator ".repeat(20_000),
      `int${run}sign();`.repeat(5),
      "{ sign(); ".repeat(20_000),
    ];
    const t = Date.now();
    for (const p of probes) declarationsWithDefaults(p);
    for (const p of probes) bodylessDeclarations(p, () => true);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

/**
 * Whole-text patterns with an optional part between two whitespace runs (`\s*(?:<…>)?\s*\(`): the runs are adjacent when
 * the part is empty, and a failing match split a long run at every position (E-635). Each was rewritten to read the run
 * once; a shape table checks every rewrite finds what the old pattern found, and one pass times the long run.
 */
describe("whole-text patterns with an optional part between two runs (E-635)", () => {
  const random = (() => { let s = 4242; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
  const pick = (parts: string[]): string => Array.from({ length: Math.floor(random() * 9) }, () => parts[Math.floor(random() * parts.length)]!).join("");
  const WS = [" ", "  ", "\n", "\t"];
  const groups = (re: RegExp, s: string): unknown => { re.lastIndex = 0; const m = re.exec(s); return m ? [m.index, ...m.slice(1)] : null; };
  const shapes: Array<{ name: string; head: string; old: RegExp; now: RegExp; parts: string[] }> = [
    { name: "huma verb", head: "huma.Get", old: /\bhuma\.(Get|Post)\s*(?:\[[^\]\n]*\])?\s*\(/g, now: /\bhuma\.(Get|Post)\s*(?:\[[^\]\n]*\]\s*)?\(/g, parts: ["huma.Get", "huma.Post", "[T]", "[", "]", "(", ...WS] },
    { name: "angular output", head: "@Output(", old: /(?:@Output\(\s*(?:['"]([\w-]+)['"])?\s*\)\s*(?:(?:public|private)\s+)*([A-Za-z_$][\w$]*)\s*(?:[!?]?\s*:[^=;\n]+)?=?|(?:(?:public|private)\s+)*([A-Za-z_$][\w$]*)\s*=\s*(?:output|outputFromObservable)\s*(?:<[\s\S]{0,600}?>)?\s*\()/g, now: /(?:@Output\(\s*(?:['"]([\w-]+)['"]\s*)?\)\s*(?:(?:public|private)\s+)*([A-Za-z_$][\w$]*)(?:\s*(?:[!?]\s*)?:[^=;\n]+)?|(?:(?:public|private)\s+)*([A-Za-z_$][\w$]*)\s*=\s*(?:output|outputFromObservable)\s*(?:<[\s\S]{0,600}?>\s*)?\()/g, parts: ["@Output(", "'a'", ")", "public ", "x", " = ", "output", "<T>", "(", ":", "?", "!", "number", ";", ...WS] },
    { name: "import.meta.glob", head: "import.meta.glob", old: /import\.meta\.glob(?:Eager)?\s*(?:<(?:=>|[^<>]|<[^<>]*>)*>)?\s*\(\s*(\[[^\]]*\]|(["'`])[^"'`\n]*\2)/g, now: /import\.meta\.glob(?:Eager)?\s*(?:<(?:=>|[^<>]|<[^<>]*>)*>\s*)?\(\s*(\[[^\]]*\]|(["'`])[^"'`\n]*\2)/g, parts: ["import.meta.glob", "Eager", "<T>", "<", ">", "(", "'./a/*.ts'", "[", "]", ...WS] },
    { name: "computed import", head: `import('a' + x`, old: /\b(?:import|require)\s*\(\s*(?:`([^`\n]*\$\{[^`\n]*)`|(["'])([^"'\n]*)\2\s*\+\s*[^+),;\n]+?(?:\s*\+\s*(["'])([^"'\n]*)\4)?\s*[,)])/g, now: /\b(?:import|require)\s*\(\s*(?:`([^`\n]*\$\{[^`\n]*)`|(["'])([^"'\n]*)\2\s*\+[^+),;\n]+?(?:\+\s*(["'])([^"'\n]*)\4\s*)?[,)])/g, parts: ["import(", "require(", "'./a/'", '"b"', " + ", "+", "x", ")", ",", ";", "`a${b}`", ...WS] },
    { name: "map callback", head: "a.map", old: /\b([A-Za-z_$][\w$]*)\s*\.\s*(?:map|forEach)\s*\(\s*(?:async\s*)?\(?\s*([A-Za-z_$][\w$]*)\s*(?:[,)]|=>)/g, now: /\b([A-Za-z_$][\w$]*)\s*\.\s*(?:map|forEach)\s*\(\s*(?:async\s*)?(?:\(\s*)?([A-Za-z_$][\w$]*)\s*(?:[,)]|=>)/g, parts: ["a", ".map(", ".forEach(", "async", "async ", "(", "x", ",", ")", "=>", ...WS] },
    { name: "solidity import", head: "import", old: /(?:^|[;}\s])import\s+(?:([^;"']*?)\s+from\s+)?["']([^"'\n]+)["']\s*(?:as\s+([A-Za-z_$][\w$]*))?\s*;/g, now: /(?:^|[;}\s])import\s+(?:((?:[^\s;"']+\s+)*?[^\s;"']+)\s+from\s+)?["']([^"'\n]+)["']\s*(?:as\s+([A-Za-z_$][\w$]*)\s*)?;/g, parts: ["import ", "{A, B}", "* as X", "from", " from ", "'./a.sol'", '"b"', " as ", "Y", ";", ...WS] },
    { name: "csharp extension", head: "extension", old: /^[^\S\r\n]*extension\s*(?:<[^>]*>)?\s*\(/m, now: /^[^\S\r\n]*extension\s*(?:<[^>]*>\s*)?\(/m, parts: ["extension", "<T>", "<", ">", "(", ...WS] },
    { name: "const string", head: "const a = 'v'", old: /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::\s*[\w\s"'|]+)?=\s*(["'])([^"'\n]*)\2\s*(?:as\s+const)?\s*;?\s*$/gm, now: /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[\w\s"'|]+)?=\s*(["'])([^"'\n]*)\2\s*(?:as\s+const\s*)?(?:;\s*)?$/gm, parts: ["const ", "export ", "a", ":", "string", " = ", "=", "'v'", '"w"', " as const", ";", ...WS] },
    { name: "vue router", head: "VueRouter(", old: /\bVueRouter\s*\(\s*(?:\{([\s\S]*?)\})?\s*\)/, now: /\bVueRouter\s*\(\s*(?:\{([\s\S]*?)\}\s*)?\)/, parts: ["VueRouter(", "{", "a: 1", "}", ")", ...WS] },
    { name: "license field", head: "License:", old: /^[^\S\n]*(?:\/\/|#|\*|--)?[^\S\n]*License:[^\n]*$/gm, now: /^[^\S\n]*(?:(?:\/\/|#|\*|--)[^\S\n]*)?License:[^\n]*$/gm, parts: ["License:", "//", "#", "*", "--", "MIT", ...WS] },
    { name: "router init", head: "const r = Router", old: /(?:^|[\s,;({])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:new\s+)?(?:Router|Hono)\s*(?:<[^>\n]*>)?\s*\(/g, now: /(?:^|[\s,;({])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:new\s+)?(?:Router|Hono)\s*(?:<[^>\n]*>\s*)?\(/g, parts: ["const ", "let ", "r", ":", "T", "=", "new ", "Router", "Hono", "<A>", "<", "(", ...WS] },
    { name: "pascal declaration head", head: "function F", old: /((?:class\s+)?(?:function|procedure)\s+[\w.]+\s*(?:\([^)]*\))?\s*(?::\s*[\w.<>, ]+)?\s*;)/gi, now: /((?:class\s+)?(?:function|procedure)\s+[\w.]+\s*(?:\([^)]*\)\s*)?(?::\s*[\w.<>,]+(?:[^\S\r\n]+[\w.<>,]+)*\s*)?;)/gi, parts: ["function ", "procedure ", "class ", "F", "(a: T)", "(", ")", ":", "Integer", "TList<T>", ";", ", ", ...WS] },
  ];
  for (const { name, old, now, parts } of shapes) {
    it(`${name}: the rewrite finds what the pattern found`, () => {
      for (let i = 0; i < 3000; i++) {
        const s = pick(parts);
        expect(groups(now, s), `${name} ${JSON.stringify(s)}`).toEqual(groups(old, s));
      }
    });
  }

  it("pascal declaration head: a return type does not cross a line", () => {
    const text = "function F: Integer\nbegin\n Exit;";
    const pascal = shapes.find((s) => s.name === "pascal declaration head")!;
    expect(groups(pascal.now, text)).toEqual(groups(pascal.old, text));
  });

  it("a long whitespace run after the head of each is read once", async () => {
    const run = " ".repeat(RUN);
    const { solidityImports } = await import("../extractors/plugins/solidity/index.js");
    const { isVendoredSource } = await import("./security-scanner.js");
    const started = Date.now();
    solidityImports([`import "a"${run}x`, `import${run}y`]);
    isVendoredSource(`${run}x`);
    for (const { now, head } of shapes) {
      now.lastIndex = 0;
      now.exec(`${head}${run}!`);
    }
    expect(Date.now() - started).toBeLessThan(1500);
  }, 30_000);
});

describe("VB property twin scan reads a long line once", () => {
  it("a procedure holding whitespace runs, a long dotted chain and a long identifier is read in linear time", async () => {
    await loadAllPlugins();
    const { markVbLocalCalls } = await import("../extractors/plugins/vb/module-members.js");
    const long = `${"a.".repeat(RUN / 2)}b`;
    const code = ["Public Sub Run()", `  n = Size()${" ".repeat(RUN)}`, `  ${long}(1) = 2${" ".repeat(RUN)}( x`, `  ${"a".repeat(RUN)}`, `  Size() = n + 1`, "End Sub"];
    const call = (name: string, line: number) => ({ name, kind: "internal" as const, target: null, line, column: 2 });
    const fn = { name: "Run", params: [], returnType: null, isAsync: false, isExported: true, decorators: [], calls: [call("Size", 2), call(long, 3)], line: 1, endLine: 6 };
    const started = Date.now();
    markVbLocalCalls(code, [fn]);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(fn.calls.filter((c) => c.name === "Size")).toHaveLength(2);
  }, 30_000);
});
