import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";

/**
 * Swift methods of a second `extension Stadium` see their own parameters and locals. A name written after `self.`
 * is the property, never a same-named parameter; a local types only the calls inside its own block; a binding that
 * is not typed outside an inner closure's local of the same name leaves the property to type the outer call
 * (real-repo FP: the shapes of a reader screen, a post editor and a comment cell).
 */
describe("Swift parameter and local scoping in an extension method", () => {
  let dir: string;
  const files: Record<string, string> = {
    "lib/Club.swift": `class Club {
  func sign() {}
}
class Roster {
  func sign() {}
}
class Coach {
  func brief() {}
}
class Staff {
  func brief() {}
}
class Pitch {
  func mark() {}
}
`,
    "lib/Stadium.swift": `class Stadium {
  var club: Club
  var coach: Coach?
  var renderer: Renderer?
  init(club: Club) { self.club = club }
}
`,
    "lib/Stadium+Events.swift": `extension Stadium {
  func sell(club: Pitch) {
    self.club.sign()
  }
  func hire(coach: Pitch) {
    self.coach?.brief()
  }
  func cheer(coach: Pitch) {
    run { [weak self] in
      self?.coach?.brief()
    }
  }
  func plain(club: Club) {
    club.sign()
  }
  func run(_ block: () -> Void) { block() }
}
`,
    "lib/Squad.swift": `class Squad {
}
class Starter {
  func celebrate() {}
}
class Bench {
  func isInjured() -> Bool { false }
  func isSuspended() -> Bool { false }
}
extension Squad {
  func isInjured() -> Bool { false }
  func isSuspended() -> Bool { false }
}
protocol Dugout {
  var player: Squad { get set }
}
extension Dugout {
  func report() {
    let hurt = player.isInjured()
    let out = player.isSuspended()
    if let player = player as? Starter {
      player.celebrate()
    }
  }
}
`,
    "lib/Referee.swift": `class Match {
  func isLive() -> Bool { true }
}
class Fixture {
  func rested() {}
}
struct Whistle {
  init(from match: Match) {
    switch match {
    case let match as Fixture:
      match.rested()
    default:
      break
    }
    let again = match.isLive()
  }
}
`,
    "lib/Renderer.swift": `protocol Renderer {
  func draw(text: String)
}
class WebRenderer: Renderer {
  func draw(text: String) {}
}
class PlainRenderer: Renderer {
  func draw(text: String) {}
}
class Helper {
  func makeWebRenderer() -> WebRenderer { WebRenderer() }
}
class Screen {
  func draw(text: String) {}
}
extension Stadium {
  func configure(_ text: String, helper: Helper) {
    let renderer =
      self.renderer
      ?? {
        let renderer = helper.makeWebRenderer()
        self.renderer = renderer
        return renderer
      }()
    renderer.draw(text: text)
  }
}
`,
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-swift-scope-"));
    for (const [f, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", f)), { recursive: true });
      await writeFile(join(dir, "app", f), text);
    }
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  for (const flag of [[], ["no-tree-sitter:swift"]]) it(`links through the property, the local only where its block is (${flag.join("") || "default front end"})`, async () => {
    const out = join(dir, `out${flag.length}`);
    const before = process.env.CLARIFYDOC_FEATURES;
    process.env.CLARIFYDOC_FEATURES = flag.join(",");
    try {
      await analyze({ projectRoot: join(dir, "app"), outputDir: out, lsp: false, gitHistory: false });
    } finally {
      if (before === undefined) delete process.env.CLARIFYDOC_FEATURES;
      else process.env.CLARIFYDOC_FEATURES = before;
    }
    const summary = await loadReportSummary(out);
    const links = summary.symbolLinks
      .filter((l) => l.sourceFile.startsWith("lib/Stadium+Events") || l.sourceFile === "lib/Squad.swift" || l.sourceFile === "lib/Referee.swift" || l.sourceFile === "lib/Renderer.swift")
      .map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetSymbol}`)
      .sort();
    expect(links).toEqual(expect.arrayContaining([
      "Stadium.cheer coach.brief -> Coach.brief",
      "Stadium.hire coach.brief -> Coach.brief",
      "Stadium.plain club.sign -> Club.sign",
      "Stadium.sell club.sign -> Club.sign",
      "Dugout.report player.isInjured -> Squad.isInjured",
      "Dugout.report player.isSuspended -> Squad.isSuspended",
      "Dugout.report player.celebrate -> Starter.celebrate",
    ]));
    expect(links).toContain("Whistle.init match.isLive -> Match.isLive");
    expect(links).toContain("Whistle.init match.rested -> Fixture.rested");
    expect(links.filter((l) => l.startsWith("Stadium.configure renderer.draw"))).toEqual(["Stadium.configure renderer.draw -> Renderer.draw"]);
  });
});

describe("Swift locals state the block they are visible in", () => {
  const read = (src: string) => extractWithRegex(src, "Sources/App/a.swift", "swift");
  it("gives a narrowing the block it opens, a plain local its enclosing block, a top-level local none", () => {
    const f = read(
      [
        "func f(player: Squad, wrap: () -> Void) {", // 1
        "    let early = player.isInjured()", // 2
        "    if let player = player as? Starter {", // 3
        "        player.celebrate()", // 4
        "    }", // 5
        "    wrap {", // 6
        "        let inner = helper.make()", // 7
        "        inner.draw()", // 8
        "    }", // 9
        "    guard let kept = player as? Starter else { return }", // 10
        "    kept.celebrate()", // 11
        "}", // 12
        "",
      ].join("\n"),
    ).functions[0]!;
    const by = Object.fromEntries((f.localTypes ?? []).map((l) => [l.name, [l.line, l.endLine]]));
    expect(by.early).toEqual([2, undefined]);
    expect(by.player).toEqual([3, 5]);
    expect(by.inner).toEqual([7, 9]);
    expect(by.kept).toEqual([10, undefined]);
  });

  it("ends a case binding with its case body: the next case, default or the switch's closing brace", () => {
    const f = read(
      [
        "func f(post: Item) {", // 1
        "    switch post {", // 2
        "    case let post as Post:", // 3
        "        post.tag()", // 4
        "        switch post.kind {", // 5
        "        case let draft as Draft:", // 6
        "            draft.save()", // 7
        "        default: break", // 8
        "        }", // 9
        "    case .page(let page as Page), .leaf(let page as Page):", // 10
        "        page.render()", // 11
        "    case let note as Note:", // 12
        "        note.read()", // 13
        "    }", // 14
        "    post.done()", // 15
        "}", // 16
        "",
      ].join("\n"),
    ).functions[0]!;
    const by = (f.localTypes ?? []).map((l) => `${l.name}:${l.type}:${l.line}-${l.endLine}`).sort();
    expect(by).toContain("post:Post:3-9");
    expect(by).toContain("draft:Draft:6-7");
    expect(by).toContain("note:Note:12-14");
  });

  it("does not end a case body at an `if case`, `guard case` or `for case` inside it", () => {
    const f = read(
      [
        "func f(post: Item) {", // 1
        "    switch post {", // 2
        "    case let post as Post:", // 3
        "        if case .a = post.kind { print(1) }", // 4
        "        for case let x in post.items { print(x) }", // 5
        "        post.tag()", // 6
        "        post.more()", // 7
        "    default: break", // 8
        "    }", // 9
        "}", // 10
        "",
      ].join("\n"),
    ).functions[0]!;
    const by = (f.localTypes ?? []).map((l) => `${l.name}:${l.type}:${l.line}-${l.endLine}`);
    expect(by).toContain("post:Post:3-7");
  });

  it("types a construction whose argument holds a URL, an unwrapped one, and a binding on a wrapped condition list", () => {
    const f = read(
      [
        "func f(id: Int, source: Source) {", // 1
        "    let link = Url(string: \"https://club.example/?a=1\")", // 2
        "    let kept = try XCTUnwrap(Url(string: \"https://club.example\"))",
        "    if let slot = Slot(rawValue: id),", // 4
        "       !slot.free() {",
        "        return",
        "    }", // 7
        "}", // 7
        "",
      ].join("\n"),
    ).functions[0]!;
    const by = Object.fromEntries((f.localTypes ?? []).map((l) => [l.name, [l.type, l.line, l.endLine]]));
    expect(by.link).toEqual(["Url", 2, undefined]);
    expect(by.kept).toEqual(["Url", 3, undefined]);
    expect(by.slot).toEqual(["Slot", 4, 7]);
  });

  it("states a guard-bound property narrowing from its line on, merged with an inner block's local of the same type", () => {
    const f = read(
      [
        "class Pitch {",
        "    var staff: Crew?",
        "    func prepare() {", // 3
        "        guard var crew = self.staff else {", // 4
        "            let crew = Crew()", // 5
        "            self.staff = crew", // 6
        "            return", // 7
        "        }", // 8
        "        crew.rake()", // 9
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    const m = f.classes[0]!.methods.find((x) => x.name === "prepare")!;
    const spans = (m.localTypes ?? []).filter((l) => l.name === "crew").map((l) => [l.type, l.line, l.endLine]);
    expect(spans).toEqual([["Crew", 4, 10]]);
  });
});
