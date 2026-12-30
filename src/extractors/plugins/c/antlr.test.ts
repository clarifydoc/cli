import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { globSync } from "tinyglobby";
import { readC } from "./antlr.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import "../../registry.js";

const shape = (source: string) => {
  const parsed = readC(source);
  return { errors: parsed.syntaxErrors, functions: parsed.functions.map((f) => [f.name, f.line, f.endLine, f.calls.map((c) => c.name)]) };
};

describe("C through ANTLR", () => {
  it("reads types no header declares from how the file uses them", () => {
    const source = `static club_t *find_club(league_t *league, int id) {
  squad_t squad = league->squads[id];
  player_t *captain = (player_t *) pick(squad, 0);
  return lookup(league->clubs, captain->club_id);
}
`;
    expect(shape(source)).toEqual({ errors: 0, functions: [["find_club", 1, 5, ["pick", "lookup"]]] });
  });

  it("names calls as the patterns do: a member path, a member after -> as after .", () => {
    const source = "void kickoff(struct match *m) {\n  m->ops->whistle(m);\n  m->ref.signal(1);\n  start(m);\n}\n";
    expect(shape(source).functions).toEqual([["kickoff", 1, 5, ["ops.whistle", "ref.signal", "start"]]]);
  });

  it("names a member after -> on a receiver no name spells alone", () => {
    const source = "void kickoff(struct match **ms, int i) {\n  ms[i]->whistle(1);\n  find(ms)->wave(2);\n}\n";
    expect(shape(source).functions).toEqual([["kickoff", 1, 4, ["whistle", "find().wave", "find"]]]);
  });

  it("reads a loop macro as a call of the function around it, never a function of its own (real-repo FP)", () => {
    const source = "void rate_squad(struct squad *s) {\n  struct player *p;\n  for_each_player(p, s) {\n    rate(p);\n  }\n}\n";
    expect(shape(source).functions).toEqual([["rate_squad", 1, 6, ["for_each_player", "rate"]]]);
  });

  it("names the calls in a macro's arguments and in its block argument", () => {
    const source = `void check_goals(struct match *m) {
  expect_cond("goals", count_goals(m) > 0)
  for_each_car(garage, {
    wash(car);
  });
  close_match(m);
}
`;
    expect(shape(source).functions).toEqual([["check_goals", 1, 7, ["expect_cond", "count_goals", "for_each_car", "wash", "close_match"]]]);
  });

  it("reads a statement macro before a call as no declaration of it (real-repo FP)", () => {
    const source = "void service(struct car *car) {\n  IGNORE_DEPRECATION(\n    old_setup(car);\n  )\n  start_engine(car);\n}\n";
    expect(shape(source).functions).toEqual([["service", 1, 6, ["IGNORE_DEPRECATION", "old_setup", "start_engine"]]]);
  });

  it("counts the calls of a #define written inside a function", () => {
    const source = "void race(struct car *car) {\n#define LAP(n) \\\n  total += lap_time(car, n)\n  LAP(1);\n}\n";
    expect(shape(source).functions).toEqual([["race", 1, 5, ["lap_time", "LAP"]]]);
  });

  it("leaves out code no compiler sees", () => {
    const source = "#ifdef __cplusplus\nextern \"C\" {\n#endif\nint score(void) {\n#if 0\n  legacy_score();\n#endif\n  return tally();\n}\n";
    expect(shape(source).functions).toEqual([["score", 4, 9, ["tally"]]]);
  });

  it("reads one function where each platform writes its header, and what the other branches define and call", () => {
    const source = `#if defined(_WIN32)
int start_engine(HANDLE ignition) {
#else
int start_engine(int ignition) {
#endif
#if defined(_WIN32)
  return win_start(ignition);
#else
  return posix_start(ignition);
#endif
}
#ifdef _WIN32
static int wake_pit(void) { return pipe_wake(); }
#else
static int wake_pit(void) { return eventfd_wake(); }
static int open_pit(void) { return pit_open(); }
#endif
`;
    expect(shape(source)).toEqual({
      errors: 0,
      functions: [
        ["start_engine", 2, 11, ["win_start", "posix_start"]],
        ["wake_pit", 13, 13, ["pipe_wake"]],
        ["wake_pit", 15, 15, ["eventfd_wake"]],
        ["open_pit", 16, 16, ["pit_open"]],
      ],
    });
  });

  it("reads macros joined to string literals, and counts the ones called", () => {
    const source = 'static char banner[] = "Stadium: " VERSION CRLF;\nvoid greet(void) {\n  say("x" QUOTE(GATE) ".y", 1);\n}\n';
    expect(shape(source)).toEqual({ errors: 0, functions: [["greet", 2, 4, ["say", "QUOTE"]]] });
  });

  it("reads calling conventions the file does not expand", () => {
    const source = "BOOL WINAPI open_gate(HANDLE h) { return lift(h); }\nvoid * api_cdecl format_score(char *f) { return render(f); }\ntypedef BOOL (WINAPI *gate_fn)(int);\n";
    expect(shape(source)).toEqual({ errors: 0, functions: [["open_gate", 1, 1, ["lift"]], ["format_score", 2, 2, ["render"]]] });
  });

  it("reads a macro defining a function as a function of its name, and a macro ending a file", () => {
    const source = "MATCH_TEST(kickoff) {\n  whistle();\n}\nYY_DECL {\n  scan();\n}\nDEFINE_WATCHER(idle, IDLE)\n";
    expect(shape(source)).toEqual({ errors: 0, functions: [["MATCH_TEST", 1, 3, ["whistle"]], ["YY_DECL", 4, 6, ["scan"]]] });
  });

  it("reads bare macros, statement macros with no `;`, and type arguments", () => {
    const source = `void play(int t) {
  PARSER_BEGIN
  *++top = next();
  PARSER_END
  switch (t) {
    TYPE_MAP(XX)
    default: return;
  }
  FRAME(1)
  FRAME(2)
  CONFIG(fill, const char *);
}
`;
    expect(shape(source)).toEqual({ errors: 0, functions: [["play", 1, 12, ["next", "TYPE_MAP", "FRAME", "CONFIG"]]] });
  });

  it("reads lowercase macros by where they stand: types, attributes after a declarator, file-scope generators", () => {
    const source = `struct squad { list_elm(player_t) link; tree_node(player_t) node; SQUAD_HEADER; COMPAT_BEGIN(5) COMPAT_END };
typedef list_head(player_t) bench_t;
extern const char chants[] attribute_hidden;
static int rank(int n) internal_function;
void *(*copy_kit)(kit *k, const void *badge __stored_badge);
typedef int lineup_fn(int argc, char **argv);
heap_gen(, squad_heap, squad_t, link, squad_cmp)
weak_alias (__rank, rank)
int pick(int argv) { return argv[0] + rank(1); }
`;
    expect(shape(source)).toEqual({ errors: 0, functions: [["pick", 9, 9, ["rank"]]] });
  });

  it("reads enum macros, asm strings joined to macros, calling conventions and SEH blocks", () => {
    const source = `enum gear { GEAR_MAP(XX) GEAR_MAX = 1 };
enum { FIRST, CUP_A DEPRECATED(8.3, "") = 3, LAST };
typedef int (WINAPI *start_fn)(int engine);
static inline int lock(int *l) {
  __asm__ volatile (SMP_LOCK "cmpxchgl %3, %1;" "sete %0;" : "=a" (res) : "m" (*l));
  if (__builtin_available(macOS 10.12, *)) { tune(l); }
  __try { ignite(l); __leave; } __finally { cool(l); }
  return res;
}
static int test_garage(void) {
  TEST_BEGIN
  fail_unless(open_garage() == 0, "opens");
  size_t bays SILENCE_INIT(0);
  return bays;
}
`;
    expect(shape(source)).toEqual({ errors: 0, functions: [["lock", 4, 9, ["tune", "ignite", "cool"]], ["test_garage", 10, 15, ["fail_unless", "open_garage"]]] });
  });

  it("counts a syntax error and reads nothing more of the file, so core keeps the patterns' reading", () => {
    expect(shape("int f(void) { return (1; }\n")).toEqual({ errors: 1, functions: [] });
  });
});

describe("C function tables", () => {
  const source = `static void on_kickoff(int t) { start(t); }
static void on_goal(int t) { score(t); }
struct handler { const char *name; void (*fn)(int); };
struct hooks { void (*on_goal)(int); void (*on_whistle)(int); };
static const struct handler handlers[] = {
  { "kickoff", on_kickoff },
  { "goal", &on_goal },
};
static struct hooks hooks = { .on_goal = on_goal, .on_whistle = whistle_all };
int limit = max_goals;
`;
  it("hands the entries of a file-scope table and its designated members to the file's <setup> as passed names", () => {
    const parsed = readC(source);
    expect(parsed.topLevelCalls.map((c) => [c.name, c.passed])).toEqual([
      ["on_kickoff", "argument"], ["on_goal", "argument"], ["on_goal", "argument"], ["whistle_all", "argument"],
    ]);
    const setup = extractWithRegex(source, "match.c", "c", undefined, parsed).functions.find((f) => f.name === "<setup>");
    expect(setup?.calls.map((c) => c.name)).toEqual(["on_kickoff", "on_goal", "on_goal", "whistle_all"]);
  });

  it("makes no <setup> without a parsed reading, and none for a file with no table", () => {
    expect(extractWithRegex(source, "match.c", "c").functions.some((f) => f.name === "<setup>")).toBe(false);
    const plain = "int total(int a) { return add(a, 1); }\n";
    expect(extractWithRegex(plain, "t.c", "c", undefined, readC(plain)).functions.some((f) => f.name === "<setup>")).toBe(false);
  });
});

describe("C: ANTLR and the patterns agree on the fixtures", () => {
  const root = resolve(__dirname, "../../../..");
  // Headers are the C++ plugin's. The patterns read no old-style definition (`kick(ball) BALL ball; {`).
  const files = globSync("test-fixtures/**/*.c", { cwd: root }).filter((file) => !file.replace(/\\/g, "/").endsWith("/shirts/shirts.c"));

  it("found fixture sources", () => expect(files.length).toBeGreaterThan(0));

  for (const rel of files) {
    it(`reads ${rel} as the patterns do`, () => {
      const src = readFileSync(resolve(root, rel), "utf-8");
      const parsed = readC(src);
      expect(parsed.syntaxErrors).toBe(0);
      const read = (a: ReturnType<typeof extractWithRegex>) => a.functions.map((f) => ({ name: f.name, line: f.line, calls: f.calls.map((c) => c.name) }));
      const fromParser = read(extractWithRegex(src, rel, "c", undefined, parsed));
      // A loop macro (`for_each_player(repo, p) {`) is a call to the parser and a function to the patterns.
      const called = new Set(fromParser.flatMap((f) => f.calls));
      const defined = new Set(fromParser.map((f) => f.name));
      expect(fromParser).toEqual(read(extractWithRegex(src, rel, "c")).filter((f) => defined.has(f.name) || !called.has(f.name)));
    });
  }
});
