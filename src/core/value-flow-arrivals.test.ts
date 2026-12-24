import { describe, it, expect } from "vitest";
import { arrivals, type FlowStep } from "./value-flow-arrivals.js";

/** What reaches a cell of a graph written as `fn.name` cells, where every cell holds both functions (1 and 2), as the solver reads it. */
function ask(cell: string, steps: Array<[from: string, to: string, call?: [callee: string, site: string, result?: true]]>, seeds: Record<string, number>, maybe = false): number[] | null {
  const names: string[] = [];
  const id = (name: string): number => (names.includes(name) ? names.indexOf(name) : names.push(name) - 1);
  const graph: FlowStep[] = steps.map(([from, to, call]) => ({ from: id(from), to: id(to), ...(call ? { callee: call[0], site: call[1], ...(call[2] ? { result: call[2] } : {}) } : {}) }));
  const held = new Set([1, 2]);
  const answer = arrivals({
    steps: graph,
    seeds: new Map(Object.entries(seeds).map(([name, t]) => [id(name), [t]])),
    held: () => held,
    ownerOf: (c) => (names[c]!.startsWith("field.") ? undefined : names[c]!.split(".")[0]),
    outlives: (c) => (names[c]!.includes("*") ? "yes" : names[c]!.includes("?") ? "maybe" : undefined),
    fileOf: () => "league",
  })(id(cell), held, maybe);
  return answer && [...answer].sort();
}
const RESULT = true as const;

describe("arrivals: a result is what this call was given", () => {
  // `const held = wrap(kick); held()` in `home` and in `away`; `wrap` returns its parameter.
  const wrap = (at: string): Array<[string, string, [string, string, true?]]> => [
    [`${at}.kick`, "wrap.cb", ["wrap", `${at}:wrap`]],
    ["wrap.result", `${at}.held`, ["wrap", `${at}:wrap`, RESULT]],
  ];
  const seeds = { "home.kick": 1, "away.kick": 2 };

  it("never the argument of another call", () => {
    const steps: Parameters<typeof ask>[1] = [["wrap.cb", "wrap.result"], ...wrap("home"), ...wrap("away")];
    expect(ask("home.held", steps, seeds)).toEqual([1]);
    expect(ask("away.held", steps, seeds)).toEqual([2]);
    expect(ask("wrap.cb", steps, seeds)).toEqual([1, 2]);
  });

  it("through a wrapper that calls another one", () => {
    const steps: Parameters<typeof ask>[1] = [
      ["inner.cb", "inner.result"], ["wrap.cb", "inner.cb", ["inner", "wrap:inner"]], ["inner.result", "wrap.result", ["inner", "wrap:inner", RESULT]],
      ...wrap("home"), ...wrap("away"),
    ];
    expect(ask("home.held", steps, seeds)).toEqual([1]);
  });

  it("a wrapper that calls itself goes past the calls it remembers, and refuses nothing", () => {
    const steps: Parameters<typeof ask>[1] = [
      ["wrap.cb", "wrap.cb", ["wrap", "wrap:wrap"]], ["wrap.result", "wrap.result", ["wrap", "wrap:wrap", RESULT]], ["wrap.cb", "wrap.result"],
      ...wrap("home"), ...wrap("away"),
    ];
    expect(ask("home.held", steps, seeds)).toEqual([1, 2]);
  });

  it("a field, and a variable of the function around the callee, hold what any call wrote", () => {
    // `set(cb) { store = cb } get() { return store }`: the two are called at different sites.
    for (const store of ["field.store", "board.store"]) {
      const steps: Parameters<typeof ask>[1] = [
        ["home.kick", "wrap.cb", ["wrap", "home:wrap:1"]], ["away.kick", "wrap.cb", ["wrap", "away:wrap"]],
        ["wrap.cb", store], [store, "wrap.result"], ["wrap.result", "home.held", ["wrap", "home:wrap:2", RESULT]],
      ];
      expect(ask("home.held", steps, seeds)).toEqual([1, 2]);
    }
  });

  it("storage of the callee that outlives its run holds what any call stored there, and only what this call handed in", () => {
    // `wrap(slot, cb) { const old = slot[0]; slot[0] = cb; return old }`, `*` marking the element cell.
    const stored: Parameters<typeof ask>[1] = [["wrap.cb", "wrap.slot*"], ["wrap.slot*", "wrap.result"], ...wrap("home"), ...wrap("away")];
    expect(ask("home.held", stored, seeds)).toEqual([1, 2]);
    // `wrap(slot) { return slot[0] }`: the elements are the argument's.
    const handed: Parameters<typeof ask>[1] = [["wrap.slot*", "wrap.result"], ...wrap("home"), ...wrap("away")]
      .map(([from, to, call]) => [from, to === "wrap.cb" ? "wrap.slot*" : to, call] as Parameters<typeof ask>[1][number]);
    expect(ask("home.held", handed, seeds)).toEqual([1]);
    // `slot[0] = make(cb)`: the same through the result of a call.
    const made: Parameters<typeof ask>[1] = [
      ["make.cb", "make.result"], ["wrap.cb", "make.cb", ["make", "wrap:make"]], ["make.result", "wrap.slot*", ["make", "wrap:make", RESULT]],
      ["wrap.slot*", "wrap.result"], ...wrap("home"), ...wrap("away"),
    ];
    expect(ask("home.held", made, seeds)).toEqual([1, 2]);
  });

  it("what an older run may have stored in a local's object arrives only when asked for", () => {
    // `wrap(cb) { const kit = …; kit.run = cb; return kit.run }`, `?` marking the member of the local.
    const steps: Parameters<typeof ask>[1] = [["wrap.cb", "wrap.kit?"], ["wrap.kit?", "wrap.result"], ...wrap("home"), ...wrap("away")];
    expect(ask("home.held", steps, seeds)).toEqual([1]);
    expect(ask("home.held", steps, seeds, true)).toEqual([1, 2]);
  });

  it("an argument that is a variable of the function around the caller forgets the caller's own call", () => {
    // `board` holds `store`; `shift(cb) { const old = wrap(store); store = cb; return old }`.
    const steps: Parameters<typeof ask>[1] = [
      ["home.kick", "shift.cb", ["shift", "home:shift:1"]], ["away.kick", "shift.cb", ["shift", "away:shift"]],
      ["shift.cb", "board.store"], ["board.store", "wrap.cb", ["wrap", "shift:wrap"]], ["wrap.cb", "wrap.result"],
      ["wrap.result", "shift.result", ["wrap", "shift:wrap", RESULT]], ["shift.result", "home.held", ["shift", "home:shift:2", RESULT]],
    ];
    expect(ask("home.held", steps, seeds)).toEqual([1, 2]);
  });

  it("past the calls it remembers it refuses nothing", () => {
    const steps: Parameters<typeof ask>[1] = [...wrap("home"), ...wrap("away")];
    const chain = ["wrap", "b", "c", "d", "e"];
    chain.forEach((f, i) => {
      const next = chain[i + 1];
      if (!next) steps.push([`${f}.cb`, `${f}.result`]);
      else steps.push([`${f}.cb`, `${next}.cb`, [next, `${f}:${next}`]], [`${next}.result`, `${f}.result`, [next, `${f}:${next}`, RESULT]]);
    });
    expect(ask("home.held", steps, seeds)).toEqual([1, 2]);
  });

  it("says nothing where the walk is too long", () => {
    const held = new Set([1]);
    const steps = Array.from({ length: 20_001 }, (_, i) => ({ from: i + 1, to: i }));
    const answer = arrivals({ steps, seeds: new Map(), held: () => held, ownerOf: () => "home", outlives: () => undefined, fileOf: () => "league" });
    expect(answer(0, held)).toBeNull();
  });

  it("a file that used up its places costs another file nothing", () => {
    const steps = Array.from({ length: 19_000 }, (_, i) => ({ from: i + 1, to: i }));
    const held = new Set([1]);
    const answer = arrivals({ steps, seeds: new Map([[19_000, [1]]]), held: () => held, ownerOf: () => "home", outlives: () => undefined, fileOf: (c) => (c === 18_999 ? "plain" : "tangled") });
    for (let i = 0; i < 10; i++) expect(answer(i, held)).toEqual(held);
    expect(answer(10, held)).toBeNull();
    expect(answer(18_999, held)).toEqual(held);
  });
});
