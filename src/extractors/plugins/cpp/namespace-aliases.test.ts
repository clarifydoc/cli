import { describe, it, expect } from "vitest";
import { extractCppNamespaceAliases, extractCppNamespaceBodies } from "./namespace-aliases.js";
import { declaredNamespaces } from "./classes.js";

describe("C++ namespace aliases", () => {
  const lines = [
    `namespace detail = league::table::detail;`,
    `// namespace ghost = league::ghost;`,
    `namespace league {`,
    `namespace standings = ::league::table;`,
    `int first(int club) {`,
    `  if (club) {`,
    `    namespace cup = table::cup;`,
    `  }`,
    `  return club;`,
    `}`,
    `}  // namespace league`,
  ];

  it("states each alias with the namespace around it and a block's end", () => {
    expect(extractCppNamespaceAliases(lines)).toEqual([
      { name: "detail", target: "league::table::detail", line: 1 },
      { name: "standings", target: "::league::table", line: 4, declaredIn: "league" },
      { name: "cup", target: "table::cup", line: 7, declaredIn: "league", endLine: 8 },
    ]);
  });

  it("does not count an alias as a namespace the file declares", () => {
    expect([...declaredNamespaces(lines)]).toEqual(["league"]);
  });
});

describe("C++ namespace bodies", () => {
  it("states every namespace a file opens, one-line nested heads and using-only bodies included", () => {
    const lines = [
      `namespace league { namespace pitch {`,
      `class Bench {};`,
      `} }`,
      `namespace kit { using motors::Car; }`,
      `namespace squad = league::pitch;`,
      `using namespace league;`,
      `// namespace ghost {`,
      `const char* note = "namespace phantom {";`,
      `namespace {`,
      `inline namespace v2 { namespace garage`,
      `{`,
      `int lap() { return 1; }`,
      `} }`,
      `}`,
      `namespace league::inline cup { struct Final {}; }`,
    ];
    expect(extractCppNamespaceBodies(lines)).toEqual(["league", "league::pitch", "kit", "v2", "v2::garage", "league::cup"]);
  });

  it("leaves out a body that holds nothing but forward declarations, or nothing at all", () => {
    const lines = [
      `namespace motors { namespace parts {`,
      `class Bench;`,
      `template <class T, class A = Alloc<T>> class Locker;`,
      `struct [[deprecated]] Seat; union Bolt;`,
      `enum class Colour : int;`,
      `} }`,
      `namespace kit { class Bench; }`,
      `namespace empty {}`,
      `namespace league { class Bench; using BenchRef = Bench&; }`,
      `namespace club { class Bench; void tune(Bench& b); }`,
      `namespace cup { namespace final { class Trophy; } struct Draw {}; }`,
    ];
    expect(extractCppNamespaceBodies(lines)).toEqual(["league", "club", "cup"]);
  });
});
