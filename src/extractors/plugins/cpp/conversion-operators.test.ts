import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const readers = {
  antlr: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" }),
  regex: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" }),
};

const SOURCE = `namespace league {
class Score {};
class Match {
 public:
  explicit operator Score() const;
  operator std::string() const { return name; }
  operator bool() const;
  operator const Score*() const { return nullptr; }
  operator unsigned int() const { return 1; }
  operator long long() const { return 2; }
  std::string name;
};
Match::operator Score() const { return Score(); }
Match::operator bool() const { return true; }
}
`;

describe.each(Object.entries(readers))("C++ conversion operators (%s)", (_n, read) => {
  it("names a conversion operator by its form, never by its target type", () => {
    const a = read(SOURCE, "league/match.cpp");
    const all = [...a.functions, ...a.classes.flatMap((c) => c.methods)].map((f) => f.name).sort();
    expect(all).toContain("operator std::string");
    expect(all).toContain("operator Score");
    expect(all).toContain("operator bool");
    expect(all).toContain("operator unsigned int");
    expect(all).toContain("operator long long");
    expect(all).not.toContain("int");
    expect(all).not.toContain("long");
    expect(all).not.toContain("string");
    expect(all).not.toContain("Score");
    expect(all).not.toContain("bool");
    expect(all).not.toContain("operatorScore");
  });

  it("a real project function of the target type's name is not linked from a conversion operator's definition", () => {
    const links = buildSymbolLinks([
      read(`namespace std { inline int string(int n) { return n; } }\n`, "src/std.h"),
      read(SOURCE, "league/match.cpp"),
    ]);
    expect(links.filter((l) => l.targetSymbol.endsWith("string"))).toEqual([]);
  });

  it("the decoy: a function named like the type stays a function", () => {
    const a = read(`namespace league {\nint string(int n) { return n; }\nint Score(int n) { return n; }\n}\n`, "league/free.cpp");
    expect(a.functions.map((f) => f.name).sort()).toEqual(["Score", "string"]);
  });

  it("reads `operator T` of a template, `operator new` and `operator delete` as members of their class", () => {
    const a = read(`class Match {
 public:
  template <typename T>
  operator T() const { return T(); }
  void* operator new(unsigned long n) { return 0; }
  void operator delete(void* p) {}
  void* operator new[](unsigned long n);
};
void* Match::operator new[](unsigned long n) { return 0; }
void* Referee::operator new(unsigned long n) { return 0; }
`, "league/alloc.cpp");
    const all = [...a.functions, ...a.classes.flatMap((c) => c.methods)].map((f) => f.name);
    for (const name of ["operator T", "operator new", "operator delete", "operator new[]"]) expect(all, name).toContain(name);
    expect(all.filter((n) => /^operator(?=\w)/.test(n))).toEqual([]);
    expect(all).not.toContain("new");
    expect(a.classes.find((c) => c.name === "Match")?.methods.map((m) => m.name)).toContain("operator new[]");
  });

  it("leaves a name that merely starts or ends with `operator` an ordinary function", () => {
    const a = read(`int operator_type f() { return 1; }\nint cooperator g() { return 2; }\n`, "league/plain.cpp");
    expect(a.functions.map((f) => f.name).sort()).toEqual(["f", "g"]);
  });

  it("names a conversion to a global-scope type, a dependent type and a nested template", () => {
    const a = read(`class Match {
 public:
  operator ::league::Score() const { return Score(); }
  operator std::map<int, std::vector<int>>() const { return {}; }
};
`, "league/wide.cpp");
    const all = a.classes.flatMap((c) => c.methods).map((f) => f.name);
    expect(all).toContain("operator ::league::Score");
    expect(all).toContain("operator std::map<int, std::vector<int>>");
  });
});
