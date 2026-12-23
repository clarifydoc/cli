/**
 * A class with an extension below it in its file (`class HeadSteward: Official { … } extension HeadSteward { … }`) keeps
 * the superclass its declaration states: a call reaches what the class inherits, and a protocol's requirement the member
 * it inherits (real-repo miss).
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

const LEAGUE = `protocol Steward {
    func open(gate: Int)
    func close()
}
class Official {
    func report() {}
    func open(gate: Int) {}
}
class Reporter { func report() {} }
class HeadSteward: Official, Steward {
    func open(door: String) {}
    func close() { self.report() }
}
class Stadium {
    func start(head: HeadSteward) {
        head.report()
        HeadSteward().report()
    }
}
`;

const linksOf = async (source: string, others: Record<string, string> = {}): Promise<string[]> =>
  buildSymbolLinks(await analyzeEach({ "League.swift": source, ...others }, { language: "swift" }))
    .filter((l) => /^(report|open)$/.test(l.callName.split(".").pop()!))
    .map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetSymbol}:${l.targetLine} [${l.strategy}]`)
    .sort();

describe("a Swift class extended below its declaration", () => {
  it("hands over the members it inherits, as the same class without an extension does", async () => {
    const bare = await linksOf(LEAGUE);
    expect(bare).toEqual([
      "HeadSteward.close:12 -> Official.report:6 [inheritance]",
      "Stadium.start:16 -> Official.report:6 [injection]",
      "Stadium.start:17 -> Official.report:6 [injection]",
      "Steward.open:2 -> Official.open:7 [interface-fanout]",
    ]);
    expect(await linksOf(`${LEAGUE}extension HeadSteward { func rest() {} }\nextension Steward { func rest() {} }\n`)).toEqual(bare);
  });

  const REST = { "Views/HeadSteward+Rest.swift": "extension HeadSteward {\n    func rest() { self.report() }\n}\n" };

  it("an extension in another file reaches what the declaration's superclass declares", async () => {
    expect(await linksOf(LEAGUE, REST)).toContain("HeadSteward.rest:2 -> Official.report:6 [inheritance]");
  });

  it("an extension beside two declarations of the name inherits from neither", async () => {
    const twin = { ...REST, "Trainers.swift": "class HeadSteward: Reporter {}\n" };
    expect((await linksOf(LEAGUE, twin)).filter((l) => l.startsWith("HeadSteward.rest"))).toEqual([]);
  });

  it("a bare call and one on `super` reach the superclass too", async () => {
    const lead = "class Assistant: Official {\n    func go() {\n        report()\n        super.report()\n    }\n}\nextension Assistant { func rest() { report() } }\n";
    expect((await linksOf(LEAGUE, { "Assistant.swift": lead })).filter((l) => l.startsWith("Assistant"))).toEqual([
      "Assistant.go:3 -> Official.report:6 [inheritance]",
      "Assistant.go:4 -> Official.report:6 [inheritance]",
      "Assistant.rest:7 -> Official.report:6 [inheritance]",
    ]);
  });

  it("a type declared beside the superclass is built, not inherited", async () => {
    const files = {
      "Panel.swift": "class Panel {}\nstruct Section {\n    init(title: String) {}\n}\n",
      "Board.swift": "class Board: Panel {\n    func first() -> Section { Section(title: \"Cup\") }\n}\nextension Board { func rest() {} }\n",
    };
    const built = buildSymbolLinks(await analyzeEach(files, { language: "swift" })).filter((l) => l.sourceSymbol === "Board.first");
    expect(built.map((l) => `${l.targetSymbol}:${l.targetLine} [${l.strategy}]`)).toEqual(["Section.init:3 [constructor]"]);
  });

  it("a method of a class extended below it is that class's: no other subclass of the library's base inherits it", async () => {
    const files = {
      "Garage.swift": "import PitKit\nextension Workshop { func fuel() {} }\nclass Garage: Workshop {\n    override func report() { super.report() }\n}\nextension Garage { func wash() {} }\n",
      "Paddock.swift": "import PitKit\nclass Paddock: Workshop {\n    override func report() { super.report() }\n}\nextension Paddock { func rest() {} }\n",
      "Pit.swift": "import PitKit\nclass Pit: Workshop {\n    override func report() {\n        super.report()\n        fuel()\n    }\n}\n",
    };
    const links = buildSymbolLinks(await analyzeEach(files, { language: "swift" })).filter((l) => /report|fuel/.test(l.callName));
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol} [${l.strategy}]`)).toEqual(["Pit.report -> Workshop.fuel [inheritance]"]);
  });

  it("another file's private class of the name hands nothing down, and leaves the visible one its extension", async () => {
    const hidden = "private class HeadSteward: Reporter {}\n";
    expect((await linksOf(LEAGUE, { ...REST, "Trainers.swift": hidden })).filter((l) => l.startsWith("HeadSteward.rest")))
      .toEqual(["HeadSteward.rest:2 -> Official.report:6 [inheritance]"]);
    const library = "import StewardKit\nextension Usher {\n    func rest() { self.report() }\n}\n";
    expect((await linksOf(LEAGUE, { "Usher+Rest.swift": library, "Hidden.swift": "private class Usher: Reporter {}\n" })).filter((l) => l.startsWith("Usher"))).toEqual([]);
  });
});
