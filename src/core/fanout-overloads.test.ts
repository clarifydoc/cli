import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import { implementingOverloads } from "./fanout-overloads.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, ParamInfo } from "../types/analysis.js";

/**
 * An interface method fans out to the implementation's overload of its own parameters: the class keys
 * `Class.method` once, so every overload of the interface used to reach the last one the class declares.
 */

const param = (type: string, name = "p"): ParamInfo => ({ name, type, defaultValue: null } as ParamInfo);

const method = (name: string, line: number, types: string[] = []): FunctionInfo =>
  ({ name, line, endLine: line, params: types.map((t, i) => param(t, `p${i}`)), calls: [], returnType: null, isAsync: false, isExported: true, decorators: [] });

const cls = (name: string, o: Partial<ClassInfo> = {}): ClassInfo => ({
  name, kind: "class", extends: null, implements: [], methods: [], properties: [], decorators: [], isExported: true, line: 1, endLine: 40, ...o,
});

const file = (filePath: string, classes: ClassInfo[], language = "java"): FileAnalysis =>
  ({ filePath, projectId: "root", language, functions: [], classes, imports: [], exports: [], routes: [], dataSources: [] } as unknown as FileAnalysis);

const fanout = (analyses: FileAnalysis[]) => buildSymbolLinks(analyses)
  .filter((l) => l.strategy === "interface-fanout")
  .map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine}`)
  .sort();

describe("interface fan-out onto overloads", () => {
  it("each overload of the interface reaches the implementation's overload of its parameter types", () => {
    const iface = file("league/Scorer.java", [cls("Scorer", { kind: "interface", methods: [method("add", 3, ["Goal"]), method("add", 4, ["Card"])] })]);
    const impl = file("league/ClubScorer.java", [cls("ClubScorer", { implements: ["Scorer"], methods: [method("add", 10, ["Goal"]), method("add", 14, ["Card"])] })]);
    expect(fanout([iface, impl])).toEqual(["Scorer.add:3 -> ClubScorer.add:10", "Scorer.add:4 -> ClubScorer.add:14"]);
  });

  it("type arguments tell apart overloads of one collection type", () => {
    const iface = file("league/Archive.java", [cls("Archive", { kind: "interface", methods: [method("remove", 3, ["List<Goal>"]), method("remove", 4, ["List<Card>"])] })]);
    const impl = file("league/ClubArchive.java", [cls("ClubArchive", { implements: ["Archive"], methods: [method("remove", 10, ["List<Goal>"]), method("remove", 14, ["List<Card>"])] })]);
    expect(fanout([iface, impl])).toEqual(["Archive.remove:3 -> ClubArchive.remove:10", "Archive.remove:4 -> ClubArchive.remove:14"]);
  });

  it("the parameter count chooses before the types, and a primitive overload is not the boxed one's", () => {
    const iface = file("league/Booking.java", [cls("Booking", { kind: "interface", methods: [method("book", 3, ["String", "long", "TimeUnit"]), method("score", 4, ["double"])] })]);
    const impl = file("league/PitchBooking.java", [cls("PitchBooking", { implements: ["Booking"], methods: [
      method("book", 10, ["String", "long", "TimeUnit"]), method("book", 12, ["String", "long", "long", "TimeUnit"]),
      method("score", 20, ["double"]), method("score", 22, ["InputStream", "int"]),
    ] })]);
    expect(fanout([iface, impl])).toEqual(["Booking.book:3 -> PitchBooking.book:10", "Booking.score:4 -> PitchBooking.score:20"]);
  });

  it("an overload the class lacks is the base class's, never another overload of the class", () => {
    const iface = file("league/Scorer.java", [cls("Scorer", { kind: "interface", methods: [method("add", 3, ["Goal"])] })]);
    const base = file("league/BaseScorer.java", [cls("BaseScorer", { methods: [method("add", 5, ["Goal"])] })]);
    const impl = file("league/ClubScorer.java", [cls("ClubScorer", { extends: "BaseScorer", implements: ["Scorer"], methods: [method("add", 10, ["Card"]), method("add", 12, ["Card", "int"])] })]);
    expect(fanout([iface, base, impl])).toEqual(["Scorer.add:3 -> BaseScorer.add:5"]);
  });

  it("each abstract overload of a base class reaches the override of its own parameters", () => {
    const base = file("league/Gauge.java", [cls("Gauge", { abstract: true, methods: [
      { ...method("setValue", 3, ["double"]), abstract: true }, { ...method("setValue", 4, ["String"]), abstract: true },
    ] })]);
    const sub = file("league/SpeedGauge.java", [cls("SpeedGauge", { extends: "Gauge", methods: [method("setValue", 10, ["double"]), method("setValue", 12, ["String"])] })]);
    expect(fanout([base, sub])).toEqual(["Gauge.setValue:3 -> SpeedGauge.setValue:10", "Gauge.setValue:4 -> SpeedGauge.setValue:12"]);
  });

  it("a lone implementation keeps its link whatever its parameters", () => {
    const iface = file("league/Repo.java", [cls("Repo", { kind: "interface", typeParameterNames: ["T"], methods: [method("save", 3, ["T"])] })]);
    const impl = file("league/ClubRepo.java", [cls("ClubRepo", { implements: ["Repo<Club>"], methods: [method("save", 10, ["Club"])] })]);
    expect(fanout([iface, impl])).toEqual(["Repo.save:3 -> ClubRepo.save:10"]);
  });

  it("an interface method whose parameters the reading states none of keeps its link to an overload taking some", () => {
    // A signature-only member (`abstract member Find: int -> Car option`) reads with no parameters.
    const iface = file("league/Domain.fs", [cls("ICarRepo", { kind: "interface", methods: [method("Find", 7)] })], "fsharp");
    const impl = file("league/Data.fs", [cls("SqlCarRepo", { implements: ["ICarRepo"], methods: [method("Find", 8, ["int"]), { ...method("Find", 20), params: [param("", "id")] }] })], "fsharp");
    expect(fanout([iface, impl])).toHaveLength(1);
  });
});

describe("implementingOverloads", () => {
  it("a type parameter of the interface accepts any type; a nullable mark and a package path are no difference", () => {
    const fit = implementingOverloads(method("save", 1, ["java.util.List<T>?"]), ["T"], [method("save", 5, ["List<Club>"]), method("save", 6, ["Club", "int"])], undefined, undefined);
    expect(fit?.map((m) => m.line)).toEqual([5]);
  });

  it("nothing tells with one overload; none fits when every overload misfits", () => {
    expect(implementingOverloads(method("save", 1, ["Club"]), undefined, [method("save", 5, ["Car"])], undefined, undefined)).toBeNull();
    expect(implementingOverloads(method("save", 1, ["Club"]), undefined, [method("save", 5, ["Car"]), method("save", 6, ["Garage"])], undefined, undefined)).toEqual([]);
  });

  it("a placeholder the implementing class binds by a member alias takes only the bound type", () => {
    const overloads = [method("lower", 5, ["Data"]), method("lower", 6, ["String"])];
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined, { Kit: "Data" })?.map((m) => m.line)).toEqual([5]);
    // Unbound, the placeholder takes any; bound to a type no overload writes, it still takes any rather than none.
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined)?.map((m) => m.line)).toEqual([5, 6]);
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined, { Kit: "Bytes" })?.map((m) => m.line)).toEqual([5, 6]);
    // An alias of a name that is no placeholder of the interface binds nothing.
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined, { Boot: "Data" })?.map((m) => m.line)).toEqual([5, 6]);
  });

  it("an overload written as the bound placeholder itself is the closest witness", () => {
    // `typealias Kit = Data; func lower(_ v: Kit)` beside `lower(_ v: String)`: the alias spelling fits, the other type does not.
    const spelledAsAlias = [method("lower", 5, ["Kit"]), method("lower", 6, ["String"])];
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], spelledAsAlias, undefined, undefined, { Kit: "Data" })?.map((m) => m.line)).toEqual([5]);
    // Beside an overload that writes the bound type itself, the alias spelling is still the closer one.
    const besideBound = [method("lower", 5, ["Kit"]), method("lower", 6, ["Data"])];
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], besideBound, undefined, undefined, { Kit: "Data" })?.map((m) => m.line)).toEqual([5]);
  });

  it("nothing tells when the interface method states no parameters and every overload takes some", () => {
    expect(implementingOverloads(method("save", 1), undefined, [method("save", 5, ["Car"]), method("save", 6, ["Garage"])], undefined, undefined)).toBeNull();
  });
});
