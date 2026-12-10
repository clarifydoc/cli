/**
 * A class that builds itself from a string by a converting constructor but deletes the one taking a temporary string
 * (`Tolerant(std::string&& s) = delete;`) leaves a temporary string to the constrained template beside it: `Split(std::string(x), ',')`
 * reaches `Split(StringType&&, Delimiter)`, while a named string, a literal or a view still ties the two overloads, which
 * the arguments cannot tell apart (the constraint is what decides, and nothing evaluates it). (real-repo FP)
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

const split = (deleted: boolean): string => `#pragma once
#include <string>
#include <type_traits>
#include "league/view.h"

namespace league {
namespace detail {

class Tolerant {
 public:
  Tolerant(const char* s) : v_(s) {}
  Tolerant(league::string_view s) : v_(s) {}
  Tolerant(const std::string& s) : v_(s) {}
${deleted ? "  Tolerant(std::string&& s) = delete;  // a temporary goes to the template\n  Tolerant(const std::string&& s) = delete;" : "\n"}

 private:
  league::string_view v_;
};

template <typename S>
using EnableIfString = typename std::enable_if<std::is_same<S, std::string>::value, int>::type;

}  // namespace detail

template <typename Delimiter>
int Split(detail::Tolerant text, Delimiter d) {
  return 1;
}

template <typename Delimiter, typename StringType, detail::EnableIfString<StringType> = 0>
int Split(StringType&& text, Delimiter d) {
  return 2;
}

}  // namespace league
`;

const run = `#include "league/split.h"

namespace {

void Built(const char* input) {
  league::Split(std::string(input), ',');
}

void Literal() {
  league::Split(std::string("a,b"), ',');
}

void Named() {
  std::string kept = "a,b";
  league::Split(kept, ',');
}

void Bare() {
  league::Split("a,b", ',');
}

void Viewed() {
  league::Split(league::string_view(""), '-');
}

}  // namespace
`;

describe("C++ temporaries beside a class deleting its constructor from a temporary", () => {
  const linkAt = (line: number, deleted = true): Array<[number, string | undefined, number | undefined]> =>
    buildSymbolLinks([read(view, "league/view.h"), read(split(deleted), "league/split.h"), read(run, "league/split_test.cc")])
      .filter((l) => l.sourceFile === "league/split_test.cc" && l.sourceLine === line && l.callName.endsWith("Split"))
      .map((l) => [l.targetLine, l.confidence, l.overloadsFit]);

  it("the plugin states the types a deleted constructor takes by rvalue reference", () => {
    const fa = read(split(true), "league/split.h");
    expect(fa.classes.find((c) => c.name.endsWith("Tolerant"))?.refusesTemporaryOf).toEqual(["std::string", "const std::string"]);
    expect(read(split(false), "league/split.h").classes.find((c) => c.name.endsWith("Tolerant"))?.refusesTemporaryOf).toBeUndefined();
  });

  it("a temporary string reaches the constrained template", () => {
    expect(linkAt(6)).toEqual([[32, "INFERRED", undefined]]);
    expect(linkAt(10)).toEqual([[32, "INFERRED", undefined]]);
  });

  it("a named string, a literal and a view still tie the class overload and the template", () => {
    for (const line of [15, 19, 23]) expect(linkAt(line).map(([, confidence, fit]) => [confidence, fit])).toEqual([["AMBIGUOUS", 2]]);
  });

  it("without the deleted constructor a temporary string ties them too", () => {
    expect(linkAt(6, false).map(([, confidence, fit]) => [confidence, fit])).toEqual([["AMBIGUOUS", 2]]);
  });
});

/**
 * A class deleting its own move constructor (`Garage(Garage&&) = delete;`) refuses no temporary of itself: a temporary
 * `Garage` still binds to a `const Garage&` parameter. And a dereference (`*owner` of a `std::unique_ptr<Garage>`) is an
 * lvalue, never a temporary the call makes, so it keeps the overload of its class.
 */
describe("C++ a class's own move constructor and a dereference are no refused temporaries", () => {
  const garage = `#pragma once
#include <memory>

namespace league {

class Car;

class Garage {
 public:
  explicit Garage(int spaces) : spaces_(spaces) {}
  Garage(const Garage&) = delete;
  Garage(Garage&&) = delete;
  Garage(const league::Garage&&) = delete;
  Garage(Car&& c) = delete;
  template <typename Ref,
            typename = void>
  Garage(Ref&& r) = delete;  // a forwarding reference, no refusal
  int spaces_;
};

class Car {
 public:
  Car(const char* model) {}
};

int Park(const Garage& g, int n);
int Park(const Car& c, int n);

}  // namespace league
`;

  const parks = `#include "garage.h"

namespace league {

int Park(const Garage& g, int n) {
  return g.spaces_ + n;
}

int Park(const Car& c, int n) {
  return n;
}

}  // namespace league
`;

  const owned = `#include "garage.h"

namespace league {

int Owned() {
  std::unique_ptr<Garage> owner(new Garage(3));
  return Park(*owner, 1);
}

}  // namespace league
`;

  const parkAt = (header: FileAnalysis): Array<[string, number, string | undefined]> =>
    buildSymbolLinks([header, read(parks, "league/garage.cc"), read(owned, "league/run.cc")])
      .filter((l) => l.sourceFile === "league/run.cc" && l.sourceLine === 7 && l.callName.endsWith("Park"))
      .map((l) => [l.targetFile, l.targetLine, l.confidence]);

  it("the plugin records no refusal of the class itself nor of a template parameter, only of another type", () => {
    expect(read(garage, "league/garage.h").classes.find((c) => c.name.endsWith("Garage"))?.refusesTemporaryOf).toEqual(["Car"]);
  });

  it("a dereferenced smart pointer keeps the overload of its class", () => {
    expect(parkAt(read(garage, "league/garage.h"))).toEqual([["league/garage.cc", 5, "INFERRED"]]);
  });

  it("a refusal naming the parameter's own class never moves the call", () => {
    const header = read(garage, "league/garage.h");
    const forced = { ...header, classes: header.classes.map((c) => (c.name.endsWith("Garage") ? { ...c, refusesTemporaryOf: ["Garage"] } : c)) };
    expect(parkAt(forced)).toEqual([["league/garage.cc", 5, "INFERRED"]]);
  });
});

/**
 * A class refusing a temporary of another project class (`Ticket(Club&&) = delete;`) beside a constrained template: a
 * dereferenced `std::unique_ptr<Club>` is an lvalue, so it ties the two overloads as a named `Club` does, never the template alone.
 */
describe("C++ a dereference beside a class refusing a temporary of its type", () => {
  const ticket = `#pragma once
#include <memory>
#include <type_traits>

namespace league {

class Club {
 public:
  int points_;
};

class Ticket {
 public:
  Ticket(const Club& c) : points_(c.points_) {}
  Ticket(Club&& c) = delete;
  int points_;
};

template <typename T>
using EnableIfClub = typename std::enable_if<std::is_same<T, Club>::value, int>::type;

int Enter(Ticket t, int n) {
  return 1;
}

template <typename T, EnableIfClub<T> = 0>
int Enter(T&& c, int n) {
  return 2;
}

}  // namespace league
`;

  const gate = `#include "league/ticket.h"

namespace league {

int Named(const Club& c) {
  return Enter(c, 1);
}

int Pointed() {
  std::unique_ptr<Club> owner(new Club());
  return Enter(*owner, 1);
}

}  // namespace league
`;

  it("a dereferenced club ties the overloads as a named club does", () => {
    const links = buildSymbolLinks([read(ticket, "league/ticket.h"), read(gate, "league/gate.cc")])
      .filter((l) => l.sourceFile === "league/gate.cc" && l.callName.endsWith("Enter"));
    const at = (line: number): Array<[string | undefined, number | undefined]> =>
      links.filter((l) => l.sourceLine === line).map((l) => [l.confidence, l.overloadsFit]);
    expect(at(6).length).toBe(1);
    expect(at(11)).toEqual(at(6));
  });
});
