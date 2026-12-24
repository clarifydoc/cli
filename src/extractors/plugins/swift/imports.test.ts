import { describe, it, expect } from "vitest";
import { swiftHandedOnTypes, swiftImports } from "./imports.js";

const read = (text: string): string[] => swiftImports(text.split("\n")).map((i) => `${i.line} ${i.source}${i.reexported ? " handed on" : ""}`);

describe("swiftImports", () => {
  it("names the module, whatever stands before or after it", () => {
    expect(read("import Club\n  @testable import Match\n@_spi(Testing) import Kit\ninternal import Car\nimport struct Garage.Bay\nimport `Player`"))
      .toEqual(["1 Club", "2 Match", "3 Kit", "4 Car", "5 Garage", "6 Player"]);
  });
  it("reads each import of a line, and one beside a block comment", () => {
    expect(read("import Club; import struct Match.Half ; import Kit // kit; import Car\n/* old */ import Garage\n/*\n note */ import Bay"))
      .toEqual(["1 Club", "1 Match", "1 Kit", "2 Garage", "4 Bay"]);
  });
  it("gives an import the attributes of the lines above it, and no other statement's", () => {
    expect(read("@_exported // for the app\n// the kit\n\nimport Kit\nimport Club")).toEqual(["4 Kit handed on", "5 Club"]);
    expect(read("@_exported import Kit; import Club")).toEqual(["1 Kit handed on", "1 Club"]);
    expect(read("@_exported\nstruct Kit {}\nimport Club")).toEqual(["3 Club"]);
  });
  it("reads a module written on the line below its import", () => {
    expect(read("import\n  Club\n@_exported public import\n    struct Match.Half\nimport Kit")).toEqual(["2 Club", "4 Match handed on", "5 Kit"]);
  });
  it("reads no import from a word or a comment", () => {
    expect(read("// import Club\nlet important = 1\nfunc `import`() {}\n/* import Kit */ struct Car {}")).toEqual([]);
  });
});

describe("swiftHandedOnTypes", () => {
  const handed = (text: string, inside: Array<[number, number]> = []): string[] =>
    swiftHandedOnTypes(text.split("\n"), inside.map(([line, endLine]) => ({ line, endLine }))).map((t) => `${t.module}.${t.name}`);
  it("names the module's type an alias of the same name leads to", () => {
    expect(handed("import Design; public typealias Kickoff = Design.Kickoff\n@available(iOS 17, *) typealias `Table`<Row> =\n  Kit.Table<Row> // the kit's\npackage typealias Car = Garage.Car"))
      .toEqual(["Design.Kickoff", "Kit.Table", "Garage.Car"]);
  });
  it("reads none of another name, a nested type, a comment, a string or an alias the file keeps", () => {
    expect(handed("typealias Half = Design.Kickoff\ntypealias Kit = Design.Kit.Home\ntypealias Bay = Design.Garage.Bay\ntypealias Row = [Design.Row]")).toEqual([]);
    expect(handed('// typealias Car = Garage.Car\n/* typealias Car = Garage.Car */\nlet text = "typealias Car = Garage.Car"\nprivate typealias Car = Garage.Car\nfileprivate\n  typealias Bay = Garage.Bay')).toEqual([]);
  });
  it("leaves an alias inside a type or a function to that body", () => {
    expect(handed("class Sheet {\n  public typealias Lineup = Design.Lineup\n}\ntypealias Car = Garage.Car", [[1, 3]])).toEqual(["Garage.Car"]);
  });
});
