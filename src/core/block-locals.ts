import type { CallInfo, FunctionInfo } from "../types/analysis.js";

type Local = NonNullable<FunctionInfo["localTypes"]>[number];

/** Whether a local of `fn` states the block it is declared in (`localTypes[].line`/`endLine`). */
export function statesBlocks(fn: FunctionInfo): boolean {
  return !!fn.localTypes?.some((l) => l.line !== undefined || l.endLine !== undefined);
}

/**
 * The locals a call on `line` sees: those whose block holds the line and those stating none, save one a visible block
 * declares again (a loop variable of the whole function beside `case Club club:`): the inner declaration is the name there.
 */
export function visibleLocals(locals: readonly Local[], line: number): Local[] {
  const visible = locals.filter((l) => (l.line === undefined || l.line <= line) && (l.endLine === undefined || line <= l.endLine));
  const inner = new Set(visible.filter((l) => l.endLine !== undefined).map((l) => l.name));
  return inner.size === 0 ? visible : visible.filter((l) => l.line !== undefined || l.endLine !== undefined || !inner.has(l.name));
}

/** `fn` with only the locals a call on `line` sees; `fn` itself where that is all of them. */
export function readAtLine<F extends FunctionInfo>(fn: F, line: number): F {
  const locals = fn.localTypes;
  if (!locals) return fn;
  const visible = visibleLocals(locals, line);
  return visible.length === locals.length ? fn : { ...fn, localTypes: visible };
}

/** The calls of one function that see the same locals. */
export interface BlockReading {
  /** The function with only the locals those calls see; its `calls` stay whole, so an initializer elsewhere is still found. */
  fn: FunctionInfo;
  calls: CallInfo[];
}

/**
 * `fn` read block by block, for a pass that types a receiver by its name in a map: a name declared again in a sibling
 * block is a different binding there, and one map over the function would hand every call the last one's type. The
 * readings follow the calls, a new one wherever the visible locals change; one where no local states a block, which is
 * nearly every function.
 */
export function blockReadings(fn: FunctionInfo): BlockReading[] {
  if (!statesBlocks(fn)) return [{ fn, calls: fn.calls }];
  const readings: BlockReading[] = [];
  for (const call of fn.calls) {
    const at = readAtLine(fn, call.line);
    const last = readings.at(-1);
    if (last && sameLocals(last.fn.localTypes!, at.localTypes!)) last.calls.push(call);
    else readings.push({ fn: at, calls: [call] });
  }
  return readings;
}

function sameLocals(a: readonly Local[], b: readonly Local[]): boolean {
  return a.length === b.length && a.every((l, i) => l === b[i]);
}
