import { beforeAll, describe, expect, it } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { oldStyleParams } from "./old-style-params.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["c"]);
});

/** What the patterns read, as for a file the grammar refuses. */
const functions = (text: string) => (extractWithRegex(text, "match/match.c", "c") as FileAnalysis).functions;
const shape = (text: string) => functions(text).map((f) => `${f.name}:${f.line}-${f.endLine} (${f.params.map((p) => `${p.type ?? "?"} ${p.name}`).join(", ")}) ${f.calls.map((c) => c.name).join(" ")}`.trim());

describe("old-style definitions the patterns read", () => {
  it("reads a head whose parameters are declared between it and the body (real-repo FP)", () => {
    const text = `BOOL FAR PASCAL LineupDlg(hDlg, message, wParam, lParam)
HWND     hDlg;
unsigned message;
WORD     wParam;
LONG     lParam;
{
    if (message == 1) {
        fillBench(hDlg);
    }
    return pickClub(hDlg, wParam);
}

static CLUB *find(club, seat, row)
    register CLUB *club;   /* the one; picked { early */
    int seat, row[4];
/* effects: finds the seat.
 * It never fails.
 */
{
    return seatOf(club, seat);
}

main(argc, argv)
int argc;
char **argv;
{
    LineupDlg(argc);
}
`;
    expect(shape(text)).toEqual([
      "LineupDlg:1-11 (HWND hDlg, unsigned message, WORD wParam, LONG lParam) fillBench pickClub",
      "find:13-21 (CLUB club, int seat, int row) seatOf",
      "main:23-28 (int argc, char argv) LineupDlg",
    ]);
  });

  it("reads a list over several lines, a return type above the name and a function parameter", () => {
    const text = `LEAGUE PASCAL
swap(home,
     away, rate)
CLUB home, *away;
int (*rate)();
{
    play(home);
}
`;
    expect(shape(text)).toEqual(["swap:2-8 (CLUB home, CLUB away, int (*rate)() rate) play"]);
  });

  it("reads a function pointer with several parameters, and register alone as no type", () => {
    expect(shape("int pick(club, cmp)\nCLUB *club;\nint (*cmp)(CLUB *, CLUB *);\n{\n    return seatOf(club);\n}\n")).toEqual([
      "pick:1-6 (CLUB club, int (*cmp)(CLUB *, CLUB *) cmp) seatOf",
    ]);
    expect(shape("int pick(club, seat)\nregister club, seat;\n{\n    return seat;\n}\n")).toEqual(["pick:1-5 (? club, ? seat)"]);
    expect(shape("int pick(club)\nregister club;\n{\n    return club;\n}\n")).toEqual(["pick:1-5 (? club)"]);
  });

  it("reads a list that ends in an ellipsis", () => {
    expect(shape("int pick(club, seat, ...)\nCLUB *club;\nint seat;\n{\n    return seatOf(club);\n}\n")).toEqual(["pick:1-6 (CLUB club, int seat, ? ...) seatOf"]);
  });

  it("reads one function where a conditional writes its head twice (real-repo FP)", () => {
    const text = `#ifdef INDOOR
int pick(club, seat, roof)
#else
int pick(club, seat)
#endif
register CLUB *club;
int seat;
#ifdef INDOOR
char roof;
#endif
{
    return seatOf(club);
}
`;
    // The grammar reads the first head; its parameters are found behind the second.
    expect(oldStyleParams(text.split("\n"), 1, "pick", (t) => ({ name: t.split(/\W/).pop()!, type: t, defaultValue: null }))?.map((p) => p.type)).toEqual(["CLUB *club", "int seat", "char roof"]);
    expect(shape(text)).toEqual(["pick:4-13 (CLUB club, int seat) seatOf"]);
  });

  it("reads parameters declared behind a conditional", () => {
    const text = `int pick(club, seat)
CLUB *club;
#ifdef INDOOR
int seat;
#else
long seat;
#endif
{
    return seatOf(club);
}
`;
    expect(shape(text)[0]).toMatch(/^pick:1-10 /);
  });

  it("takes no call, macro or prototype for one", () => {
    const names = (text: string) => functions(text).map((f) => f.name);
    // A call or a macro at the start of a line, then declarations and a block.
    expect(names("int tour(void)\n{\nkick(ball)\nCLUB club;\n{\n    run(club);\n}\n}\n")).toEqual(["tour"]);
    expect(names("DECLARE_CLUB(rovers)\nstatic int goals;\nint tour(void)\n{\n    return goals;\n}\n")).toEqual(["tour"]);
    expect(names("DECLARE_CLUB(rovers)\nstatic int goals;\n{\n    run(goals);\n}\n")).toEqual([]);
    // A prototype, declarations and another function.
    expect(names("int pick(club);\nCLUB *club;\nint tour(seat)\nint seat;\n{\n    return seat;\n}\n")).toEqual(["tour"]);
    expect(names("int pick(club) UNUSED;\nCLUB *club;\nint tour(int seat)\n{\n    return seat;\n}\n")).toEqual(["tour"]);
    // A call of a function that is defined further down.
    expect(names("int tour(int seat)\n{\npick(club, seat);\n  pick(club, seat);\n}\nint pick(club, seat)\nCLUB *club;\nint seat;\n{\n    return seat;\n}\n")).toEqual(["tour", "pick"]);
    // A macro call, statements that end in its argument, and a block.
    for (const statement of ["return seat;", "goto seat;", "total = seat;", "total += *seat;", "cup.seat = seat;"]) {
      expect(names(`int tour(int seat)\n{\nCHECK_SEAT(seat)\n  ${statement}\n  {\n    run(seat);\n  }\n}\n`), statement).toEqual(["tour"]);
    }
    // Names declared, then a table and no body.
    expect(names("LINEUP(home)\nCLUB home = {\n    1, 2\n};\n")).toEqual([]);
    expect(names("LINEUP(home)\nstruct club home;\nstruct club\n{\n    int seat;\n};\n")).toEqual([]);
    // A definition whose missing parenthesis swallows the next head.
    expect(names("LINEUP(home)\nint home;\nint away()\n{\n    run();\n}\n")).toEqual(["away"]);
  });
});
