/**
 * Valid Swift tree-sitter-swift refuses, written another way for it (`respell.ts`): the file is read by the grammar all
 * the same, so its calls state their labels and counts and an overload is picked by them.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { getGrammarParser } from "../../../parsers/parser-manager.js";
import { parseText } from "../../../parsers/parse-text.js";
import { scanFiles } from "../../../core/scan-testkit.js";
import { respellSwift } from "./respell.js";
import { loadSwiftReader } from "./tree-sitter.js";

let refused: (source: string) => boolean;
let calls: (source: string) => string[];
let syntaxErrors: (source: string) => number;
beforeAll(async () => {
  const parser = await getGrammarParser("swift");
  refused = (source) => {
    const tree = parseText(parser, source)!;
    try {
      return tree.rootNode.hasError;
    } finally {
      tree.delete();
    }
  };
  const read = await loadSwiftReader();
  syntaxErrors = (source) => read(source).syntaxErrors!;
  calls = (source) => read(source).functions.flatMap((f) => f.calls).map((c) => `${c.name} ${c.argCount} ${c.argLabels?.join(",")} :${c.line}`);
});

/** One spelling the grammar refuses per row, in a member that then makes a call. */
const SPELLINGS: Record<string, string> = {
  "an empty tuple as an argument": `final class Coach {
    func train() {
        done(.success(()))
        squad.pick(player, on: day)
    }
}
`,
  "an empty tuple returned": `final class Coach {
    func train() {
        guard ready else { return () }
        squad.pick(player, on: day)
    }
}
`,
  "a closure parameter named self": `final class Coach {
    func train() {
        whistle.onBlow { (self: Coach, _) in self.rest() }
        squad.pick(player, on: day)
    }
}
`,
  "an implicitly unwrapped closure parameter": `final class Coach {
    func train() {
        whistle.onBlow { (club: Club!) in club.rest() }
        squad.pick(player, on: day)
    }
}
`,
  "a nonisolated(unsafe) local": `final class Coach {
    func train() {
        nonisolated(unsafe) let club = club
        squad.pick(player, on: day)
    }
}
`,
  "an awaited switch subject": `final class Coach {
    func train() async {
        switch await club.state {
        case .open: break
        default: break
        }
        squad.pick(player, on: day)
    }
}
`,
  "an enum value labelled _": `enum Signing {
    case signed(_: Player)
}
final class Coach {
    func train() {
        squad.pick(player, on: day)
    }
}
`,
  "availability above a macro": `final class Coach {
    func train() {
        squad.pick(player, on: day)
    }
}
@available(iOS 17, *)
#Preview {
    Text("Kickoff")
}
`,
  "a directive around an attribute": `final class Coach {
    func train() {
        squad.pick(player, on: day)
    }
}
#if swift(>=5.8)
@_documentation(visibility: private)
#endif
struct Whistle {}
`,
  "a managed function without a body": `final class Club: NSManagedObject {
    @NSManaged func addToPlayers(_ value: Player)
    func train() {
        squad.pick(player, on: day)
    }
}
`,
};

describe("Swift the grammar refuses, written another way", () => {
  it.each(Object.entries(SPELLINGS))("reads a file with %s", (_, source) => {
    expect(refused(source)).toBe(true);
    const written = respellSwift(source)!;
    expect(refused(written)).toBe(false);
    // Every name keeps its line and its column.
    const at = (text: string, name: string): string[] => text.split("\n").flatMap((l, i) => (l.includes(name) ? [`${i}:${l.indexOf(name)}`] : []));
    for (const name of ["train", "squad.pick", "Player)", "club", "rest"]) expect(at(written, name)).toEqual(at(source, name));
    expect(syntaxErrors(source)).toBe(0);
    const line = source.split("\n").findIndex((l) => l.includes("squad.pick")) + 1;
    expect(calls(source)).toContain(`squad.pick 2 on :${line}`);
  });

  it("leaves what the grammar reads as it is", () => {
    const source = `final class Coach {
    let done: (() -> Void)?
    var plans: [() -> Void] = []
    func train(_ onEnd: @escaping () -> Void, then: () async -> Void) {
        let rest = { () in self.stop() }
        done?()
        finish()
        let shown = ready ? onEnd : { }
        print("return ()", "nonisolated(unsafe)")
        // done(.success(()))
        guard !(ready) else { return }
    }
}
`;
    expect(refused(source)).toBe(false);
    expect(respellSwift(source)).toBeNull();
  });

  it("keeps a declaration written on the line of its attribute inside a directive", () => {
    const source = `final class Coach {
    func train() { done(.success(())) }
}
#if DEBUG
@MainActor func resetKit() { kit.wash(cold: true) }
#endif
#if swift(>=5.8)
@_documentation(visibility: private) @frozen
#endif
struct Whistle {}
`;
    const written = respellSwift(source)!;
    expect(written).toContain("#if DEBUG\n@MainActor func resetKit()");
    expect(written).not.toContain("@frozen");
    expect(calls(source)).toContain("kit.wash 1 cold :5");
  });

  it("changes code alone, never a string or a comment beside it", () => {
    const written = respellSwift(`done(.success(())) // return ()\nprint("nonisolated(unsafe) .success(())")\n`)!;
    expect(written).toBe(`done(.success(V_)) // return ()\nprint("nonisolated(unsafe) .success(())")\n`);
  });

  it("leaves a file that still has an error to the patterns", () => {
    const source = `final class Coach {
    func train() {
        done(.success(()))
        squad.pick(player, on: day
    }
`;
    expect(refused(respellSwift(source)!)).toBe(true);
    expect(syntaxErrors(source)).toBeGreaterThan(0);
  });
});

describe("a Swift overload picked in a file the grammar refuses", () => {
  it("is the one the labels and the count fit, at every call of the file", async () => {
    const { summary, done } = await scanFiles({
      "Sources/CrestView.swift": `class CrestView: UIView {
    func load(_ badge: Badge?, placeholder: Badge, animate: Bool) {}
    func load(_ url: String, size: Int) {}
}
class LineupBar: UIView {
    func configure(for match: Match, in screen: Screen) {}
    func configure(for club: Club) {}
}
class ClipExporter {
    init(url: String) {}
    init(session: Session, name: String = "clip") {}
}
`,
      "Sources/MatchScreen.swift": `class MatchScreen: Screen {
    let crestView = CrestView()
    let bar = LineupBar()
    func show(match: Match, badge: Badge) {
        crestView.load(badge, placeholder: .empty, animate: true)
        bar.configure(for: match, in: self)
        let exporter = ClipExporter(session: match.session)
        done(.success(()))
    }
}
`,
    });
    try {
      const picks = summary.symbolLinks
        .filter((l) => l.sourceSymbol.startsWith("MatchScreen.show"))
        .map((l) => `${l.callName}@${l.targetLine}${l.confidence === "AMBIGUOUS" ? " tie" : ""}`);
      expect(picks).toEqual(expect.arrayContaining(["crestView.load@2", "bar.configure@6", "ClipExporter@11"]));
      expect(picks.filter((p) => p.endsWith("tie"))).toEqual([]);
    } finally {
      await done();
    }
  });
});
