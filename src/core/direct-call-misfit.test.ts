import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A bare C++ call links the same-file or included function of its name unless an argument cannot be the declared
 * parameter (`next(it)` over a library iterator beside a project `Boot* next(Boot*)`); an argument of unknown type
 * keeps the link.
 */
const FILES: Record<string, string> = {
  "boot.h": `struct Boot { int lace(); };
Boot* next(Boot* boot);
`,
  "boot.cpp": `#include <vector>
#include <string>
#include "boot.h"

using BootPtr = Boot*;
Boot* next(Boot* boot) { return boot; }

void walk(std::vector<int>& v) { std::vector<int>::iterator it = v.begin(); next(it); }
void tie(Boot* boot) { next(boot); }
void deduced(auto lace) { next(lace); }
void unknownLocal(std::vector<int>& v) { auto it = v.begin(); next(it); }
template <class T> void generic(T value) { next(value); }

void aliased(BootPtr boot) { next(boot); }

struct Garage {
  typedef Boot* Shelf;
  void tidy(Shelf shelf);
};
void Garage::tidy(Garage::Shelf shelf) { next(shelf); }

#define BOOTPTR Boot*
void macroTyped(BOOTPTR boot) { next(boot); }
void libraryCapital(Referee whistle) { next(whistle); }
#define TRUNK Boot
void viaRenamingMacro() { TRUNK* held = nullptr; next(held); }
void viaMacroLocal(BOOTPTR boot) { BOOTPTR held = boot; next(held); }
void localAlias(Boot* boot) { using Local = Boot*; Local held = boot; next(held); }

struct Lace { Lace(const std::string& text); };
void tieLace(const Lace& lace) { }
void convert(std::string text) { tieLace(text); }
`,
  "play.cpp": `#include <vector>
#include "boot.h"

void libraryWalk(std::vector<int>& v) { std::vector<int>::iterator it = v.begin(); next(it); }
void ownWalk(Boot* boot) { next(boot); }
`,
};

describe("a bare call whose arguments misfit the project function of its name", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });
  const callers = (file: string): string[] => scan.summary.symbolLinks.filter((l) => l.callName === "next" && l.sourceFile === file).map((l) => l.sourceSymbol.split(".").pop()!).sort();

  it("links nothing for an iterator argument, in the file and across the include", () => {
    expect(callers("boot.cpp")).not.toContain("walk");
    expect(callers("play.cpp")).not.toContain("libraryWalk");
  });

  it("keeps the link for an argument of the declared type", () => {
    expect(callers("boot.cpp")).toContain("tie");
    expect(callers("play.cpp")).toContain("ownWalk");
  });

  it("keeps the link for an argument of unknown type or of a type alias, macro or local alias", () => {
    expect(callers("boot.cpp")).toEqual(expect.arrayContaining(["deduced", "unknownLocal", "generic", "aliased", "tidy", "macroTyped", "viaMacroLocal", "localAlias", "viaRenamingMacro"]));
  });

  it("links nothing for a capitalised library type that is no alias, macro or template parameter", () => {
    expect(callers("boot.cpp")).not.toContain("libraryCapital");
  });

  it("keeps the link where a converting constructor lets another type pass", () => {
    expect(scan.summary.symbolLinks.some((l) => l.callName === "tieLace" && l.sourceSymbol === "convert")).toBe(true);
  });
});
