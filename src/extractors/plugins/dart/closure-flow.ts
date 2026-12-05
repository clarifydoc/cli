import type { ClassInfo, FileAnalysis, FunctionInfo, ValueCell, ValueFlowFact } from "../../../types/analysis.js";

/**
 * A value that is only a callback name — `onTap`, `widget.onTap`, `onTap!` — closed by `,` `)` or the line's end, or
 * by the rest of a one-line wrapper that still runs it (`: null`, `?? () => …`, `?.call`, `as void Function()?`).
 */
export const BARE_CALLBACK = /^((?:widget\.)?([A-Za-z_$][\w$]*))!?\s*(?:,|\)|$|:\s*null\b|\?\?|\?\.call\b|\sas\s)/;

/**
 * Where the callback name stands in an event's value written as a one-line wrapper — `enabled ? onTap : null`,
 * `disabled ? null : onTap` (a plain condition) — as its offset in the value; -1 for any other value. The wrappers
 * that start with the name (`onTap ?? …`, `onTap?.call`, `onTap as …`) are `BARE_CALLBACK` itself.
 */
export function wrappedCallbackAt(value: string): number {
  const m = /^[\w.!=<>&|\s]+?\s\?\s*(?:null\s*:\s*)?((?:widget\.)?[A-Za-z_$][\w$]*)!?\s*(?:,|\)|$|:\s*null\b)/.exec(value);
  return m ? m[0].indexOf(m[1]!, m[0].indexOf("?")) : -1;
}

/** The widget events whose closures and callbacks get a pseudo-function (`<onTap@14>`). */
export const FLUTTER_EVENTS = "onPressed|onTap|onLongPress|onDoubleTap|onChanged|onSubmitted|onEditingComplete|onSaved|onSelected|onFieldSubmitted|onToggle|onRefresh|onDismissed";

/** A closure handler's pseudo-name: `<onPressed@218>`. */
const CLOSURE_NAME = /^<on\w+@\d+>$/;

/** The functions a closure can sit in: every class method, then the file's own functions (no closure, no `<setup>`), each with its class. */
function namedFunctions(analysis: FileAnalysis): Array<{ fn: FunctionInfo; cls: ClassInfo | null }> {
  const out: Array<{ fn: FunctionInfo; cls: ClassInfo | null }> = [];
  for (const cls of analysis.classes) for (const m of cls.methods) out.push({ fn: m, cls });
  for (const fn of analysis.functions) if (!CLOSURE_NAME.test(fn.name) && fn.name !== "<setup>") out.push({ fn, cls: null });
  return out;
}

/** The narrowest of `fns` that spans lines `from`..`to` (the first of equals), leaving out `exclude`. */
function smallestContaining(fns: readonly FunctionInfo[], from: number, to: number, exclude?: FunctionInfo): FunctionInfo | null {
  let best: FunctionInfo | null = null;
  for (const f of fns) {
    if (f === exclude || f.line > from || f.endLine < to) continue;
    if (!best || f.endLine - f.line < best.endLine - best.line) best = f;
  }
  return best;
}

/**
 * A closure handed to a widget event (`onPressed: () { onSave(club); }`, `onTap: () => widget.onSelect?.call(club)`,
 * `onLongPress: () => onLongPress!(club)`) is a pseudo-function of its own holding its calls — and so the parser's
 * `invoke` facts for those calls, which sit on the method around it, must also stand on the closure: the call it
 * makes runs whatever the parent passed to the callback field, and the name tiers must not take it for a function of
 * that name elsewhere. Each fact is copied from the innermost function that contains the closure, for the calls the
 * closure itself makes (at the closure's own line), and the closure is marked as written in that method's class so a
 * field cell (`this.onSave`, `widget.onSelect`) is the class's.
 *
 * A click handed the callback itself (`onTap: onTap`, `onTap: widget.onTap`) is such a closure that calls it: the
 * parser states no call for a bare name, so the function holds the call the plugin wrote for it and its `invoke` is
 * read from the widget argument at that line (`InkWell(onTap: onTap)` is an `arg` fact named `onTap` whose cell is the
 * field). Where no such argument is stated (the regex reader, a name that is no field) the call is dropped, so
 * the name tiers never take it for a function of that name elsewhere.
 */
export function closureValueFlow(lines: readonly string[], analysis: FileAnalysis): void {
  const closures = analysis.functions.filter((f) => CLOSURE_NAME.test(f.name) && f.calls.length > 0);
  if (closures.length === 0) return;
  const candidates = namedFunctions(analysis);
  for (const closure of closures) {
    let owner: { fn: FunctionInfo; cls: ClassInfo | null } | null = null;
    for (const c of candidates) {
      if (!c.fn.valueFlow?.length || c.fn.line > closure.line || c.fn.endLine < closure.endLine) continue;
      if (!owner || c.fn.endLine - c.fn.line < owner.fn.endLine - owner.fn.line) owner = c;
    }
    if (!owner) continue;
    const facts: ValueFlowFact[] = [];
    const bare = bareHandler(lines, closure);
    if (bare) {
      const event = /^<(\w+)@/.exec(closure.name)![1]!;
      // The reader hands a `widget.x` read to the argument through a temporary (`copy` into `$v`, then the `arg`): the cell is the read's.
      const cellOf = (c: ValueCell): ValueCell => {
        for (const f of owner!.fn.valueFlow!) if (f.kind === "copy" && !f.to.member && f.to.name === c.name && f.line === closure.line) return f.from;
        return c;
      };
      let arg: { cell: ValueCell; line: number } | undefined;
      for (const f of owner.fn.valueFlow!) {
        if (f.kind !== "arg" || f.name !== event || f.line > closure.line) continue;
        const cell = cellOf(f.from);
        if (cell.member === bare.member && (!arg || f.line >= arg.line)) arg = { cell, line: f.line };
      }
      if (arg) facts.push({ kind: "invoke", cell: arg.cell, call: bare.call, line: closure.line });
      else closure.calls = [];
    }
    for (const f of bare ? [] : owner.fn.valueFlow!) {
      if (f.kind !== "invoke") continue;
      const own = closure.calls.find((c) => c.name === f.call);
      if (own) facts.push({ ...f, line: own.line });
    }
    if (facts.length === 0) continue;
    closure.valueFlow = [...(closure.valueFlow ?? []), ...facts];
    if (owner.cls) closure.enclosingClass = owner.cls.name;
  }
}

/**
 * The callback a closure stands for when its event's value is only that name (`onTap: widget.onTap`), else null. The
 * call `flutterClosureFunctions` writes for such a value sits at the value's column, so the text from there is the
 * value itself; a call a written closure makes is followed by its arguments and never reads as a bare name.
 */
function bareHandler(lines: readonly string[], closure: FunctionInfo): { call: string; member: string } | null {
  const call = closure.calls.length === 1 ? closure.calls[0]! : null;
  if (!call || call.column === undefined || closure.endLine !== closure.line) return null;
  const bare = BARE_CALLBACK.exec((lines[closure.line - 1] ?? "").slice(call.column));
  return bare && bare[1] === call.name ? { call: call.name, member: bare[2]! } : null;
}

/**
 * A pop that hands a value back: `Navigator.of(ctx).pop(true)`, `Navigator.pop(ctx, choice)`, and a go_router-style
 * `context.pop(choice)` on a context named `context`, `ctx` or ending in `Context` (`sheetContext`).
 */
export const POP_WITH_VALUE = /\.of\([^()]*\)\s*\.pop\s*(?:<[^<>()]*>)?\(\s*[^\s)]|\bNavigator\.pop\s*(?:<[^<>()]*>)?\(\s*[^,()]+,\s*\S|\b(?:ctx|\w*[cC]ontext)\.pop\s*(?:<[^<>()]*>)?\(\s*[^\s)]/;
/** The statement that shows a dialog or sheet and waits for it: `final sure = await showAlertSheet<bool>(`, `await pushPage(`. */
const AWAITED_SHOW = /\bawait\s+[\w.!]*(?:show|push|open)\w*\s*(?:<[^<>()]*>)?\(/;

/**
 * A closure that pops with a value, written inside the call a method awaits (`final sure = await showSheet(… onTap: () =>
 * Navigator.of(context).pop(true) …)`), hands that value to the code after the call: a click on it goes on to what the
 * method does with the answer (`if (sure) await api.sell()`). The closure gets a call to that method — read like any
 * call of a closure to a method of its class, so reach walks from the click through the method's own calls. A pop with
 * no value (the answer is null, the method ignores it), a sheet nobody awaits, and a closure whose innermost enclosing
 * function is another closure or `build` (a widget's build never awaits) get none.
 */
export function dialogResultContinuations(lines: readonly string[], analysis: FileAnalysis): void {
  const closures = analysis.functions.filter((f) => CLOSURE_NAME.test(f.name));
  if (closures.length === 0) return;
  // A pop with a value is written with `.pop`: a file without one has no continuation to give.
  if (!lines.some((l) => l.includes(".pop"))) return;
  const all = [...namedFunctions(analysis).map((c) => c.fn), ...closures];
  for (const closure of closures) {
    const body = lines.slice(closure.line - 1, closure.endLine).join("\n");
    if (!POP_WITH_VALUE.test(body)) continue;
    // The innermost function that is not the closure itself.
    const enclosing = smallestContaining(all, closure.line, closure.endLine, closure);
    if (!enclosing || CLOSURE_NAME.test(enclosing.name) || enclosing.name === "build" || enclosing.name.includes(".")) continue;
    // The awaited statement: the nearest earlier line opening one, still unfinished where the closure starts.
    let awaitLine = -1;
    for (let i = closure.line - 2; i >= Math.max(enclosing.line - 1, closure.line - 90); i--) {
      const text = lines[i]!;
      const indent = text.length - text.trimStart().length;
      if (AWAITED_SHOW.test(text)) {
        const ended = lines.slice(i, closure.line - 1).some((l) => l.trimEnd().endsWith(";") && l.length - l.trimStart().length <= indent);
        if (!ended) awaitLine = i + 1;
        break;
      }
    }
    // Written in the method itself, not in another closure it holds.
    if (awaitLine < 0 || smallestContaining(all, awaitLine, awaitLine) !== enclosing) continue;
    if (closure.calls.some((c) => c.name === enclosing.name)) continue;
    closure.calls.push({ name: enclosing.name, kind: "internal", target: null, line: closure.line, column: 0, confidence: "INFERRED", linkAs: { strategy: "dialog-result", confidence: "INFERRED" } });
  }
}

/**
 * A click handed a method of a typed receiver (`onPressed: controller.sellCar`) is a pseudo-function holding that one
 * call, and the call is the receiver's only where the receiver is typed: the pseudo-function takes the parameters and
 * typed locals of the method around it, and its class (a field's type), so the linker resolves `controller.sellCar`
 * as it does the same call written in the method. An untyped receiver stays as the name tiers read it.
 */
export function receiverTearOffs(lines: readonly string[], analysis: FileAnalysis): void {
  const closures = analysis.functions.filter((f) => CLOSURE_NAME.test(f.name) && f.calls.length === 1 && f.endLine === f.line);
  if (closures.length === 0) return;
  const candidates = namedFunctions(analysis);
  for (const closure of closures) {
    const call = closure.calls[0]!;
    if (call.column === undefined || !TEAR_OFF_CALL.test(call.name) || !(lines[closure.line - 1] ?? "").slice(call.column).startsWith(call.name)) continue;
    let owner: { fn: FunctionInfo; cls: ClassInfo | null } | null = null;
    for (const c of candidates) {
      if (c.fn.line > closure.line || c.fn.endLine < closure.endLine) continue;
      if (!owner || c.fn.endLine - c.fn.line < owner.fn.endLine - owner.fn.line) owner = c;
    }
    if (!owner) continue;
    if (owner.fn.params.length > 0) closure.params = owner.fn.params;
    if (owner.fn.localTypes?.length) closure.localTypes = owner.fn.localTypes;
    if (owner.cls) closure.enclosingClass = owner.cls.name;
  }
}

const TEAR_OFF_CALL = /^_?[a-z]\w*\.[a-z_]\w*$/;
