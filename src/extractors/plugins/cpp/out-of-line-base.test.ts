/**
 * Members defined outside their class (`void Car::go() { … }` in a source file) inherit what the class's declaration
 * says: from the header the file includes, never from a namesake in another namespace or in a file it does not include.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

const linksFrom = async (files: Record<string, string>, source: string): Promise<string[]> =>
  buildSymbolLinks(await analyzeEach(files, { language: "cpp" }))
    .filter((l) => l.sourceFile === source && l.strategy !== "header-pair")
    .map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetFile}:${l.targetSymbol}:${l.targetLine} [${l.strategy}]`)
    .sort();

const CUP = `#pragma once
namespace cup {
class RowBase {
 public:
  void fold() {}
};
class Row : public RowBase {
 public:
  void open();
};
}
`;

describe("the superclass of a C++ class whose members are defined out of line", () => {
  it("is the one its header states, for a bare call, one on `this` and a base constructor", async () => {
    expect(await linksFrom({
      "include/car.h": "#pragma once\nclass Vehicle {\n public:\n  Vehicle(int wheels);\n  void start() {}\n};\nclass Car : public Vehicle {\n public:\n  Car();\n  void go();\n};\n",
      "src/car.cpp": "#include \"../include/car.h\"\nCar::Car() : Vehicle(4) {}\nvoid Car::go() {\n  start();\n  this->start();\n}\n",
    }, "src/car.cpp")).toEqual([
      "Car.Car:2 -> include/car.h:Vehicle:2 [constructor]",
      "Car.go:4 -> include/car.h:Vehicle.start:5 [inheritance]",
      "Car.go:5 -> include/car.h:Vehicle.start:5 [inheritance]",
    ]);
  });

  it("is not a namesake's in another namespace, included or not", async () => {
    const files = {
      "include/cup/row.h": CUP,
      "include/league/row.h": "#pragma once\n#include \"../cup/row.h\"\nnamespace league {\nDECLARE_ROW(Row)\n}\n",
      "src/cup_row.cpp": "#include \"../include/cup/row.h\"\nnamespace cup {\nvoid Row::open() {\n  this->fold();\n}\n}\n",
      "src/league_row.cpp": "#include \"../include/league/row.h\"\nnamespace league {\nvoid Row::paint() {\n  fold();\n  this->fold();\n}\n}\n",
    };
    expect(await linksFrom(files, "src/cup_row.cpp")).toEqual(["Row.open:4 -> include/cup/row.h:RowBase.fold:5 [inheritance]"]);
    expect((await linksFrom(files, "src/league_row.cpp")).filter((l) => l.includes("inheritance"))).toEqual([]);
    const beside = { "cup_row.h": CUP, "league_row.cpp": "#include \"generated/league_row.h\"\nnamespace league {\nvoid Row::paint() { this->fold(); }\n}\n" };
    expect(await linksFrom(beside, "league_row.cpp")).toEqual([]);
  });

  it("is not that of a namesake in a file the source does not include", async () => {
    expect(await linksFrom({
      "tools/first/main.cpp": "class RunnerBase {\n public:\n  void start() {}\n};\nclass Runner : public RunnerBase {\n public:\n  void go() { start(); }\n};\n",
      "tools/second/runner.cpp": "#include <vendor/runner.h>\nvoid Runner::halt() {\n  this->start();\n  start();\n}\n",
    }, "tools/second/runner.cpp")).toEqual([]);
  });
});
