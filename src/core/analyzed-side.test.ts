import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { analyzeWorkingFiles, parseUnifiedHunks, symbolsOfChange } from "./changed-symbols.js";
import { gitBlobs, gitChangedFiles, gitChangedHunks } from "./git-changed-files.js";
import { computeImpactDiff, renderImpactMarkdown, renderImpactText, type ImpactDiffResult } from "./impact-diff.js";
import { impactOfContents } from "./impact-proposed.js";
import { loadReportSummary } from "./report-payload.js";

const fn = (name: string, body: string) => `export function ${name}(): number {\n  return ${body};\n}\n`;
const BASE = [fn("alpha", "1"), fn("bravo", "2"), fn("charlie", "3"), fn("delta", "4"), fn("echo", "5")].join("\n");
const USER = 'import { alpha, bravo, charlie, delta, echo } from "./club";\n' + ["alpha", "bravo", "charlie", "delta", "echo"].map((n) => `export function use${n[0]!.toUpperCase()}${n.slice(1)}() { return ${n}(); }\n`).join("");
const NOTES = Array.from({ length: 8 }, (_, i) => `// line ${i + 1}\n`).join("");
const EDITED = `${NOTES}\n${BASE.replace("return 3;", "return 33;")}`;

const dir = mkdtempSync(join(tmpdir(), "clarifydoc-side-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;

/** A repository whose HEAD holds `base`; `at(version)` writes a version over it and analyzes it, `impact` judges the working tree. */
function repo(base: Record<string, string>) {
  const root = join(dir, `r${++count}`, "app");
  const git = (...a: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
  const write = (files: Record<string, string | null>) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      if (text === null) rmSync(join(root, f), { force: true });
      else writeFileSync(join(root, f), text);
    }
  };
  write(base);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "kickoff");
  return {
    root, git, write,
    async analyzed(files: Record<string, string | null> = {}): Promise<string> {
      write(files);
      const out = join(dir, `out${++count}`);
      await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false });
      return out;
    },
    async impact(out: string, opts: { staged?: boolean } = {}): Promise<ImpactDiffResult> {
      const summary = await loadReportSummary(out);
      const { files, label, added } = await gitChangedFiles(root, opts);
      const hunks = await gitChangedHunks(root, opts);
      return computeImpactDiff(summary, files, { baseLabel: label, addedFiles: added, symbols: await symbolsOfChange(root, out, summary, [...new Set([...hunks.keys(), ...files])], hunks) });
    },
  };
}
const names = (r: ImpactDiffResult) => r.symbolImpact!.changed.map((s) => s.symbol).sort();
const callers = (r: ImpactDiffResult) => r.symbolImpact!.direct.map((s) => s.symbol).sort();

describe("impact reads the changed lines on the side the analysis saw", () => {
  let r: ReturnType<typeof repo>;
  let before: string;
  let between: string;
  let after: string;
  beforeAll(async () => {
    r = repo({ "src/club.ts": BASE, "src/user.ts": USER });
    before = await r.analyzed();
    between = await r.analyzed({ "src/club.ts": `${NOTES}\n${BASE}` });
    after = await r.analyzed({ "src/club.ts": EDITED });
  }, 60_000);

  it("names the edited function and its caller when the analysis was made before the edit, and nothing the insertion pushed down", async () => {
    const i = await r.impact(before);
    expect(names(i)).toEqual(["charlie"]);
    expect(callers(i)).toEqual(["useCharlie"]);
    expect(i.symbolImpact!.changed[0]!.line).toBe(9);
    expect(i.limitations).toBeUndefined();
  });

  it("names the same when the analysis was made after it", async () => {
    const i = await r.impact(after);
    expect(names(i)).toEqual(["charlie"]);
    expect(callers(i)).toEqual(["useCharlie"]);
    expect(i.symbolImpact!.changed[0]!.line).toBe(18);
    expect(i.limitations).toBeUndefined();
  });

  it("finds the function by name when the analysis read neither side, and says so in every form", async () => {
    const i = await r.impact(between);
    expect(names(i)).toEqual(["charlie"]);
    expect(callers(i)).toEqual(["useCharlie"]);
    expect(i.symbolImpact!.changed[0]).toMatchObject({ line: 18, uncertain: true });
    expect(i.limitations!.join()).toMatch(/another version of 1 changed file\(s\) \(src\/club\.ts\)/);
    expect(renderImpactText(i)).toMatch(/charlie {2}\(src\/club\.ts:18\) — uncertain/);
    expect(renderImpactMarkdown(i)).toMatch(/`charlie` \(uncertain/);
  });

  it("without a manifest decides nothing: the analysis is taken for the old side, unmarked", async () => {
    rmSync(join(between, "manifest.json"));
    const i = await r.impact(between);
    expect(i.limitations).toBeUndefined();
    expect(i.symbolImpact!.changed.some((s) => s.uncertain)).toBe(false);
  });
});

describe("both orders name the functions a change adds, removes and re-types", () => {
  let r: ReturnType<typeof repo>;
  let before: string;
  let after: string;
  const edited = BASE.replace(fn("bravo", "2"), "").replace("charlie(): number", "charlie(seat: number): number").replace(fn("echo", "5"), `${fn("substitute", "7")}\n${fn("echo", "5")}`);
  beforeAll(async () => {
    r = repo({ "src/club.ts": BASE, "src/user.ts": USER, "src/gone.ts": fn("retired", "9") });
    before = await r.analyzed();
    after = await r.analyzed({ "src/club.ts": edited, "src/gone.ts": null });
  }, 60_000);

  it("the same functions, marked where the analysis does not hold them", async () => {
    const b = await r.impact(before);
    const a = await r.impact(after);
    expect(names(b)).toEqual(["bravo", "charlie", "retired", "substitute"]);
    expect(names(a)).toEqual(names(b));
    const marks = (i: ImpactDiffResult) => Object.fromEntries(i.symbolImpact!.changed.filter((s) => s.absent).map((s) => [s.symbol, s.absent]));
    expect(marks(b)).toEqual({ substitute: "added" });
    expect(marks(a)).toEqual({ bravo: "removed", retired: "removed" });
    expect(a.limitations!.join()).toMatch(/made after the change removed 2 function\(s\) \(bravo, retired\)/);
  });

  it("the same signature changes: the old side is read from git when the analysis holds the new one", async () => {
    const kinds = (i: ImpactDiffResult) => i.symbolImpact!.signatureChanges!.map((c) => `${c.symbol} ${c.kind}`).sort();
    const b = kinds(await r.impact(before));
    expect(b).toEqual(["bravo removed", "charlie arity", "retired removed"]);
    expect(kinds(await r.impact(after))).toEqual(b);
  });
});

describe("an insertion belongs to the function it lies inside", () => {
  const PY = "def alpha():\n    return 1\n\n\ndef bravo():\n    x = 2\n";
  const cases: Array<[string, string, string, string, string[]]> = [
    ["a function inserted between two others", "club.ts", BASE, BASE.replace(fn("bravo", "2"), `${fn("spare", "8")}\n${fn("bravo", "2")}`), ["spare"]],
    ["a statement inserted inside a body", "club.ts", BASE, BASE.replace("  return 2;", "  void 0;\n  return 2;"), ["bravo"]],
    ["a statement appended to an indented body", "club.py", PY, `${PY}    return x\n`, ["bravo"]],
    ["a note and a blank line above a function", "club.ts", BASE, BASE.replace("export function bravo", "// the wing\n\nexport function bravo"), []],
    ["blank lines between two functions", "club.ts", BASE, BASE.replace("export function bravo", "\n\nexport function bravo"), []],
    ["a decorator written above a function", "club.py", PY, PY.replace("def bravo", "@memoize\ndef bravo"), ["bravo"]],
    ["a local function added to a body", "club.ts", BASE, BASE.replace("  return 2;", "  function local() {\n    return 1;\n  }\n  return 2;"), ["bravo", "bravo.local"]],
  ];
  it.each(cases)("%s", async (_what, file, was, now, expected) => {
    const r = repo({ [file]: was });
    const before = await r.analyzed();
    const after = await r.analyzed({ [file]: now });
    expect(names(await r.impact(before))).toEqual(expected);
    expect(names(await r.impact(after))).toEqual(expected);
  }, 60_000);

  it("a blank line inside a constant's text changes the constant, one beside it only the file", async () => {
    const was = "export const CHANT = `one\ntwo`;\n\nexport const CREST = 1;\n";
    const r = repo({ "song.ts": was, "stand.ts": 'import { CHANT } from "./song";\nexport const sing = () => CHANT;\n' });
    const out = await r.analyzed();
    r.write({ "song.ts": was.replace("one\n", "one\n\n") });
    const inside = await r.impact(out);
    expect(inside.symbolImpact!.moduleLevel).toEqual([]);
    expect(inside.dependents).toEqual(["stand.ts"]);
    r.write({ "song.ts": was.replace(";\n\n", ";\n\n\n") });
    expect((await r.impact(out)).symbolImpact!.moduleLevel).toEqual(["song.ts"]);
  }, 60_000);

  it("a method added to an interface still charges the type", async () => {
    const was = "export interface Squad {\n  pick(): number;\n}\n";
    const r = repo({ "squad.ts": was, "home.ts": 'import { Squad } from "./squad";\nexport class Home implements Squad {\n  pick() { return 1; }\n}\n' });
    const before = await r.analyzed();
    r.write({ "squad.ts": was.replace("}\n", "  drop(): number;\n}\n") });
    expect((await r.impact(before)).dependents).toEqual(["home.ts"]);
  }, 60_000);
});

describe("which content the diff's sides are", () => {
  it("judges a staged version by itself, not by the file on disk", async () => {
    const r = repo({ "src/club.ts": BASE, "src/user.ts": USER });
    const before = await r.analyzed();
    r.write({ "src/club.ts": EDITED });
    r.git("add", "src/club.ts");
    const disk = await r.analyzed({ "src/club.ts": EDITED.replace("return 5;", "return 55;") });
    for (const out of [before, disk]) expect(names(await r.impact(out, { staged: true }))).toEqual(["charlie"]);
    expect((await r.impact(disk, { staged: true })).limitations!.join()).toMatch(/another version/);
    expect(names(await r.impact(disk))).toEqual(["charlie", "echo"]);
  }, 60_000);

  it("knows a checkout with CRLF line breaks as the version git stores with LF", async () => {
    const r = repo({ "src/club.ts": BASE, "src/user.ts": USER });
    r.git("config", "core.autocrlf", "true");
    const crlf = (s: string) => s.replace(/\n/g, "\r\n");
    const before = await r.analyzed({ "src/club.ts": crlf(BASE) });
    const after = await r.analyzed({ "src/club.ts": crlf(EDITED) });
    for (const out of [before, after]) {
      const i = await r.impact(out);
      expect(names(i)).toEqual(["charlie"]);
      expect(i.limitations).toBeUndefined();
    }
  }, 60_000);

  it("leaves a changed file the analysis does not hold to the file-level answer", async () => {
    const r = repo({ "src/club.ts": BASE, "src/user.ts": USER, "kit/spare.ts": fn("spare", "1"), ".clarifydocignore": "kit/\n" });
    const out = await r.analyzed();
    r.write({ "kit/spare.ts": fn("spare", "2") });
    const i = await r.impact(out);
    expect(names(i)).toEqual([]);
    expect(i.unknownFiles).toEqual(["kit/spare.ts"]);
    r.write({ "kit/spare.ts": null });
    expect(names(await r.impact(out))).toEqual([]);
  }, 60_000);

  it("reads objects by id in one go, leaving out what names no blob, and nothing where git fails", async () => {
    const r = repo({ "club.txt": "ü\nhome\n", "none.txt": "" });
    const id = (what: string) => r.git("rev-parse", what).trim();
    const [club, none, tree] = [id("HEAD:club.txt"), id("HEAD:none.txt"), id("HEAD^{tree}")];
    const got = await gitBlobs(r.root, ["0123456789", tree, club, "--batch", none]);
    expect([...got].map(([k, v]) => [k, v.toString()])).toEqual([[club, "ü\nhome\n"], [none, ""]]);
    expect((await gitBlobs(join(dir, "nowhere"), [club])).size).toBe(0);
  });

  it("reads a hunk's own lines as text, whatever they look like", () => {
    const diff = ["diff --git a/notes.sql b/notes.sql", "index 1111111..2222222 100644", "--- a/notes.sql", "+++ b/notes.sql", "@@ -3 +3 @@", "--- a/old.sql", "+++ b/new.sql", "@@ -9 +8,0 @@", "-x", ""].join("\n");
    const h = parseUnifiedHunks(diff);
    expect([...h.pairs!.keys()]).toEqual(["notes.sql"]);
    expect(h.pairs!.get("notes.sql")).toEqual([{ old: [3, 3], new: [3, 3] }, { old: [9, 9], new: [9, 8] }]);
    expect(h.blobs!.get("notes.sql")).toEqual({ old: "1111111", new: "2222222" });
  });

  it("judges a proposed edit of a file that moved on since the analysis by name", async () => {
    const r = repo({ "src/club.ts": BASE, "src/user.ts": USER });
    const out = await r.analyzed();
    r.write({ "src/club.ts": `${NOTES}\n${BASE}` });
    const i = await impactOfContents(await loadReportSummary(out), out, r.root, new Map([["src/club.ts", EDITED]]));
    expect(names(i)).toEqual(["charlie"]);
    expect(i.symbolImpact!.changed[0]!.uncertain).toBe(true);
  }, 60_000);
});

describe("one function is found again on the other side", () => {
  const rows = (i: ImpactDiffResult) => i.symbolImpact!.changed.map((s) => `${s.symbol}:${s.line}${s.absent ? ` ${s.absent}` : ""}`);
  const orders = async (file: string, was: string, now: string): Promise<[ImpactDiffResult, ImpactDiffResult]> => {
    const r = repo({ [file]: was });
    const before = await r.analyzed();
    const after = await r.analyzed({ [file]: now });
    return [await r.impact(before), await r.impact(after)];
  };

  it.each([
    ["Club.java", (n: string) => `public class Club {\n  @Deprecated\n  public int ${n}(int seat) {\n    return seat;\n  }\n}\n`],
    ["Club.kt", (n: string) => `class Club {\n  @JvmStatic\n  fun ${n}(seat: Int): Int {\n    return seat\n  }\n}\n`],
    ["Club.cs", (n: string) => `public class Club {\n  [Obsolete]\n  public int ${n}(int seat) {\n    return seat;\n  }\n}\n`],
    ["Club.php", (n: string) => `<?php\nclass Club {\n  #[Pure]\n  public function ${n}($seat) {\n    return $seat;\n  }\n}\n`],
  ])("a method renamed under an annotation that stays is one removed and one added: %s", async (file, text) => {
    const [b, a] = await orders(file, text("bravo"), text("striker"));
    expect(names(b)).toEqual(["Club.bravo", "Club.striker"]);
    expect(names(a)).toEqual(names(b));
    expect(b.symbolImpact!.changed.find((s) => s.absent)).toMatchObject({ symbol: "Club.striker", absent: "added" });
    expect(a.symbolImpact!.changed.find((s) => s.absent)).toMatchObject({ symbol: "Club.bravo", absent: "removed" });
    expect(a.limitations!.join()).toMatch(/removed 1 function/);
  }, 60_000);

  it("the edited one of two definitions of a name, by its own line", async () => {
    const was = "import sys\nif sys.home:\n    def shout(x):\n        return 1\nelse:\n    def shout(x):\n        return 2\n";
    const now = was.replace(/shout\(x\)(?=:\n +return 2)/, "shout(x, y=1)");
    for (const i of await orders("club.py", was, now)) expect(rows(i)).toEqual(["shout:6"]);
  }, 60_000);

  it("the definition that stays when the change removes the other of its name", async () => {
    const was = "import sys\nif sys.home:\n    def shout(x):\n        return 1\nelse:\n    def shout(x):\n        return 2\n";
    const [, a] = await orders("club.py", was, was.replace("else:\n    def shout(x):\n        return 2\n", ""));
    expect(rows(a)).toEqual(["shout:3"]);
  }, 60_000);

  it("an overload whose parameter type changed", async () => {
    const was = "public class Club {\n  public int pick(int seat) {\n    return seat;\n  }\n\n  public int pick(String name) {\n    return 1;\n  }\n}\n";
    const [b, a] = await orders("Club.java", was, was.replace("int seat", "long seat"));
    expect(rows(b)).toEqual(["Club.pick(int):2"]);
    expect(rows(a)).toEqual(["Club.pick(long):2"]);
  }, 60_000);

  // Callbacks named by the line they stand on.
  const BOARD = '<script setup lang="ts">\nimport { ref, watch } from "vue";\nconst score = ref(0);\nconst clock = ref(0);\nwatch(score, () => {\n  paint();\n});\nwatch(clock, () => {\n  ring();\n});\nfunction paint() {}\nfunction ring() {}\nfunction goal() { score.value++; clock.value++; }\n</script>\n';
  const under = (notes: string) => BOARD.replace('"vue";\n', `"vue";\n${notes}`);
  const BOARD_EDITED = under("// kickoff\n// whistle\n").replace("watch(clock, () => {", "watch(clock, () => { // edited");

  it("a callback whose first line was edited and moved is one row", async () => {
    const [b, a] = await orders("Board.vue", BOARD, BOARD_EDITED);
    expect(rows(b)).toEqual(["<watch@8>:8"]);
    expect(rows(a)).toEqual(["<watch@10>:10"]);
  }, 60_000);

  it("a callback the change only pushed down is not removed, and nothing is said when one of its name went", async () => {
    const removed = (i: ImpactDiffResult) => i.symbolImpact!.signatureChanges?.map((c) => `${c.symbol} ${c.kind}`) ?? [];
    const pushed = under("// kickoff\n");
    for (const i of await orders("Board.vue", BOARD, pushed)) expect(removed(i)).toEqual([]);
    const fewer = pushed.replace(/watch\(score[^]*?\}\);\n/, "");
    for (const i of await orders("Board.vue", BOARD, fewer)) expect(removed(i)).toEqual([]);
    const none = fewer.replace(/watch\(clock[^]*?\}\);\n/, "");
    for (const i of await orders("Board.vue", BOARD, none)) expect(removed(i)).toEqual(["<watch@5> removed", "<watch@8> removed"]);
  }, 60_000);

  it("an example named by its line is one row", async () => {
    const was = 'RSpec.describe Club do\n  it { expect(subject.seats).to eq(1) }\n\n  it { expect(subject.fans).to eq(2) }\nend\n';
    const [b, a] = await orders("spec/club_spec.rb", was, "# early\n" + was.replace("eq(2)", "eq(3)"));
    expect(rows(b)).toEqual(["Club › example at line 4:4"]);
    expect(rows(a)).toEqual(["Club › example at line 5:5"]);
  }, 60_000);

  it("and is found by its order in an analysis that read neither side, or claimed neither added nor removed", async () => {
    const r = repo({ "Board.vue": BOARD });
    const between = await r.analyzed({ "Board.vue": under("// early\n") });
    const fewer = await r.analyzed({ "Board.vue": under("// early\n").replace(/watch\(score[^]*?\}\);\n/, "") });
    r.write({ "Board.vue": BOARD_EDITED });
    const i = await r.impact(between);
    expect(rows(i)).toEqual(["<watch@9>:9"]);
    expect(i.symbolImpact!.changed[0]!.uncertain).toBe(true);
    const unknown = await r.impact(fewer);
    expect(rows(unknown)).toEqual(["<watch@10>:10 unknown"]);
    expect(renderImpactText(unknown)).toMatch(/<watch@10> {2}\(Board\.vue:10\) — uncertain: another version was analyzed/);
  }, 60_000);
});

describe("callers in a version that is neither side", () => {
  const CLUB = "export function pass(a: number): number {\n  return a;\n}\nexport function shoot() {\n  return pass(1);\n}\n";
  const FAN = 'import { pass } from "./club";\nexport function fan() {\n  return pass(1);\n}\n';
  const BENCH = 'import { pass } from "./club";\nexport const bench = pass(1);\n';
  const changeOf = (i: ImpactDiffResult) => i.symbolImpact!.signatureChanges!.map((c) => `${c.symbol} ${c.kind} ${c.breaking}`);
  it("a call the same change rewrites strands nobody, one it leaves alone does", async () => {
    const r = repo({ "club.ts": CLUB, "fan.ts": FAN, "bench.ts": BENCH });
    const out = await r.analyzed();
    // The three files move on, then the signature changes with every call.
    const later = { "club.ts": `// note\n${CLUB}`, "fan.ts": `// note\n${FAN}`, "bench.ts": `// note\n${BENCH}` };
    r.write(later);
    r.git("commit", "-qam", "notes");
    const edited = (s: string) => s.replace("a: number", "a: string").replace("pass(1)", 'pass("1")');
    r.write({ "club.ts": edited(later["club.ts"]), "fan.ts": edited(later["fan.ts"]), "bench.ts": edited(later["bench.ts"]) });
    expect(changeOf(await r.impact(out))).toEqual(["pass param-type false"]);
    // `fan` is edited, but not where it calls.
    r.write({ "fan.ts": later["fan.ts"].replace("fan() {", "fan() { // sing") });
    expect(changeOf(await r.impact(out))).toEqual(["pass param-type true"]);
    // The statement at module level stays while an import beside it changes.
    r.write({ "fan.ts": edited(later["fan.ts"]), "bench.ts": later["bench.ts"].replace("./club", "./club.js") });
    expect(changeOf(await r.impact(out))).toEqual(["pass param-type true"]);
  }, 60_000);
});

describe("a path that climbs out of the project", () => {
  it("is neither read from git nor written to the disk", async () => {
    const r = repo({ "src/club.ts": BASE });
    const out = await r.analyzed();
    r.write({ "note.txt": fn("intruder", "1") });
    const id = r.git("hash-object", "-w", "note.txt").trim();
    const outside = join(dir, "tmp");
    const inner = join(outside, "a", "b");
    mkdirSync(inner, { recursive: true });
    const kept = process.env.TMPDIR;
    process.env.TMPDIR = inner;
    try {
      const path = "../../../escaped.ts";
      const hunks = parseUnifiedHunks([`diff --git a/${path} b/${path}`, `index 1111111..${id} 100644`, `--- a/${path}`, `+++ b/${path}`, "@@ -1 +1,3 @@", ""].join("\n"));
      const found = await symbolsOfChange(r.root, out, await loadReportSummary(out), [path], hunks);
      expect(found.changed).toEqual([]);
      expect((await analyzeWorkingFiles(r.root, [path], new Map([[path, fn("intruder", "1")]]))).size).toBe(0);
      for (const at of [outside, join(outside, "a"), inner]) for (const f of ["escaped.ts", "escaped.ts.json"]) expect(existsSync(join(at, f))).toBe(false);
    } finally {
      if (kept === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = kept;
    }
  }, 60_000);
});
