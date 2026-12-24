/** Which overload a Swift call passing a type (`String.self`) means, and which it surely does not. */
import { describe, it, expect } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { swiftOverloadTypeKey, swiftRefusesArgument } from "./arg-kinds.js";

async function analyze(files: Record<string, string>, of: Record<string, { language?: string; projectId?: string }> = {}): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "swift-metatypes-"));
  const out = await mkdtemp(join(tmpdir(), "swift-metatypes-out-"));
  const done: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: (of[rel]?.language ?? "swift") as never },
      frameworkIds: [], projectId: of[rel]?.projectId ?? "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    done.push(result!.analysis);
  }
  return done;
}

/** \`line CONFIDENCE\` of every link of a call written `callName`. */
const picks = (a: FileAnalysis[], callName: string): string[] =>
  buildSymbolLinks(a).filter((l) => l.callName === callName).map((l) => `${l.targetLine} ${l.confidence}`);

describe("a type passed to an extension of a library type", () => {
  const TYPES = "struct Player: Decodable {}\nfinal class Referee {}\n";
  const BOTH = `extension KeyedDecodingContainer {
    func decodeIfPresent(_ type: Dictionary<String, Any>.Type, forKey key: K) throws -> [String: Any]? { nil }
    func decodeIfPresent(_ type: Array<Any>.Type, forKey key: K) throws -> [Any]? { nil }
}
`;
  const LONE = `extension KeyedDecodingContainer {
    func decodeIfPresent(_ type: Array<Any>.Type, forKey key: K) throws -> [Any]? { nil }
}
`;
  const match = (extension: string, type: string, head = "func read") => analyze({
    "Types.swift": TYPES,
    "Decoding.swift": extension,
    "Match.swift": `struct Match {
    ${head}(container: KeyedDecodingContainer<Keys>) throws {
        _ = try container.decodeIfPresent(${type}.self, forKey: .kickoff)
    }
}
`,
  });

  it.each(["String", "Int", "Bool", "Date", "Player", "Referee", "[Player]", "[String]", "[String: Int]", "Player?", "Set<Player>", "Swift.String", "[[Any]]"])("links none to a call passing %s (real-repo FP)", async (type) => {
    expect(picks(await match(BOTH, type), "container.decodeIfPresent")).toEqual([]);
    expect(picks(await match(LONE, type), "container.decodeIfPresent")).toEqual([]);
  });

  it.each([
    ["Array<Any>", 3], ["[Any]", 3], ["Swift.Array<Any>", 3], ["[ Any ]", 3],
    ["[String: Any]", 2], ["Dictionary<String, Any>", 2], ["Dictionary<Swift.String,Any>", 2],
  ])("reaches the one a call passing %s names", async (type, line) => {
    expect(picks(await match(BOTH, type), "container.decodeIfPresent")).toEqual([`${line} INFERRED`]);
  });

  it.each(["Lineup", "UIImage", "League.Lineup", "(Player, Int)"])("rules nothing out by a type it does not know: %s", async (type) => {
    expect(picks(await match(BOTH, type), "container.decodeIfPresent")).toEqual(["3 AMBIGUOUS"]);
    expect(picks(await match(LONE, type), "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
  });

  it.each(["[Lineup]", "Array"])("takes an array of a type it does not know for no dictionary: %s", async (type) => {
    expect(picks(await match(BOTH, type), "container.decodeIfPresent")).toEqual(["3 INFERRED"]);
    expect(picks(await match(LONE, type), "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
  });

  it.each([
    ["another language", "Club.ts", "export class ClubID { value = \"\"; }\n", { language: "typescript" }],
    ["another project of the folder", "Club.swift", "struct ClubID {}\n", { projectId: "server" }],
    ["another file, which keeps it private", "Club.swift", "private struct ClubID {}\n", {}],
  ])("rules nothing out by a type of %s", async (_, file, source, of) => {
    const a = await analyze({
      [file]: source,
      "Store.swift": "import LeagueKit\nstruct Store {\n    func value(_ t: String.Type, forKey k: String) -> String? { nil }\n}\nstruct Board {\n    let store: Store\n    func start() { _ = store.value(ClubID.self, forKey: \"a\") }\n}\n",
    }, { [file]: of });
    expect(picks(a, "store.value")).toEqual(["3 INFERRED"]);
  });

  it("refuses a type of a module of another project that the caller imports", async () => {
    const files = {
      "Sources/LeagueKit/Club.swift": "public struct ClubID {}\n",
      "Store.swift": "import LeagueKit\nstruct Store {\n    func value(_ t: String.Type, forKey k: String) -> String? { nil }\n}\nstruct Board {\n    let store: Store\n    func start() { _ = store.value(ClubID.self, forKey: \"a\") }\n}\n",
    };
    expect(picks(await analyze(files, { "Sources/LeagueKit/Club.swift": { projectId: "modules" } }), "store.value")).toEqual([]);
  });

  it("refuses a private type of the caller's own file", async () => {
    const a = await analyze({ "Store.swift": "private struct ClubID {}\nstruct Store {\n    func value(_ t: String.Type, forKey k: String) -> String? { nil }\n}\nstruct Board {\n    let store: Store\n    func start() { _ = store.value(ClubID.self, forKey: \"a\") }\n}\n" });
    expect(picks(a, "store.value")).toEqual([]);
  });

  it("knows a type nested in what holds the call by its short name (real-repo FP)", async () => {
    const nested = (extra: string, within = "") => analyze({
      "Decoding.swift": LONE,
      "Match.swift": `struct Match {
    struct Report {
        ${within}
        struct Scorer {}
        init(container: KeyedDecodingContainer<Keys>) throws {
            _ = try container.decodeIfPresent(${extra}.self, forKey: .kickoff)
        }
    }
    enum Phase {}
}
struct Season {
    typealias Phase = Match.Phase
    struct Round {}
}
`,
    });
    for (const type of ["Phase", "Scorer", "[Scorer]", "Report.Scorer", "Season.Round"]) expect(picks(await nested(type), "container.decodeIfPresent")).toEqual([]);
    expect(picks(await nested("Round"), "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
    expect(picks(await nested("Phase", "typealias Phase = [Any]"), "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
  });

  it("nor by the caller's own type parameter, though a type of the project has its name", async () => {
    expect(picks(await match(LONE, "Player", "func read<Player: Decodable>"), "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
    expect(picks(await match(LONE, "Player"), "container.decodeIfPresent")).toEqual([]);
  });

  it("nor by a type parameter of a class another file declares, or an alias a type declares", async () => {
    const generic = await analyze({
      "Types.swift": TYPES, "Decoding.swift": LONE, "Shelf.swift": "struct Shelf<Player> {}\n",
      "Match.swift": "extension Shelf {\n    func read(container: KeyedDecodingContainer<Keys>) throws { _ = try container.decodeIfPresent(Player.self, forKey: .kickoff) }\n}\n",
    });
    expect(picks(generic, "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
    const alias = await analyze({
      "Types.swift": TYPES, "Decoding.swift": LONE,
      "Match.swift": "struct Match {\n    typealias Player = [Any]\n    func read(container: KeyedDecodingContainer<Keys>) throws { _ = try container.decodeIfPresent(Player.self, forKey: .kickoff) }\n}\n",
    });
    expect(picks(alias, "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
  });

  it("nor by an alias of the file or of the function around the call", async () => {
    const read = (outside: string, inside: string) => analyze({
      "Types.swift": TYPES, "Decoding.swift": LONE,
      "Match.swift": `${outside}\nstruct Match {\n    func read(container: KeyedDecodingContainer<Keys>) throws {\n        ${inside}\n        _ = try container.decodeIfPresent(Player.self, forKey: .kickoff)\n    }\n}\n`,
    });
    expect(picks(await read("private typealias Player = Array<Any>", ""), "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
    expect(picks(await read("", "typealias Player = Array<Any>"), "container.decodeIfPresent")).toEqual(["2 INFERRED"]);
    expect(picks(await read("", ""), "container.decodeIfPresent")).toEqual([]);
  });

  it("nor by the type parameter of a function or a class around the caller, in a file of many", async () => {
    const a = await analyze({
      "Types.swift": TYPES, "Decoding.swift": LONE,
      "Match.swift": `struct Shelf<Player> {
    struct Bay {
        func first(container: KeyedDecodingContainer<Keys>) throws { _ = try container.decodeIfPresent(Player.self, forKey: .a) }
    }
}
struct Match {
    func second(container: KeyedDecodingContainer<Keys>) throws { _ = try container.decodeIfPresent(Player.self, forKey: .a) }
    func third<Player>(_ p: Player, container: KeyedDecodingContainer<Keys>) throws {
        func inner() throws { _ = try container.decodeIfPresent(Player.self, forKey: .a) }
        _ = try container.decodeIfPresent(Player.self, forKey: .a)
    }
    func fourth(container: KeyedDecodingContainer<Keys>) throws { _ = try container.decodeIfPresent(Player.self, forKey: .a) }
}
`,
    });
    expect(buildSymbolLinks(a).filter((l) => l.callName === "container.decodeIfPresent").map((l) => l.sourceLine).sort((x, y) => x - y)).toEqual([3, 9, 10]);
  });

  it("tells several calls of one function apart", async () => {
    const a = await analyze({
      "Types.swift": TYPES, "Decoding.swift": BOTH,
      "Match.swift": `struct Match {
    init(container: KeyedDecodingContainer<Keys>) throws {
        name = try container.decodeIfPresent(String.self, forKey: .name)
        tags = try container.decodeIfPresent([Any].self, forKey: .tags)
        more = try container.decodeIfPresent([String: Any].self, forKey: .more) ?? container.decodeIfPresent([Any].self, forKey: .more)
    }
}
`,
    });
    const links = buildSymbolLinks(a).filter((l) => l.callName === "container.decodeIfPresent").map((l) => `${l.sourceLine}->${l.targetLine}`);
    expect(links).toContain("4->3");
    expect(links).toContain("5->2");
    expect(links.filter((l) => l.startsWith("3->"))).toEqual([]);
  });
});

describe("a type passed to the project's own overloads", () => {
  const garage = (call: string, head = "func run()") => analyze({
    "Garage.swift": `class Car {}
class Taxi: Car {}
class Garage {
    func park(_ type: Car.Type, at bay: Int) {}
    func park(_ type: String.Type, at bay: Int) {}
    func make<T>(_ type: T.Type) {}
    func make(_ type: [Int].Type) {}
    func hold(_ type: Any.Type) {}
    func wash(_ type: String.Type? = nil, _ other: Int.Type) {}
    ${head} { ${call} }
}
`,
  });

  it.each([
    ["the type's own", "park(Car.self, at: 1)", "park", ["4 EXTRACTED"]],
    ["a class's for a subclass", "park(Taxi.self, at: 1)", "park", ["4 EXTRACTED"]],
    ["a value type's", "park(String.self, at: 1)", "park", ["5 EXTRACTED"]],
    ["the generic one for another type", "make(String.self)", "make", ["6 EXTRACTED"]],
    ["the plain one before the generic", "make([Int].self)", "make", ["7 EXTRACTED"]],
    ["one taking any type", "hold(String.self)", "hold", ["8 EXTRACTED"]],
    ["one whose first parameter is left out", "wash(Int.self)", "wash", ["9 EXTRACTED"]],
  ])("reaches %s", async (_, call, name, expected) => {
    expect(picks(await garage(call), name)).toEqual(expected);
  });

  it.each([
    ["of the project", "class Data {}\nclass MatchData: Data {}\nstruct Garage {\n    func load(_ type: Data.Type, n: Int) {}\n    func run() { load(MatchData.self, n: 1) }\n}", 4],
    ["nested where the overload stands", "enum League {\n    class Result {}\n    class CupResult: Result {}\n    struct Table {\n        func load(_ type: Result.Type, n: Int) {}\n    }\n}\nstruct Garage {\n    let table: League.Table\n    func run() { table.load(League.CupResult.self, n: 1) }\n}", 5],
  ])("takes a class %s that is named like a library's value type for a class", async (_, source, line) => {
    expect((await analyze({ "Garage.swift": `${source}\n` }).then(buildSymbolLinks)).filter((l) => l.callName.endsWith("load")).map((l) => l.targetLine)).toEqual([line]);
  });

  it("does not take the caller's type parameter for the class of its name", async () => {
    expect(picks(await garage("park(Car.self, at: 1)", "func run<Car>(_ car: Car)"), "park")).toEqual([expect.stringContaining("AMBIGUOUS")]);
    expect(picks(await garage("make(T.self)", "func run<T>(_ value: T)"), "make")).toEqual(["6 EXTRACTED"]);
  });
});

describe("a type of several arguments, the call's last argument (real-repo FP)", () => {
  const bag = (type: string, before = "") => analyze({
    "Bag.swift": `struct Player {}
extension UnkeyedDecodingContainer {
    mutating func decode(${before ? "_ bay: Int, " : ""}_ type: Array<Any>.Type) throws -> [Any] {
        if let value = try? decode(${before}Bool.self) { print(value) }
        else if let nested = try? decode(${before}${type}.self) { print(nested) }
        return []
    }
    mutating func decode(${before ? "_ bay: Int, " : ""}_ type: Dictionary<String, Any>.Type) throws -> [String: Any] { [:] }
}
`,
  });
  const links = (a: FileAnalysis[]): string[] => buildSymbolLinks(a).filter((l) => l.callName === "decode").map((l) => `${l.sourceLine}->${l.targetLine} ${l.confidence}`);

  it.each(["Dictionary<String, Any>", "Dictionary < String , Any >", "Swift.Dictionary<String, Any>", "[String: Any]"])("is one argument: %s", async (type) => {
    expect(links(await bag(type))).toEqual(["5->8 EXTRACTED"]);
    expect(links(await bag(type, "1, "))).toEqual(["5->8 EXTRACTED"]);
  });

  it("and is told from another's", async () => {
    expect(links(await bag("Dictionary<String, Player>"))).toEqual([]);
    expect(links(await bag("Dictionary<String, [Player]>"))).toEqual([]);
  });

  it("while two comparisons stay two arguments", async () => {
    const a = await analyze({ "Garage.swift": "func park(_ a: Bool, _ b: Bool) {}\nfunc run() { park(Limit < bay, bay > other) }\nfunc last() { park(Limit < bay, bay > other.self) }\n" });
    expect(a[0]!.functions.flatMap((f) => f.calls).map((c) => c.argCount)).toEqual([2, 2]);
  });
});

describe("the key of a metatype and what it refuses", () => {
  it("reads one spelling of a type", () => {
    expect(["Array<Any>.Type", "[Any].Type", "Dictionary<String, Any>.Type?", "Optional<Club>.Type", "any Kit.Type", "Club.Protocol", "League.Club.Type", "((Int) -> Void).Type", "Self.Type"].map(swiftOverloadTypeKey))
      .toEqual(["[Any].Type", "[Any].Type", "[String:Any].Type", "Club?.Type", "Kit.Type", "Club.Type", "League.Club.Type", "?", "?"]);
  });

  it("refuses only a value type's metatype, by names that are known", () => {
    const declared = (n: string): boolean => n === "Club" || n === "Kit";
    const refuses = (kind: string, param: string, open: string[] = []): boolean => swiftRefusesArgument(kind, param, new Set(open), declared) === true;
    expect(refuses("Club.Type", "String.Type")).toBe(true);
    expect(refuses("Club.Type", "String.Type", ["Club"])).toBe(false);
    expect(refuses("Club.Type", "Data.Type", ["Data"])).toBe(false);
    expect(refuses("Club.Type", "Club.Type")).toBe(false);
    expect(refuses("Double.Type", "TimeInterval.Type")).toBe(false);
    expect(refuses("Set<Club>.Type", "Set<Kit>.Type")).toBe(true);
    expect(refuses("Set.Type", "Set<Kit>.Type")).toBe(false);
    expect(refuses("[League.Club].Type", "[Club].Type")).toBe(false);
    for (const param of ["Kit.Type", "Any.Type", "T.Type", "Element.Type", "UIView.Type", "Any", "AnyClass"]) expect(refuses("Club.Type", param)).toBe(false);
  });
});
