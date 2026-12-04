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

const linksOf = (read: (src: string, rel: string) => FileAnalysis, files: Record<string, string>) =>
  buildSymbolLinks(Object.entries(files).map(([rel, src]) => read(src, rel)))
    .map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)
    .sort();

const header = `#pragma once
namespace league {
class Squad { public: void insert(int a) { count = a; } int count; };
}
`;

describe.each(Object.entries(readers))("C++ block-local using alias (%s)", (_n, read) => {
  it("a block-local `using Squad = std::set<int>` is no namespace member", () => {
    const links = linksOf(read, {
      "src/squad.h": header,
      "src/use.cpp": `#include "squad.h"
namespace league {
void f() {
  using Squad = std::set<int>;
  Squad s;
  s.insert(1);
}
}
`,
    });
    expect(links.filter((l) => l.includes("Squad.insert") || l.includes("insert"))).toEqual([]);
  });

  it("a block-local typedef is no namespace member either", () => {
    const links = linksOf(read, {
      "src/squad.h": header,
      "src/use.cpp": `#include "squad.h"
namespace league {
void f() {
  typedef std::set<int> Squad;
  Squad s;
  s.insert(1);
}
}
`,
    });
    expect(links.filter((l) => l.includes("insert"))).toEqual([]);
  });

  it("without the alias, `Squad s;` links to league::Squad", () => {
    const links = linksOf(read, {
      "src/squad.h": header,
      "src/use.cpp": `#include "squad.h"
namespace league {
void f() {
  Squad s;
  s.insert(1);
}
}
`,
    });
    expect(links.filter((l) => l.includes("insert")).length).toBe(1);
  });

  const registry = `#pragma once
class Registry {
 public:
  void set(int* ptr) { p = ptr; }
  int* p;
};
inline void set(int n) { n++; }
`;
  it("a call of a block-local alias name (a construction) links to no member or function of that name", () => {
    const links = linksOf(read, {
      "src/registry.h": registry,
      "src/use.cpp": `#include "registry.h"
void f() {
  using set = std::set<int>;
  auto a = set(1, 2);
  auto b = set{1};
}
`,
    });
    expect(links.filter((l) => l.includes(" set ->"))).toEqual([]);
  });

  it("a block-local typedef alias name called as a construction links nowhere", () => {
    const links = linksOf(read, {
      "src/registry.h": registry,
      "src/use.cpp": `#include "registry.h"
void f() {
  typedef std::set<int> set;
  auto a = set(1, 2);
}
`,
    });
    expect(links.filter((l) => l.includes(" set ->"))).toEqual([]);
  });

  it("decoy: the same call without the alias keeps its link", () => {
    const links = linksOf(read, {
      "src/registry.h": registry,
      "src/use.cpp": `#include "registry.h"
void f() {
  set(1);
}
`,
    });
    expect(links.filter((l) => l.includes(" set ->")).length).toBe(1);
  });
});
