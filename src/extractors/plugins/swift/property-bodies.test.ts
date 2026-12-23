import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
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
        "    func paint(_ view: UIView) {}",
        "}",
      ].join("\n"),
    );
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    links = (await loadReportSummary(join(dir, "out"))).symbolLinks.map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}`);
  }, 180_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("states the call in the member that makes it, and in nothing named after the binding", () => {
    expect(links.filter((l) => l.startsWith("URL."))).toEqual(["URL.fixture -> URLComponents.init"]);
  });

  it("reads what a stored property's closure calls with its labels, so a library call finds no project namesake", () => {
    expect(links.filter((l) => l.startsWith("StandView."))).toEqual(["StandView.panel -> StandView.paint", "StandView.onTap -> StandView.paint"]);
  });
});
