/**
 * A call on `self`/`this` written inside a constructor reaches the member it names. Only where the language says a
 * `self.<constructor>(…)` call hands the construction to another initializer (Swift `self.init(…)`) is such a call
 * whose labels do not fit the initializer that writes it no call of that initializer. Elsewhere a re-run of `init` is an
 * ordinary method call (a widget that re-initializes itself after shrinking its font), and a minified class whose
 * constructor shares the line of every member still calls those members. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "./file-analyzer.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";

async function analyze(src: string, rel: string, language: Language): Promise<FileAnalysis> {
  const root = await mkdtemp(join(tmpdir(), "self-delegation-"));
  await mkdir(join(root, dirname(rel)), { recursive: true });
  await writeFile(join(root, rel), src);
  const result = await analyzeFile({
    file: { absolutePath: join(root, rel), relativePath: rel, language },
    frameworkIds: [],
    projectId: "root",
    outputOpts: { outputDir: await mkdtemp(join(tmpdir(), "self-delegation-out-")), pretty: false },
    verbose: false,
    projectRoot: root,
    tsconfigAliases: new Map(),
  } as never);
  return result!.analysis;
}

const rows = async (src: string, rel: string, language: Language): Promise<string[]> =>
  buildSymbolLinks([await analyze(src, rel, language)])
    .filter((l) => l.relation !== "reference")
    .map((l) => `${l.sourceSymbol}@${l.sourceLine} --${l.callName}--> ${l.targetSymbol}@${l.targetLine}`);

describe("a self call inside a constructor", () => {
  it("links a Lua widget's init that re-runs itself after changing its state", async () => {
    const links = await rows(`local Widget = require("widget")
local Scoreboard = Widget:extend{
    width = 100,
}

function Scoreboard:init()
    self.rows = {}
    if self.width > 80 then
        self.width = 80
        self:free()
        self:init()
        return
    end
end

function Scoreboard:free()
    self.rows = nil
end

return Scoreboard
`, "ui/scoreboard.lua", "lua");
    expect(links).toContain("Scoreboard.init@11 --self.init--> Scoreboard.init@6");
  });

  it("links a member of a minified class whose constructor shares the line", async () => {
    const links = await rows(
      `var Pitch=class{constructor(e){this.size=e}half(){return this.size/2}area(){return this.half()*this.width()}width(){return 1}},Ball=class extends Pitch{constructor(e){super(e)}kick(){return this.half()}};\n`,
      "assets/pitch.js",
      "javascript",
    );
    expect(links).toEqual(expect.arrayContaining([
      "Pitch.area@1 --this.half--> Pitch.half@1",
      "Pitch.area@1 --this.width--> Pitch.width@1",
      "Ball.kick@1 --this.half--> Pitch.half@1",
    ]));
  });

  it("links a prototype method written on the line of an init", async () => {
    const links = await rows(
      `function Board() {}\nBoard.prototype.init=function(){};Board.prototype.load=function(node){this.node=node;this.display();};Board.prototype.display=function(){return this.node;};\n`,
      "modules/board.js",
      "javascript",
    );
    expect(links).toContain("Board.load@2 --this.display--> Board.display@2");
  });

  it("keeps a Swift self.init whose labels are the initializer's own", async () => {
    const links = await rows(`import UIKit

class LineupViewController: UIViewController {
    var formation: Formation?

    required convenience init?(coder aDecoder: NSCoder) {
        self.init(coder: aDecoder)
        self.formation = Formation.standard
    }

    init(formation: Formation) {
        super.init(nibName: nil, bundle: nil)
        self.formation = formation
    }
}
`, "Sources/Club/LineupViewController.swift", "swift");
    expect(links).toContain("LineupViewController.init@7 --self.init--> LineupViewController.init@6");
  });

  it("links no Swift self.init to its own initializer through a trailing closure or a twin of its labels", async () => {
    const links = await rows(`import UIKit

extension UIColor {
    convenience init(home: UIColor, away: UIColor) {
        self.init { traits in
            traits.userInterfaceStyle == .dark ? away : home
        }
    }
}

struct Logbook {
    private let pages: () -> [String]

    init(pages: @escaping () -> [String]) {
        self.pages = pages
    }

    init(shelf: Shelf) {
        self.init {
            shelf.pages
        }
    }
}

extension UIColor {
    convenience init(_ kit: String, alpha: CGFloat = 1.0) {
        self.init(Int(kit) ?? 0, alpha: alpha)
    }

    convenience init(_ number: Int, alpha: CGFloat = 1.0) {
        self.init(red: 0, green: 0, blue: CGFloat(number), alpha: alpha)
    }
}
`, "Sources/Club/Kit.swift", "swift");
    // The initializers span lines 4-8, 18-22 and 26-28: no call inside one reaches it.
    expect(links.filter((l) => /^UIColor\.init@[4-8] .*@4$|^Logbook\.init@(?:1[89]|2[0-2]) .*@18$|^UIColor\.init@2[6-8] .*@26$/.test(l))).toEqual([]);
  });
});
