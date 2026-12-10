/**
 * A library namespace that re-exports the standard view (`namespace league { using std::string_view; }`) lets a caller write
 * `league::string_view(p, n)`: that argument is a string view, as `std::string_view(p, n)` is, so the call reaches the
 * overload taking the view and never a class-typed overload it ties with. A namespace's `string(x)` keeps saying nothing:
 * it may be a function of the project's, and so does the view built inside a function holding a `std::string_view`: there
 * the namespace's view is a class of its own (a shim forwarding to the overload of that class), never the standard one.
 */
import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" });

const view = `#pragma once
#include <string_view>

namespace league {
using std::string_view;
}  // namespace league
`;

const match = `#pragma once
#include <string>
#include "league/view.h"

namespace league {

class Whistle {
 public:
  Whistle();
};

class Match {
 public:
  void Append(const Match& src);
  void Append(Match&& src);
  void Append(league::string_view src);
  template <typename T>
  void Append(T&& src);
  void Append(Whistle whistle);

 private:
  int size_;
};

inline void Match::Append(league::string_view src) {
  size_ += 1;
}

inline void Match::Append(Whistle whistle) {
  size_ += 2;
}

}  // namespace league
`;

const matchCc = `#include "league/match.h"

namespace league {

void Match::Append(const Match& src) { size_ += 3; }

void Match::Append(Match&& src) { size_ += 4; }

}  // namespace league
`;

const test = `#include "league/match.h"

namespace {

void Replay(league::Match* m, const char* buf) {
  m->Append(league::string_view(buf, 1));
}

void Growth() {
  std::string expected = "abc";
  league::Match match;
  for (char c : expected) {
    league::Match shared(match);
    match.Append(league::string_view(&c, 1));
  }
}

void Blow() {
  league::Match match;
  match.Append(league::Whistle());
}

}  // namespace
`;

describe("C++ namespace-qualified string view constructions as arguments", () => {
  const linksAt = (line: number): string[] =>
    buildSymbolLinks([
      read(view, "league/view.h"),
      read(match, "league/match.h"),
      read(matchCc, "league/match.cc"),
      read(test, "league/match_test.cc"),
    ])
      .filter((l) => l.sourceFile === "league/match_test.cc" && l.sourceLine === line && l.callName.endsWith("Append"))
      .map((l) => `${l.targetFile}:${l.targetLine}`);

  it("a view built through a parameter's pointer reaches the view overload", () => {
    expect(linksAt(6)).toEqual(["league/match.h:25"]);
  });

  it("a view built from a loop variable reaches the view overload", () => {
    expect(linksAt(14)).toEqual(["league/match.h:25"]);
  });

  it("a class construction keeps reaching the class overload", () => {
    expect(linksAt(20)).toEqual(["league/match.h:29"]);
  });

  it("only the view is read off a namespace: a namespace's string(x) states nothing", () => {
    const fa = read(`namespace kit { int string(const char* s); }
void Wave(league::Match& m, const char* s) {
  m.Append(kit::string(s));
  m.Append(league::string_view(s));
}
`, "league/wave.cc");
    const kinds = fa.functions.find((f) => f.name === "Wave")!.calls.filter((c) => c.name === "m.Append").map((c) => c.argKinds ?? ["?"]);
    expect(kinds).toEqual([["?"], ["string_view"]]);
  });

  it("a function holding a std::string_view that builds the namespace's view states nothing: no link onto itself (real-repo FP)", () => {
    const chant = `#pragma once
#include <string>
#include <string_view>

namespace league {

class string_view {
 public:
  string_view(const char* p, unsigned long n);
};

struct Tally {
  int count;
};

class Sink {
 public:
  void Write(int n);
};

int Sing(const std::string& v, int conv, Sink* sink);
int Sing(string_view v, int conv, Sink* sink);

inline int Sing(std::string_view v, int conv, Sink* sink) {
  return Sing(league::string_view(v.data(), v.size()), conv, sink);
}

inline int Sing(const Tally& v, int conv, Sink* sink) {
  sink->Write(v.count);
  return conv;
}

}  // namespace league
`;
    const fa = read(chant, "league/chant.h");
    const shim = fa.functions.find((f) => f.name === "Sing" && f.line === 24)!;
    expect(shim.calls.find((c) => c.name === "Sing")?.argKinds?.[0] ?? "?").toBe("?");
    const self = buildSymbolLinks([fa]).filter((l) => l.sourceLine === 25 && l.callName === "Sing" && l.targetLine === 24);
    expect(self).toEqual([]);
  });
});
