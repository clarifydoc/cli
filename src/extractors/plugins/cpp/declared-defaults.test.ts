/**
 * E-636: a definition's parameters are optional where an earlier declaration (a header, or a prototype above it in its own
 * file) gives them defaults, so a call that relies on the default keeps its link to the overload it picks.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { declarationsWithDefaults } from "./declared-defaults.js";

const header = `#pragma once
#include <string>
namespace league {
struct Player { int shirt; };
int sign(const std::string& club, int years = 3);
int sign(int shirt, int years, int fee);
void report(const std::string& text,
            int level = 1);
struct Garage {
  int park(int car, int spot = 1);
  int park(const std::string& plate);
};
}
`;

const source = `#include "league.h"
namespace league {
int sign(const std::string& club, int years) { return years; }
int sign(int shirt, int years, int fee) { return fee; }
void report(const std::string& text, int level) { }
void report(int code) { }
int Garage::park(int car, int spot) { return spot; }
int Garage::park(const std::string& plate) { return 0; }
}
`;

const caller = `#include "league.h"
int scout() { return league::sign("Rovers"); }
int fine() { return league::sign("Rovers", 2); }
void tell() { league::report("full time"); }
int tow(league::Garage& garage) { return garage.park(7); }
int tag(league::Garage& garage) { return garage.park("AB-12"); }
`;

describe("C++ defaults from an earlier declaration", () => {
  it("keeps the link of a call that relies on a declared default", async () => {
    const scan = await scanFiles({ "league.h": header, "league.cc": source, "main.cc": caller });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "main.cc");
      const picked = (from: string, call: string): string[] => links.filter((l) => l.sourceSymbol === from && l.callName === call).map((l) => l.targetSymbol ?? "");
      expect(picked("scout", "league.sign")).toEqual(["sign(const std::string&,int)"]);
      expect(picked("fine", "league.sign")).toEqual(["sign(const std::string&,int)"]);
      expect(picked("tell", "league.report")).toEqual(["report(const std::string&,int)"]);
      expect(picked("tow", "garage.park")).toEqual(["Garage.park(int,int)"]);
      expect(picked("tag", "garage.park")).toEqual(["Garage.park(const std::string&)"]);
    } finally { await scan.done(); }
  });

  it("reads declarations with defaults, skipping bodies, calls, comments and strings", () => {
    const found = declarationsWithDefaults([
      "int a(int x = 1);",
      "int b(int x = 1) { return x; }",
      "void c() { a(2 == 3); }",
      '// e(int z = 1);',
      'const char* s = "f(int w = 1);";',
      "int g(int p,",
      "      int q = f(2, 3)) const noexcept;",
      "#define H(a = 1);",
    ].join("\n"));
    expect(found.map((d) => `${d.name}@${d.line}`)).toEqual(["a@1", "g@6"]);
  });
});
