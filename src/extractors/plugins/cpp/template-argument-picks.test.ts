/**
 * E-575: a call writing template arguments reaches only a function whose template head can take them: never a plain function,
 * and a value argument (`&kick`) only a value parameter (`auto Fn`), a type argument (`int`) only a type parameter.
 */
import { describe, expect, it } from "vitest";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";

const SOURCE = `void kick(int n) {}
template <class F, class... A> auto pass_front(F&& f, A&&... a) { return 1; }
template <auto Fn, class... A> auto pass_front(A&&... a) { return 2; }
template <class T> int twin(T a) { return 1; }
int twin(int a) { return 2; }
template <int N> int gear(int a) { return 1; }
template <class T> int gear(int a) { return 2; }
struct Garage {
  template <class T> int park(T a) { return 1; }
  int park(int a) { return 2; }
};
void drill() {
  auto p = pass_front(kick);
  auto q = pass_front<&kick>(3);
}
void mixed(int a) {
  twin<int>(a);
  twin(a);
}
void byType() { gear<long>(1); }
void byValue() { gear<4>(1); }
void viaMember(Garage& g, int a) { g.park<int>(a); }
`;

describe("C++ calls writing template arguments (E-575)", () => {
  it("reaches the overload whose template head takes the written arguments", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.cc": SOURCE });
    try {
      const lines = SOURCE.split("\n");
      const at = (line: number) => (scan.summary.symbolLinks ?? []).filter((l) => l.sourceLine === line).map((l) => lines[l.targetLine - 1]!.trim());
      const row = (needle: string) => lines.findIndex((l) => l.includes(needle)) + 1;
      expect(at(row("pass_front(kick)"))).toEqual([lines[1]!.trim()]);
      expect(at(row("pass_front<&kick>"))).toEqual([lines[2]!.trim()]);
      expect(at(row("twin<int>(a)"))).toEqual([lines[3]!.trim()]);
      expect(at(row("gear<long>"))).toEqual([lines[6]!.trim()]);
      expect(at(row("gear<4>"))).toEqual([lines[5]!.trim()]);
      // A member is no free function: written arguments never rule its overloads out.
      expect((scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "viaMember" && l.callName.endsWith("park")).length).toBeGreaterThan(0);
    } finally {
      await scan.done();
    }
  });

  it("never takes a twin under a preprocessor branch for a plain function", async () => {
    const source = `template <class Dest, class Source>
#if defined(FAST_CAST)
inline Dest cast_to(const Source& source) { return Dest(source); }
#else
inline Dest cast_to(const Source& source) { return Dest(source + 0); }
#endif
void use(int v) { cast_to<long>(v); }
`;
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "cast.cc": source });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "use");
      // Both branches stay candidates: the written arguments rule neither out.
      expect(links.map((l) => [l.confidence, l.overloadsFit])).toEqual([["AMBIGUOUS", 2]]);
    } finally {
      await scan.done();
    }
  });

  it("states the template parameter kinds of a free function", async () => {
    const [a] = await analyzeEach({ "garage.cc": SOURCE }, { language: "cpp" });
    const kinds = a!.functions.filter((f) => f.templateParameterKinds).map((f) => `${f.name}:${f.templateParameterKinds!.join(",")}`);
    expect(kinds).toEqual(["pass_front:type,pack", "pass_front:value,pack", "twin:type", "twin:", "gear:value", "gear:type"]);
  });
});
