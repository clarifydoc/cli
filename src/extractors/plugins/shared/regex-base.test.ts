import { describe, it, expect } from "vitest";
import {
  extractFunctionsWithSpec,
  extractClassesWithSpec,
  extractCallsFromBody,
  dedentLine,
  findEndLine,
  isControlFlowKeyword,
} from "./regex-base.js";
import { cppSpec } from "../cpp/index.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import type { Language } from "../../../types/analysis.js";
import "../../registry.js";

const fns = (src: string) => extractFunctionsWithSpec(src.split("\n"), cppSpec);
const fnNames = (src: string) => fns(src).map((f) => f.name);

describe("control-flow keyword guard (function extraction)", () => {
  it("does not extract indented control-flow statements as functions", () => {
    // Backtracking defeats the cpp pattern's `(?!if\b|…)` lookahead: `^\s*`
    // gives back a tab, the optional type-part absorbs it, and `if` lands in
    // the name capture. The name-level guard must reject these.
    const names = fnNames(`
void CAStreamBasicDescription::Print() {
\tif (fmt.mFormatID != kAudioFormatLinearPCM) {
\t\tfprintf(stderr, "oops");
\t}
\tfor (int i = 0; i < n; ++i) {
\t\tprocess(i);
\t}
\twhile (isdigit(*p)) {
\t\t++p;
\t}
\tswitch (mode) {
\t\tcase 1: break;
\t}
\tforeach (Item* item, list) {
\t\titem->update();
\t}
}
    `);
    expect(names).toEqual(["Print"]);
  });

  it("keeps real functions whose names merely contain a keyword", () => {
    const names = fnNames(`
bool ifNeeded(int x) {
\treturn x > 0;
}
void doSwitch(Mode m) {
\tapply(m);
}
    `);
    expect(names).toEqual(["ifNeeded", "doSwitch"]);
  });

  it("does not extract control-flow statements as class methods", () => {
    const classes = extractClassesWithSpec(
      `
class TrackDAO {
\tvoid addTrack(Track* t) {
\t\tif (t->isValid()) {
\t\t\tstore(t);
\t\t}
\t}
};
      `.split("\n"),
      cppSpec,
    );
    expect(classes).toHaveLength(1);
    expect(classes[0]!.methods.map((m) => m.name)).toEqual(["addTrack"]);
  });

  it("is case-insensitive (VB `If (...)`)", () => {
    expect(isControlFlowKeyword("If")).toBe(true);
    expect(isControlFlowKeyword("FOREACH")).toBe(true);
    expect(isControlFlowKeyword("ifNeeded")).toBe(false);
  });
});

describe("control-flow keyword guard (call extraction)", () => {
  it("does not record if/for/while/switch as calls", () => {
    const body = `
\tif (isValid(x)) {
\t\tfor (int i = 0; i < n; ++i) {
\t\t\tquery.bindValue(i, x);
\t\t}
\t} else if (check(y)) {
\t\twhile (hasNext()) { advance(); }
\t\tswitch (mode) { default: break; }
\t}
    `.split("\n");
    const calls = extractCallsFromBody(body, 0, body.length, ["//"]);
    const names = calls.map((c) => c.name);
    expect(names).toContain("isValid");
    expect(names).toContain("query.bindValue");
    expect(names).toContain("check");
    expect(names).toContain("hasNext");
    expect(names).toContain("advance");
    for (const kw of ["if", "for", "while", "switch", "foreach"]) {
      expect(names).not.toContain(kw);
    }
  });
});

describe("brace block end — declarations with no body", () => {
  const end = (src: string, at = 0) => findEndLine(src.split("\n"), at, "brace");

  it("does not let a bodyless declaration adopt the next block", () => {
    // Before the `head`/`declarationComplete` guard the scanner kept going
    // until SOME block closed, so a prototype took the NEXT routine's range —
    // and with it that routine's calls (seen as cross-routine call bleed in
    // the SQL fixture, and as a `case class` owning the next class's methods
    // in Scala).
    const src = ["int find(int id);", "", "int helper(int id) {", "  return compute(id);", "}"].join("\n");
    expect(end(src)).toBe(1);
    expect(end(src, 2)).toBe(5);
  });

  it("still finds an Allman-style body on the following line", () => {
    expect(end(["int find(int id)", "{", "  return compute(id);", "}"].join("\n"))).toBe(4);
  });

  it("looks past blank lines and comments for an Allman brace", () => {
    expect(end(["int find(int id)", "", "// why", "{", "  return 1;", "}"].join("\n"))).toBe(6);
  });

  it("keeps a multi-line parameter list attached to its body", () => {
    expect(end(["int find(", "    int id,", "    int tenant) {", "  return 1;", "}"].join("\n"))).toBe(5);
  });

  it("treats a wrapped inheritance clause as a continuation", () => {
    expect(end(["class Foo", "    extends Bar {", "  int x;", "}"].join("\n"))).toBe(4);
  });

  it("ends a declaration that trails off into an expression body", () => {
    // Scala `def apply(): X = new X(...)` — complete on one line, no block.
    expect(end(["def apply(): X = new X(y)", "", "class Other {", "  val z = 1", "}"].join("\n"))).toBe(1);
  });
});

describe("one-line bodies and string literals in regex call extraction", () => {
  it("finds where a declaration line's own body starts", async () => {
    const { inlineBodyColumn } = await import("./regex-base.js");
    const at = (line: string, name: string) => {
      const col = inlineBodyColumn(line, line.indexOf(name) + name.length);
      return col < 0 ? null : line.slice(col).trim();
    };
    expect(at("func (s *Svc) One(id int) { s.repo.Find(id) }", "One")).toBe("s.repo.Find(id) }");
    expect(at("  def f(r: Repo): Unit = r.loadAll()", "f")).toBe("r.loadAll()");
    expect(at("  void save() => _repo.save();", "save")).toBe("_repo.save();");
    expect(at("func load(id: Int = 3) -> Player? {", "load")).toBe("");
    expect(at("  Future<void> f({required this.x}) async {", "f")).toBe("");
    expect(at("int f(int a);", "f")).toBeNull();
    expect(at("local f = function(x)", "f")).toBeNull();
    expect(at("sub handler { my $x = shift; $x->go() }", "handler")).toBe("my $x = shift; $x->go() }");
  });

  it("blanks string contents but keeps interpolated code", async () => {
    const { blankStringLiterals } = await import("./regex-base.js");
    expect(blankStringLiterals("String d() => 'PlayerService($baseUrl)';")).not.toMatch(/PlayerService\(/);
    expect(blankStringLiterals('puts "a #{repo.find(1)} b"')).toContain("#{repo.find(1)}");
    expect(blankStringLiterals('let s = "\\(repo.load())"')).toContain("\\(repo.load())");
    expect(blankStringLiterals("fn f<'a>(x: &'a Foo) { x.bar() }")).toBe("fn f<'a>(x: &'a Foo) { x.bar() }");
  });

  it("keeps the code between literals and every interpolation hole in place", async () => {
    const { blankStringLiterals } = await import("./regex-base.js");
    expect(blankStringLiterals('club.sign("Player") + garage.park("Car")')).toBe('club.sign("      ") + garage.park("   ")');
    expect(blankStringLiterals('log($"Score {match.Home()} to {match.Away()}")')).toBe('log($"      {match.Home()}    {match.Away()}")');
    expect(blankStringLiterals('x = "a ${{b}} c" // "note"', ["//"])).toBe('x = "  ${{b}}  "          ');
    expect(blankStringLiterals("Dim s = \"Car\" ' \"Garage\"", ["'"])).toBe('Dim s = "   "           ');
    expect(blankStringLiterals('open("unclosed(club)')).toBe('open("unclosed(club)');
  });
});

describe("class properties under a wrapped header", () => {
  it("scans fields from the line that opens the body", async () => {
    const { extractClassesWithSpec } = await import("./regex-base.js");
    const spec = {
      language: "dart", extensions: [".dart"], functionPatterns: [], importPatterns: [], lineCommentPrefixes: ["//"],
      classPatterns: [{ pattern: /^\s*class\s+(\w+)/ }],
      propertyPatterns: [{ pattern: /^\s*final\s+(\w+)\s+(\w+);/, build: (m: RegExpMatchArray) => ({ name: m[2]!, type: m[1]!, visibility: null, isStatic: false, isReadonly: true }) }],
    } as any;
    const lines = ["class A extends B", "    implements C {", "  final Repo repo;", "}"];
    const [cls] = extractClassesWithSpec(lines, spec);
    expect(cls!.properties.map((p) => [p.name, p.type])).toEqual([["repo", "Repo"]]);
  });
});

describe("indent block end", () => {
  it("runs a block nothing dedents after to the end of the file, however long", () => {
    const lines = ["def last", ...Array.from({ length: 30 }, (_, i) => `  step${i}`)];
    expect(findEndLine(lines, 0, "indent")).toBe(lines.length);
    expect(findEndLine(["def a", "  x", "def b", "  y"], 0, "indent")).toBe(2);
  });

  it("ends on the last line deeper than the opener, not on what separates it from the next block", () => {
    const end = (src: string[], at = 0) => findEndLine(src, at, "indent");
    expect(end(["def a", "  x", "", "", "def b", "  y"])).toBe(2);
    expect(end(["def a", "  x", "", "# What b does.", "# It kicks off.", "def b", "  y"])).toBe(2);
    // The last block of a file: its final newline and a trailing comment are outside.
    expect(end(["def a", "  x", "", "# The end.", ""])).toBe(2);
    // A comment on the level of the member it follows (tabs, one level down).
    expect(end(["class Club", "\tdef a", "\t\tx", "", "\t# What b does.", "\tdef b", "\t\ty", ""], 1)).toBe(3);
    // A declaration with no body is its own line.
    expect(end(["def a", "", "# What b does.", "def b"])).toBe(1);
  });

  it("keeps a blank line or a column-0 comment with more of the body below it, and a comment as deep as the body", () => {
    const end = (src: string[]) => findEndLine(src, 0, "indent");
    expect(end(["def a", "  x", "", "# why", "  y", "", "def b"])).toBe(5);
    expect(end(["def a", "  x", "  # nothing more to do", "", "def b"])).toBe(3);
  });

  it("leaves a closing word out of the span, whatever stands above it", () => {
    expect(findEndLine(["def a", "  x", "end", "", "def b"], 0, "indent")).toBe(2);
    expect(findEndLine(["def a", "  x", "", "end"], 0, "indent")).toBe(2);
    expect(dedentLine(["def a", "  x", "", "end"], 0)).toBe(3);
    expect(dedentLine(["def a", "  x", ""], 0)).toBe(3);
  });
});

describe("spans of the indent-based front ends", () => {
  const spans = (src: string, file: string, language: string) => {
    const a = extractWithRegex(src, file, language as Language);
    return Object.fromEntries([...a.functions, ...a.classes.flatMap((c) => c.methods)].map((f) => [`${f.name}:${f.line}`, f.endLine]));
  };

  it("ends an Erlang clause on its last code line, before a blank line or a `%` comment", () => {
    const src = "-module(club).\n\nkick(home) ->\n    ok;\n\n%% The away side.\nkick(away) ->\n    A = 1,\n\n    A.\n\n\nwin() ->\n    ok.\n";
    expect(spans(src, "club.erl", "erlang")).toEqual({ "kick:3": 4, "kick:7": 10, "win:13": 14 });
  });

  it("keeps a last line that starts with `#` where the language writes no comment so", () => {
    const src = "-module(club).\n\nsquad() ->\n#{captain => captain(),\n  keeper => keeper()}.\n\nbench() ->\n#{first => keeper()}.\n\ncaptain() -> 1.\n";
    const a = extractWithRegex(src, "club.erl", "erlang");
    expect(a.functions.concat(a.classes.flatMap((c) => c.methods)).find((f) => f.name === "bench")!.calls.map((c) => c.name)).toEqual(["keeper"]);
    expect(spans(src, "club.erl", "erlang")).toEqual({ "squad:3": 5, "bench:7": 8, "captain:10": 10 });
  });

  it("ends a GDScript function before the comment of the next one", () => {
    const src = "extends Node\n\nfunc kick():\n\tball.move()\n\n# Ends the match.\nfunc whistle():\n\tvar a = 1\n\n# still the whistle\n\tball.stop()\n\n";
    expect(spans(src, "match.gd", "gdscript")).toEqual({ "kick:3": 4, "whistle:7": 11 });
  });

  it("ends a Crystal method above its `end`", () => {
    const src = "class Club\n  def kick\n    ball.move\n\n  end\n\n  # Ends the match.\n  def whistle\n    ball.stop\n  end\nend\n";
    expect(spans(src, "club.cr", "crystal")).toEqual({ "kick:2": 3, "whistle:8": 9 });
  });
});
