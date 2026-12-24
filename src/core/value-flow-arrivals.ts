/**
 * Which of the functions a value-flow cell holds can really be in it.
 *
 * The solver does not tell the calls of one function apart: `wrap(view)` in two tests makes the result of each call hold
 * both `view`s, for `wrap` returns its parameter. The question is asked on the finished graph: a walk back from the cell
 * that remembers which call each result came out of, and enters a parameter of that callee through the arguments of
 * that very call only. What was stored where a later run still finds it may come from any call, so there it forgets them.
 */

/** An edge of the graph. `callee` (as `FlowGraph.ownerOf` spells it) and `site` where a call makes it: an argument, or (`result`) what comes back. */
export interface FlowStep { from: number; to: number; callee?: string; site?: string; result?: true }

export interface FlowGraph {
  steps: readonly FlowStep[];
  /** The functions written into a cell by name. */
  seeds: ReadonlyMap<number, readonly number[]>;
  /** What a cell holds in the end. */
  held: (cell: number) => ReadonlySet<number> | undefined;
  /** The function whose local, parameter or result a cell is; undefined for a field or a module name, which any call may have written. */
  ownerOf: (cell: number) => string | undefined;
  /**
   * Whether a cell of a function is storage that outlives the run: a static local, what a parameter refers to (a member, an
   * element, a by-reference parameter itself). "maybe" for a member of a local, which holds an object of this run or an older one.
   */
  outlives: (cell: number) => "yes" | "maybe" | undefined;
  /** The file a cell belongs to, which pays for the walks its cells ask for. */
  fileOf: (cell: number) => string;
}

/** A call the walk went into from behind: `callee`'s result, read at `site`. */
interface OpenCall { callee: string; site: string }

/** Open calls remembered at most (a wrapper that calls itself passes any number); an older one is forgotten, and a forgotten call refuses nothing. */
const DEPTH = 4;
/** Places visited at most per cell asked about, and for all the cells of one file: a tangled file never costs another its answers. */
const PLACES = 20_000;
const PLACES_PER_FILE = 200_000;

/**
 * The question for one solve: of the functions `wanted`, those that reach `cell`; null where the walk is too long to say.
 * `maybe`: also those that do only when a local's object is older than the run.
 */
export function arrivals(graph: FlowGraph): (cell: number, wanted: ReadonlySet<number>, maybe?: boolean) => ReadonlySet<number> | null {
  /** The edges into each cell: `every` one, and by site those no other call may be entered through (`rest` for the others). */
  interface Into { every: FlowStep[]; rest: FlowStep[]; arguments: Map<string, FlowStep[]> }
  let into: Map<number, Into> | undefined;
  const spent = new Map<string, number>();

  /** The open calls that still say something at a cell: up to the run it belongs to, which is then the last. Any run of a closure may have written a variable of the function around it. */
  const standing = (open: readonly OpenCall[], cell: number): readonly OpenCall[] => {
    if (open.length === 0) return open;
    const owner = graph.ownerOf(cell);
    let end = open.length;
    while (end > 0 && open[end - 1]!.callee !== owner) end--;
    return end === open.length ? open : open.slice(0, end);
  };

  return (cell, wanted, maybe = false) => {
    if (!into) {
      into = new Map();
      for (const s of graph.steps) {
        const cellInto = into.get(s.to) ?? into.set(s.to, { every: [], rest: [], arguments: new Map() }).get(s.to)!;
        cellInto.every.push(s);
        if (s.site === undefined || s.result) cellInto.rest.push(s);
        else (cellInto.arguments.get(s.site) ?? cellInto.arguments.set(s.site, []).get(s.site)!).push(s);
      }
    }
    const found = new Set<number>();
    const seen = new Set<string>();
    const queue: Array<{ cell: number; open: readonly OpenCall[] }> = [];
    const visit = (at: number, calls: readonly OpenCall[]): void => {
      const open = standing(calls, at);
      const key = [at, ...open.flatMap((o) => [o.callee, o.site])].join("\0");
      if (seen.has(key)) return;
      seen.add(key);
      queue.push({ cell: at, open });
    };
    visit(cell, []);
    const file = graph.fileOf(cell);
    const before = spent.get(file) ?? 0;
    for (let i = 0; i < queue.length && found.size < wanted.size; i++) {
      if (i >= PLACES || before + i >= PLACES_PER_FILE) { spent.set(file, before + i); return null; }
      const { cell: at, open } = queue[i]!;
      for (const t of graph.seeds.get(at) ?? []) if (wanted.has(t)) found.add(t);
      const steps = into.get(at);
      if (!steps) continue;
      // Out of a run whose call is known, a parameter leads to the arguments of that call only.
      const run = open[open.length - 1];
      // What the function itself stores in storage that outlives the run may be an earlier run's; what the call hands in is this call's.
      const lasting = graph.outlives(at);
      const storing = lasting === "yes" || (maybe && lasting === "maybe") ? [] : open;
      for (const step of run ? [...steps.rest, ...(steps.arguments.get(run.site) ?? [])] : steps.every) {
        const held = graph.held(step.from);
        if (!held || ![...held].some((t) => wanted.has(t) && !found.has(t))) continue;
        visit(step.from, step.callee === undefined ? storing : step.result ? [...storing, { callee: step.callee, site: step.site! }].slice(-DEPTH) : open.slice(0, -1));
      }
    }
    spent.set(file, before + queue.length);
    return found;
  };
}
