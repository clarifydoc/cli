import { describe, it, expect } from "vitest";
import { detectDuplicates } from "./duplication-detector.js";
import type { FileAnalysis } from "../types/analysis.js";

const fn = (
  name: string,
  calls: string[],
  opts: { line?: number; span?: number; params?: number } = {},
) => ({
  name,
  line: opts.line ?? 10,
  endLine: (opts.line ?? 10) + (opts.span ?? 10),
  params: Array.from({ length: opts.params ?? 1 }, (_, i) => ({ name: `p${i}` })),
  calls: calls.map((c) => ({ name: c, kind: "same-file" })),
  decorators: [] as string[],
});

const file = (filePath: string, functions: ReturnType<typeof fn>[]): FileAnalysis =>
  ({ filePath, language: "typescript", functions } as unknown as FileAnalysis);

describe("detectDuplicates — name-based precision", () => {
  it("does not group functions that merely share a name (different calls)", () => {
    // Real-repo FP shape: `submit` in many Vue components, each calling different services
    const groups = detectDuplicates([
      file("a/CreateLicense.ts", [fn("submit", ["createLicense", "toastOk"])]),
      file("b/UpdateLicense.ts", [fn("submit", ["updateLicense", "closeModal"])]),
      file("c/CreateClub.ts", [fn("submit", ["createClub", "navigate"])]),
    ]);
    expect(groups.filter((g) => g.kind === "name-based")).toHaveLength(0);
  });

  it("groups same-name functions whose calls genuinely overlap", () => {
    const calls = ["parseISO", "format", "padStart"];
    const groups = detectDuplicates([
      file("a/x.ts", [fn("formatStamp", calls)]),
      file("b/y.ts", [fn("formatStamp", calls)]),
      file("c/z.ts", [fn("formatStamp", calls)]),
    ]);
    const g = groups.find((x) => x.functionName === "formatStamp");
    expect(g).toBeDefined();
    expect(g!.occurrences).toHaveLength(3);
  });

  it("drops dissimilar occurrences from a group instead of tagging them along", () => {
    const calls = ["parseISO", "format", "padStart"];
    const groups = detectDuplicates([
      file("a/x.ts", [fn("formatStamp", calls)]),
      file("b/y.ts", [fn("formatStamp", calls)]),
      file("c/z.ts", [fn("formatStamp", calls)]),
      file("d/w.ts", [fn("formatStamp", ["totallyDifferent", "other"])]),
    ]);
    const g = groups.find((x) => x.functionName === "formatStamp");
    expect(g).toBeDefined();
    expect(g!.occurrences.map((o) => o.filePath)).not.toContain("d/w.ts");
  });

  it("ignores tiny idiomatic handlers (short span or <2 calls)", () => {
    const groups = detectDuplicates([
      file("a/x.ts", [fn("onDragStart", ["setData"], { span: 3 })]),
      file("b/y.ts", [fn("onDragStart", ["setData"], { span: 3 })]),
      file("c/z.ts", [fn("onDragStart", ["setData"], { span: 3 })]),
    ]);
    expect(groups).toHaveLength(0);
  });

  it("excludes test files entirely (mock factories repeat by design)", () => {
    const calls = ["createTraining", "withDefaults", "freeze"];
    const groups = detectDuplicates([
      file("a/Training.spec.ts", [fn("createMockTraining", calls)]),
      file("b/PlayerList.spec.ts", [fn("createMockTraining", calls)]),
      file("c/useAssign.spec.ts", [fn("createMockTraining", calls)]),
      file("tests/helpers.ts", [fn("createMockTraining", calls)]),
    ]);
    expect(groups).toHaveLength(0);
  });

  it("excludes minified/bundled files (a webpack bundle duplicates its own sources — pit-stop FP)", () => {
    const calls = ["parseISO", "format", "padStart"];
    const bundled = file("public/js/app.js", [fn("formatStamp", calls)]);
    (bundled as { minified?: boolean }).minified = true;
    const groups = detectDuplicates([
      bundled,
      file("resources/js/util/date.ts", [fn("formatStamp", calls)]),
      file("resources/js/other/stamp.ts", [fn("formatStamp", calls)]),
    ]);
    // Without the bundle only 2 authored occurrences remain — below the
    // 3-file bar for a name-based group.
    expect(groups.filter((g) => g.kind === "name-based")).toHaveLength(0);
  });
});

describe("detectDuplicates — structural", () => {
  it("still finds cross-file structural clones under different names", () => {
    const calls = ["fetchRows", "mapRow", "sortBy", "renderTable"];
    const groups = detectDuplicates([
      file("a/x.ts", [fn("buildPlayerTable", calls, { span: 12, params: 2 })]),
      file("b/y.ts", [fn("buildCarTable", calls, { span: 13, params: 2 })]),
    ]);
    expect(groups.some((g) => g.kind === "structural")).toBe(true);
  });
});

describe("detectDuplicates — structural duplicates by shape", () => {
  it("finds the copy written for another entity, whose every call name differs (real-repo case)", () => {
    const groups = detectDuplicates([
      file("store/clubs.ts", [fn("getPlayers", ["commit", "ClubsAPI.getPlayers", "commit", "camelcaseKeys", "throwErrorMessage"])]),
      file("store/leagues.ts", [fn("getMatches", ["commit", "LeaguesAPI.getMatches", "commit", "camelcaseKeys", "throwErrorMessage"])]),
    ]);
    const g = groups.find((x) => x.kind === "structural");
    expect(g?.functionName).toBe("getPlayers, getMatches");
    expect(g?.occurrences.map((o) => o.similarity)).toEqual([100, 100]);
  });

  it("counts the callbacks a hook writes in place and hands on as its own calls (mutation hooks)", () => {
    // `useSaveClub` hands `<useMutation:mutationFn@8>` on; the calls of the callback are the hook's shape.
    const hook = (name: string, held: string, api: string, line: number) => [
      { ...fn(name, ["useQueryClient", "useMutation"], { line, span: 9 }), calls: [
        { name: "useQueryClient", kind: "cross-file" },
        { name: "useMutation", kind: "cross-file" },
        { name: held, kind: "internal", passed: "argument" },
        { name: "client.invalidateQueries", kind: "cross-file" },
      ] },
      { ...fn(held, [], { line: line + 2, span: 2 }), calls: [{ name: api, kind: "cross-file" }, { name: "toast", kind: "cross-file" }] },
    ];
    const groups = detectDuplicates([
      file("queries/clubs.ts", hook("useSaveClub", "<useMutation:mutationFn@8>", "ClubsAPI.save", 5)),
      file("queries/players.ts", hook("useSavePlayer", "<useMutation:mutationFn@9>", "PlayersAPI.save", 6)),
    ]);
    expect(groups.find((x) => x.kind === "structural")?.functionName).toBe("useSaveClub, useSavePlayer");
  });

  it("does not pair functions whose shared calls are only builtin members", () => {
    const groups = detectDuplicates([
      file("kit/colours.ts", [fn("kitKind", ["[HOME, AWAY].includes", "[THIRD].includes"])]),
      file("match/events.ts", [fn("shouldNotify", ["Object.keys(changes).includes", "Object.keys(x).includes"])]),
    ]);
    expect(groups.filter((x) => x.kind === "structural")).toHaveLength(0);
  });

  it("does not pair functions whose calls into code differ in what they do", () => {
    const groups = detectDuplicates([
      file("club/transfer.ts", [fn("signPlayer", ["validateContract", "ClubsAPI.register", "notifyAgent"])]),
      file("match/report.ts", [fn("publishReport", ["renderReport", "MatchesAPI.upload", "emailReferee"])]),
    ]);
    expect(groups.filter((x) => x.kind === "structural")).toHaveLength(0);
  });
});

describe("detectDuplicates — a file's <setup>", () => {
  it("never groups the <setup> of three pages that bind a controller and make alike calls", () => {
    const calls = ["clubs", "players", "canEdit"];
    const setup = () => ({ ...fn("<setup>", calls), decorators: [] as string[], markers: ["Controller(ClubController)"] });
    const groups = detectDuplicates([
      file("pages/ClubList.page", [setup()]),
      file("pages/ClubEdit.page", [setup()]),
      file("pages/ClubView.page", [setup()]),
    ]);
    expect(groups.filter((g) => g.functionName === "<setup>")).toHaveLength(0);
  });
});

describe("detectDuplicates — several sets of copies in one outline", () => {
  const goal = ["readSheet", "parseGoal", "publishGoal"];
  const engine = ["openBonnet", "measureOil", "closeBonnet"];
  const copyOf = (calls: string[], filePath: string, name: string) => file(filePath, [fn(name, calls)]);
  const unlike = copyOf(["bookPitch", "invoiceClub", "mailReferee"], "a/booking.ts", "bookFriendly");
  const copies = [copyOf(goal, "b/first.ts", "sendFirst"), copyOf(goal, "c/second.ts", "sendSecond")];
  const found = (analyses: FileAnalysis[]) =>
    detectDuplicates(analyses).filter((g) => g.kind === "structural").map((g) => g.occurrences.map((o) => o.filePath).sort());

  it("finds two copies behind, between and before a function that is like neither", () => {
    const pair = [["b/first.ts", "c/second.ts"]];
    expect(found([unlike, ...copies])).toEqual(pair);
    expect(found([copies[0]!, unlike, copies[1]!])).toEqual(pair);
    expect(found([...copies, unlike])).toEqual(pair);
  });

  it("says each set for itself, also where both have the same name", () => {
    const analyses = [...copies, copyOf(engine, "d/check.ts", "inspect"), copyOf(engine, "e/check.ts", "inspect")];
    expect(found(analyses)).toEqual([["b/first.ts", "c/second.ts"], ["d/check.ts", "e/check.ts"]]);
    const namesakes = [copyOf(goal, "b/first.ts", "load"), copyOf(goal, "c/second.ts", "load"), copyOf(engine, "d/check.ts", "load"), copyOf(engine, "e/check.ts", "load")];
    expect(found(namesakes)).toEqual([["b/first.ts", "c/second.ts"], ["d/check.ts", "e/check.ts"]]);
  });

  it("does not say by its outline what is found by its name", () => {
    const calls = ["parseISO", "format", "padStart"];
    const groups = detectDuplicates([unlike, ...["b/x.ts", "c/y.ts", "d/z.ts"].map((path) => copyOf(calls, path, "formatKickOff"))]);
    expect(groups.map((g) => g.kind)).toEqual(["name-based"]);
  });

  it("finds nothing in a large generated group whose functions call different things", () => {
    const word = (n: number) => [...String(n)].map((digit) => "abcdefghij"[Number(digit)]).join("");
    expect(found(Array.from({ length: 400 }, (_, i) => copyOf([`kick${word(i)}`, `pass${word(i)}`, `save${word(i)}`], `gen/${i}.ts`, `play${word(i)}`)))).toEqual([]);
  });
});
