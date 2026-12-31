import { describe, it, expect, beforeAll } from "vitest";
import { glob } from "tinyglobby";
import { readFile } from "fs/promises";
import { resolve } from "path";
import type { Language } from "../types/analysis.js";
import type { Cfg } from "../types/control-flow.js";
import { ensureLanguagesLoaded } from "../extractors/registry.js";
import { REGEX_COMPLEXITY_DEFAULT } from "../extractors/shared/complexity-defaults.js";
import { extractClasses, extractFunctions } from "../extractors/functions-classes/index.js";
import { parseSource, type TreeSitterLanguage } from "../parsers/parser-manager.js";
import { parseText } from "../parsers/parse-text.js";
import { computeComplexity } from "./complexity-analyzer.js";
import { buildControlFlow } from "./control-flow.js";
import { blankNonCode, buildRegexControlFlow, regexStructureMetrics } from "./control-flow-regex.js";
import { controlFlowForFile } from "./control-flow-file.js";
import { Language as TSLanguage, Parser, type Node } from "web-tree-sitter";

const REPO = resolve(__dirname, "../..");
const FIXTURES = resolve(REPO, "test-fixtures");
/**
 * Globs are relative to REPO and run with `cwd`: an absolute pattern built by
 * `resolve()` carries backslashes on Windows, which the glob engine reads as escapes,
 * and the corpus silently comes back empty.
 */
const GLOB = { cwd: REPO, absolute: true } as const;

beforeAll(async () => {
  await ensureLanguagesLoaded([
    "typescript", "csharp", "java",
    "go", "rust", "c", "cpp", "dart", "swift", "perl", "objc", "ruby", "lua", "elixir", "vb",
  ]);
});

describe("blankNonCode", () => {
  const js = { statements: [], regexLiterals: true };

  it("keeps every character's position so line and brace counting survive", () => {
    const source = 'const a = "hello"; // note\nconst b = 1;';
    const out = blankNonCode(source, js);
    expect(out).toHaveLength(source.length);
    expect(out.split("\n")).toHaveLength(2);
    expect(out).toContain("const a =");
    expect(out).not.toContain("hello");
    expect(out).not.toContain("note");
  });

  it("blanks exactly the characters it did character by character", () => {
    const source = 'kick("ball{") // net}\n/* var { */ score(\'}\', `goal\n{`)';
    // A backtick string the language does not let span lines ends at the newline; the closing tick then opens one.
    expect(blankNonCode(source, js)).toBe("kick(       )        \n            score(   ,      \n{  ");
    expect(blankNonCode(source, js, true)).toBe("kick(\"ball{\")        \n            score('}', `goal\n{`)");
    // A string the language lets span lines blanks its newline too.
    expect(blankNonCode('f("a\nb")', { ...js, multilineStrings: true })).toBe("f(     )");
  });

  it("stops a brace inside a string from moving the nesting", () => {
    // The whole point: `"}"` used to close a block that was never open.
    const out = blankNonCode('if (x) { say("}"); }', js);
    expect((out.match(/\}/g) ?? []).length).toBe(1);
  });

  it("stops a brace inside a comment from moving the nesting", () => {
    const out = blankNonCode("if (x) { // } } }\n  y();\n}", js);
    expect((out.match(/\}/g) ?? []).length).toBe(1);
  });

  it("blanks a regex literal but not a division", () => {
    const withRegex = blankNonCode("const r = /a\\}b\\{c/g;", js);
    expect(withRegex).not.toContain("}");
    expect(withRegex).not.toContain("{");

    const division = blankNonCode("const q = total / count;", js);
    expect(division).toContain("total / count");
  });

  it("leaves regex literals alone for a language that has none", () => {
    const c = { statements: [] };
    expect(blankNonCode("int q = a / b / c;", c)).toContain("a / b / c");
  });
});

/**
 * Shape of a graph, as the comparison sees it. Node counts by kind rather than
 * an exact isomorphism: the regex tier cannot be expected to produce the same
 * graph as a parser, only the same reading of the function.
 */
function shape(cfg: Cfg) {
  const count = (kind: string): number => cfg.nodes.filter((n) => n.kind === kind).length;
  return {
    decisions: count("DECISION"),
    loops: count("LOOP"),
    returns: count("RETURN"),
    throws: count("THROW"),
    jumps: count("BREAK_CONTINUE"),
    catches: count("CATCH"),
  };
}

/**
 * The gate for the regex tier.
 *
 * There is no complexity table to check the arithmetic against and no tree to
 * check the structure against — that is the whole reason this tier exists. So
 * it is measured against the one thing that IS ground truth: on a language
 * that has a parser, both tiers can read the same code, and the scanner's
 * answer can be compared to the real one.
 *
 * The thresholds are held a little below what the implementation currently
 * scores, so an ordinary refactor does not trip them but a regression in how
 * the scanner reads code does. They were also what drove the work: the first
 * version scored 44.6% on TypeScript, and measuring it is what identified
 * brace-less `if` bodies, un-skipped callbacks, Allman braces and regex
 * literals as the four things that mattered.
 */
interface Measured {
  language: TreeSitterLanguage;
  globs: string[];
  /** Fewest functions that must be compared, so the gate cannot go quiet. */
  minFunctions: number;
  /** Lowest acceptable share of functions whose shape matches exactly. */
  minExact: number;
  /** Lowest shares whose regex nesting depth / cognitive complexity equal the parser's. */
  minNesting: number;
  minCognitive: number;
}

const MEASURED: Measured[] = [
  {
    language: "typescript",
    globs: ["src/**/*.ts"],
    minFunctions: 1200,
    minExact: 0.9,
    // A ternary split over lines, or nested in another, still reads apart from
    // the parser's; TypeScript never takes this path in production, having one.
    minNesting: 0.9,
    minCognitive: 0.75,
  },
  { language: "csharp", globs: ["test-fixtures/**/*.cs"], minFunctions: 20, minExact: 0.85, minNesting: 0.95, minCognitive: 0.95 },
  { language: "java", globs: ["test-fixtures/**/*.java"], minFunctions: 40, minExact: 0.9, minNesting: 0.98, minCognitive: 0.98 },
];

/**
 * The TypeScript corpus is this repository's own source, so the gate's cost
 * grows with every line added to `src/`. A few seconds alone, but CI runs all
 * test files at once on a small runner and the 5 s default is a wall-clock
 * guess that the growing corpus outran.
 */
const CORPUS_TIMEOUT_MS = 120_000;

/** How often the two tiers agree over a language's files, each file parsed once for both gates below. */
interface Agreement {
  shapes: { compared: number; exact: number };
  metrics: { compared: number; nesting: number; cognitive: number };
}

async function measureAgreement(target: Measured): Promise<Agreement> {
  const files = await glob(target.globs, {
    ...GLOB,
    ignore: ["**/node_modules/**", "**/*.test.ts", "**/*.d.ts", "**/obj/**", "**/bin/**"],
  });
  const shapes = { compared: 0, exact: 0 };
  const metrics = { compared: 0, nesting: 0, cognitive: 0 };
  for (const file of files) {
    const source = await readFile(file, "utf8");
    let tree;
    try {
      tree = await parseSource(source, target.language, file);
    } catch {
      continue;
    }
    const language = target.language as Language;
    const functions = extractFunctions(tree, source, language);
    const classes = extractClasses(tree, source, language);
    const sourceLines = source.split("\n");
    for (const row of computeComplexity(tree, language, functions, classes)) {
      const ref = { name: row.functionName, line: row.line, endLine: row.endLine };
      const parsed = buildControlFlow(tree, language, ref, file);
      const scanned = buildRegexControlFlow(source, language, ref, file);
      if (parsed && scanned) {
        shapes.compared++;
        if (JSON.stringify(shape(parsed)) === JSON.stringify(shape(scanned))) shapes.exact++;
      }
      if (row.cognitive === undefined || row.nestingDepth === undefined) continue;
      const read = regexStructureMetrics(sourceLines, language, ref);
      if (!read) continue;
      metrics.compared++;
      if (read.nestingDepth === row.nestingDepth) metrics.nesting++;
      if (read.cognitive === row.cognitive) metrics.cognitive++;
    }
  }
  return { shapes, metrics };
}

/**
 * Cognitive complexity and nesting depth for the regex path come from the same
 * synthesized structure as the graph's shape, so they are gated the same way: on
 * the languages with a parser, the regex numbers are compared with the parsed tier's.
 */
describe.each(MEASURED)("regex tier agrees with the parser — $language", { timeout: CORPUS_TIMEOUT_MS }, (target) => {
  let agreement: Agreement;
  beforeAll(async () => {
    agreement = await measureAgreement(target);
  }, CORPUS_TIMEOUT_MS);

  it("reads the same shape as the parse tree", () => {
    const { compared, exact } = agreement.shapes;
    expect(compared).toBeGreaterThanOrEqual(target.minFunctions);
    expect(exact / compared).toBeGreaterThanOrEqual(target.minExact);
  });

  it("gives the same nesting depth and cognitive complexity", () => {
    const { compared, nesting, cognitive } = agreement.metrics;
    expect(compared).toBeGreaterThanOrEqual(target.minFunctions);
    expect(nesting / compared).toBeGreaterThanOrEqual(target.minNesting);
    expect(cognitive / compared).toBeGreaterThanOrEqual(target.minCognitive);
  });
});

/**
 * The gate for keyword-delimited languages. None of them has a parser in the
 * product, so the ground truth comes from tree-sitter-ruby, a dev dependency
 * used only here: what the parse tree says a method contains — branches
 * (`if`/`unless`/`elsif` and their modifiers, each `case` and its arms), loops,
 * returns, `raise`, jumps, `rescue` clauses — outside the blocks and lambdas
 * both tiers treat as closures. Measured on a real Rails app's 10,477 methods at 98.9%
 * and match-centre's 4,704 at 98.0% when written; the threshold sits below that.
 */
describe("keyword-delimited regex tier agrees with tree-sitter-ruby", { timeout: CORPUS_TIMEOUT_MS }, () => {
  const CLOSURE = new Set(["block", "do_block", "lambda", "method", "singleton_method", "class", "module", "singleton_class"]);
  const truth = (method: Node) => {
    const t = { decisions: 0, loops: 0, returns: 0, throws: 0, jumps: 0, catches: 0 };
    const walk = (n: Node, top: boolean): void => {
      if (!top && CLOSURE.has(n.type)) return;
      switch (n.type) {
        case "if": case "unless": case "elsif": case "if_modifier": case "unless_modifier": t.decisions++; break;
        case "case": case "case_match":
          t.decisions++;
          for (const c of n.namedChildren) if (c && (c.type === "when" || c.type === "in_clause" || c.type === "else")) t.decisions++;
          break;
        case "while": case "until": case "for": case "while_modifier": case "until_modifier": t.loops++; break;
        case "return": t.returns++; break;
        case "break": case "next": case "redo": case "retry": t.jumps++; break;
        case "rescue": t.catches++; break;
        case "identifier": case "call": {
          const name = n.type === "identifier" ? n.text : n.childForFieldName("method")?.text;
          const receiver = n.type === "call" ? n.childForFieldName("receiver") : null;
          if ((name === "raise" || name === "fail") && !receiver && (n.type === "call" || n.parent?.type !== "call")) t.throws++;
          break;
        }
      }
      for (const c of n.namedChildren) if (c) walk(c, false);
    };
    walk(method, true);
    return t;
  };

  it("reads the same shape as the Ruby parse tree", async () => {
    await parseSource("const x = 1;", "typescript", "init.ts"); // initializes the runtime
    const parser = new Parser();
    parser.setLanguage(await TSLanguage.load(resolve(REPO, "node_modules/tree-sitter-ruby/tree-sitter-ruby.wasm")));
    const files = await glob(["test-fixtures/**/*.rb"], { ...GLOB, ignore: ["**/node_modules/**"] });
    let compared = 0;
    let exact = 0;
    for (const file of files) {
      const source = await readFile(file, "utf8");
      const tree = parseText(parser, source);
      if (!tree) continue;
      for (const m of tree.rootNode.descendantsOfType(["method", "singleton_method"])) {
        if (!m) continue;
        const ref = { name: m.childForFieldName("name")?.text ?? "?", line: m.startPosition.row + 1, endLine: m.endPosition.row + 1 };
        const scanned = buildRegexControlFlow(source, "ruby", ref, file);
        if (!scanned) continue;
        compared++;
        if (JSON.stringify(truth(m)) === JSON.stringify(shape(scanned))) exact++;
      }
    }
    expect(compared).toBeGreaterThanOrEqual(50);
    expect(exact / compared).toBeGreaterThanOrEqual(0.95);
  });
});

describe("keyword-delimited languages — what each spec reads", () => {
  const draw = (language: Language, source: string) => {
    const lines = source.split("\n").length;
    const cfg = buildRegexControlFlow(source, language, { name: "f", line: 1, endLine: lines }, `x.${language}`);
    expect(cfg?.approximate).toBe(true);
    return shape(cfg!);
  };

  it("C and C++: an `#if 0` arm is left out, and platform headers before one body read as the first", () => {
    for (const language of ["c", "cpp"] as const) {
      // A dead arm holding a decision no compiler reads.
      expect(draw(language, `int f(int x) {
#if 0
  if (x > 1) { return 2; }
#endif
  if (x) { return 1; }
  return 0;
}`)).toMatchObject({ decisions: 1, returns: 2 });
      // One body under two headers: both arms together open two braces and close one.
      expect(draw(language, `#ifdef _WIN32
int f(int x) {
#else
int f(long x) {
#endif
  if (x) { return 1; }
  return 0;
}`)).toMatchObject({ decisions: 1, returns: 2 });
      // Arms that pair up on their own are alternatives of one build: only the first is drawn.
      expect(draw(language, `int f(int x) {
#ifdef FAST
  if (x) { return 1; }
#else
  if (x > 1) { return 2; }
#endif
  return 0;
}`)).toMatchObject({ decisions: 1, returns: 2 });
      // The same function without the conditional draws as before.
      expect(draw(language, `int f(int x) {
  if (x) { return 1; }
  return 0;
}`)).toMatchObject({ decisions: 1, returns: 2 });
    }
    // Objective-C reads the first arm the same way.
    expect(draw("objc", `int f(int x) {
#ifdef FAST
  if (x) { return 1; }
#else
  if (x > 1) { return 2; }
#endif
  return 0;
}`)).toMatchObject({ decisions: 1, returns: 2 });
  });

  it("Ruby: modifiers, case arms with string labels, def-level rescue, closures skipped", () => {
    expect(draw("ruby", `def f(x)
  return if x.nil?
  raise ArgumentError, 'bad' unless x.valid?
  case x.kind
  when 'a' then go
  when 'b'
    stop
  else
    other
  end
  items.each do |i|
    return i if i.ok?
  end
rescue StandardError => e
  log(e)
end`)).toMatchObject({ decisions: 6, returns: 1, throws: 1, catches: 1 });
  });

  it("Ruby: labels keep their strings, and unless/until read negated", () => {
    const source = `def f(player)
  note += ", captain: #{player.name}" unless player.captain.blank?
  if player.role == 'striker'
    score
  elsif player.role == "keeper"
    save
  end
  until player.fit?
    train
  end
end`;
    const cfg = buildRegexControlFlow(source, "ruby", { name: "f", line: 1, endLine: 11 }, "x.rb")!;
    const labels = cfg.nodes.map((node) => node.label);
    expect(labels).toEqual(expect.arrayContaining([
      "!player.captain.blank?",
      'note += ", captain: #{player.name}"',
      "player.role == 'striker'",
      'player.role == "keeper"',
      "!player.fit?",
    ]));
  });

  it("Lua: if/elseif chains, loops, one-line guards, repeat-until", () => {
    expect(draw("lua", `function M.f(t)
  if not t then return nil end
  for i = 1, #t do
    if t[i] == 0 then
      break
    elseif t[i] < 0 then
      error("negative")
    end
  end
  repeat
    t = step(t)
  until done(t)
  return t
end`)).toMatchObject({ decisions: 3, loops: 2, returns: 2, throws: 1, jumps: 1 });
  });

  it("Elixir: case arms, keyword if, with/else, rescue, fn closures skipped", () => {
    expect(draw("elixir", `def f(x) do
  if x == nil, do: raise(ArgumentError)
  case fetch(x) do
    {:ok, v} -> v
    {:error, e} -> raise e
  end
  Enum.map(x, fn y -> if y, do: 1 end)
rescue
  e -> log(e)
end`)).toMatchObject({ decisions: 4, throws: 2, catches: 1 });
  });

  it("VB: block and one-line If, Select Case, Try/Catch, Exit Function, any casing", () => {
    expect(draw("vb", `Public Function F(x As Integer) As Integer
    If x < 0 Then Return -1
    Select Case x
        Case 0
            Return 0
        Case Else
            x = x - 1
    End Select
    For Each i In items
        If i Is Nothing Then
            Exit For
        ElseIf i.Bad Then
            Throw New Exception("bad")
        end if
    Next
    Try
        Save()
    Catch ex As Exception
        Exit Function
    End Try
    Return x
End Function`)).toMatchObject({ decisions: 6, loops: 1, returns: 4, throws: 1, jumps: 1, catches: 1 });
  });
});

describe("regex tier — the languages that have only it", () => {
  const cases: { file: string; language: string; expect: Partial<ReturnType<typeof shape>> }[] = [
    {
      file: `${FIXTURES}/sample-go-api/handler/player_handler.go`,
      language: "go",
      // `GetPlayer` guards two calls with `if err != nil { … return }`.
      expect: { decisions: 2, returns: 2 },
    },
  ];

  for (const probe of cases) {
    it(`draws ${probe.language} from its source`, async () => {
      const result = await controlFlowForFile({
        filePath: probe.file,
        functionName: "GetPlayer",
      });
      const cfg = result.cfgs[0];
      expect(cfg).toBeDefined();
      // Everything from this tier must announce itself as inferred.
      expect(cfg!.approximate).toBe(true);
      expect(shape(cfg!)).toMatchObject(probe.expect);
    });
  }

  it("marks every graph it produces as approximate, and the parsed ones not at all", async () => {
    const scanned = await controlFlowForFile({
      filePath: `${FIXTURES}/sample-go-api/handler/player_handler.go`,
    });
    expect(scanned.cfgs.length).toBeGreaterThan(0);
    for (const cfg of scanned.cfgs) expect(cfg.approximate).toBe(true);

    const parsed = await controlFlowForFile({
      filePath: `${FIXTURES}/sample-backend/services/playerService.ts`,
    });
    expect(parsed.cfgs.length).toBeGreaterThan(0);
    for (const cfg of parsed.cfgs) expect(cfg.approximate).toBeUndefined();
  });

  it("never loops or runs away on real source", async () => {
    // A scanner must terminate whatever it is handed. Pathological nesting and
    // unbalanced delimiters are the two ways this kind of code hangs.
    const files = await glob(
      ["test-fixtures/**/*.go", "test-fixtures/**/*.rs", "test-fixtures/**/*.c", "test-fixtures/**/*.dart"],
      { ...GLOB, ignore: ["**/node_modules/**"] },
    );
    expect(files.length).toBeGreaterThan(5);

    for (const file of files) {
      const result = await controlFlowForFile({ filePath: file }).catch(() => null);
      if (!result) continue;
      for (const cfg of result.cfgs) {
        expect(cfg.nodes.length).toBeGreaterThan(0);
        // Every edge names a node that exists — the invariant that a graph is
        // a graph at all.
        const ids = new Set(cfg.nodes.map((n) => n.id));
        for (const edge of cfg.edges) {
          expect(ids.has(edge.from)).toBe(true);
          expect(ids.has(edge.to)).toBe(true);
        }
      }
    }
  });
});

describe("regex tier — conditional expressions", () => {
  it("counts a spaced ternary as a branch at its statement's nesting, and never Rust's `?` or an optional member", () => {
    const lines = [
      "function grade(car, garage) {",
      "  const label = car.fast ? 'fast' : 'slow';",
      "  if (garage) {",
      "    return garage.open ? label : garage?.name;",
      "  }",
      "  const spare = car.parts?.spare;",
      "  return spare;",
      "}",
    ];
    expect(regexStructureMetrics(lines, "typescript" as Language, { name: "grade", line: 1, endLine: 8 })).toEqual({ cognitive: 4, nestingDepth: 2 });
  });
});

describe("regex tier — operators are counted in code", () => {
  const cognitive = (language: string, lines: string[]) => regexStructureMetrics(lines, language as Language, { name: "f", line: 1, endLine: lines.length }, REGEX_COMPLEXITY_DEFAULT.logicalOps)?.cognitive;

  it("counts none of a comment or a string", () => {
    expect(cognitive("go", ["func Goals(a, b bool) int {", "\treturn 0 // a && b || a", "}"])).toBe(0);
    expect(cognitive("go", ["func Label() string {", '\treturn "a && b || c"', "}"])).toBe(0);
    expect(cognitive("go", ["func Kick(s string) {", '\tif s == "a || b" { // home && away', "\t\tpass(s) /* a || b */", "\t}", "}"])).toBe(1);
    expect(cognitive("rust", ["fn label() -> &'static str {", '    "a && b || c" // a && b', "}"])).toBe(0);
    expect(cognitive("c", ["int goals(int a, int b) {", "  if (a) return b; /* a && b */", '  puts("a || b");', "  return a || b;", "}"])).toBe(2);
    expect(cognitive("ruby", ["def label(a, b)", '  puts "home and away" # a && b', "  a && b", "end"])).toBe(1);
    expect(cognitive("perl", ["sub label {", '  if ($a) { print "home or away"; } # a && b', "  return 1;", "}"])).toBe(1);
  });

  it("counts no method named like an operator", () => {
    expect(cognitive("swift", ["func best() -> Kit {", "  return first.or(second).and(third)", "}"])).toBe(0);
    expect(cognitive("lua", ["function best(a, b)", "  return a and (b) or 1", "end"])).toBe(2);
  });

  it("counts what a string computes", () => {
    expect(cognitive("ruby", ["def label(a, b)", '  puts "club #{a || b} or none"', "end"])).toBe(1);
    expect(cognitive("swift", ["func label() -> String {", '  return "club \\(a || b) || none"', "}"])).toBe(1);
    expect(cognitive("dart", ["String label() {", "  return 'club ${a || b} || none';", "}"])).toBe(1);
  });

  it("reads the whole condition of an else-if, brackets and all", () => {
    const go = (condition: string) => cognitive("go", ["func Kick(a, b bool) {", "\tif a {", "\t\tpass()", `\t} else if ${condition} {`, "\t\tshoot()", "\t}", "}"]);
    expect(go("a && b")).toBe(3);
    expect(go("(a) && b")).toBe(3);
    expect(go("ready(a) && b")).toBe(3);
    expect(go("same(a, Club{Name: x}) && b")).toBe(3);
    expect(go("(a && b)")).toBe(3);
    // What it guards on the line is none of it.
    const lines = ["void kick(int a, int b) {", "  if (a) {", "    pass();", "  } else if (ready(b)) shoot(a && b);", "}"];
    const cfg = buildRegexControlFlow(lines.join("\n"), "c", { name: "kick", line: 1, endLine: lines.length }, "kick.c");
    expect(cfg!.nodes.map((n) => n.label)).toContain("ready(b)");
  });

  it("takes a character for no string and no brace, and a lifetime for no character", () => {
    const go = (character: string) => cognitive("go", ["func Kick(s string) {", `\tif s[0] == ${character} {`, "\t\tpass()", "\t}", "\tif s == x {", "\t\tshoot()", "\t}", "}"]);
    for (const character of [`'"'`, "'{'", "'}'", "'`'", `'\\''`, "'\\\\'", "'🏆'"]) expect(go(character), character).toBe(2);
    expect(cognitive("rust", ["fn kick<'a, 'b>(s: &'a str, c: char) {", `    if c == '"' {`, "        pass();", "    }", "    if c == '{' {", "        shoot::<'a, 'b>();", "    }", "}"])).toBe(2);
  });
});

describe("regex tier — an `else` in the arm of a choice", () => {
  const measures = (language: string, lines: string[]) => {
    const m = regexStructureMetrics(lines, language as Language, { name: "f", line: 1, endLine: lines.length }, REGEX_COMPLEXITY_DEFAULT.logicalOps);
    return [m?.cognitive, m?.nestingDepth];
  };

  it("belongs to the `if` before it, and to the choice where that holds it", () => {
    // case 1, if 2, else 1, if 3
    const elixir = ["def kick(shot) do", "  case shot do", "    :high ->", "      if home do", "        1", "      else", "        if near, do: 2", "      end", "    _ -> 3", "  end", "end"];
    expect(measures("elixir", elixir)).toEqual([7, 3]);
    const ruby = ["def kick(shot)", "  case shot", "  when :high", "    if home", "      1", "    else", "      return 2 if near", "    end", "  else", "    3 if far", "  end", "end"];
    // … and the arm of the last `else` holds an if 2
    expect(measures("ruby", ruby)).toEqual([9, 3]);
    // with 1, else no more, if 2
    expect(measures("elixir", ["def kick(shot) do", "  with {:ok, a} <- shot do", "    a", "  else", "    :low -> if home, do: 1", "  end", "end"])).toEqual([3, 2]);
  });

  it("counts what a `with` does before its `else`, and without one", () => {
    // with 1, if 2, else 1
    const body = ["def kick(shot) do", "  with {:ok, a} <- shot do", "    if a do", "      1", "    else", "      2", "    end"];
    expect(measures("elixir", [...body, "  end", "end"])).toEqual([4, 2]);
    expect(measures("elixir", [...body, "  else", "    :low -> if home, do: 1", "  end", "end"])).toEqual([6, 2]);
  });
});

describe("regex tier — arms that stand behind an arrow", () => {
  const measures = (language: string, lines: string[]) => {
    const m = regexStructureMetrics(lines, language as Language, { name: "f", line: 1, endLine: lines.length }, REGEX_COMPLEXITY_DEFAULT.logicalOps);
    return [m?.cognitive, m?.nestingDepth];
  };
  const rust = (...body: string[]) => measures("rust", ["fn kick(s: Shot) -> u32 {", ...body, "}"]);

  it("counts what stands in an arm one level deeper than the match", () => {
    // match 1, if 2, operator 1; else 1; while 2
    const arms = ["  Shot::High(n) => {", "    if n > 1 && s.home {", "      return 1;", "    } else {", "      return 2;", "    }", "  }", "  Shot::Low => {", "    while ready() {", "      pass();", "    }", "    3", "  }", "}"];
    expect(rust("match s {", ...arms)).toEqual([7, 2]);
    for (const head of ["let goals = match s {", "let goals: Vec<(u8, u8)> = match s {", "let Kit { size } = match s {", "goals = match s {", "self.goals[0] = match s {", "*goals += match s {"]) expect(rust(head, ...arms), head).toEqual([7, 2]);
    // `==` is no assignment, and a name that begins like the word is another one.
    expect(rust("let goals = matches(s, |c| {", "  1", "});")).toEqual([0, 0]);
  });

  it("counts an arm that is one expression, and one that is a statement with a block", () => {
    // match 1, operator 1, operator 1
    expect(rust("match s {", "  Shot::High(a) => a.ready && a.home,", "  Shot::Low =>", "    s.near || s.far,", "  _ => false,", "}")).toEqual([3, 1]);
    // match 1, if 2, else if 1, operator 1, else 1, if 3
    expect(rust("match s {", "  Shot::High(a) => if a {", "    1", "  } else if b || c {", "    2", "  } else {", "    if d {", "      3", "    }", "  },", "  _ => 4,", "}")).toEqual([9, 3]);
    // match 1, if 2 with its operator 1, else 1
    expect(rust("match s {", "  Shot::High(a) => if a && b { 1 } else { 2 },", "  _ => return 4,", "}")).toEqual([5, 2]);
    // match 1, closure, if 3
    expect(rust("match s {", "  Shot::High(a) => a.iter().any(|b| {", "    if b {", "      return true;", "    }", "    false", "  }),", "  _ => false,", "}")).toEqual([4, 3]);
  });

  it("counts a match in an arm, in its block or behind its arrow", () => {
    // match 1, match 2, if 3
    const inner = ["    Foot::Left => {", "      if home {", "        1", "      }", "    }", "    Foot::Right => 2,"];
    expect(rust("match s {", "  Shot::High(a) => match a {", ...inner, "  },", "  _ => 4,", "}")).toEqual([6, 3]);
    expect(rust("match s {", "  Shot::High(a) => {", "    let goals = match a {", ...inner, "    };", "    goals", "  }", "  _ => 4,", "}")).toEqual([6, 3]);
  });

  it("counts the operators of a guard, and no branch for it", () => {
    // match 1, operator 1
    expect(rust("match s {", "  Shot::High(a) if a > 1 && a < 9 => 1,", "  Shot::Low if ready() => 2,", "  _ => 3,", "}")).toEqual([2, 1]);
    // match 1, operators 2, if 2; a guard over lines is no `if` of the arm before it
    const lines = ["  Shot::Low => 2,", "  Shot::High(a)", "    if a > 1", "      && a < 9", "      || home =>", "  {", "    if ready() {", "      pass();", "    }", "  }", "  _ => 3,"];
    expect(rust("match s {", ...lines, "}")).toEqual([5, 2]);
    // match 1, operator 1: a comma in the brackets of a label ends no arm
    const brackets = ["  Shot::High(a) => 1,", "  Shot::Low(a)", "    if matches!(", "      a.kind(),", "      Kind::Volley | Kind::Header", "    ) =>", "  {", "    return 2;", "  }", "  (", "    Shot::Mid,", "    b,", "  ) if a && b => 3,"];
    expect(rust("match s {", ...brackets, "}")).toEqual([2, 1]);
    // A reference to a reference is no operator.
    expect(rust("match s {", "  &&Shot::Low => 1,", "  _ => 2,", "}")).toEqual([1, 1]);
  });

  it("reads an arm whose label is a character, a brace or runs over lines", () => {
    // match 1, if 2, if 2, if 2
    const armed = (label: string[]) => rust("match (s, c) {", ...label, "    if a {", "      pass();", "    }", "  }", "  '}' => {", "    if b {", "      pass();", "    }", "  }", "  _ => {", "    if c {", "      pass();", "    }", "  }", "}");
    for (const label of [["  '{' => {"], ["  Kit {", "    size,", "  } => {"], ["  Shot::High", "  | Shot::Low => {"], ["  (Shot::High, 'a')", "    if x => {"]]) expect(armed(label), label.join(" ")).toEqual([7, 2]);
  });

  it("draws the arms, each leaving the match", () => {
    const text = ["fn kick(s: Shot) -> u32 {", "    let goals = match s {", "        Shot::High => high(),", "        Shot::Low => {", "            low();", "        }", "        _ => 3,", "    };", "    goals", "}"].join("\n");
    const cfg = buildRegexControlFlow(text, "rust", { name: "kick", line: 1, endLine: 10 }, "kick.rs")!;
    const id = (label: string) => cfg.nodes.find((n) => n.label === label)!.id;
    const from = (label: string) => cfg.edges.filter((e) => e.from === id(label)).map((e) => cfg.nodes.find((n) => n.id === e.to)!.label);
    expect(from("high(),")).toEqual(["goals"]);
    expect(from("low();")).toEqual(["goals"]);
  });

  it("reads a block that opens behind an arrow in a language of `do … end`", () => {
    // case 1, if 2, operator 1, if 3
    expect(measures("elixir", ["def kick(s) do", "  case s do", "    {:ok, a} -> if a && home do", "      if b do", "        1", "      end", "    end", "    _ -> 3", "  end", "end"])).toEqual([7, 3]);
  });
});
