import { beforeAll, describe, expect, it } from "vitest";
import { readCpp } from "./antlr.js";
import { cppOverloadTypeKey } from "./arg-kinds.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { scanFiles } from "../../../core/scan-testkit.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (source: string, file: string) => {
  const parsed = readCpp(source);
  expect(parsed.syntaxErrors).toBe(0);
  return extractWithRegex(source, file, "cpp", undefined, parsed);
};

// (real-repo FP) a wrapper template written twice: runtime callable first, non-type template argument second.
const HEADER = `#pragma once
namespace league {
struct Match { int goals; };
template <class F, class... Args>
constexpr auto kick(F&& func, Args&&... args) {
  return func;
}
template <auto Kickoff, class... Args>
constexpr auto kick(Args&&... args) {
  return Kickoff;
}
int score(int a, int b);
}
`;

const USER = `#include "kick.h"
void plain() {
  auto f = league::kick(league::score);
}
void withArgs() {
  auto f = league::kick(league::score, 3, 4);
}
void stated() {
  auto g = league::kick<&league::score>(3);
}
void statedNone() {
  auto g = league::kick<&league::score>();
}
`;

describe("C++ parameter packs and template overloads", () => {
  it("reads a parameter pack as a variadic parameter", () => {
    const kick = read(HEADER, "league/kick.h").functions.filter((f) => f.name === "kick");
    expect(kick.map((f) => f.params.map((p) => !!p.variadic))).toEqual([[false, true], [true]]);
  });

  it("links the family's tie, never one body as INFERRED, where the call does not tell the overloads apart", () => {
    const links = buildSymbolLinks([read(HEADER, "league/kick.h"), read(USER, "league/use.cc")]).filter((l) => l.sourceFile === "league/use.cc" && /kick/.test(l.callName));
    const at = (line: number) => links.filter((l) => l.sourceLine === line);
    // `kick<&score>(3)` writes a value as its template argument: the overload whose head takes one (`auto Kickoff`), not `class F`.
    // `kick(score)` and `kick(score, 3, 4)` write none, so that overload, which nothing deduces (`requiresTemplateArgs`), is no
    // candidate: the runtime-callable one.
    expect(at(9).map((l) => [l.confidence, l.targetLine])).toEqual([["INFERRED", 9]]);
    for (const line of [3, 6]) {
      expect(at(line).map((l) => l.targetLine)).toEqual([5]);
    }
    // `kick<&score>()` takes no function argument: only the pack overload accepts no argument.
    expect(at(12).map((l) => l.targetLine)).toEqual([9]);
  });
});

// (real-repo FP) `cast<T>(ptr)` beside the `unique_ptr` overloads: a raw pointer argument misfits those.
const CAST_HEADER = `#pragma once
#include <memory>
namespace league {
template <typename Derived, typename Base>
const Derived* cast(const Base* base) { return static_cast<const Derived*>(base); }
template <typename Derived, typename Base>
Derived* cast(Base* base) { return static_cast<Derived*>(base); }
template <typename Derived, typename Base>
std::unique_ptr<Derived> cast(std::unique_ptr<Base>&& base) { return nullptr; }
}
`;

const CAST_USER = `#include "cast.h"
namespace league {
struct Player {};
struct Striker : Player {};
struct Referee {};
void sign(Player* raw) {
  auto* s = cast<Striker>(raw);
}
void release(std::unique_ptr<Player> owned) {
  auto s = cast<Striker>(std::move(owned));
}
void unknownArg() {
  auto* s = cast<Striker>(find());
}
}
`;

describe("C++ overloads over a template-dependent smart pointer", () => {
  it("leaves out the overload whose parameter a raw pointer argument misfits", () => {
    const links = buildSymbolLinks([read(CAST_HEADER, "league/cast.h"), read(CAST_USER, "league/use.cc")]).filter((l) => l.sourceFile === "league/use.cc" && l.callName.endsWith("cast"));
    const at = (line: number) => links.filter((l) => l.sourceLine === line);
    // The two pointer overloads are the family, and a pointer to a mutable `Player` is the one of the mutable pointer
    // (`CallInfo.argPointee`): the `unique_ptr` one is never where the link rests.
    expect(at(7).map((l) => [l.confidence, l.overloadsFit, l.targetLine])).toEqual([["INFERRED", undefined, 7]]);
    // Nothing known of the argument: all three stay the family.
    expect(at(13).map((l) => l.overloadsFit)).toEqual([3]);
  });
});

// (real-repo FP) a plain overload beside the same name with a parameter pack: the call fits both.
const PACK_BESIDE_FIXED = `#pragma once
namespace league {
struct Whistle {};
void blow(Whistle w) {}
template <typename... Rest>
void blow(Whistle w, Rest... rest) {}
void match() {
  blow(Whistle());
  blow(Whistle(), 3, 4);
}
}
`;

describe("C++ fixed-arity overload beside a parameter pack", () => {
  it("takes the plain one where the call fits both, the pack one where only it accepts the call", () => {
    const links = buildSymbolLinks([read(PACK_BESIDE_FIXED, "league/blow.h")]).filter((l) => l.callName.endsWith("blow") && l.sourceSymbol === "match");
    expect(links.map((l) => [l.sourceLine, l.targetLine])).toEqual([[8, 4], [9, 6]]);
  });
});

// (real-repo FP) a queue template whose `push` takes its own parameter's pointer, beside a member template taking another queue.
const QUEUE_HEADER = `#pragma once
namespace league {
typedef Fixture match;
template <typename Item>
class Queue {
public:
  void push(Item* item) { last_ = item; }
  template <typename OtherMatch>
  void push(Queue<OtherMatch>& other) { last_ = 0; }
  Item* last_;
};
class Friendly : public match {};
class Cup : public match {};
}
`;

const QUEUE_USER = `#include "queue.h"
namespace league {
void fromPointer(Queue<match>& ops, Friendly* f) {
  ops.push(f);
}
void fromLocal(Queue<match>& ops) {
  while (Cup* c = ops.last_) {
    ops.push(c);
  }
}
void fromQueue(Queue<match>& ops, Queue<Friendly>& other) {
  ops.push(other);
}
void unknown(Queue<match>& ops) {
  ops.push(next());
}
}
`;

describe("C++ overloads of a class template, bound by the receiver's declared type", () => {
  it("binds the class parameters in order and states them on the class", () => {
    const queue = read(QUEUE_HEADER, "league/queue.h").classes.find((c) => c.name === "Queue");
    expect(queue?.typeParameterNames).toEqual(["Item"]);
  });

  it("states no parameter names for a partial specialization or a wide-string key", () => {
    const src = `#include <vector>
namespace league {
struct Club {};
template <class T> class Squad { public: void add(T x); };
template <class T> class Squad<std::vector<T>> { public: void add(T x); };
}
`;
    const classes = read(src, "league/squad.h").classes.filter((c) => c.name === "Squad" || c.name.startsWith("Squad<"));
    expect(classes.filter((c) => c.typeParameterNames).length).toBe(1);
    expect(cppOverloadTypeKey("const std::wstring&")).toBe("wstring");
  });

  it("takes the pointer overload for a pointer argument and the template one for a queue", async () => {
    const scan = await scanFiles({ "league/queue.h": QUEUE_HEADER, "league/use.cc": QUEUE_USER });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "league/use.cc" && l.callName.endsWith("push"));
      const at = (line: number) => links.filter((l) => l.sourceLine === line);
      // The argument's class derives from a name the project does not declare (a typedef): its fit to a queue is unknown, to the bound `match` a subtype.
      for (const line of [4, 8]) expect(at(line).map((l) => [l.targetLine, l.confidence !== "AMBIGUOUS"])).toEqual([[7, true]]);
      expect(at(12).map((l) => l.targetLine)).toEqual([9]);
      // Nothing is known of the argument: both overloads stay the family.
      expect(at(15).map((l) => [l.confidence, l.overloadsFit])).toEqual([["AMBIGUOUS", 2]]);
    } finally {
      await scan.done();
    }
  }, 60000);
});

// (real-repo FP) overloads taking `const char*`, `const std::string&` and `std::string_view`, the first calling the next with a conversion.
const CONVERT_HEADER = `#pragma once
#include <string>
#include <string_view>
namespace league {
struct Kickoff {};
Kickoff parse(const char* text);
Kickoff parse(const std::string& text);
Kickoff parse(std::string_view text);
}
`;

const CONVERT_SOURCE = `#include "parse.h"
namespace league {
Kickoff parse(const char* text)
{
  return parse(std::string(text));
}

Kickoff parse(const std::string& text)
{
  Kickoff k;
  return k;
}

Kickoff parse(std::string_view text)
{
  return parse(std::string(text));
}

Kickoff cast(int n)
{
  return parse(static_cast<const char*>(nullptr));
}

template <typename Buffer>
Kickoff forward(Buffer& b)
{
  return parse(static_cast<Buffer&&>(b));
}
}
`;

describe("C++ argument that states its own type", () => {
  it("reads a std::string construction and a cast as that type, so a call never lands on the function it is made from", () => {
    const links = buildSymbolLinks([read(CONVERT_HEADER, "league/parse.h"), read(CONVERT_SOURCE, "league/parse.cc")]).filter((l) => l.sourceFile === "league/parse.cc" && l.callName === "parse");
    const at = (line: number) => links.filter((l) => l.sourceLine === line);
    expect(at(5).map((l) => l.targetLine)).toEqual([8]);
    expect(at(16).map((l) => l.targetLine)).toEqual([8]);
    expect(at(21).map((l) => l.targetLine)).toEqual([3]);
    // A cast to a template parameter states no type: the call stays the family of all three.
    expect(at(27).map((l) => [l.confidence, l.overloadsFit])).toEqual([["AMBIGUOUS", 3]]);
  });
});

// (real-repo FP) a copy constructor beside a converting one taking the same template under other arguments.
const BOX_HEADER = `#pragma once
namespace league {
template <typename Item>
class Box {
public:
  Box(const Box& other) {}
  template <typename Other>
  Box(const Box<Other>& other) {}
};
struct Garage {};
}
`;

const BOX_USER = `#include "box.h"
namespace league {
void copyBox(Box<Garage>& first) {
  Box<Garage> second(first);
  Box<Garage> third = Box<Garage>(first);
}
}
`;

describe("C++ copy and converting constructors of a class template", () => {
  it("never settles on the converting constructor for an argument of the class's own instantiation", async () => {
    const scan = await scanFiles({ "league/box.h": BOX_HEADER, "league/use.cc": BOX_USER });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "league/use.cc" && l.targetFile === "league/box.h" && l.sourceLine >= 4);
      expect(links.filter((l) => l.targetLine === 8 && l.confidence !== "AMBIGUOUS")).toEqual([]);
    } finally {
      await scan.done();
    }
  }, 60000);
});
