import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

/** A file as the parse reads it (`antlr`) or as the patterns do (`regex`, which counts no arguments). */
const readers = {
  antlr: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" }),
  regex: (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" }),
};
type Reader = keyof typeof readers;
const both: Reader[] = ["antlr", "regex"];

const linksOf = (reader: Reader, files: Record<string, string>) =>
  buildSymbolLinks(Object.entries(files).map(([rel, src]) => readers[reader](src, rel)))
    .filter((l) => !l.navigational && l.relation !== "reference")
    .map((l) => `${l.sourceFile}:${l.sourceLine} -> ${l.targetFile}:${l.targetLine}${l.confidence === "AMBIGUOUS" ? " ?" : l.sourceFile === l.targetFile && l.confidence === "INFERRED" ? " ~" : ""}`)
    .sort();

/**
 * A name written through a namespace (`league::Flush()`) is that namespace's function, whatever namesakes the file, the
 * headers it includes or a namespace nearer the caller declare (real-repo FP shape: a public wrapper named like the
 * internal function it calls, and a tool's `main` beside both).
 */
describe.each(both)("a C++ call through a namespace beside namesakes (%s)", (reader) => {
  it("reaches the namespace's function from global scope, not the global namesake", () => {
    expect(linksOf(reader, {
      "match.cpp": `namespace league {
void Flush() {}
void kick_off() {}
}
void Flush() {}
void kick_off() {}
void Start() {
  league::Flush();
  league::kick_off();
}
void Stop() {
  ::Flush();
}
`,
    })).toEqual(["match.cpp:8 -> match.cpp:2", "match.cpp:9 -> match.cpp:3", ...(reader === "antlr" ? ["match.cpp:12 -> match.cpp:5"] : ["match.cpp:12 -> match.cpp:5 ?"])].sort());
  });

  it("keeps the overloads of one namespace apart from another's in the same file", () => {
    expect(linksOf(reader, {
      "table.cpp": `namespace league {
int rank(long points) { return 0; }
namespace detail {
int rank(int points) { return 1; }
int seed(int points) {
  return league::rank(points);
}
int draw(int points) {
  return detail::rank(points);
}
}
}
int rank(int points) { return 2; }
int outside(int points) {
  return league::rank(points);
}
int deeper(int points) {
  return league::detail::rank(points);
}
`,
    })).toEqual(["table.cpp:15 -> table.cpp:2", "table.cpp:18 -> table.cpp:4", "table.cpp:6 -> table.cpp:2", "table.cpp:9 -> table.cpp:4"]);
  });

  it("finds a function its own file keeps to itself, and no other file's", () => {
    expect(linksOf(reader, {
      "bay.cpp": `namespace garage {
static int lift(int load) { return load; }
namespace {
int lower(int load) { return load; }
}
namespace detail {
int lift(int load) { return 2; }
int lower(int load) { return 2; }
}
}
int open(int load) {
  return garage::lift(load);
}
int close(int load) {
  return garage::lower(load);
}
`,
      "yard.cpp": `int tow(int load) {
  return garage::lift(load);
}
`,
    })).toEqual(["bay.cpp:12 -> bay.cpp:2", "bay.cpp:15 -> bay.cpp:4"]);
  });

  it("links a wrapper to its namesake of the namespace it writes", () => {
    expect(linksOf(reader, {
      "card.cpp": `namespace league {
namespace detail {
int show(int card) { return card; }
}
int show(int card) {
  return detail::show(card);
}
}
`,
    })).toEqual(["card.cpp:6 -> card.cpp:3"]);
  });

  it("never takes a global namesake for the function the namespace declares elsewhere", () => {
    expect(linksOf(reader, {
      "whistle.h": "#pragma once\nvoid Blow();\nnamespace league {\nvoid Blow();\n}\n",
      "whistle.cpp": '#include "whistle.h"\nvoid league::Blow() {}\nvoid Blow() {}\n',
      "referee.cpp": `#include "whistle.h"
namespace league {
void Spare() {}
}
void Start() {
  league::Blow();
}
`,
    })).toEqual(["referee.cpp:6 -> whistle.cpp:2"]);
  });

  it.each([
    ["first", "namespace league {\ninline int rank(int points) { return points; }\n}\ninline int rank(int points, int goals) { return goals; }\n", 2],
    ["last", "inline int rank(int points, int goals) { return goals; }\nnamespace league {\ninline int rank(int points) { return points; }\n}\n", 3],
  ])("finds the namespace's function of a header that declares it %s", (_where, header, line) => {
    expect(linksOf(reader, {
      "club.h": header,
      "table.cpp": `#include "club.h"
namespace league {
int spare(int points) { return points; }
}
int start() {
  return league::rank(3);
}
`,
    })).toEqual([`table.cpp:6 -> club.h:${line}`]);
  });

  it("drops the global namesake where several files' definitions of the namespace's function fit", () => {
    const pitch = "namespace league {\nint open(int gate) { return gate; }\n}\n";
    expect(linksOf(reader, {
      "pitch.h": "#pragma once\ninline int open(int gate) { return gate; }\nnamespace league {\nint open(int gate);\n}\n",
      "pitch_grass.cpp": pitch,
      "pitch_turf.cpp": pitch,
      "main.cpp": '#include "pitch.h"\nnamespace league {\nvoid Spare() {}\n}\nint start() {\n  return league::open(3);\n}\n',
    })).toEqual([]);
  });
});

/**
 * A function the reading places in no namespace may still be the namespace's own: nothing the project declares in the
 * namespace contradicts the link, so it stays.
 */
describe.each(both)("a C++ call through a namespace onto a function read as global (%s)", (reader) => {
  const table = (head: string) => `${head}
namespace league {
int spare(int points) { return points; }
}
int start() {
  return league::tally(3);
}
`;
  it.each<[string, Record<string, string>, string]>([
    ["a using-declaration brings it in", {
      "tally.h": "#pragma once\nint tally(int points);\n",
      "tally.cpp": '#include "tally.h"\nint tally(int points) { return points; }\n',
      "table.cpp": table('#include "tally.h"\nnamespace league { using ::tally; }'),
    }, "table.cpp:7 -> tally.cpp:2"],
    ["its header is included inside the namespace", {
      "tally_impl.h": "inline int tally(int points) { return points; }\n",
      "table.cpp": table('namespace league {\n#include "tally_impl.h"\n}'),
    }, "table.cpp:8 -> tally_impl.h:1"],
    ["a macro of another file opens its namespace", {
      "tally.h": "#pragma once\n#include <league_config.h>\nLEAGUE_BEGIN\ninline int tally(int points) { return points; }\nLEAGUE_END\n",
      "table.cpp": table('#include "tally.h"'),
    }, "table.cpp:6 -> tally.h:4"],
  ])("stays where %s", (_shape, files, link) => {
    expect(linksOf(reader, files)).toEqual([link]);
  });

  it("stays where a C file defines the prototype the namespace declares", () => {
    const files: Record<string, string> = {
      "tally.h": '#pragma once\n#ifdef __cplusplus\nnamespace league {\nextern "C" {\n#endif\nint tally(int points);\n#ifdef __cplusplus\n}\n}\n#endif\n',
      "table.cpp": table('#include "tally.h"'),
    };
    const c = { ...extractWithRegex('#include "tally.h"\nint tally(int points) { return points; }\n', "tally.c", "c"), projectId: "root" };
    const links = buildSymbolLinks([...Object.entries(files).map(([rel, src]) => readers[reader](src, rel)), c]).filter((l) => l.callName === "tally");
    expect(links.map((l) => `${l.sourceFile}:${l.sourceLine} -> ${l.targetFile}:${l.targetLine}`)).toEqual(["table.cpp:6 -> tally.c:2"]);
  });
});

describe("a C++ line calling one name through two scopes", () => {
  const rank = (body: string) => linksOf("antlr", {
    "table.cpp": `int rank(int points) { return 0; }
namespace league {
int rank(int points) { return points; }
template <typename... A> int go(A... a) {
  return ${body};
}
}
`,
  });
  it.each([
    ["rank(a...) + ::rank(a...)", "::rank(a...) + rank(a...)"],
    ["rank(3) + ::rank(3)", "::rank(3) + rank(3)"],
  ])("narrows each to its own scope, in any order: %s", (one, other) => {
    expect(rank(one)).toEqual(["table.cpp:5 -> table.cpp:1", "table.cpp:5 -> table.cpp:3 ?"]);
    expect(rank(other)).toEqual(rank(one));
  });

  it("still takes the global function where every call names it, declared before the namespace's", () => {
    expect(rank("::rank(a...) + ::rank(a...)")).toEqual(["table.cpp:5 -> table.cpp:1"]);
  });
});

/** Two overloads of `league::rank` in two headers, called where a nested namespace declares a `rank` of its own. */
const RANKS = {
  "rank_one.h": "#pragma once\nnamespace league {\ninline int rank(int points) { return points; }\n}\n",
  "rank_two.h": "#pragma once\nnamespace league {\ninline int rank(int points, int goals) { return points + goals; }\n}\n",
  "table.cpp": `#include "rank_one.h"
#include "rank_two.h"
namespace league {
namespace detail {
int rank(const char* club) { return 0; }
int seed(int points) {
  int first = league::rank(points);
  return first + league::rank(points, 1);
}
int draw(const char* club) {
  return rank(club) + detail::rank(club);
}
}
}
int outside(int points) {
  return league::rank(points, 2);
}
`,
};

describe("C++ overloads of one namespace defined in several files", () => {
  it("takes the file whose definition accepts the argument count", () => {
    expect(linksOf("antlr", RANKS)).toEqual(["table.cpp:11 -> table.cpp:5", "table.cpp:16 -> rank_two.h:3", "table.cpp:7 -> rank_one.h:3", "table.cpp:8 -> rank_two.h:3"]);
  });

  it("takes it by the count read off the text of an unparsed file too, and decides nothing where there is none", () => {
    expect(linksOf("regex", RANKS)).toEqual(linksOf("antlr", RANKS));
    const unsaid = Object.fromEntries(Object.entries(RANKS).map(([file, text]) => [file, text.replace(/(league::)?rank\((?=[^()]*\);)/g, "$1rank(clubs..., ")]));
    expect(linksOf("regex", unsaid)).toEqual(["table.cpp:11 -> table.cpp:5"]);
  });

  it("takes the caller's own file where several accept the count, without certainty, and nothing from a third file", () => {
    const open = (n: number) => `#include "pitch.h"
namespace league {
int open(int gate) { return ${n}; }
namespace detail {
int enter(int gate) {
  return league::open(gate);
}
}
}
`;
    const files = {
      "pitch.h": "#pragma once\nnamespace league {\nint open(int gate);\n}\n",
      "pitch_grass.cpp": open(1),
      "pitch_turf.cpp": open(2),
      "main.cpp": '#include "pitch.h"\nint main() {\n  return league::open(3);\n}\n',
    };
    expect(linksOf("antlr", files)).toEqual(["pitch_grass.cpp:6 -> pitch_grass.cpp:3 ~", "pitch_turf.cpp:6 -> pitch_turf.cpp:3 ~"]);
    expect(linksOf("regex", files)).toEqual(linksOf("antlr", files));
  });
});
