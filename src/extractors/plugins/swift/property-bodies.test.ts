import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { extractFunctionsWithSpec } from "../shared/regex-base.js";
import { swiftSpec } from "./index.js";

/** `Type.member` of every class the patterns read, and the free functions beside them. */
const members = (src: string): string[] => swiftSpec.extractClasses!(src.split("\n"), []).flatMap((c) => c.methods.map((m) => `${c.name}.${m.name}`));
const functions = (src: string): string[] => extractFunctionsWithSpec(src.split("\n"), swiftSpec).map((f) => f.name);

const FIXTURE = [
  "import Foundation",
  "extension URL {",
  "    static func fixture(club: Club) -> URL? {",
  "        guard let base = club.site,",
  "        var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else {",
  "            return nil",
  "        }",
  "        return parts.url",
  "    }",
  "    var stadiumURL: URL? {",
  "        if let base = home,",
  "           var parts = pieces(of: base) {",
  "            return parts.url",
  "        }",
  "        while let round = next(),",
  "              var leg = round.first {",
  "            leg.play()",
  "        }",
  "        return nil",
  "    }",
  "}",
];

describe("swift property bodies", () => {
  it("reads a binding of a condition list as no member (real-repo FP: `guard let a = …, var parts = Parts(…) else {`)", () => {
    expect(members(FIXTURE.join("\n"))).toEqual(["URL.fixture", "URL.stadiumURL"]);
  });

  it("reads such a binding as no free function either, in a file the patterns read", () => {
    const src = ["func fixture(club: Club) -> URL? {", "    guard let base = club.site,", "    var parts = Parts(base) else {", "        return nil", "    }", "    return parts.url", "}"];
    expect(functions(src.join("\n"))).toEqual(["fixture"]);
    expect(functions(["guard let base = site,", "var parts = Parts(base) else {", "    fatalError()", "}"].join("\n"))).toEqual([]);
  });

  it("reads a shorthand binding, with neither a type nor a value, as no member", () => {
    expect(members(["class Board {", "    func kickoff(club: Club?) {", "        if let club,", "           var seat {", "            seat.fold()", "        }", "    }", "}"].join("\n"))).toEqual(["Board.kickoff"]);
  });

  it("keeps a stored property's closure after branches that each open a brace, and in a type with value generics", () => {
    const branches = ["    func load(a: Int?) {", "        #if os(iOS)", "        if let a {", "        #elseif os(tvOS)", "        if a == 1 {", "        #else", "        if a != nil {", "        #endif", "            #if DEBUG", "            print(a)", "            #endif", "        }", "    }"];
    expect(members(["class Table {", ...branches, "    static var check: Rule = { text in", "        Parts(text)", "    }", "}"].join("\n"))).toEqual(["Table.load", "Table.check"]);
    expect(members(["struct Bench<let seats: Int, let rows: Int> {", "    var spare: Rule = {", "        Parts()", "    }", "}"].join("\n"))).toEqual(["Bench.spare"]);
  });

  it("reads a local whose value takes a closure as no member", () => {
    const src = ["class Squad {", "    deinit {", "        var ids = players.map { $0.id }", "    }", "    func names() {", "        let actor = lead", "        var all = players.filter {", "            $0.fit", "        }", "    }", "}"];
    expect(members(src.join("\n"))).toEqual(["Squad.names"]);
  });

  it("reads a brace in a string as no block", () => {
    expect(members(["struct Card {", '    var label = "{club}"', '    var text: String = "a {b}"', "}"].join("\n"))).toEqual([]);
  });

  it("keeps computed and observed properties, and a stored one that holds a closure", () => {
    const src = [
      "final class Board: UIView {",
      "    var title: String { club.name }",
      "    var mode: Int {",
      "        get { 1 }",
      "        set { store(newValue) }",
      "    }",
      "    var level = 0 { didSet { redraw() } }",
      "    var status: Status = .idle { // shown in the header",
      "",
      "        didSet {",
      "            redraw()",
      "        }",
      "    }",
      "    static var check: Rule = { text in",
      "        Rules.validate(text)",
      "    }",
      "    private lazy var rows: [Row] = {",
      "        return [Row()]",
      "    }()",
      "    func draw() {",
      "        var shade: Int { tint() }",
      "        var depth = 0 {",
      "            willSet { redraw() }",
      "        }",
      "    }",
      "}",
    ];
    expect(members(src.join("\n"))).toEqual(["Board.title", "Board.mode", "Board.level", "Board.status", "Board.check", "Board.rows", "Board.draw", "Board.shade", "Board.depth"]);
  });
});

/** The board of a club: `let` properties built by a closure, beside the values and locals that are none. */
const BOARD = [
  "import Foundation",
  "final class Board {",
  "    private let crest: Card = {",
  '        let card = Card(name: "home")',
  "        card.show()",
  "        return card",
  "    }()",
  "    static let shared: Board = { Board() }()",
  "    let onTap: (Card) -> Void = { card in card.show() }",
  "    let badge = { () -> Card in Card(name: \"away\") }()",
  "    let `default`: Card = {",
  '        return make(name: "spare")',
  "    }()",
  "    let kit: Card = { return Board.make(name: \"kit\") }()",
  '    let plain = Card(name: "d")',
  "    let names = [\"a\", \"b\"].map { Card(name: $0) }",
  "    let idle: () -> Void = {}",
  "    func kickoff(club: Club?) {",
  "        let local: Card = { Card(name: \"local\") }()",
  "        guard let club,",
  "              let seat = club.cards.first(where: { $0.fits() }) else {",
  "            return",
  "        }",
  "        if let other = club.cards.last,",
  "           let last = pick(other) {",
  "            last.show()",
  "        }",
  "        seat.show()",
  "        crest.show()",
  "    }",
  "    static func make(name: String) -> Card { Card(name: name) }",
  "}",
];
const BOARD_MEMBERS = ["crest", "shared", "onTap", "badge", "default", "kit", "idle", "kickoff", "make"].map((m) => `Board.${m}`);

describe("swift `let` properties built by a closure", () => {
  it("reads each as a member, and no plain value, no local and no binding of a condition", () => {
    expect(members(BOARD.join("\n"))).toEqual(BOARD_MEMBERS);
  });

  it("reads parameters off the property's own function type or closure only", () => {
    const made = Object.fromEntries(swiftSpec.postProcessClasses!(BOARD, swiftSpec.extractClasses!(BOARD, [])).flatMap((c) => c.methods).map((m) => [m.name, m]));
    expect(made.kit!.params).toEqual([]);
    expect(made.kit!.property).toBe(true);
    expect(made.crest!.property).toBe(true);
    expect(made.shared!.classLevel).toBe(true);
    expect(made.onTap!.params).toHaveLength(1);
    expect(made.onTap!.property).toBeUndefined();
    expect(made.make!.params.map((p) => p.name)).toEqual(["name"]);
    expect([made.crest, made.badge, made.default].map((m) => m!.returnType)).toEqual(["Card", "Card", "Card"]);
  });
});

/** Closures that write their parameters: past a capture list or an attribute, under a type's name, on the lines below. */
const HANDLERS = [
  "typealias Handler = (Seat, () -> Void) -> Void",
  "final class Desk {",
  "    var seats = 1",
  "    var captured = { [weak seats, rows = Set([1, 2])] (seat: Seat, done: () -> Void) in",
  "        seat.fold()",
  "    }",
  "    let aliased: Handler = { (seat: Seat, done: () -> Void) in",
  "        seat.fold()",
  "    }",
  "    let typed: (Seat, () -> Void) -> Void = { (seat: Seat, done: () -> Void) in",
  "        seat.fold()",
  "    }",
  "    let below: Handler = {",
  "        @MainActor [weak seats] (",
  "            seat: Seat, // the first (of two)",
  "            done: () -> Void",
  "        ) async throws -> Void in",
  "        seat.fold()",
  "    }",
  "    let picked: Bool = { (lead ?? spare).free() }()",
  "    let score: (home: Int, away: Int) = { (home: 1, away: 2) }()",
  "    let first: Seat? = { [Seat(name: \"a\")].first }()",
  "    let one = { Seat(name: \"b\") }(); let two = { Seat(name: \"c\") }()",
  "    let `init`: Seat = { Seat(name: \"d\") }()",
  "    init(count: Int) {}",
  "}",
];

describe("swift closures a property holds, with parameters of their own", () => {
  const read = (lines: string[]) => Object.fromEntries(swiftSpec.postProcessClasses!(lines, swiftSpec.extractClasses!(lines, [])).flatMap((c) => c.methods).map((m) => [m.name, m]));

  it("reads the closure's list wherever it stands, and no expression in parentheses", () => {
    const made = read(HANDLERS);
    for (const name of ["captured", "aliased", "typed", "below"]) {
      expect(made[name]!.params.map((p) => `${p.name}: ${p.type}`), name).toEqual(["seat: Seat", "done: () -> Void"]);
      expect(made[name]!.property, name).toBeUndefined();
      expect(made[name]!.heldClosure, name).toBe(true);
    }
    for (const name of ["picked", "score", "first", "one"]) {
      expect(made[name]!.params, name).toEqual([]);
      expect(made[name]!.property, name).toBe(true);
    }
  });

  it("keeps an initializer's own parameters beside a property named `init`", () => {
    expect(members(HANDLERS.join("\n")).filter((m) => m === "Desk.init")).toHaveLength(1);
    expect(read(HANDLERS).init!.params.map((p) => p.name)).toEqual(["count"]);
    expect(swiftSpec.extractParams!(["    let `init`: Int = { 1 }(); init(count: Int) {}"], 0, "init")).toBeUndefined();
  });

  it("keeps the parameters of a function whose line declares a property of its name first", () => {
    const line = "    var front: Seat { front(for: 1) }; func front(for size: Int) -> Seat { Seat(name: \"e\") }";
    expect(swiftSpec.extractParams!([line], 0, "front")).toBeUndefined();
  });

  it("reads no parameter off a one-line closure that binds a local of the property's name", () => {
    const line = "    static let front: Seat = { let front = Self.front(for: 3); front.fold(); return front }()";
    expect(swiftSpec.extractParams!([line], 0, "front")).toEqual([]);
    expect(read(["final class Bench {", line, "}"]).front!.property).toBe(true);
  });
});

describe("swift bindings of a condition, linked", () => {
  let dir: string;
  let links: string[];
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "swift-binding-"));
    mkdirSync(join(dir, "repo"));
    writeFileSync(join(dir, "repo", "Fixture.swift"), FIXTURE.join("\n"));
    writeFileSync(
      join(dir, "repo", "Parts.swift"),
      ["struct Club { var site: URL? }", "struct URLComponents {", "    init?(url: URL, resolvingAgainstBaseURL: Bool) { return nil }", "}"].join("\n"),
    );
    writeFileSync(join(dir, "repo", "Board.swift"), BOARD.join("\n"));
    writeFileSync(join(dir, "repo", "Card.swift"), "final class Card {\n    init(name: String) {}\n    func show() {}\n    func fits() -> Bool { true }\n}\n");
    writeFileSync(join(dir, "repo", "Desk.swift"), HANDLERS.join("\n"));
    writeFileSync(join(dir, "repo", "Sketch.swift"), "final class Sketch {\n    func fold() {}\n}\nfinal class Seat {\n    init(name: String) {}\n    func fold() {}\n    func free() -> Bool { true }\n}\n");
    writeFileSync(join(dir, "repo", "Layout.swift"), "import UIKit\nextension UIView { func constraint(to other: UIView) {} }\n");
    writeFileSync(
      join(dir, "repo", "Stand.swift"),
      [
        "import UIKit",
        "class StandView: UIView {",
        "    private lazy var panel: UIView = {",
        "        let view = makePanel()",
        "        view.widthAnchor.constraint(greaterThanOrEqualToConstant: 4).isActive = true",
        "        paint(view)",
        "        return view",
        "    }()",
        "    var onTap: (UIView) -> Void = { view in paint(view) }",
        "    private let strip: UIView = {",
        "        let view = UIView()",
        "        view.widthAnchor.constraint(greaterThanOrEqualToConstant: 2).isActive = true",
        "        dye(view)",
        "        return view",
        "    }()",
        "    let banner: UIView =",
        "    {",
        "        return dyed()",
        "    }()",
        "    func paint(_ view: UIView) {}",
        "}",
        "func dye(_ view: UIView) {}",
        "func dyed() -> UIView { UIView() }",
      ].join("\n"),
    );
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    links = (await loadReportSummary(join(dir, "out"))).symbolLinks.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`);
  }, 180_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("states the call in the member that makes it, and in nothing named after the binding", () => {
    expect(links.filter((l) => l.startsWith("URL."))).toEqual(["URL.fixture -> URLComponents.init"]);
  });

  it("states what the closure of a `let` calls in the property, and what a local's closure calls in the function around it", () => {
    const from = (name: string) => links.filter((l) => l.startsWith(`Board.${name} `)).map((l) => l.slice(l.indexOf("->") + 3)).sort();
    expect(from("crest")).toEqual(["Card.init", "Card.show"]);
    expect(from("shared")).toEqual(["Board"]);
    expect(from("onTap")).toEqual(["Card.show"]);
    expect(from("badge")).toEqual(["Card.init"]);
    expect(from("default")).toEqual(["Board.make"]);
    expect(from("kit")).toEqual(["Board.make"]);
    expect([...new Set(from("kickoff"))]).toEqual(["Card.init", "Card.show"]);
    const sources = [...new Set(links.filter((l) => l.startsWith("Board.")).map((l) => l.split(" ")[0]))].sort();
    expect(sources).toEqual(BOARD_MEMBERS.filter((m) => m !== "Board.idle").sort());
  });

  it("types the parameter of a held closure whose list nests a parenthesis", () => {
    for (const name of ["captured", "aliased", "typed", "below"]) expect(links.filter((l) => l.startsWith(`Desk.${name} `)), name).toEqual([`Desk.${name} -> Seat.fold`]);
    expect(links.filter((l) => /^Desk\.(?:one|two|`init`|init) /.test(l)).sort()).toEqual(["Desk.`init` -> Seat.init", "Desk.one -> Seat.init", "Desk.two -> Seat.init"]);
  });

  it("marks a second property of a line, which only the grammar reads, as a property", () => {
    const { classes } = JSON.parse(readFileSync(join(dir, "out", "Desk.swift.json"), "utf8")) as FileAnalysis;
    const marked = classes.flatMap((c) => c.methods).filter((m) => m.property).map((m) => m.name);
    expect(marked).toEqual(expect.arrayContaining(["one", "two"]));
    expect(marked).not.toContain("captured");
  });

  it("reads what a stored property's closure calls with its labels, so a library call finds no project namesake", () => {
    expect(links.filter((l) => l.startsWith("StandView."))).toEqual(["StandView.panel -> StandView.paint", "StandView.onTap -> StandView.paint", "StandView.strip -> dye", "StandView.banner -> dyed"]);
  });
});
