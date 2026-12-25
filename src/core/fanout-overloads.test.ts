import { describe, it, expect } from "vitest";
import { scanFiles } from "./scan-testkit.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import { implementingOverloads, mayBeDefaultOf, statesParametersOf } from "./fanout-overloads.js";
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

  it("a lone method that cannot take the requirement's arguments implements nothing: the base class's does (real-repo FP)", () => {
    const iface = file("league/Keeper.java", [cls("Keeper", { kind: "interface", methods: [method("save", 3), method("hold", 4, ["int"])] })]);
    const base = file("league/BaseKeeper.java", [cls("BaseKeeper", { methods: [method("save", 5)] })]);
    const impl = file("league/ClubKeeper.java", [cls("ClubKeeper", { extends: "BaseKeeper", implements: ["Keeper"], methods: [method("save", 10, ["boolean"]), method("hold", 12, ["int"])] })]);
    expect(fanout([iface, base, impl])).toEqual(["Keeper.hold:4 -> ClubKeeper.hold:12", "Keeper.save:3 -> BaseKeeper.save:5"]);
  });

  it("the overload left over from the other requirements answers none that states no argument", () => {
    const iface = file("league/Whistle.java", [cls("Whistle", { kind: "interface", methods: [method("blow", 3, ["int"]), method("blow", 4, ["String"]), method("blow", 5)] })]);
    const impl = file("league/Referee.java", [cls("Referee", { implements: ["Whistle"], methods: [method("blow", 10, ["int", "boolean"]), method("blow", 12, ["String"]), method("blow", 14, ["int"])] })]);
    expect(fanout([iface, impl])).toEqual(["Whistle.blow:3 -> Referee.blow:14", "Whistle.blow:4 -> Referee.blow:12"]);
  });

  it("a default, a variable tail and a language with no overloads keep a method of another count", () => {
    const iface = (path: string, language: string) => file(path, [cls("Keeper", { kind: "interface", methods: [method("save", 3), method("hold", 4, ["int", "int"])] })], language);
    const methods = [
      { ...method("save", 10), params: [{ ...param("int"), defaultValue: "1" }] },
      { ...method("hold", 12), params: [{ ...param("int"), variadic: true }] },
    ];
    const kept = ["Keeper.hold:4 -> ClubKeeper.hold:12", "Keeper.save:3 -> ClubKeeper.save:10"];
    expect(fanout([iface("league/Keeper.cs", "csharp"), file("league/ClubKeeper.cs", [cls("ClubKeeper", { implements: ["Keeper"], methods })], "csharp")])).toEqual(kept);
    const fewer = [method("save", 10), method("hold", 12, ["int"])];
    expect(fanout([iface("league/keeper.ts", "typescript"), file("league/club-keeper.ts", [cls("ClubKeeper", { implements: ["Keeper"], methods: fewer })], "typescript")])).toEqual(kept);
  });

  it("past a subclass declaring an overload of its own, the override further down is the requirement's", () => {
    const at = (name: string, o: Partial<ClassInfo>) => file(`league/${name}.java`, [cls(name, o)]);
    const abstractly = (line: number) => ({ ...method("open", line, ["int"]), abstract: true as const });
    expect(fanout([
      at("Bay", { kind: "interface", methods: [method("open", 3, ["int"])] }),
      at("BaseBay", { abstract: true, implements: ["Bay"] }),
      at("WideBay", { abstract: true, extends: "BaseBay", methods: [method("open", 5, ["int", "int"])] }),
      at("CarBay", { extends: "WideBay", methods: [method("open", 7, ["int"])] }),
      at("Gate", { abstract: true, methods: [abstractly(3)] }),
      at("WideGate", { abstract: true, extends: "Gate", methods: [method("open", 5, ["int", "int"])] }),
      at("CarGate", { extends: "WideGate", methods: [method("open", 7, ["int"])] }),
    ])).toEqual(["Bay.open:3 -> CarBay.open:7", "Gate.open:3 -> CarGate.open:7"]);
  });

  it("a call on an abstract method runs the one override that takes its arguments, past an overload of its own", async () => {
    const scan = await scanFiles({ "league/Gate.java": `package league;
abstract class Gate { abstract void open(int bay); void run() { open(1); } }
abstract class WideGate extends Gate { void open(int bay, int width) { } }
class CarGate extends WideGate { void open(int bay) { } }
` });
    try {
      expect((scan.summary.symbolLinks ?? []).filter((l) => l.strategy === "interface-redirect").map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`)).toEqual(["Gate.run -> CarGate.open"]);
    } finally {
      await scan.done();
    }
  });

  it("a call on an abstract method keeps the override whose parameter is spelled through an alias, beside an overload of its own", async () => {
    const bay = (name: string) => `
abstract class ${name}Bay {
  abstract fun repair(order: Map<String, String>): Int
  fun open(order: Map<String, String>): Int { return repair(order) }
}
open class ${name}FrontBay : ${name}Bay() {
  fun repair(id: Int): Int { return id }
  override fun repair(order: Order): Int { return 1 }
}
`;
    const scan = await scanFiles({ "garage/Bay.kt": `package garage
typealias Order = Map<String, String>
${bay("Car")}${bay("Van")}
class VanSideBay : VanFrontBay() {
  override fun repair(order: Map<String, String>): Int { return 2 }
}
` });
    try {
      // The nearest class runs the call: the one below it, whose types agree, is no sure target.
      expect((scan.summary.symbolLinks ?? []).filter((l) => l.strategy === "interface-redirect").map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}:${l.targetLine}`).sort())
        .toEqual(["CarBay.open -> CarFrontBay.repair(Order):10", "VanBay.open -> VanFrontBay.repair(Order):19"]);
    } finally {
      await scan.done();
    }
  });

  it("an override taking fewer arguments, in a language with one body per name, is one of two: the call names neither", async () => {
    const scan = await scanFiles({ "src/bay.ts": `export abstract class Bay {
  abstract open(car: string, width: number): void;
  run() { this.open("a", 1); }
}
export class CarBay extends Bay { open(car: string) { console.log(car); } }
export class VanBay extends Bay { open(car: string, width: number) { console.log(car, width); } }
` });
    try {
      expect((scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "Bay.run").map((l) => l.targetSymbol)).toEqual(["Bay.open"]);
    } finally {
      await scan.done();
    }
  });

  it("the count tells nothing between two languages: an extension's receiver is the Java method's first parameter", () => {
    const whistle = file("league/Whistle.kt", [cls("Whistle", { kind: "interface", methods: [{ ...method("shout", 3, ["String", "Int"]), params: [{ ...param("String", "this"), isReceiver: true }, param("Int")] }] })], "kotlin");
    const referee = (language: string) => file(`league/Referee.${language}`, [cls("Referee", { implements: ["Whistle"], methods: [method("shout", 6, ["String", "int"])] })], language);
    expect(fanout([whistle, referee("java")])).toEqual(["Whistle.shout:3 -> Referee.shout:6"]);
    expect(fanout([whistle, referee("kotlin")])).toEqual([]);
  });

  it("both bodies a build condition picks between answer the requirement", async () => {
    const twin = (system: string) => `
#[cfg(${system})]
mod inner {
    use crate::Lamp;
    pub struct FogLamp;
    impl Lamp for FogLamp {
        fn dim(&mut self, level: u32) {}
    }
}
`;
    const scan = await scanFiles({ "Cargo.toml": `[package]\nname = "garage"\nversion = "0.1.0"\n`, "src/lib.rs": `pub trait Lamp {
    fn dim(&mut self, level: u32);
}
${twin(`target_os = "linux"`)}${twin(`not(target_os = "linux")`)}` });
    try {
      expect((scan.summary.symbolLinks ?? []).filter((l) => l.strategy === "interface-fanout").map((l) => l.targetLine).sort((a, b) => a - b)).toEqual([10, 19]);
    } finally {
      await scan.done();
    }
  });

  it("a class's companion declaring none of its methods hides no overload (real-repo FP)", () => {
    const rule = file("league/Rule.scala", [cls("Rule", { kind: "interface", methods: [method("make", 2, ["Match"])] })], "scala");
    const cup = file("league/CupRule.scala", [
      cls("CupRule", { implements: ["Rule"], methods: [method("make", 4, ["Match"]), method("make", 5, ["String", "Score"])] }),
      cls("CupRule", { line: 20, endLine: 22, methods: [] }),
    ], "scala");
    expect(fanout([rule, cup])).toEqual(["Rule.make:2 -> CupRule.make:4"]);
  });

  it("a static of the interface's own is no requirement; one a class must supply is", () => {
    const own = { ...method("of", 3, ["int"]), seesOuterTypeParameters: false };
    const java = [
      file("league/Rules.java", [cls("Rules", { kind: "interface", methods: [own, method("play", 4)] })]),
      file("league/HomeRules.java", [cls("HomeRules", { implements: ["Rules"], methods: [{ ...method("of", 10, ["int"]), seesOuterTypeParameters: false }, method("play", 12)] })]),
    ];
    expect(fanout(java)).toEqual(["Rules.play:4 -> HomeRules.play:12"]);
    const swift = file("League/Rules.swift", [
      cls("Rules", { kind: "interface", endLine: 4, methods: [{ ...method("of", 3, ["Int"]), classLevel: true }] }),
      cls("HomeRules", { implements: ["Rules"], line: 5, methods: [{ ...method("of", 10, ["Int"]), classLevel: true }] }),
    ], "swift");
    expect(fanout([swift])).toHaveLength(1);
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
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined, { bindings: { Kit: "Data" } })?.map((m) => m.line)).toEqual([5]);
    // Unbound, the placeholder takes any; bound to a type no overload writes, it still takes any rather than none.
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined)?.map((m) => m.line)).toEqual([5, 6]);
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined, { bindings: { Kit: "Bytes" } })?.map((m) => m.line)).toEqual([5, 6]);
    // An alias of a name that is no placeholder of the interface binds nothing.
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], overloads, undefined, undefined, { bindings: { Boot: "Data" } })?.map((m) => m.line)).toEqual([5, 6]);
  });

  it("an overload written as the bound placeholder itself is the closest witness", () => {
    // `typealias Kit = Data; func lower(_ v: Kit)` beside `lower(_ v: String)`: the alias spelling fits, the other type does not.
    const spelledAsAlias = [method("lower", 5, ["Kit"]), method("lower", 6, ["String"])];
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], spelledAsAlias, undefined, undefined, { bindings: { Kit: "Data" } })?.map((m) => m.line)).toEqual([5]);
    // Beside an overload that writes the bound type itself, the alias spelling is still the closer one.
    const besideBound = [method("lower", 5, ["Kit"]), method("lower", 6, ["Data"])];
    expect(implementingOverloads(method("lower", 1, ["Kit"]), ["Kit"], besideBound, undefined, undefined, { bindings: { Kit: "Data" } })?.map((m) => m.line)).toEqual([5]);
  });

  it("nothing tells when the interface method states no parameters and every overload takes some", () => {
    expect(implementingOverloads(method("save", 1), undefined, [method("save", 5, ["Car"]), method("save", 6, ["Garage"])], undefined, undefined)).toBeNull();
  });
});

describe("the count of arguments", () => {
  it("rules an overload out only where it binds", () => {
    const save = method("save", 1), wide = method("save", 5, ["Car"]);
    expect(implementingOverloads(save, undefined, [wide], undefined, undefined)).toBeNull();
    expect(implementingOverloads(save, undefined, [wide], undefined, undefined, { countBinds: true })).toEqual([]);
    expect(implementingOverloads(save, undefined, [method("save", 6)], undefined, undefined, { countBinds: true })).toBeNull();
    // A receiver and a constraint no call passes are no arguments.
    const extended = { ...method("save", 7), params: [{ ...param("Car"), isReceiver: true }, { ...param("Codec"), phantom: true }] } as FunctionInfo;
    expect(implementingOverloads(save, undefined, [extended], undefined, undefined, { countBinds: true })).toBeNull();
  });
});

describe("an overloaded requirement keeps the overloads that answer it", () => {
  const labelled = (name: string, line: number, params: Array<[label: string | undefined, name: string, type: string]>): FunctionInfo =>
    ({ ...method(name, line), params: params.map(([argumentLabel, n, type]) => ({ ...param(type, n), ...(argumentLabel ? { argumentLabel } : {}) })) });

  it("where labels bind, a requirement reaches the overload of its labels alone", () => {
    const proto = file("League/Mover.swift", [
      cls("Mover", { kind: "interface", line: 1, endLine: 4, methods: [labelled("move", 2, [["to", "pitch", "Pitch"]]), labelled("move", 3, [["from", "pitch", "Pitch"]])] }),
      cls("Fullback", { implements: ["Mover"], line: 5, endLine: 7, methods: [labelled("move", 6, [["to", "pitch", "Pitch"]])] }),
      cls("Sweeper", { implements: ["Mover"], line: 8, endLine: 10, methods: [labelled("move", 9, [["from", "pitch", "Pitch"]])] }),
      cls("Midfielder", { implements: ["Mover"], line: 11, endLine: 14, methods: [labelled("move", 12, [["to", "pitch", "Pitch"]]), labelled("move", 13, [["from", "pitch", "Pitch"]])] }),
      // A namesake that names no requirement: no fan-out reaches it.
      cls("Coach", { line: 15, endLine: 17, methods: [labelled("move", 16, [["to", "pitch", "Pitch"]])] }),
    ], "swift");
    expect(fanout([proto])).toEqual([
      "Mover.move:2 -> Fullback.move:6",
      "Mover.move:2 -> Midfielder.move:12",
      "Mover.move:3 -> Midfielder.move:13",
      "Mover.move:3 -> Sweeper.move:9",
    ]);
  });

  it("a base class's overloads in an extension are read with its other parts of the file (real-repo FP)", () => {
    const proto = file("League/Configurable.swift", [
      cls("Configurable", { kind: "interface", line: 1, endLine: 4, methods: [labelled("configure", 2, [[undefined, "club", "Club"]]), labelled("configure", 3, [[undefined, "match", "Match"]])] }),
    ], "swift");
    const base = file("League/BaseCell.swift", [
      cls("BaseCell", { line: 1, endLine: 2 }),
      cls("BaseCell", { extension: true, line: 3, endLine: 5, methods: [labelled("configure", 4, [[undefined, "match", "Match"], [undefined, "kit", "Kit"]])] }),
      cls("BaseCell", { extension: true, line: 6, endLine: 8, methods: [labelled("refresh", 7, [])] }),
    ], "swift");
    const cell = file("League/ClubCell.swift", [
      cls("ClubCell", { extends: "BaseCell", implements: ["Configurable"], line: 1, endLine: 4, methods: [labelled("configure", 2, [[undefined, "match", "Match"]])] }),
    ], "swift");
    expect(fanout([proto, base, cell])).toEqual(["Configurable.configure:3 -> ClubCell.configure:2"]);
  });

  it("the one overload of a requirement's labels is its own though a type alias spells its types apart (real-repo FP)", () => {
    const proto = file("League/TicketWriter.swift", [
      cls("TicketWriter", { kind: "interface", line: 1, endLine: 4, methods: [
        labelled("add", 2, [[undefined, "seat", "Seat"], [undefined, "completion", "@escaping TicketDone"]]),
        labelled("add", 3, [[undefined, "seats", "[Seat]"], [undefined, "completion", "@escaping TicketDone"]]),
      ] }),
    ], "swift");
    const impl = file("League/StandWriter.swift", [
      cls("StandWriter", { implements: ["TicketWriter"], line: 1, endLine: 9, methods: [
        labelled("add", 2, [[undefined, "seat", "Seat"], [undefined, "completion", "@escaping (TicketResult) -> Void"]]),
        labelled("add", 5, [[undefined, "seats", "[Seat]"], [undefined, "completion", "@escaping (TicketResult) -> Void"]]),
      ] }),
    ], "swift");
    expect(fanout([proto, impl])).toEqual(["TicketWriter.add:2 -> StandWriter.add:2", "TicketWriter.add:3 -> StandWriter.add:5"]);
  });

  it("a generic requirement of the name claims no overload its concrete sibling spells apart by an associated type", () => {
    const proto = file("League/Store.swift", [
      cls("Store", { kind: "interface", line: 1, endLine: 5, methods: [
        labelled("save", 3, [["_", "item", "Item"]]),
        { ...labelled("save", 4, [["_", "items", "S"]]), typeParameterNames: ["S"] },
      ] }),
    ], "swift");
    const impl = file("League/ClubStore.swift", [
      cls("ClubStore", { implements: ["Store"], line: 1, endLine: 4, methods: [labelled("save", 2, [["_", "item", "Club"]])] }),
      cls("Decoy", { line: 5, endLine: 7, methods: [labelled("save", 6, [["_", "item", "Club"]])] }),
    ], "swift");
    // `Item` is the protocol's associated type: nothing ties `save(_ item: Club)` to the generic requirement instead.
    expect(fanout([proto, impl])).toEqual(["Store.save:3 -> ClubStore.save:2"]);
  });

  it("an extension of the protocol later in its file is no requirement and hides none", () => {
    const proto = file("League/Scorer.swift", [
      cls("Scorer", { kind: "interface", line: 1, endLine: 3, methods: [labelled("score", 2, [[undefined, "goal", "Goal"]])] }),
      cls("Scorer", { extension: true, line: 4, endLine: 7, methods: [labelled("score", 5, [[undefined, "goal", "Goal"], [undefined, "minute", "Int"]])] }),
      cls("Striker", { implements: ["Scorer"], line: 8, endLine: 12, methods: [labelled("score", 9, [[undefined, "goal", "Goal"]]), labelled("score", 10, [[undefined, "goal", "Goal"], [undefined, "minute", "Int"]])] }),
    ], "swift");
    expect(fanout([proto])).toEqual(["Scorer.score:2 -> Striker.score:9"]);
  });

  it("a lone implementation answering another requirement of the name is that one's", () => {
    const iface = file("league/Kicker.java", [cls("Kicker", { kind: "interface", methods: [method("kick", 3, ["Ball", "Foot"]), method("kick", 4, ["Ball"])] })]);
    const winger = file("league/Winger.java", [cls("Winger", { implements: ["Kicker"], methods: [method("kick", 10, ["Ball"])] })]);
    const keeper = file("league/Keeper.java", [cls("Keeper", { implements: ["Kicker"], methods: [method("kick", 10, ["Glove"])] })]);
    // `kick(Glove)` states neither requirement's types: a lone method keeps the link of the one whose argument count it takes.
    expect(fanout([iface, winger, keeper])).toEqual(["Kicker.kick:4 -> Keeper.kick:10", "Kicker.kick:4 -> Winger.kick:10"]);
  });

  it("a lone override answering another abstract overload is that one's", () => {
    const base = file("league/Gauge.java", [cls("Gauge", { abstract: true, methods: [
      { ...method("setValue", 3, ["double"]), abstract: true }, { ...method("setValue", 4, ["String", "int"]), abstract: true },
    ] })]);
    const sub = file("league/SpeedGauge.java", [cls("SpeedGauge", { extends: "Gauge", methods: [method("setValue", 10, ["String", "int"])] })]);
    expect(fanout([base, sub])).toEqual(["Gauge.setValue:4 -> SpeedGauge.setValue:10"]);
  });

  it("one implementation with an optional parameter answers every requirement its arity takes", () => {
    const iface = file("league/whistle.ts", [cls("Whistle", { kind: "interface", methods: [method("blow", 2, ['"short"']), method("blow", 3, ['"long"', "number"])] })], "typescript");
    const impl = file("league/referee.ts", [cls("Referee", { implements: ["Whistle"], methods: [
      { ...method("blow", 8), params: [param("string", "kind"), { ...param("number", "times"), optional: true }] },
    ] })], "typescript");
    // The class has one body for both signatures: each requirement keeps its own row to it.
    expect(fanout([iface, impl])).toEqual(["Whistle.blow:2 -> Referee.blow:8", "Whistle.blow:3 -> Referee.blow:8"]);
  });
});

describe("overloads of one parameter shape", () => {
  const generic = (name: string, line: number, types: string[], names: string[]): FunctionInfo => ({ ...method(name, line, types), typeParameterNames: names });

  it("a method and its generic twin each reach the overload of as many type parameters (real-repo FP)", () => {
    const iface = file("League/IFixtures.cs", [cls("IFixtures", { kind: "interface", methods: [
      method("Load", 3, ["string"]), generic("Load", 4, ["string"], ["T"]), method("Reset", 5), generic("Reset", 6, [], ["T"]), generic("Send", 7, ["string", "T"], ["T"]),
      generic("Send", 8, ["string", "T"], ["T", "R"]), generic("Send", 9, ["string", "string"], ["T"]),
    ] })], "csharp");
    const impl = file("League/Fixtures.cs", [cls("Fixtures", { implements: ["IFixtures"], methods: [
      generic("Load", 10, ["string"], ["T"]), method("Load", 11, ["string"]), generic("Reset", 12, [], ["T"]), method("Reset", 13), generic("Send", 14, ["string", "T"], ["T", "R"]),
      generic("Send", 15, ["string", "T"], ["T"]), generic("Send", 16, ["string", "string"], ["T"]),
    ] })], "csharp");
    // Declares the generic one alone: the plain method is answered elsewhere.
    const half = file("League/HalfFixtures.cs", [cls("HalfFixtures", { implements: ["IFixtures"], methods: [generic("Load", 20, ["string"], ["T"])] })], "csharp");
    expect(fanout([iface, impl, half])).toEqual([
      "IFixtures.Load:3 -> Fixtures.Load:11", "IFixtures.Load:4 -> Fixtures.Load:10", "IFixtures.Load:4 -> HalfFixtures.Load:20",
      "IFixtures.Reset:5 -> Fixtures.Reset:13", "IFixtures.Reset:6 -> Fixtures.Reset:12",
      "IFixtures.Send:7 -> Fixtures.Send:15", "IFixtures.Send:8 -> Fixtures.Send:14", "IFixtures.Send:9 -> Fixtures.Send:16",
    ]);
  });

  it("an overload another method of the name writes exactly is that one's, where one key fits both (real-repo FP)", () => {
    // Every closure type folds to one key; the first body spells its error type differently (`any Error`).
    const done = (result: string): string => `@escaping (Result<${result}>) -> Void`;
    const proto = file("League/ScoreFeed.swift", [cls("ScoreFeed", { kind: "interface", line: 1, endLine: 4, methods: [method("fetch", 2, [done("Data, Error")]), method("fetch", 3, [done("[Goal], Error")])] })], "swift");
    const impl = file("League/LiveFeed.swift", [cls("LiveFeed", { implements: ["ScoreFeed"], line: 1, endLine: 9, methods: [method("fetch", 2, [done("Data, any Error")]), method("fetch", 5, [done("[Goal], Error")])] })], "swift");
    expect(fanout([proto, impl])).toEqual(["ScoreFeed.fetch:2 -> LiveFeed.fetch:2", "ScoreFeed.fetch:3 -> LiveFeed.fetch:5"]);
  });

  it("overloads an interface writes on one line each reach their own implementation", () => {
    const iface = file("league/Scorer.java", [cls("Scorer", { kind: "interface", methods: [method("add", 3, ["Goal"]), method("add", 3, ["Card"])] })]);
    const impl = file("league/ClubScorer.java", [cls("ClubScorer", { implements: ["Scorer"], methods: [method("add", 10, ["Goal"]), method("add", 14, ["Card"])] })]);
    expect(fanout([iface, impl])).toEqual(["Scorer.add:3 -> ClubScorer.add:10", "Scorer.add:3 -> ClubScorer.add:14"]);
  });

  it("an explicit member answers its own overload, the class's plain one the other (real-repo FP)", () => {
    const iface = file("League/ISquads.cs", [cls("ISquads", { kind: "interface", methods: [method("Find", 3, ["string"]), method("Find", 4, ["string", "bool"])] })], "csharp");
    const impl = file("League/Squads.cs", [cls("Squads", { implements: ["ISquads"], methods: [method("Find", 10, ["string"]), { ...method("Find", 14, ["string", "bool"]), explicitInterface: "ISquads" }] })], "csharp");
    expect(fanout([iface, impl])).toEqual(["ISquads.Find:3 -> Squads.Find:10", "ISquads.Find:4 -> Squads.Find:14"]);
  });

  it("a private overload implements nothing beside one that can", () => {
    const shelf = file("garage/Shelf.kt", [
      cls("Shelf", { kind: "interface", line: 1, endLine: 4, typeParameterNames: ["T"], methods: [method("store", 3, ["T"])] }),
      cls("WheelShelf", { implements: ["Shelf"], line: 9, endLine: 15, methods: [method("store", 10, ["Wheel"]), { ...method("store", 14, ["List<Wheel>"]), visibility: "private" }] }),
    ], "kotlin");
    expect(fanout([shelf])).toEqual(["Shelf.store:3 -> WheelShelf.store:10"]);
  });
});

describe("an interface's type parameters read as the type arguments the class closes them over", () => {
  const letter = (type: string, typeParameter: string): ParamInfo => ({ ...param(type), typeParameter });
  const repo = file("league/Repo.java", [cls("Repo", { kind: "interface", typeParameterNames: ["T"], methods: [{ ...method("remove", 3), params: [letter("Entity", "T")] }, method("remove", 4, ["int"])] })]);

  it("a method over `T` reaches the overload of the bound type alone, through a base class and from it (real-repo FP)", () => {
    const base = file("league/BaseRepo.java", [cls("BaseRepo", { implements: ["Repo<E>"], typeParameterNames: ["E"], methods: [
      method("remove", 10, ["Predicate<E>"]), method("remove", 11, ["QueryText"]), { ...method("remove", 12), params: [letter("Entity", "E")] }, method("remove", 13, ["int"]),
    ] })]);
    const sub = file("league/ClubRepo.java", [cls("ClubRepo", { extends: "BaseRepo<Club>", methods: [method("remove", 20, ["Predicate<Club>"]), method("remove", 21, ["Club"])] })]);
    const direct = file("league/CardRepo.java", [cls("CardRepo", { implements: ["Repo<Card>"], methods: [method("remove", 30, ["Card"]), method("remove", 31, ["List<Card>"]), method("remove", 32, ["int"])] })]);
    // A class that names no such interface is reached by nothing.
    const decoy = file("league/Bench.java", [cls("Bench", { methods: [method("remove", 40, ["Club"])] })]);
    expect(fanout([repo, base, sub, direct, decoy])).toEqual([
      "Repo.remove:3 -> BaseRepo.remove:12", "Repo.remove:3 -> CardRepo.remove:30", "Repo.remove:4 -> BaseRepo.remove:13", "Repo.remove:4 -> CardRepo.remove:32",
    ]);
  });

  it("a class closing the interface over several types is reached at each, and at no other overload", () => {
    const iface = file("League/IOfficiate.cs", [cls("IOfficiate", { kind: "interface", typeParameters: ["TEvent"], methods: [{ ...method("Handle", 3), params: [letter("IEvent", "TEvent")] }] })], "csharp");
    const impl = file("League/Referee.cs", [cls("Referee", { extends: "IOfficiate<GoalEvent>", implements: ["IOfficiate<CardEvent>"], methods: [method("Handle", 10, ["GoalEvent"]), method("Handle", 11, ["CardEvent"]), method("Handle", 12, ["Whistle"])] })], "csharp");
    expect(fanout([iface, impl])).toEqual(["IOfficiate.Handle:3 -> Referee.Handle:10", "IOfficiate.Handle:3 -> Referee.Handle:11"]);
  });

  it("a class closing the interface over the bound itself is still reached at its other type (real-repo FP)", () => {
    const iface = file("League/IOfficiate.cs", [cls("IOfficiate", { kind: "interface", typeParameters: ["TEvent"], methods: [{ ...method("Handle", 3), params: [letter("IEvent", "TEvent")] }] })], "csharp");
    const impl = file("League/Recorder.cs", [cls("Recorder", { implements: ["IOfficiate<GoalEvent>", "IOfficiate<IEvent>"], methods: [method("Handle", 10, ["GoalEvent"]), method("Handle", 11, ["IEvent"])] })], "csharp");
    expect(fanout([iface, impl])).toEqual(["IOfficiate.Handle:3 -> Recorder.Handle:10", "IOfficiate.Handle:3 -> Recorder.Handle:11"]);
  });

  it("a type argument no overload writes binds nothing: the method takes any again", () => {
    const impl = file("league/AliasRepo.java", [cls("AliasRepo", { implements: ["Repo<Side>"], methods: [method("remove", 10, ["Club"]), method("remove", 11, ["int"])] })]);
    expect(fanout([repo, impl])).toEqual(["Repo.remove:3 -> AliasRepo.remove:10", "Repo.remove:4 -> AliasRepo.remove:11"]);
  });

  it("a type argument matching no overload takes any beside one that matches, but where another part of the class holds its overload", () => {
    const iface = file("League/IOfficiate.cs", [cls("IOfficiate", { kind: "interface", typeParameters: ["TEvent"], methods: [method("Handle", 3, ["TEvent"])] })], "csharp");
    // `using Booking = League.CardEvent;`: the base list and the overload spell one type two ways.
    const aliased = file("League/Referee.cs", [cls("Referee", { implements: ["IOfficiate<GoalEvent>", "IOfficiate<Booking>"], methods: [method("Handle", 10, ["GoalEvent"]), method("Handle", 11, ["CardEvent"])] })], "csharp");
    expect(fanout([iface, aliased])).toEqual(["IOfficiate.Handle:3 -> Referee.Handle:10", "IOfficiate.Handle:3 -> Referee.Handle:11"]);
    const goals = file("League/Steward.cs", [cls("Steward", { partial: true, implements: ["IOfficiate<GoalEvent>"], methods: [method("Handle", 10, ["GoalEvent"]), method("Handle", 11, ["string"])] })], "csharp");
    const cards = file("League/Steward.Cards.cs", [cls("Steward", { partial: true, implements: ["IOfficiate<CardEvent>"], methods: [method("Handle", 20, ["CardEvent"]), method("Handle", 21, ["int"])] })], "csharp");
    expect(fanout([iface, goals, cards])).toEqual(["IOfficiate.Handle:3 -> Steward.Handle:10", "IOfficiate.Handle:3 -> Steward.Handle:20"]);
  });

  it("the interfaces another part of a partial class names bind its overloads too, a namesake of another namespace's never", () => {
    const iface = file("League/IOfficiate.cs", [cls("IOfficiate", { kind: "interface", typeParameters: ["TEvent"], methods: [method("Handle", 3, ["TEvent"])] })], "csharp");
    const held = file("League/Referee.cs", [cls("Referee", { partial: true, namespace: "League", implements: ["IOfficiate<GoalEvent>"], methods: [method("Handle", 10, ["GoalEvent"]), method("Handle", 11, ["CardEvent"]), method("Handle", 12, ["Whistle"])] })], "csharp");
    const named = file("League/Referee.Cards.cs", [cls("Referee", { partial: true, namespace: "League", implements: ["IOfficiate<CardEvent>"], methods: [] })], "csharp");
    const namesake = file("Cup/Referee.cs", [cls("Referee", { partial: true, namespace: "Cup", implements: ["IOfficiate<Whistle>"], methods: [] })], "csharp");
    expect(fanout([iface, held, named, namesake]).filter((l) => l.includes("Referee.Handle"))).toEqual(["IOfficiate.Handle:3 -> Referee.Handle:10", "IOfficiate.Handle:3 -> Referee.Handle:11"]);
  });

  it("where nothing states the type arguments, a helper over any letter never takes the method from the overload that implements it", () => {
    const board = cls("Board", { kind: "interface", line: 1, endLine: 4, typeParameterNames: ["T"], methods: [method("show", 3, ["T"])] });
    const helper = (type: string): FunctionInfo => ({ ...method("show", 14, [type]), typeParameterNames: [type] });
    // The method's own letter faces the interface's: the overload declaring as many type parameters as the method is its own.
    const club = file("garage/ClubBoard.kt", [board, cls("ClubBoard", { implements: ["Board"], line: 9, endLine: 15, methods: [method("show", 10, ["Club"]), helper("E")] })], "kotlin");
    expect(fanout([club])).toEqual(["Board.show:3 -> ClubBoard.show:10"]);
    // The class's own letter says nothing of what the interface's is closed over (`ListBoard<T> : Board<List<T>>`).
    const list = file("garage/ListBoard.kt", [board, cls("ListBoard", { implements: ["Board"], line: 9, endLine: 15, typeParameterNames: ["T"], methods: [method("show", 10, ["List<T>"]), method("show", 14, ["T"])] })], "kotlin");
    expect(fanout([list])).toContain("Board.show:3 -> ListBoard.show:10");
    // Nor does the letter of a base class named without its type arguments.
    const base = cls("BaseBoard", { implements: ["Board<T>"], line: 5, endLine: 6, typeParameterNames: ["T"] });
    const far = file("garage/WideBoard.java", [board, base, cls("WideBoard", { extends: "BaseBoard", line: 9, endLine: 15, typeParameterNames: ["T"], methods: [method("show", 10, ["List<T>"]), method("show", 14, ["T"])] })]);
    expect(fanout([far])).toContain("Board.show:3 -> WideBoard.show:10");
  });

  it("a lone overload of a sibling's type is no implementation of the method over `T`", () => {
    const impl = file("league/IdRepo.java", [cls("IdRepo", { implements: ["Repo<Club>"], methods: [method("remove", 10, ["int"])] })]);
    expect(fanout([repo, impl])).toEqual(["Repo.remove:4 -> IdRepo.remove:10"]);
  });
});

describe("a body states the parameters of a requirement (statesParametersOf)", () => {
  it("a body states a requirement's parameters by count, labels and the type written at each position", () => {
    expect(statesParametersOf(method("save", 1, ["List<Goal>"]), method("save", 5, ["List<Goal>"]), undefined)).toBe(true);
    expect(statesParametersOf(method("save", 1), method("save", 5), undefined)).toBe(true);
    expect(statesParametersOf(method("save", 1, ["Goal"]), method("save", 5, ["Card"]), undefined)).toBe(false);
    expect(statesParametersOf(method("save", 1, ["Goal", "int"]), method("save", 5, ["Goal"]), undefined)).toBe(false);
    // A type parameter says nothing against another type, and is itself against the same letter.
    expect(statesParametersOf(method("get", 1, ["K"]), method("get", 5, ["List<K>"]), undefined)).toBe(false);
    expect(statesParametersOf(method("send", 1, ["R"]), { ...method("send", 5), params: [{ ...param("R"), typeParameter: "R" }] }, undefined)).toBe(true);
    const to = { ...method("pass", 1, ["Player"]), params: [{ ...param("Player"), argumentLabel: "to" }] };
    const from = { ...method("pass", 5, ["Player"]), params: [{ ...param("Player"), argumentLabel: "from" }] };
    expect(statesParametersOf(to, from, undefined, true)).toBe(false);
    expect(statesParametersOf(to, from, undefined)).toBe(true);
  });

  it("a requirement taking the body only through a type parameter leaves it to the one that writes its type (real-repo FP)", () => {
    const iface = file("league/Archive.java", [cls("Archive", { kind: "interface", typeParameterNames: ["K"], methods: [method("find", 3, ["K"]), method("find", 4, ["List<K>"])] })]);
    const impl = file("league/ClubArchive.java", [cls("ClubArchive", { implements: ["Archive"], typeParameterNames: ["K"], methods: [method("find", 10, ["List<K>"])] })]);
    expect(fanout([iface, impl])).toEqual(["Archive.find:4 -> ClubArchive.find:10"]);
  });

  it("a lone body answering neither of two requirements is linked once, from the first", () => {
    const iface = file("league/Store.java", [cls("Store", { kind: "interface", methods: [method("save", 3, ["Goal"]), method("save", 4, ["Card"])] })]);
    const impl = file("league/SeatStore.java", [cls("SeatStore", { implements: ["Store"], methods: [method("save", 10, ["Seat"])] })]);
    expect(fanout([iface, impl])).toEqual(["Store.save:3 -> SeatStore.save:10"]);
  });
});

describe("a body in another part of the type may be a requirement's default (mayBeDefaultOf)", () => {
  const key = (t: string): string => (/^\((.*)\) -> /.exec(t) ? `->${/^\(\s*\)/.test(t) ? 0 : 1}` : t);
  it("takes the requirement's count, its labels where they bind, and no function type of another number of parameters", () => {
    const wash = method("wash", 1, ["Car", "() -> Void"]);
    expect(mayBeDefaultOf(wash, method("wash", 5, ["Car", "() -> Void"]), key)).toBe(true);
    expect(mayBeDefaultOf(wash, method("wash", 5, ["Car", "(T) -> Void"]), key)).toBe(false);
    // Any other type may be the same one spelled in two ways, as may one nothing keys.
    expect(mayBeDefaultOf(wash, method("wash", 5, ["Vehicle", "Finish"]), key)).toBe(true);
    expect(mayBeDefaultOf(wash, method("wash", 5, ["Car", "(T) -> Void"]), undefined)).toBe(true);
    expect(mayBeDefaultOf(wash, method("wash", 5, ["Car"]), key)).toBe(false);
    const rinse = method("rinse", 1, ["int", "() -> Void"]);
    expect(mayBeDefaultOf(rinse, method("rinse", 5, ["string", "() -> Void"]), key)).toBe(false);
    expect(mayBeDefaultOf(rinse, method("rinse", 5, ["Seats", "() -> Void"]), key)).toBe(true);
    const on = { ...method("park", 1, ["Bay"]), params: [{ ...param("Bay"), argumentLabel: "on" }] };
    const near = { ...method("park", 5, ["Bay"]), params: [{ ...param("Bay"), argumentLabel: "near" }] };
    expect(mayBeDefaultOf(on, near, key, true)).toBe(false);
    expect(mayBeDefaultOf(on, near, key)).toBe(true);
  });
});

describe("implementingOverloads with the requirement's context", () => {
  it("labels rule out an overload; a sibling claims the overload this method does not fit", () => {
    const to = { ...method("pass", 5, ["Player"]), params: [{ ...param("Player", "player"), argumentLabel: "to" }] };
    const from = { ...method("pass", 6, ["Player"]), params: [{ ...param("Player", "player"), argumentLabel: "from" }] };
    expect(implementingOverloads(to, undefined, [from], undefined, undefined, { labelsBind: true })).toEqual([]);
    expect(implementingOverloads(to, undefined, [to, from], undefined, undefined, { labelsBind: true })?.map((m) => m.line)).toEqual([5]);
    expect(implementingOverloads(method("kick", 1, ["Ball", "Foot"]), undefined, [method("kick", 5, ["Ball"])], undefined, undefined, { siblings: [method("kick", 2, ["Ball"])] })).toEqual([]);
    expect(implementingOverloads(method("kick", 2, ["Ball"]), undefined, [method("kick", 5, ["Ball"])], undefined, undefined, { siblings: [method("kick", 1, ["Ball", "Foot"])] })).toBeNull();
  });

  it("a sibling taking any type through its type parameter claims no overload the method misfits by a stated type", () => {
    // `on(handler: GoalHandler)` beside `<T> on(value: T)`; the implementation spells the alias out.
    const alias = method("on", 6, ["GoalHandler"]);
    const generic = { ...method("on", 7, ["T"]), typeParameterNames: ["T"] };
    const hub = method("on", 4, ["(Int) -> Unit"]);
    expect(implementingOverloads(alias, undefined, [hub], undefined, undefined, { siblings: [generic] })).toBeNull();
    // `merge(with: Self)` beside `merge<T>(with: T)`, labels binding.
    const self = { ...method("merge", 2, ["Self"]), params: [{ ...param("Self", "other"), argumentLabel: "with" }] };
    const any = { ...method("merge", 3, ["T"]), typeParameterNames: ["T"], params: [{ ...param("T", "value"), argumentLabel: "with" }] };
    const squad = { ...method("merge", 2, ["Squad"]), params: [{ ...param("Squad", "other"), argumentLabel: "with" }] };
    expect(implementingOverloads(self, undefined, [squad], undefined, undefined, { labelsBind: true, siblings: [any] })).toBeNull();
    // A sibling that states the overload's type still claims it, and one taking any claims an overload of another count.
    expect(implementingOverloads(method("on", 6, ["GoalHandler"]), undefined, [method("on", 4, ["Whistle"])], undefined, undefined,
      { siblings: [method("on", 7, ["Whistle"])] })).toEqual([]);
    expect(implementingOverloads(method("feature", 1, []), undefined, [{ ...method("feature", 4, ["C"]), typeParameterNames: ["C"] }], undefined, undefined,
      { siblings: [{ ...method("feature", 2, ["C"]), typeParameterNames: ["C"] }] })).toEqual([]);
  });

  it("a sibling matching the stated type this method keys apart claims the overload, a type parameter elsewhere aside (real-repo FP)", () => {
    // `<O> add(Kit<O>, O)` beside `<O> add(KitToken<O>, O)`; the class implements the token one alone.
    const byKit = { ...method("add", 1, ["Kit<O>", "O"]), typeParameterNames: ["O"] };
    const byToken = { ...method("add", 2, ["KitToken<O>", "O"]), typeParameterNames: ["O"] };
    const impl = { ...method("add", 9, ["KitToken<O>", "O"]), typeParameterNames: ["O"] };
    expect(implementingOverloads(byKit, undefined, [impl], undefined, undefined, { siblings: [byToken] })).toEqual([]);
    expect(implementingOverloads(byToken, undefined, [impl], undefined, undefined, { siblings: [byKit] })).toBeNull();
    // `put(String, Item)` beside `<T> put(String, T)`: the sibling matches the key, but takes the keyed-apart value through `T`.
    expect(implementingOverloads(method("put", 1, ["String", "Item"]), undefined, [method("put", 9, ["String", "Club"])], undefined, undefined,
      { siblings: [{ ...method("put", 2, ["String", "T"]), typeParameterNames: ["T"] }] })).toBeNull();
  });

  it("the overload left once the siblings claim theirs is still compared: one of other types implements nothing (real-repo FP)", () => {
    // `setSpeed(int)` beside `setSpeed(short)` and `setSpeed(byte)`; the class declares those two and `setSpeed(Number)`.
    const fit = implementingOverloads(method("setSpeed", 1, ["int"]), undefined,
      [method("setSpeed", 5, ["short"]), method("setSpeed", 6, ["byte"]), method("setSpeed", 7, ["Number"])], undefined, undefined,
      { siblings: [method("setSpeed", 2, ["short"]), method("setSpeed", 3, ["byte"])] });
    expect(fit).toEqual([]);
  });
});
