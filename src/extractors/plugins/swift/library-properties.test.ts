import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { analyzeEach, scanFiles as scan } from "../../../core/scan-testkit.js";
import { swiftLibraryPropertyType } from "./library-types.js";

const targets = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => l.sourceSymbol === from && l.callName.endsWith(`.${callName}`)).map((l) => `${l.targetSymbol}:${l.confidence}`);

const LAYOUT = `import UIKit
extension UIViewController {
    func present() {}
}
extension UIView {
    func pinToPitch() {}
}
extension UIScrollView {
    func scrollHome() {}
}
class Panel {
    func pinToPitch() {}
}
`;

const SCREENS = `import UIKit
class MatchScreen: UIViewController {
    func show() {
        view.pinToPitch()
    }
    func showSelf() {
        self.view.pinToPitch()
    }
    func parameter(view: Panel) {
        view.pinToPitch()
    }
    func local() {
        let view = Panel()
        view.pinToPitch()
    }
    func closure() {
        load { view in
            view.pinToPitch()
        }
    }
    func loop() {
        for view in unread() {
            view.pinToPitch()
        }
    }
    func pattern(_ goal: Goal) {
        switch goal {
        case .scored(let view):
            view.pinToPitch()
        default: break
        }
    }
    func after() {
        load { view in
            view.scrollHome()
        }
        view.pinToPitch()
    }
}
class CupScreen: MatchScreen {
    func cup() {
        view.pinToPitch()
    }
}
class TableScreen: UITableViewController {
    func table() {
        tableView.scrollHome()
        view.pinToPitch()
    }
}
class ClubCell: UITableViewCell {
    func fill() {
        contentView.pinToPitch()
        view.pinToPitch()
    }
}
class PanelScreen: UIViewController {
    var contentView: Panel { Panel() }
    func fill() {
        contentView.pinToPitch()
    }
}
class OwnScreen: VendorScreen {
    var view: Panel
    func own() {
        view.pinToPitch()
    }
}
class OwnCupScreen: OwnScreen {
    func ownCup() {
        view.pinToPitch()
    }
}
class UntypedScreen: UIViewController {
    lazy var contentView = unread()
    func untyped() {
        contentView.pinToPitch()
    }
}
class SponsorScreen: VendorScreen {
    func sponsor() {
        view.pinToPitch()
    }
}
struct Sheet {
    func sheet() {
        view.pinToPitch()
    }
}
`;

const OTHER = `import UIKit
extension CupScreen {
    func extended() {
        view.pinToPitch()
    }
}
class Coach {
    let screen: CupScreen
    func stored() {
        screen.view.pinToPitch()
    }
    func library(page: UIViewController, cell: UITableViewCell) {
        page.view.pinToPitch()
        cell.contentView.pinToPitch()
        page.badge.pinToPitch()
    }
    func made() {
        let made = MatchScreen()
        made.view.pinToPitch()
    }
    func unwrapped(_ screen: UIViewController?) {
        guard let screen else { return }
        screen.view.pinToPitch()
    }
    func unwrappedOwn(_ screen: CupScreen?) {
        if let screen { screen.view.pinToPitch() }
    }
    func unwrappedPanel(_ screen: OwnScreen?) {
        guard let screen else { return }
        screen.view.pinToPitch()
    }
    func rebound(_ screen: CupScreen) {
        load { screen in screen.view.pinToPitch() }
    }
}
extension UIViewController {
    func anywhere() {}
}
`;

const files = { "Sources/Layout.swift": LAYOUT, "Sources/Screens.swift": SCREENS, "Sources/Other/Coach.swift": OTHER };
const VIEW = "UIView.pinToPitch:INFERRED";

describe("Swift properties a library class hands down", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan(files));
  });
  afterAll(() => done());

  it("type the inherited name in the class, its subclass and an extension of it", () => {
    for (const from of ["MatchScreen.show", "MatchScreen.showSelf", "CupScreen.cup", "CupScreen.extended", "TableScreen.table", "ClubCell.fill"])
      expect(targets(summary, from, "pinToPitch"), from).toContain(VIEW);
    expect(targets(summary, "TableScreen.table", "scrollHome")).toEqual(["UIScrollView.scrollHome:INFERRED"]);
  });

  it("type it on a value of the class and on one of the library class itself", () => {
    expect(targets(summary, "Coach.stored", "pinToPitch")).toEqual([VIEW]);
    expect(targets(summary, "Coach.made", "pinToPitch")).toEqual([VIEW]);
    expect(targets(summary, "Coach.library", "pinToPitch")).toEqual([VIEW, VIEW]);
  });

  it("type it on the value an if let or a guard let unwraps", () => {
    expect(targets(summary, "Coach.unwrapped", "pinToPitch")).toEqual([VIEW]);
    expect(targets(summary, "Coach.unwrappedOwn", "pinToPitch")).toEqual([VIEW]);
    expect(targets(summary, "Coach.unwrappedPanel", "pinToPitch").map((t) => t.split(":")[0])).toEqual(["Panel.pinToPitch"]);
    expect(targets(summary, "Coach.rebound", "pinToPitch")).not.toContain(VIEW);
  });

  it("give way to a property the project declares", () => {
    for (const from of ["PanelScreen.fill", "OwnScreen.own", "OwnCupScreen.ownCup"])
      expect(targets(summary, from, "pinToPitch").map((t) => t.split(":")[0]), from).toEqual(["Panel.pinToPitch"]);
    expect(targets(summary, "UntypedScreen.untyped", "pinToPitch")).not.toContain(VIEW);
  });

  it("give way to a parameter, a local, a closure's parameter, a loop variable and a case pattern", () => {
    for (const from of ["parameter", "local"])
      expect(targets(summary, `MatchScreen.${from}`, "pinToPitch").map((t) => t.split(":")[0]), from).toEqual(["Panel.pinToPitch"]);
    for (const from of ["closure", "loop", "pattern"]) expect(targets(summary, `MatchScreen.${from}`, "pinToPitch"), from).not.toContain(VIEW);
    expect(targets(summary, "MatchScreen.after", "scrollHome")).not.toContain("UIScrollView.scrollHome:INFERRED");
    expect(targets(summary, "MatchScreen.after", "pinToPitch")).toEqual([VIEW]);
  });

  it("say nothing for a library class or a property that is not stated", () => {
    for (const from of ["SponsorScreen.sponsor", "Sheet.sheet"]) expect(targets(summary, from, "pinToPitch"), from).not.toContain(VIEW);
    expect(targets(summary, "ClubCell.fill", "pinToPitch").filter((t) => t === VIEW)).toHaveLength(1);
  });
});

describe("Swift names out of a case pattern or a capture list", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Sources/Layout.swift": LAYOUT,
      "Sources/Hidden.swift": `import UIKit
enum Goal { case scored(Int); case pair(Int, Int) }
class GoalScreen: UIViewController {
    func ifCase(_ goal: Goal) {
        if case let .scored(view) = goal { view.pinToPitch() }
    }
    func guardCase(_ goal: Goal) {
        guard case let .scored(view) = goal else { return }
        view.pinToPitch()
    }
    func switchCase(_ goal: Goal) {
        switch goal {
        case let .pair(_, view): view.pinToPitch()
        default: break
        }
    }
    func tuple(_ pair: (Int, Int)) {
        if case let (view, _) = pair { view.pinToPitch() }
    }
    func caught() {
        do { try play() } catch let Foul.card(view) { view.pinToPitch() }
    }
    func captured(panel: Panel) {
        run { [view = panel] in view.pinToPitch() }
    }
    func otherCapture(panel: Panel) {
        run { [side = panel] in view.pinToPitch() }
    }
    func capturedAsIs() {
        run { [view] in view.pinToPitch() }
    }
    func otherCase(_ goal: Goal) {
        if case let .scored(minute) = goal { view.pinToPitch() }
    }
    func elseBranch(_ goal: Goal) {
        if case let .scored(view) = goal { play() } else { view.pinToPitch() }
    }
}
`,
      "Sources/Garage.swift": `class Bay {
    func open() {}
    var next: Panel? = nil
}
class Lift { func open() {} }
enum Job { case shown(Lift); case idle }
class Garage {
    var bay: Bay = Bay()
    func pattern(_ job: Job) {
        if case let .shown(bay) = job { bay.open() }
    }
    func optional(_ spare: Bay?) {
        if case let .some(slot) = spare { slot.open() }
    }
    func cast(_ job: Any) {
        if case let bay as Lift = job { bay.open() }
    }
    func capture(_ lift: Lift) {
        run { [bay = lift] in bay.open() }
        bay.open()
    }
    func itself() {
        if case .some(let bay) = bay.next { bay.open() }
        bay.open()
    }
}
`,
    }));
  });
  afterAll(() => done());

  it("hide the inherited library property of their name", () => {
    for (const from of ["ifCase", "guardCase", "switchCase", "tuple", "caught", "captured"]) expect(targets(summary, `GoalScreen.${from}`, "pinToPitch"), from).not.toContain(VIEW);
  });
  it("hide it neither under another name nor outside the pattern's own branch", () => {
    for (const from of ["otherCapture", "capturedAsIs", "otherCase", "elseBranch"]) expect(targets(summary, `GoalScreen.${from}`, "pinToPitch"), from).toEqual([VIEW]);
  });
  it("hide a property the project declares, a cast, an unwrapped or a captured value with a type of its own", () => {
    expect(targets(summary, "Garage.pattern", "open")).not.toContain("Bay.open:INFERRED");
    expect(targets(summary, "Garage.optional", "open")).toEqual(["Bay.open:INFERRED"]);
    expect(targets(summary, "Garage.cast", "open")).toEqual(["Lift.open:INFERRED"]);
    expect(targets(summary, "Garage.capture", "open").sort()).toEqual(["Bay.open:INFERRED", "Lift.open:INFERRED"]);
  });
  it("read a pattern whose value is a member of the property it hides", async () => {
    const [read] = await analyzeEach({ "Garage.swift": `class Garage {
    var bay: Bay = Bay()
    func itself() {
        if case .some(let bay) = bay.next { bay.open() }
    }
}
` }, { language: "swift" });
    expect(read!.frontEnd?.fallback).toBeUndefined();
    expect(targets(summary, "Garage.itself", "open")).toContain("Bay.open:INFERRED");
  });
});

describe("a Swift library type's member another module declares with fewer parameters", () => {
  const screen = `import UIKit
class MatchScreen: UIViewController {
    func pin(side: UIView) { view.pin(side) }
    func onSide(side: UIView) { side.pin(side) }
    func inset(side: UIView) { view.pin(side, insets: 1) }
    func priority(side: UIView) { view.pin(side, priority: 1) }
    func hug(side: UIView) { view.hug(side) }
    func fit(side: UIView) { view.fit(side) }
}
`;
  const project = (neighbour: string) => ({
    "App/Package.swift": `// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "App", dependencies: [.package(path: "../Kit")], targets: [.target(name: "App", dependencies: ["PitchKit"])])\n`,
    "Kit/Package.swift": `// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "PitchKit", targets: [.target(name: "PitchKit")])\n`,
    "Kit/Sources/PitchKit/UIView+Pin.swift": `import UIKit
extension UIView {
    public func pin(_ side: UIView) {}
    public func pin(_ side: UIView, insets: Int) {}
    public func hug(_ side: UIView) {}
    public func fit(_ side: UIView, by: Int = 0) {}
}
`,
    "App/Sources/App/UIView+Layout.swift": `import UIKit
extension UIView {
    func pin(_ side: UIView, insets: Int = 0, priority: Int = 1) {}
    func hug(_ side: UIView) {}
    func fit(_ side: UIView) {}
}
`,
    "App/Sources/App/MatchScreen.swift": screen,
    "App/Sources/App/Neighbour.swift": neighbour,
  });
  const own = (summary: ProjectAnalysis, from: string, name: string): string[] =>
    summary.symbolLinks.filter((l) => l.sourceSymbol === `MatchScreen.${from}` && l.callName.endsWith(`.${name}`) && l.confidence === "INFERRED").map((l) => l.targetFile.split("/").pop()!);

  it("is not the caller module's overload with defaults, where a file beside the caller's imports that module", async () => {
    const { summary, done } = await scan(project("import PitchKit\nclass Neighbour {}\n"));
    try {
      for (const from of ["pin", "onSide", "inset"]) expect(own(summary, from, "pin"), from).toEqual([]);
      expect(own(summary, "priority", "pin")).toEqual(["UIView+Layout.swift"]);
      expect(own(summary, "hug", "hug")).toEqual(["UIView+Layout.swift"]);
      expect(own(summary, "fit", "fit")).toEqual(["UIView+Layout.swift"]);
    } finally {
      await done();
    }
  });
  it("counts for nothing where no file of the caller's module imports it", async () => {
    const { summary, done } = await scan(project("class Neighbour {}\n"));
    try {
      for (const from of ["pin", "onSide", "inset"]) expect(own(summary, from, "pin"), from).toEqual(["UIView+Layout.swift"]);
    } finally {
      await done();
    }
  });
});

it("a file the patterns read leaves the inherited name untyped: they state no nearer binding of it", async () => {
  const before = process.env.CLARIFYDOC_FEATURES;
  process.env.CLARIFYDOC_FEATURES = "no-tree-sitter:swift";
  try {
    const { summary, done } = await scan(files);
    for (const from of ["closure", "pattern", "show"]) expect(targets(summary, `MatchScreen.${from}`, "pinToPitch"), from).not.toContain(VIEW);
    expect(targets(summary, "Coach.library", "pinToPitch")).not.toContain(VIEW);
    await done();
  } finally {
    if (before === undefined) delete process.env.CLARIFYDOC_FEATURES;
    else process.env.CLARIFYDOC_FEATURES = before;
  }
});

it("states a property for the declaring class and its subclasses only", () => {
  expect(swiftLibraryPropertyType("UIViewController", "view")).toBe("UIView");
  expect(swiftLibraryPropertyType("UINavigationController", "view")).toBe("UIView");
  expect(swiftLibraryPropertyType("UIView", "view")).toBeUndefined();
  expect(swiftLibraryPropertyType("UIViewController", "constructor")).toBeUndefined();
  expect(swiftLibraryPropertyType("constructor", "view")).toBeUndefined();
});
