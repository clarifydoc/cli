import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The generator is plain JavaScript a script runs; a variable path keeps tsc out of it.
const scripts = "../../scripts";
const { staleModelFiles } = (await import(/* @vite-ignore */ `${scripts}/generate-model.mjs`)) as { staleModelFiles: () => Promise<Map<string, string | undefined>> };
type Layout = Record<"NUMBERS" | "FILES" | "OPAQUE" | "MEMORY" | "INLINE" | "SIZES" | "NAMES", unknown>;
const { modelFiles } = (await import(/* @vite-ignore */ `${scripts}/lib/model-rust.mjs`)) as {
  modelFiles: (options: { root: string; layout: Partial<Layout> & { CRATES: unknown } }) => Promise<Map<string, string>>;
};

const root = mkdtempSync(join(tmpdir(), "generated-model-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The generated files of the type `Match` in `source`, by name. */
async function generate(source: string, layout: Partial<Layout> = {}): Promise<Record<string, string>> {
  const file = "match.ts";
  writeFileSync(join(root, file), source);
  const crate = { folder: "league", store: "[] League", arenas: "LeagueArenas", macros: "model", files: [{ name: "match", roots: [{ file, type: "Match" }] }] };
  const files = await modelFiles({ root, layout: { NUMBERS: {}, FILES: {}, OPAQUE: [], MEMORY: {}, INLINE: {}, SIZES: {}, NAMES: {}, ...layout, CRATES: [crate] } });
  return Object.fromEntries([...files].map(([path, text]) => [path.replace(/^.*\/|\.rs$/g, ""), text]));
}

it("checks the files also when it is started through a link", () => {
  const link = join(root, "generate.mjs");
  symlinkSync(join(import.meta.dirname, "..", "..", "scripts", "generate-model.mjs"), link);
  expect(execFileSync(process.execPath, [link, "--check"], { encoding: "utf8" })).toBe("generate-model: ok\n");
});

it("finds the committed Rust types to be what the TypeScript types give (node scripts/generate-model.mjs writes them)", async () => {
  expect([...(await staleModelFiles()).keys()]).toEqual([]);
});

/** `Plain` as `src/types/plugin-facts.ts` declares it, in short: what makes the generator read it is that it is conditional. */
const PLAIN = "type Plain<T> = T extends RegExp ? { source: string; flags: string } : T extends ReadonlySet<infer Item> ? Item[] : { [Field in keyof T]: Plain<T[Field]> };";

describe("the generated types", () => {
  it("gives each type its form and each record of a list an arena", async () => {
    const { match, enums, arenas, sizes } = await generate(
      `export interface Match {
  type: "match";
  report: string;
  minute?: number;
  ratio: number;
  goals: Goal[];
  bench: Record<string, number>;
  captain?: { name: string | null };
  result: \`won:\${string}\` | "draw";
  seed?: string;
  warmedUp?: boolean;
  substitutes?: number;
  tag?: unknown;
}
type Goal = { by: string; with: "foot" | "head"; own?: true } | { penalty: boolean };
`,
      { NUMBERS: { f64: ["Match.ratio"] }, FILES: { FileId: ["Match.report"] }, OPAQUE: ["Match.tag"], MEMORY: { rust: ["Match.substitutes"], typescript: ["Match.warmedUp"] }, INLINE: { Match: ["minute", "captain", "tag"] }, SIZES: { Match: 60 } },
    );
    expect(match).toContain(`    Match {
        only {
            "type": "match",
        }
        required {
            report: FileId = "report",
            ratio: f64 = "ratio",
            goals: List<Goal> = "goals",
            bench: Dict<u32> = "bench",
            result: MatchResult = "result",
        }
        optional {
            minute: Num = "minute",
            captain: Id<MatchCaptain> = "captain",
            tag: Opaque = "tag",
        }
        rare(Rare) {
            seed: Str = "seed",
        }
        memory {
            substitutes: Num = "substitutes",
        }
    }`);
    expect(match).toContain(`    Goal by field {
        By(GoalBy) = "by",
        Penalty(GoalPenalty) = "penalty",
    }`);
    expect(match).not.toContain("warmed");
    expect(enums).toContain(`    GoalWith {
        Foot = Text("foot"),
        Head = Text("head"),
    }`);
    expect(enums).toContain(`    MatchResult {
        Draw = "draw",
    } open {
        WonOf = "won:",
    }`);
    expect(arenas).toContain("model::arenas! { [] League; LeagueArenas {");
    expect(arenas).toContain("    entry_str_u32: Entry<Str, u32>,\n");
    expect(sizes).toContain("const _: () = assert!(size_of::<Match>() <= 60);\n");
  });

  // Each of these would otherwise be a Rust type that reads something else than TypeScript wrote, or none.
  const refused: Array<[what: string, source: string, layout: Partial<Layout>, message: string]> = [
    ["a type nothing says", "export interface Match { tag: unknown }", {}, "Match.tag: unknown has no form in Rust"],
    ["a Map", "export interface Match { bench?: Map<string, number> }", {}, "Match.bench: a Map, which JSON cannot carry: say so in MEMORY"],
    ["a Set", "export interface Match { bench?: Set<string> }", {}, "Match.bench: a Set, which JSON cannot carry: say so in MEMORY"],
    ["a regular expression", "export interface Match { shirt: RegExp }", {}, "Match.shirt: regexp has no form in Rust"],
    ["a promise", "export interface Match { result: Promise<number> }", {}, "match.ts:1: type Promise is not declared in the sources"],
    ["a method", "export interface Match { play(half: number): void }", {}, "Match.play: function has no form in Rust"],
    ["an item of a list that can be undefined", "export interface Match { bench: Array<string | undefined> }", {}, "Match.bench: an item that can be undefined, which JSON writes as null: its type must say null"],
    ["an item of a tuple that can be undefined", "export interface Match { goal: [by: string | undefined, minute: number] }", {}, "Match.goal.by: an item that can be undefined, which JSON writes as null: its type must say null"],
    ["a list with no end", "export interface Match { bench: Array<string; minute: number }", {}, "match.ts:1: a syntax error"],
    ["an interface with no end", "export interface Match { minute: number\nexport interface Goal { by: string }", {}, "match.ts:2: a member that could not be parsed"],
    ["a field left out of JSON that is always there", "export interface Match { bench: string }", { MEMORY: { rust: ["Match.bench"] } }, "Match.bench: a field that is always there is in JSON too"],
    ["values that cannot be told apart", "export interface Match { minute: number | 1 | string[] | Goal[] } interface Goal { by: string }", {}, "Match.minute: its values cannot be told apart: number, literal, array, array"],
    ["objects that cannot be told apart", "export interface Match { goal: { by: string } | { by: string; own?: true } }", {}, "Match.goal: its objects cannot be told apart"],
    ["a template that is more than a start", "export interface Match { result: `won:${string}!` }", {}, "Match.result: the template `won:${string}!` is more than a start"],
    ["a field with the type it has itself", `export interface Match { goals: { by: string; after?: Match["goals"] }[] }`, {}, "match.ts:1: goals of Match, asked for by itself"],
    ["a Plain of the type it stands in", `export interface Match { goal: Goal } interface Goal { before?: Plain<Goal> } ${PLAIN}`, {}, "match.ts:1: `Plain` of a type that holds it"],
    ["a sorted list of something else than texts", `export interface Match { facts: Plain<{ goals: Set<number> }> } ${PLAIN}`, {}, "Match.facts.goals: a Set of something else than texts, which has no order"],
    ["a field to pick that is not there", `const BENCH = ["coach"] as const; export interface Match { bench: Pick<Team, (typeof BENCH)[number]> } interface Team { captain: string }`, {}, "match.ts:1: Pick of a field the type does not have: coach"],
    ["two values with one name", `export interface Match { side: "home-team" | "home_team" }`, {}, "Match.side: two values with one name: HomeTeam"],
    ["two fields with one name", "export interface Match { kickOff: string; kick_off: string }", {}, "Match.kick_off: a second field kick_off"],
    ["a name of the crate", "export interface Match { reader: Reader } interface Reader { name: string }", {}, "Reader: the name Reader is taken, give it one in NAMES"],
    ["two types of one name", "export interface Match { goal: MatchReport; report: { by: string } } interface MatchReport { minute: number }", {}, "Match.report: the name MatchReport is that of another type too (MatchReport)"],
    ["an entry of the layout that names nothing", "export interface Match { minute: number }", { NUMBERS: { f64: ["Match.second"] } }, "Match.second: NUMBERS names nothing in the types"],
    ["an inline field the type does not have", "export interface Match { minute?: number }", { INLINE: { Match: ["second"] } }, "Match.second: INLINE names a field the type does not have"],
  ];
  it.each(refused)("refuses %s", async (_what, source, layout, message) => {
    await expect(generate(source, layout)).rejects.toThrow(`\n  ${message}`);
  });

  it("leaves a field that can be undefined out of what must be there, and Required makes one so", async () => {
    const { match } = await generate("export interface Match { captain: string | undefined; bench: Required<Bench>; stand: Bench; play?(): void } interface Bench { seats?: number }", { MEMORY: { typescript: ["Match.play"] } });
    expect(match).toContain(`    Match {
        required {
            bench: Id<MatchBench> = "bench",
            stand: Id<Bench> = "stand",
        }
        optional {
            captain: Str = "captain",
        }
    }
    MatchBench {
        required {
            seats: u32 = "seats",
        }
    }
    Bench {
        optional {
            seats: Num = "seats",
        }
    }`);
  });

  it("reads of an interface only the fields a constant list picks", async () => {
    writeFileSync(join(root, "bench.ts"), `export const BENCH = ["captain", "minute"] as const;
export const SQUAD = { stand: ["seats"], coach: [] } as const satisfies Record<string, string[]>;
`);
    const { match } = await generate(`import { BENCH, SQUAD } from "./bench.js";
export interface Match { team: Pick<Team, (typeof BENCH)[number]>; stand: Pick<Team, (typeof SQUAD.stand)[number]> }
interface Team extends Club { captain: string; coach: Promise<string>; sign(by: import("./staff.js").Coach[]): void }
interface Club { minute?: number; seats: number; owner: Promise<string> }
`);
    expect(match).toContain(`    MatchTeam {
        required {
            captain: Str = "captain",
        }
        optional {
            minute: Num = "minute",
        }
    }
    MatchStand {
        required {
            seats: u32 = "seats",
        }
    }`);
  });

  it("gives what Plain makes of patterns, Maps and Sets a form, in the types it holds too", async () => {
    const { match } = await generate(`export interface Match { facts: Plain<Facts> } ${PLAIN}
interface Facts { shirt: RegExp; names?: ReadonlySet<string>; kits: ReadonlyMap<string, Kit>; self: boolean }
interface Kit { colours: Set<string>; spare?: Kit }
`);
    expect(match).toContain(`    Facts {
        required {
            shirt: Id<Pattern> = "shirt",
            kits: Dict<Kit> = "kits",
            self_: bool = "self",
        }
        optional {
            names: Set<Str> = "names",
        }
    }
    Pattern {
        required {
            source: Str = "source",
            flags: Str = "flags",
        }
    }
    Kit {
        required {
            colours: Set<Str> = "colours",
        }
        optional {
            spare: Id<Kit> = "spare",
        }
    }`);
  });

  it("takes a type for the Plain of the table by its declaration, not by its name", async () => {
    const { match } = await generate("export interface Match { shirt: Plain; kit: Kit<string> } interface Plain { colour: string } type Kit<T> = { of: T }");
    expect(match).toContain(`    Plain {
        required {
            colour: Str = "colour",
        }
    }`);
  });

  it("finds a field by the index signature of an interface, unless the interface declares it", async () => {
    const { match } = await generate(`export interface Match { home: Kits["home"]; away: Pick<Shirts, "away"> }
interface Kits { [side: string]: Kit }
interface Kit { colour: string }
interface Shirts { away: number; [away: string]: number }
`);
    expect(match).toContain(`            home: Id<Kit> = "home",
            away: Id<MatchAway> = "away",`);
    expect(match).toContain(`    MatchAway {
        required {
            away: u32 = "away",
        }
    }`);
  });

  it("follows an import written where the type stands, in either quotes, and leaves one in a text alone", async () => {
    writeFileSync(join(root, "bench.ts"), "export interface Seat { row: number }\nexport const [broken = 1;\n");
    const { match, enums } = await generate(`export interface Match { bench: import("./bench.js").Seat[]; row: import('./bench.js').Seat["row"]; minute: number; from: 'import("./bench.js").Seat' | "stand" }`);
    expect(match).toContain(`            bench: List<Seat> = "bench",
            row: u32 = "row",
            minute: u32 = "minute",`);
    expect(enums).toContain(`Text("import(\\"./bench.js\\").Seat")`);
  });

  it("names an item of a tuple as its type does", async () => {
    const { match } = await generate("export interface Match { goal: [scoredBy: string, inMinute?: number]; score: [number, ...byHalf: number[]] }");
    expect(match).toContain(`    MatchGoal {
        required {
            scored_by: Str = "scoredBy",
        }
        optional {
            in_minute: Num = "inMinute",
        }
    }
    MatchScore {
        required {
            at0: u32 = "at0",
        }
        rest {
            by_half: u32 = "byHalf",
        }
    }`);
  });

  it("makes several texts beside a number one kind of value", async () => {
    const { match, enums } = await generate(`export interface Match { minute: "early" | "late" | number }`);
    expect(match).toContain(`    MatchMinute {
        Number(u32) = Number,
        Text(MatchMinuteText) = Text,
    }`);
    expect(enums).toContain(`    MatchMinuteText {
        Early = Text("early"),
        Late = Text("late"),
    }`);
  });

  it("tells a list in a union from the union it is named after", async () => {
    const { match } = await generate("export interface Match { goals: number | Array<{ minute: number }> }");
    expect(match).toContain(`    MatchGoals {
        Number(u32) = Number,
        List(List<MatchGoalsItem>) = List,
    }`);
  });
});
