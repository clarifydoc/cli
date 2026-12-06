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

describe.each(Object.entries(readers))("C++ class heads with preprocessor branches (%s)", (_reader, read) => {
  it("ends a class at its body, not at the alternate branch of its base clause (real-repo FP)", () => {
    const a = read(`class Kickoff :
#if defined(LEAGUE_DOCS)
  public Base<...>
#else
  public Base<
      int,
      char
    >
#endif
{
public:
  template <typename Property>
  Kickoff require(const Property& p) const
  {
    return *this;
  }
  void run() {}
};

template <typename E>
inline E require(const E& e, int x) { return e; }
`, "src/kickoff.h");
    const kickoff = a.classes.find((c) => c.name === "Kickoff")!;
    expect(kickoff.endLine).toBe(18);
    expect(kickoff.methods.map((m) => m.name).sort()).toEqual(["require", "run"]);
    // The members are the class's, not free functions a call could bind by their bare name.
    expect(a.functions.map((f) => f.name)).not.toContain("run");
  });

  it("keeps a prototype's end when a conditional follows it", () => {
    const a = read(`class Kickoff;
#if defined(LEAGUE_X)
class Referee { void whistle() {} };
#endif
`, "src/forward.h");
    expect(a.classes.map((c) => c.name)).toContain("Referee");
  });
});

describe.each(Object.entries(readers))("C++ namespaces a macro opens (%s)", (_reader, read) => {
  const files = {
    "src/core.h": `#pragma once
LEAGUE_BEGIN_NAMESPACE
namespace detail {
inline int decode(int x) { return x; }
}
inline int whistle(int x) { return detail::decode(x); }
LEAGUE_END_NAMESPACE
`,
    "src/match.cc": `#include "core.h"
namespace rival { namespace detail { int decode(int x); } }
int play(int v) {
  int a = league::detail::decode(v);
  return a + rival::detail::decode(v);
}
`,
  };

  it("reads the lowercase prefix as the namespace of what it encloses", () => {
    const a = read(files["src/core.h"], "src/core.h");
    expect(a.functions.map((f) => [f.name, f.namespace])).toEqual([["decode", "league::detail"], ["whistle", "league"]]);
  });

  it("links a qualified call through it, and not the namesake of another namespace", () => {
    const links = buildSymbolLinks(Object.entries(files).map(([rel, src]) => read(src, rel)))
      .filter((l) => l.sourceFile === "src/match.cc")
      .map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`);
    expect(links).toEqual(["detail.decode -> src/core.h:decode"]);
  });

  it("closes the namespace at the end macro", () => {
    const a = read(`LEAGUE_BEGIN_NAMESPACE
inline int inside() { return 1; }
LEAGUE_END_NAMESPACE
inline int outside() { return 2; }
`, "src/ends.h");
    expect(a.functions.map((f) => [f.name, f.namespace])).toEqual([["inside", "league"], ["outside", undefined]]);
  });

  it("opens no namespace for the standard-library or toolkit macros", () => {
    const a = read(`QT_BEGIN_NAMESPACE
inline int inside() { return 1; }
QT_END_NAMESPACE
STD_BEGIN_NAMESPACE
inline int inner() { return 2; }
STD_END_NAMESPACE
`, "src/toolkit.h");
    expect(a.functions.map((f) => [f.name, f.namespace])).toEqual([["inside", undefined], ["inner", undefined]]);
  });

  it("leaves an inline-namespace macro alone", () => {
    const a = read(`namespace league {
LEAGUE_NAMESPACE_BEGIN
inline int inside() { return 1; }
LEAGUE_NAMESPACE_END
}
`, "src/inline.h");
    expect(a.functions.map((f) => [f.name, f.namespace])).toEqual([["inside", "league"]]);
  });
});

describe.each(Object.entries(readers))("C++ a using-declaration heads a qualified call (%s)", (_reader, read) => {
  // The regex reader does not read a trailing-return definition (`auto club::dup(int) -> club {`).
  it.skipIf(_reader === "regex")("reads club::dup through `using league::club;` as league::club::dup", () => {
    const files = {
      "src/club.cc": `namespace league {
auto club::dup(int fd) -> club {
  int x = fd;
  return club();
}
}
`,
      "src/check.cc": `#include "club.cc"
using league::club;
void check() { club c = club::dup(3); }
`,
    };
    const links = buildSymbolLinks(Object.entries(files).map(([rel, src]) => read(src, rel)))
      .filter((l) => l.sourceFile === "src/check.cc")
      .map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`);
    expect(links).toContain("club.dup -> src/club.cc:dup");
  });
});

describe.each(Object.entries(readers))("C++ template twins (%s)", (_reader, read) => {
  it("flags the functions under a head of their own, class members too", () => {
    const a = read(`template <class K, class... Args>
struct Table {
  template <class Q = K, int = Flag<Q, false>()>
  int add(key_arg<Q>&& k) { return 1; }

  template <class Q = K, Flag<Q, true> = 0>
  int add(key_arg<Q>&& k) { return 2; }

  int size() const { return 3; }
};
template <class T> int helper(T v) { return 4; }
int plain(int v) { return v; }
`, "src/table.h");
    const table = a.classes.find((c) => c.name === "Table")!;
    expect(table.methods.map((m) => [m.name, m.templated === true])).toEqual([["add", true], ["add", true], ["size", false]]);
    expect(a.functions.map((f) => [f.name, f.templated === true])).toEqual([["helper", true], ["plain", false]]);
  });
});
