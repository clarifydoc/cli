/**
 * A member a class template defines, and specializations of the class define anew (`template <> int Garage<std::string>::Solo(…)`).
 * Which of them a call reaches depends on its receiver's type arguments, which the reading does not compare: a specialization's
 * body never takes a call from the template's, and at most ties with it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const FILES: Record<string, string> = {
  "CMakeLists.txt": "project(league)\n",
  "garage.h": `#pragma once
#include <string>
#include <vector>
namespace league {
struct Kickoff { int slot; };
struct Tyre { int slot; };
template <typename T>
class Garage {
 public:
  int Park(T item) { return 1; }
  int Park(const Kickoff& k) { return 2; }
  int Solo(const Kickoff& k);
  int Duo(const Kickoff& k);
  int Drain(const Kickoff& k);
  static int Make(const Kickoff& k);
};
template <>
class Garage<std::string> {
 public:
  int Duo(const Kickoff& k);
};
template <>
int Garage<int>::Park(const Kickoff& k) { return 3; }
template <typename T>
int Garage<T>::Solo(const Kickoff& k) { return 2; }
template <>
int Garage<std::string>::Solo(const Kickoff& k) { return 3; }
template <typename T>
int Garage<T>::Duo(const Kickoff& k) { return 2; }
inline int Garage<std::string>::Duo(const Kickoff& k) { return 3; }
template <typename T>
int Garage<T>::Drain(const Kickoff& k) { return 2; }
template <>
int Garage<int>::Drain(const Kickoff& k) { return 3; }
template <>
int Garage<Tyre>::Drain(const Kickoff& k) { return 4; }
template <typename T>
int Garage<T>::Make(const Kickoff& k) { return 2; }
template <>
int Garage<std::string>::Make(const Kickoff& k) { return 3; }
using IntGarage = Garage<int>;
template <typename T>
class box {
 public:
  int put(int n) { return n; }
  int put(const Kickoff& k);
  int only(const Kickoff& k);
  int make(int n) { return n; }
  template <typename U> int make(int n);
  template <typename U> int build(int n) { return n; }
  template <typename U> int build(const Kickoff& k);
  template <typename U> int race(int n) { return n; }
  template <typename U> int race(const Kickoff& k);
  template <typename U> int spin(int n) { return n; }
  template <typename U> int spin(const Kickoff& k);
};
}
`,
  "box.cc": `#include "garage.h"
namespace league {
template <typename T>
int box<T>::put(const Kickoff& k) { return 2; }
template <>
int box<int>::put(const Kickoff& k) { return 3; }
template <typename T> template <typename U>
int box<T>::make(int n) { return 2; }
template <typename T> LEAGUE_API template <typename U> int box<T>::build(const Kickoff& k) { return 2; }
template <typename T>
requires fits<T> template <typename U>
int box<T>::race(const Kickoff& k) { return 2; }
template <typename T> requires fits<T> template <typename U>
int box<T>::spin(const Kickoff& k) { return 2; }
}
`,
  "only.cc": `#include "garage.h"
using namespace league;
template <>
int box<int>::only(const Kickoff& k) { return 3; }
`,
  "cup.h": `#pragma once
#include "garage.h"
namespace cup {
class Slot { public: int n; };
struct Tyre { int slot; };
class Pit {
 public:
  int Run(const league::Kickoff& k) { return tyres_.Drain(k); }
 private:
  league::Garage<Tyre> tyres_;
};
}
`,
  "season.cc": `#include "garage.h"
class Season {
 public:
  void Run(const league::Kickoff& k);
  using Slot = int;
  league::Garage<int> ints_;
  league::IntGarage alias_;
  league::Garage<std::vector<int>> lists_;
  league::Garage<Slot> slots_;
  league::box<char> wide_;
};
void Season::Run(const league::Kickoff& k) {
  ints_.Park(5);
  ints_.Solo(k);
  ints_.Duo(k);
  alias_.Solo(k);
  lists_.Solo(k);
  league::Garage<int>::Make(k);
  slots_.Drain(k);
  wide_.put(k);
  wide_.only(k);
  wide_.make(1);
  wide_.build<int>(k);
  wide_.race<int>(k);
  wide_.spin<int>(k);
}
`,
};

describe("a member a class template and its specializations define", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => { scan = await scanFiles(FILES); });
  afterAll(() => scan.done());

  const lineOf = (file: string, text: string): number => {
    const line = FILES[file]!.split("\n").findIndex((l) => l.includes(text)) + 1;
    expect(line, text).toBeGreaterThan(0);
    return line;
  };
  /** What the call written `call` in `file` links, a tie marked. */
  const linksOf = (call: string, file = "season.cc"): string[] =>
    (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && l.sourceLine === lineOf(file, call) && l.relation === "calls")
      .map((l) => `${l.confidence === "AMBIGUOUS" ? "tie " : ""}${l.targetFile}:${l.targetLine}`);

  it.each([
    ["ints_.Park(5)", "int Park(T item)", "beside a specialization's overload of another parameter"],
    ["ints_.Solo(k)", "int Garage<T>::Solo", "a receiver of other type arguments"],
    ["ints_.Duo(k)", "int Garage<T>::Duo", "beside a specialized class's member, which writes no `template <>`"],
    ["alias_.Solo(k)", "int Garage<T>::Solo", "a receiver typed with an alias of the class"],
    ["lists_.Solo(k)", "int Garage<T>::Solo", "a receiver of a library type"],
    ["Garage<int>::Make(k)", "int Garage<T>::Make", "a static call"],
  ])("links %s to the template's own %s: %s", (call, body) => {
    expect(linksOf(call)).toEqual([`garage.h:${lineOf("garage.h", body)}`]);
  });

  it.each([
    ["slots_.Drain(k)", "season.cc", "an argument whose alias another namespace has a class of"],
    ["tyres_.Drain(k)", "cup.h", "an argument whose name two namespaces declare"],
    ["wide_.put(k)", "season.cc", "bodies of a lowercase class in another file"],
  ])("ties %s in %s: %s", (call, file) => {
    expect(linksOf(call, file)).toEqual([expect.stringMatching(/^tie /)]);
  });

  it("links no call to a lone specialization named through a using", () => {
    expect(linksOf("wide_.only(k)")).toEqual([]);
  });

  it.each([
    ["wide_.make(1)", "garage.h", "int make(int n) { return n; }"],
    ["wide_.build<int>(k)", "box.cc", "int box<T>::build"],
    ["wide_.race<int>(k)", "box.cc", "int box<T>::race"],
    ["wide_.spin<int>(k)", "box.cc", "int box<T>::spin"],
  ])("reads a member's own head behind its class's, or states none it cannot see: %s", (call, file, body) => {
    expect(linksOf(call)).toEqual([`${file}:${lineOf(file, body)}`]);
  });
});
