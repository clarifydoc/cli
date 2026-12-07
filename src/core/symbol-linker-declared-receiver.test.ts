/**
 * A receiver's declared type, as the call's own function states it, decides a unique-name guess: the case of a
 * test macro holding the call types it (not the first case of the name), a namespace path is compared with the
 * class the member is declared in, and a declared class that reaches the member through a base or hands member
 * access on (`operator->`) keeps the guess.
 */
import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";

async function linksOf(files: Record<string, string>, from: string): Promise<string[]> {
  const scan = await scanFiles(files);
  try {
    return (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceFile === from && l.strategy !== "header-pair")
      .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
      .sort();
  } finally {
    await scan.done();
  }
}

const GARAGE = {
  "garage/car.h": "#pragma once\nnamespace garage {\nclass Car {\n public:\n  void Park();\n  int Refuel(int litres);\n};\n}  // namespace garage\n",
  "garage/car.cc": '#include "garage/car.h"\nnamespace garage {\nvoid Car::Park() {}\nint Car::Refuel(int litres) { return litres; }\n}  // namespace garage\n',
  "depot/van.h": "#pragma once\nnamespace depot {\nclass Van {\n public:\n  void Unload();\n};\n}  // namespace depot\n",
  "depot/van.cc": '#include "depot/van.h"\nnamespace depot {\nvoid Van::Unload() {}\n}  // namespace depot\n',
};

describe("receiver declared in the function holding the call", () => {
  it("C++: each test macro case types its own locals; a namesake's method is no guess for them", async () => {
    const links = await linksOf({
      ...GARAGE,
      "tests/car_test.cc": [
        '#include "garage/car.h"',
        '#include "depot/van.h"',
        "",
        "TEST(CarTest, Empty) {",
        "  int laps = 1;",
        "}",
        "",
        "TEST(CarTest, Park) {",
        "  garage::Car car;",
        "  car.Park();",
        "}",
        "",
        "TEST(CarTest, Unload) {",
        "  garage::Car car;",
        "  car.Unload();",
        "}",
      ].join("\n"),
    }, "tests/car_test.cc");
    expect(links).toEqual(["car.Park -> garage/car.cc::Car.Park"]);
  }, 30_000);

  it("C++: a receiver of another namespace's Car is no garage::Car", async () => {
    const links = await linksOf({
      ...GARAGE,
      "garage/service.cc": [
        '#include "depot/van.h"',
        "",
        "void Service(garage::Car car, depot::Van van, rival::Car other) {",
        "  car.Refuel(3);",
        "  van.Refuel(4);",
        "  other.Refuel(5);",
        "}",
      ].join("\n"),
    }, "garage/service.cc");
    expect(links).toEqual(["car.Refuel -> garage/car.cc::Car.Refuel"]);
  }, 30_000);

  it("C#: a field written through a library namespace is no project class of that name (real-repo FP)", async () => {
    const links = await linksOf({
      "src/Garage/PitBase.cs": "namespace League.Garage {\n  public class PitBase {\n    public string FetchLap(string url) { return url; }\n  }\n}\n",
      "src/Garage/PitClient.cs": "namespace League.Garage {\n  public class PitClient : PitBase {\n  }\n}\n",
      "src/Garage/PitFixture.cs": [
        "using League.Garage;",
        "namespace League.Garage {",
        "  public class PitFixture {",
        "    private Vendor.Net.PitClient _client = new();",
        "    public void Check() {",
        '      _client.FetchLap("x");',
        "    }",
        "  }",
        "}",
      ].join("\n"),
    }, "src/Garage/PitFixture.cs");
    expect(links.filter((l) => l.includes("FetchLap"))).toEqual([]);
  }, 30_000);

  it("C#: the head's class says nothing of a member called on its field (real-repo FP)", async () => {
    const links = await linksOf({
      "src/Garage/Part.cs": "namespace League.Garage {\n  public class Part {\n    public bool Matches(object other) { return other == this; }\n  }\n}\n",
      "src/Garage/Tyre.cs": "namespace League.Garage {\n  public class Tyre : Part {\n    public string Label { get; set; }\n  }\n}\n",
      "src/Garage/Pit.cs": [
        "namespace League.Garage {",
        "  public class Pit {",
        "    public bool Check(Tyre tyre) {",
        '      return tyre.Label.Matches("slick");',
        "    }",
        "  }",
        "}",
      ].join("\n"),
    }, "src/Garage/Pit.cs");
    expect(links.filter((l) => l.includes("Matches"))).toEqual([]);
  }, 30_000);

  it("C++: a holder that declares operator-> reaches the member of what it holds", async () => {
    const links = await linksOf({
      ...GARAGE,
      "garage/holder.h": '#pragma once\n#include "garage/car.h"\nnamespace garage {\nclass CarHolder {\n public:\n  Car* operator->() { return &car_; }\n private:\n  Car car_;\n};\n}  // namespace garage\n',
      "tests/holder_test.cc": [
        '#include "garage/car.h"',
        '#include "garage/holder.h"',
        "",
        "void Service() {",
        "  garage::CarHolder holder;",
        "  holder->Refuel(2);",
        "}",
      ].join("\n"),
    }, "tests/holder_test.cc");
    expect(links).toContain("holder.Refuel -> garage/car.cc::Car.Refuel");
  }, 30_000);

  it("C++: a local of one name types each test case's calls by that case's declaration", async () => {
    const scan = await scanFiles({
      ...GARAGE,
      "tests/fleet_test.cc": [
        '#include "garage/car.h"',
        '#include "depot/van.h"',
        "",
        "TEST(FleetTest, Unloads) {",
        "  depot::Van car;",
        "  car.Unload();",
        "}",
        "",
        "TEST(FleetTest, Parks) {",
        "  garage::Car car;",
        "  car.Park();",
        "  car.Unload();",
        "}",
      ].join("\n"),
    });
    try {
      const links = (scan.summary.symbolLinks ?? [])
        .filter((l) => l.sourceFile === "tests/fleet_test.cc")
        .map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetSymbol} ${l.confidence}`)
        .sort();
      expect(links).toEqual(["11 car.Park -> Car.Park INFERRED", "6 car.Unload -> Van.Unload INFERRED"]);
    } finally {
      await scan.done();
    }
  }, 30_000);

  it("C++: free overloads of one name type their parameters each in its own body", async () => {
    const links = await linksOf({
      ...GARAGE,
      "garage/service.cc": [
        '#include "garage/car.h"',
        '#include "depot/van.h"',
        "",
        "void Service(depot::Van& vehicle) {",
        "  vehicle.Unload();",
        "}",
        "",
        "void Service(garage::Car& vehicle) {",
        "  vehicle.Park();",
        "  vehicle.Unload();",
        "}",
      ].join("\n"),
    }, "garage/service.cc");
    expect(links).toEqual(["vehicle.Park -> garage/car.cc::Car.Park", "vehicle.Unload -> depot/van.cc::Van.Unload"]);
  }, 30_000);

  it("C++: a holder whose operator-> returns a library type reaches no project member", async () => {
    const links = await linksOf({
      ...GARAGE,
      "garage/pump_holder.h": [
        "#pragma once",
        "#include <pump/pump.h>",
        "namespace garage {",
        "class PumpHolder {",
        " public:",
        "  pump::Pump* operator->() { return pump_; }",
        "  void Reset();",
        " private:",
        "  pump::Pump* pump_;",
        "};",
        "}  // namespace garage",
      ].join("\n"),
      "tests/pump_test.cc": [
        '#include "garage/pump_holder.h"',
        '#include "depot/van.h"',
        "",
        "void Drain() {",
        "  garage::PumpHolder holder;",
        "  holder->Unload();",
        "}",
      ].join("\n"),
    }, "tests/pump_test.cc");
    expect(links).toEqual([]);
  }, 30_000);

  it("C++: a class whose base declares the member keeps the guess", async () => {
    const links = await linksOf({
      "league/table.h": [
        "#pragma once",
        "namespace league {",
        "class TableBase {",
        " public:",
        "  int period() const { return period_; }",
        " private:",
        "  int period_ = 0;",
        "};",
        "template <typename Tag, int N = 0>",
        "class Table final : public TableBase {",
        " public:",
        "  int Rank() const { return N; }",
        "};",
        "}  // namespace league",
      ].join("\n"),
      "tests/table_test.cc": [
        '#include "league/table.h"',
        "",
        "void Standings() {",
        "  struct Tag {};",
        "  league::Table<Tag, 100> table;",
        "  table.period();",
        "}",
      ].join("\n"),
    }, "tests/table_test.cc");
    expect(links).toContain("table.period -> league/table.h::TableBase.period");
  }, 30_000);
});
