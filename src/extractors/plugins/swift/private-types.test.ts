import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { swiftSpec } from "./index.js";

const classes = (...src: string[]) => swiftSpec.postProcessClasses!(src, swiftSpec.extractClasses!(src, []));
const marked = (...src: string[]) => classes(...src).filter((c) => c.markers?.includes("private")).map((c) => `${c.name}:${c.line}`);

describe("swift types their file keeps", () => {
  it("marks a private or fileprivate type, its extensions in the file and the types inside it", () => {
    expect(
      marked(
        "private final class Whistle {",
        "    struct Pea {",
        "        func roll() {}",
        "    }",
        "}",
        "extension Whistle {",
        "    func blow() {}",
        "}",
        "@MainActor fileprivate struct Card {}",
        "private extension League {",
        "    struct Round {}",
        "}",
        "struct League {",
        "    private enum Phase {",
        "        case cup",
        "    }",
        "}",
      ),
    ).toEqual(["Whistle:1", "Whistle::Pea:2", "Whistle:6", "Card:9", "League::Round:11", "League::Phase:14"]);
  });

  it("marks no type whose members alone are private, and none declared open beside a private twin", () => {
    expect(marked("public final class Club {", "    private var name = 1", "    private(set) var age = 2", "}", "private extension Club {", "    func audit() {}", "}")).toEqual([]);
    expect(marked("#if DEBUG", "private struct Kit {}", "#else", "struct Kit {}", "#endif")).toEqual([]);
  });

  it("states the members that override a superclass's, each on a shared line its own", () => {
    const [card, seat, bench] = classes(
      "class Card: UIView {",
      "    override public func layoutSubviews() {}",
      "    override var isHidden: Bool { didSet { redraw() } }",
      "    override func reload(override kit: Bool) {}",
      "    func overrideKit() {}",
      "    func redraw() {}",
      "}",
      "class Seat: UIView { override func removeFromSuperview() {} ; func fold() {} }",
      "class Bench: UIView {",
      "    override",
      "    func reload() {}",
      "    @objc(foldAway) override",
      "    public",
      "    func fold() {}",
      "    override func boot() {}",
      "    @objc",
      "    func tidy() {}",
      "}",
    );
    expect(card!.methods.filter((m) => m.overrides).map((m) => m.name)).toEqual(["layoutSubviews", "isHidden", "reload"]);
    expect(seat!.methods.filter((m) => m.overrides).map((m) => m.name)).toEqual(["removeFromSuperview"]);
    expect(bench!.methods.filter((m) => m.overrides).map((m) => m.name)).toEqual(["reload", "fold", "boot"]);
  });
});

const FILES: Record<string, string[]> = {
  "Banner.swift": [
    "import UIKit",
    "class Banner: UIView {",
    "    override func removeFromSuperview() { super.removeFromSuperview() }",
    "    func close() { removeFromSuperview() }",
    "}",
    "class CupBanner: Banner {}",
  ],
  "Referee.swift": [
    "import UIKit",
    "protocol Signal { func give(_ card: Int) }",
    "private final class Whistle: Signal {",
    "    func give(_ card: Int) {}",
    "    func resume(returning card: Int) {}",
    "}",
    "enum Signals { static func make() -> Signal { return Whistle() } }",
    "func test() {",
    "    let whistle = Whistle()",
    "    whistle.resume(returning: 2)",
    "}",
  ],
  // Two files, each with a private `Kit` of its own.
  "AwayKit.swift": [
    "private final class Kit {", "    static let shared = Kit()", "    func wash() {}", "}", "func awayWash() {", "    let kit = Kit()", "    kit.wash()", "}",
    "private extension Kit { func dry() {} }",
    "final class Away {", "    private let kit: Kit", "    init(kit: Kit) { self.kit = kit }", "    func tidy() {", "        kit.wash()", "        Kit.shared.wash()", "        kit.dry()", "    }", "}",
  ],
  "HomeKit.swift": ["private final class Kit {", "    static let shared = Kit()", "    var size = 1", "    func fold() {}", "    func wash() {}", "}", "func homeWash() {", "    let kit = Kit()", "    kit.wash()", "}", "private extension Kit { func dry() {} }",
    "final class Home {", "    private let kit: Kit", "    init(kit: Kit) { self.kit = kit }", "    func tidy() {", "        kit.wash()", "        Kit.shared.wash()", "        kit.dry()", "    }", "}"],
  // An overriding member reached where the site speaks of its class: `super`, a closure handed the class.
  "Pitch.swift": [
    "import UIKit",
    "enum League {",
    "    class Stand: UIView {",
    "        override func rebuild(using n: Int) {}",
    "    }",
    "}",
    "class Pitch: UIView { override func mow(by n: Int) {} }",
    "class Bench: CALayer { override func removeFromSuperlayer() {} }",
    "typealias BasePitch = Pitch",
    "func eachBench(_ visit: (Bench) -> Void) {}",
    "func eachClub(_ visit: (Club) -> Void) {}",
    "extension UIView { func eachRow(visit: (Bench) -> Void) {} }",
  ],
  "Cup.swift": [
    "import UIKit",
    "class CupStand: League.Stand {",
    "    func close() { super.rebuild(using: 1) }",
    "}",
    "class CupPitch: BasePitch {",
    "    func close() { super.mow(by: 1) }",
    "}",
    "class OtherView: UIView {",
    "    func close() { super.mow(by: 1) }",
    "}",
    "func clearBenches() {",
    "    eachBench { item in",
    "        item.removeFromSuperlayer()",
    "    }",
    "}",
    "func clearTyped(view: UIView) {",
    "    view.visit { (item: Bench, _) in",
    "        item.removeFromSuperlayer()",
    "    }",
    "}",
    "func clearClubs() {",
    "    eachClub { item in",
    "        item.removeFromSuperlayer()",
    "    }",
    "}",
    "extension UIView { func clearTiers() { eachRow { item in item.removeFromSuperlayer() } } }",
    "func clearLayers(other: CALayer) {",
    "    eachBench { item in item.hide() }",
    "    other.removeFromSuperlayer()",
    "}",
  ],
  "Board.swift": [
    "import UIKit",
    "final class Board {",
    "    let signal: Signal",
    "    let shield: UIView",
    "    let banner: CupBanner",
    "    init(signal: Signal, shield: UIView, banner: CupBanner) { self.signal = signal; self.shield = shield; self.banner = banner }",
    "    var pending: [CheckedContinuation<Int, Never>] = []",
    "    func clear() {",
    "        for view in shield.subviews { view.removeFromSuperview() }",
    "        pending.removeFirst().resume(returning: 3)",
    "        banner.removeFromSuperview()",
    "        signal.give(1)",
    "    }",
    "}",
  ],
};

describe("swift library members beside a namesake the project overrides or keeps to a file", () => {
  let dir: string;
  let links: string[];
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "swift-private-types-"));
    mkdirSync(join(dir, "repo"));
    for (const [name, lines] of Object.entries(FILES)) writeFileSync(join(dir, "repo", name), lines.join("\n"));
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    links = (await loadReportSummary(join(dir, "out"))).symbolLinks.map((l) => `${l.sourceSymbol}:${l.sourceLine} -> ${l.targetFile === l.sourceFile ? "" : `${l.targetFile} `}${l.targetSymbol} ${l.strategy}`);
  }, 180_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const from = (symbol: string) => links.filter((l) => l.startsWith(`${symbol}:`)).sort();

  it("links neither the library's call to the override nor to the private class, and keeps the typed and fanned-out ones", () => {
    expect(from("Board.clear")).toEqual(["Board.clear:11 -> Banner.swift Banner.removeFromSuperview injection", "Board.clear:12 -> Referee.swift Whistle.give interface-redirect"]);
  });

  it("keeps a private type's calls in its own file", () => {
    expect(from("test")).toEqual(["test:10 -> Whistle.resume injection", "test:9 -> Whistle direct"]);
  });

  it("reads a call on a private type as its own file's, whichever file declares a twin", () => {
    expect(from("awayWash")).toEqual(["awayWash:6 -> Kit direct", "awayWash:7 -> Kit.wash injection"]);
    expect(from("homeWash")).toEqual(["homeWash:8 -> Kit direct", "homeWash:9 -> Kit.wash injection"]);
    expect(from("Away.tidy")).toEqual(["Away.tidy:14 -> Kit.wash injection", "Away.tidy:15 -> Kit.wash injection", "Away.tidy:16 -> Kit.dry injection"]);
    expect(from("Home.tidy")).toEqual(["Home.tidy:16 -> Kit.wash injection", "Home.tidy:17 -> Kit.wash injection", "Home.tidy:18 -> Kit.dry injection"]);
  });

  it("links an overriding member through `super` below its class, by a nesting path or an alias, and never from another view", () => {
    expect(from("CupStand.close")).toEqual(["CupStand.close:3 -> Pitch.swift League.Stand.rebuild unique-global-blind"]);
    expect(from("CupPitch.close")).toEqual(["CupPitch.close:6 -> Pitch.swift Pitch.mow unique-global-blind"]);
    expect(from("OtherView.close")).toEqual([]);
  });

  it("links an overriding member on a closure parameter its class is handed to, or that states the class", () => {
    expect(from("clearBenches").filter((l) => l.includes("Superlayer"))).toEqual(["clearBenches:13 -> Pitch.swift Bench.removeFromSuperlayer unique-global-blind"]);
    expect(from("clearTyped")).toEqual(["clearTyped:18 -> Pitch.swift Bench.removeFromSuperlayer injection"]);
    expect(from("UIView.clearTiers").filter((l) => l.includes("Superlayer"))).toEqual([expect.stringContaining("-> Pitch.swift Bench.removeFromSuperlayer unique-global-blind")]);
    expect([...from("clearClubs"), ...from("clearLayers")].filter((l) => l.includes("Superlayer"))).toEqual([]);
  });
});
