/**
 * E-575: a call recovered from an unexpanded macro's arguments (`CHECK_EQ(1, blow(2))`) states its argument count as a
 * parsed call does, so the overload pass chooses the body of that arity.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { readCpp } from "./antlr.js";

const SOURCE = `int blow(int a) { return 0; }
int blow(int a, int b) { return 0; }
int blow(int a, int b, int c) { return 0; }
int count(int a, int b) { return 0; }
int count(int a) { return 0; }
void one() { CHECK_EQ(1, blow(2)); }
void two() { CHECK_EQ(2, blow(2, 3)); }
void nested() { CHECK_EQ(3, count(blow(1, 2), 3)); }
void bracedAndCalled() { CHECK_EQ(4, blow((2), {3, 4}[0], count(1, 2))); }
int shoot(int a, int b) { return a + b; }
int shoot(const char* s, int b) { return b; }
void tap() { CHECK(shoot({1, 2}) == 3); }
void templated() { CHECK_EQ(5, count(std::pair<int, int>(1, 2))); }
`;

describe("calls recovered from a macro's arguments (E-575)", () => {
  it("state the argument count, so the overload of that arity is chosen", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "league.cc": SOURCE });
    try {
      const lines = SOURCE.split("\n");
      const at = (caller: string, name: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === name).map((l) => `${lines[l.targetLine - 1]!.split("{")[0]!.trim()} ${l.confidence}`);
      expect(at("one", "blow")).toEqual(["int blow(int a) EXTRACTED"]);
      expect(at("two", "blow")).toEqual(["int blow(int a, int b) EXTRACTED"]);
      expect(at("nested", "blow")).toEqual(["int blow(int a, int b) EXTRACTED"]);
      expect(at("nested", "count")).toEqual(["int count(int a, int b) EXTRACTED"]);
      expect(at("bracedAndCalled", "blow")).toEqual(["int blow(int a, int b, int c) EXTRACTED"]);
      expect(at("bracedAndCalled", "count")).toEqual(["int count(int a, int b) EXTRACTED"]);
      // Decoy: a count read off tokens (`shoot({1, 2})` counts one) never says no definition accepts the call: a default on an earlier
      // declaration would give a definition the arity it lacks, so the link stays.
      expect(at("tap", "shoot").length).toBe(1);
      // Decoy: template arguments hold a comma, so `count(std::pair<int, int>(1, 2))` states no count (reading two would pick
      // `count(int a, int b)`); the call may mean either overload, a tie resting where the link was.
      expect(at("templated", "count")).toEqual(["int count(int a) AMBIGUOUS"]);
    } finally {
      await scan.done();
    }
  });
});

const NON_DEDUCIBLE = `template <class F, class... A> int pass_front(F&& f, A&&... a) { return 1; }
template <auto Fn, class... A> int pass_front(A&&... a) { return 2; }
template <class T> T forge() { return T(); }
int forge(int seed) { return seed; }
template <class T, class R = int> R scale(T v) { return 1; }
int scale(int v, int w) { return v; }
struct Garage { template <class R> R park() { return R(); } int park() { return 0; } };
int kick(int x) { return x; }
void plain() { auto p = pass_front(kick); }
void named() { auto q = pass_front<&kick>(3); }
void seeded() { forge(3); }
void written() { forge<int>(); }
void defaulted() { int s = scale(3, 4); }
`;

describe("a template parameter nothing deduces (E-575)", () => {
  beforeAll(async () => { await ensureLanguagesLoaded(["cpp"]); });

  it("excludes the function from a call writing no template arguments, beside a namesake that can be called", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "league.cc": NON_DEDUCIBLE });
    try {
      const lines = NON_DEDUCIBLE.split("\n");
      const at = (caller: string, name: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === name).map((l) => `${lines[l.targetLine - 1]!.slice(0, 30).trim()} ${l.confidence}`);
      expect(at("plain", "pass_front")).toEqual(["template <class F, class... A> EXTRACTED"]);
      // The call writing its template arguments (`<&kick>`, a value) reaches the overload whose head takes one (`auto Fn`).
      expect(at("named", "pass_front")).toEqual(["template <auto Fn, class... A> EXTRACTED"]);
      expect(at("seeded", "forge")).toEqual(["int forge(int seed) { return s EXTRACTED"]);
      expect(at("written", "forge").length).toBe(1);
      expect(at("written", "forge")[0]).toContain("template <class T> T forge()");
    } finally {
      await scan.done();
    }
  });

  it("states requiresTemplateArgs on the function only", () => {
    const fns = extractWithRegex(NON_DEDUCIBLE, "league.cc", "cpp", undefined, readCpp(NON_DEDUCIBLE)).functions;
    expect(fns.filter((f) => f.requiresTemplateArgs).map((f) => `${f.name}@${f.line}`)).toEqual(["pass_front@2", "forge@3"]);
  });
});
