/**
 * Where a language's argument labels bind (`bindingLabels`), a call's labels choose the definition in order: a label
 * names a later parameter than the one before, a required parameter is never passed over, the definition filled without
 * defaults wins, and a call whose labels fit no definition of the name links to none of them, a lone one included.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis } from "../types/analysis.js";

async function analyze(rel: string, src: string): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "label-binding-"));
  const out = await mkdtemp(join(tmpdir(), "label-binding-out-"));
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language: "swift" as never },
    frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const links = (a: FileAnalysis[], callName: string, from?: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName && (!from || l.sourceSymbol.startsWith(from))).map((l) => `${l.targetSymbol}@${l.targetLine} ${l.confidence}`);

describe("Swift labels choose in order", () => {
  it("a one-label call is no call of an overload that merely holds the label, nor of one naming them in another order", async () => {
    const a = await analyze("Club.swift", `final class Club {
    func move(to stadium: String, by days: Int = 0) {}
    func move(by days: Int) {}
    func sign(player: String, fee: Int) {}
    func sign(fee: Int, player: String) {}
    func train(drill: Int, intensity: Int = 1) {}
    func train(drill: Int) {}
}

final class Coach {
    func run(_ club: Club) {
        club.move(by: 3)
        club.sign(fee: 1, player: "a")
        club.train(drill: 2)
    }
}
`);
    expect(links([a], "club.move")).toEqual(["Club.move@3 INFERRED"]);
    expect(links([a], "club.sign")).toEqual(["Club.sign@5 INFERRED"]);
    // filled without a default: the exact one, not the first declared
    expect(links([a], "club.train")).toEqual(["Club.train@7 INFERRED"]);
  });

  it("a call whose labels fit no definition links to none, a lone one or the caller itself included", async () => {
    const a = await analyze("Kit.swift", `final class Club {
    func transfer(player: String) {}
}

extension Double {
    init(meters: Int) {
        self.init(meters)
    }
    init(yards: Int, feet: Int) {
        self.init(yards: yards)
    }
}

final class Coach {
    func run(_ club: Club) {
        club.transfer(fee: 2)
        club.transfer(player: "b")
    }
}
`);
    // only the call naming `player` reaches the lone definition
    expect(buildSymbolLinks([a]).filter((l) => l.callName === "club.transfer").map((l) => l.sourceLine)).toEqual([17]);
    // the library's initializer, never the extension's own
    expect(links([a], "self.init")).toEqual([]);
  });

  it("a keyword label written in backticks is that label (real-repo FP)", async () => {
    const a = await analyze("Squad.swift", `final class Squad {
    private func setActive(_ active: Bool, \`for\` player: String) {}
    func rest(_ player: String) {
        setActive(false, for: player)
    }
}
`);
    expect(links([a], "setActive")).toEqual(["Squad.setActive@2 EXTRACTED"]);
  });

  it("a variadic parameter fills without a default, so it ties with the array overload", async () => {
    const a = await analyze("Log.swift", `final class Log {
    func note(_ text: String, ids: [Int]) {}
    func note(_ text: String, ids: Int...) {}
    func run() {
        note("a", ids: 1)
    }
}
`);
    expect(buildSymbolLinks([a]).filter((l) => l.callName === "note").map((l) => [l.confidence, l.overloadsFit])).toEqual([["AMBIGUOUS", 2]]);
  });

  it("super.init(configuration:) reaches the base's initializer filled without defaults (real-repo FP)", async () => {
    const a = await analyze("Screen.swift", `import UIKit

protocol Signing {}

class Screen: UIViewController, Signing {
    init(configuration: Int) { super.init(nibName: nil, bundle: nil) }
    init(url: String = "", configuration: Int, source: String? = nil) { super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError() }
}

final class CheckoutScreen: Screen {
    init(price: Int) {
        super.init(configuration: price)
    }
}
`);
    expect(links([a], "super.init", "CheckoutScreen")).toEqual(["Screen.init@6 INFERRED"]);
  });

  it("a trailing closure fills the parameter past the last label; without one the call is another's", async () => {
    const a = await analyze("Board.swift", `final class Board {
    func load(id: Int, then done: @escaping () -> Void) {}
}

final class Referee {
    func check(_ board: Board) {
        board.load(id: 1) { }
    }
    func skip(_ board: Board) {
        board.load(id: 2)
    }
}
`);
    expect(buildSymbolLinks([a]).filter((l) => l.callName === "board.load").map((l) => l.sourceSymbol)).toEqual(["Referee.check"]);
  });
});
