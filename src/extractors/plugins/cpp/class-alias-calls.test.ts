/**
 * E-651: `using Base = Engine<T>;` in a class, then `: Base(args)` in its constructor, constructs the engine; a namesake
 * `Base` another header declares is not it. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const GARAGE = `#pragma once
#include "node.h"
template <typename T>
struct Engine {
  Engine(int bytes, int count) {}
};
template <typename T>
struct SparkEngine : public Engine<T> {
  using Base = Engine<T>;
  SparkEngine(int bytes, int count) : Base(bytes, count) {}
};
`;
const BAG = `#pragma once
#include "node.h"
template <typename Alloc>
struct Bag {
  using allocator_type = Alloc;
  Bag(const Alloc& alloc) : gear_(allocator_type(alloc)) {}
};
`;
const NODE = `#pragma once
struct Base { static void clear(); };
struct Node { void reset() { Base::clear(); } };
struct Alloc { Alloc(int) {} };
`;

describe("C++ class-scope alias construction (E-651)", () => {
  it("links the aliased class's constructor, never a namesake of the alias", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": GARAGE, "node.h": NODE });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "garage.h" && /Engine|Base/.test(l.callName));
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual(["Engine -> garage.h:Engine.Engine"]);
    } finally {
      await scan.done();
    }
  });

  it("leaves an alias of a template parameter alone: it is no class of the project", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "bag.h": BAG, "node.h": NODE });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "bag.h");
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}`)).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("follows an alias of a class in the league namespace, and leaves a standard library head alone", async () => {
    const qualified = GARAGE.replace("using Base = Engine<T>;", "using Base = league::Engine<T>;");
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": qualified.replace("template <typename T>\nstruct Engine", "namespace league {\ntemplate <typename T>\nstruct Engine").replace("template <typename T>\nstruct SparkEngine", "}\ntemplate <typename T>\nstruct SparkEngine"), "node.h": NODE });
    const library = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.h": GARAGE.replace("using Base = Engine<T>;", "using Base = std::vector<T>;"), "node.h": NODE });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "garage.h" && /Engine|Base/.test(l.callName));
      expect(links.map((l) => `${l.callName} -> ${l.targetFile}:${l.targetSymbol}`)).toEqual(["Engine -> garage.h:Engine.Engine"]);
      const std = (library.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "garage.h" && /Engine|Base|vector/.test(l.callName));
      expect(std.map((l) => l.callName)).not.toContain("vector");
    } finally {
      await scan.done();
      await library.done();
    }
  });
});
