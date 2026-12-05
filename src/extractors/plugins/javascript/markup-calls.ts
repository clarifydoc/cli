import type { CallInfo, FunctionInfo, InteractiveElementInfo } from "../../../types/analysis.js";

/** Single-file components whose template sits outside every script function. */
const SFC = /\.(?:vue|svelte)$/;
const CHAIN = /^[\w$]+(?:\.[\w$]+)*$/;
const CALLEE = /(?:^|[^\w$.])([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s*\(/g;
/** Not calls of project code: the emit a dispatch resolver joins, keywords, globals. */
const SKIP = /^(?:\$?emit|if|for|while|switch|return|function|typeof|await|new|void|console\..*|JSON\..*|Math\..*|Object\..*|Array\..*|String|Number|Boolean|alert|confirm|setTimeout|clearTimeout|parseInt|parseFloat)$/;

/** A callee the markup spells that may be project code: never a framework `$` member, except a child reached through `$refs`. */
const projectCallee = (name: string) => !SKIP.test(name) && (!name.startsWith("$") || name.startsWith("$refs."));

/** Whether an expression calls anything a project could define. */
export function projectCalleeIn(expr: string): boolean {
  for (const m of expr.matchAll(CALLEE)) if (projectCallee(m[1]!)) return true;
  return false;
}

/** A request a handler sends: `fetch(…)`, `$fetch(…)`, or a client's verb called with a URL (`axios.post("/clubs")`). */
const REQUEST_CALL = /(?<![\w$.])\$?fetch\s*\(|\.\s*(?:get|post|put|patch|delete|head|request)\s*\(\s*[`'"]/;

/** Whether `expr` holds a `;` outside strings and brackets: more than one statement, which `;(…);` cannot hold. */
function hasStatementBreak(expr: string): boolean {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const stop = expr.indexOf(ch, i + 1);
      if (stop < 0) return true;
      i = stop;
    } else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === ";" && depth === 0) return true;
  }
  return depth !== 0;
}

/**
 * A handler that sends a request in one statement: `withMarkupExpressions` keeps it as an expression (the data-source
 * reader sees the call), so `markupCalls` leaves it out rather than state its calls twice.
 */
export function sendsRequest(handler: string): boolean {
  return REQUEST_CALL.test(handler) && !hasStatementBreak(handler);
}

/** `editDialog?.open()` calls `editDialog.open`, as the chain is read everywhere else in markup. */
const plainChains = (handler: string) => handler.replace(/\?\.(?=[A-Za-z_$])/g, ".");

/**
 * What a Vue/Svelte template's handlers call: `@click="markAllRead"` names a
 * function (often one destructured from a composable, which nothing in the
 * script calls), `@save="store.actions.updateOne($event)"` calls one, and an
 * inline `(club) => { save(club); close() }` calls each callee it spells. JSX
 * handlers sit inside the component function already, so other files give none.
 */
export function markupCalls(elements: readonly InteractiveElementInfo[], filePath: string, declared?: ReadonlySet<string>): CallInfo[] {
  if (!SFC.test(filePath)) return [];
  const out: CallInfo[] = [];
  const seen = new Set<string>();
  const add = (name: string, line: number, scope?: InteractiveElementInfo["scope"]) => {
    if (!projectCallee(name) || seen.has(`${line}\0${name}`)) return;
    seen.add(`${line}\0${name}`);
    const head = name.split(".")[0]!;
    const bound = scope?.find((s) => s.name === head);
    // A scoped slot's parameter is the providing component's function (`slotFunctions`), never the component's own `save`.
    if (bound?.slot && head === name) return;
    // `a.action()` over an imported array: the member of whichever of its objects (`clubActions[].action`).
    if (bound?.elementOf && head !== name) name = `${bound.elementOf}[]${name.slice(head.length)}`;
    out.push({ name, kind: "internal", target: null, line, fromTemplate: true, ...(bound?.type && head !== name ? { receiverType: bound.type } : {}) });
  };
  for (const el of elements) {
    const handler = el.handler ? plainChains(el.handler.trim()) : undefined;
    // A function handed down as a prop, or bound to a child's event, is its own function (`markupFunctions`).
    if (!handler || isPropFunction(el) || isEventFunction(el, declared)) continue;
    const bare = handler.replace(/^(?:void|await)\s+/, "");
    if (CHAIN.test(bare)) {
      add(bare, el.line, el.scope);
      continue;
    }
    for (const m of handler.matchAll(CALLEE)) add(m[1]!, el.line, el.scope);
  }
  return out;
}

/** A function the markup hands a component as a prop (`:add="(club) => …"`). */
function isPropFunction(el: InteractiveElementInfo): boolean {
  return el.element === "custom" && !!el.component && el.event.startsWith(":");
}

/**
 * A child's event bound to anything but one of the file's own functions
 * (`@delete-one="unitActions.deleteOne"`, `@delete="actions.deleteOne($event)"`,
 * `@save="(club) => store.save(club)"`, `@save="saveItem"` destructured from a
 * composable): what the binding calls is a function of its own, which the emit
 * resolver joins the child's emit to. A handler naming a function the file
 * declares (`@save="onSave"`, `onSave($event)` — `declared`) is that function
 * already, and one that passes the event on (`$emit('save', car)`) is followed
 * up the parents.
 */
export function isEventFunction(el: InteractiveElementInfo, declared?: ReadonlySet<string>): boolean {
  if (el.element !== "custom" || !el.component || !el.event.startsWith("@") || !el.handler) return false;
  const handler = el.handler.trim();
  const bare = bareHandler(handler);
  if (bare && (!declared || declared.has(bare))) return false;
  return !REEMIT_HANDLER.test(handler) && eventCalls(handler).length > 0;
}

/** `onSave`, `onSave($event)`, `void onSave()`: a function called by its bare name. */
const BARE_HANDLER = /^(?:void\s+|await\s+)?([A-Za-z_$][\w$]*)\s*(\(.*\))?$/s;

/**
 * The function a handler calls by its bare name, and nothing else: `save(club)`, but not
 * `save(); close()` or `save(a) && close()`, whose parentheses only open and close the text.
 */
function bareHandler(handler: string): string | undefined {
  const m = BARE_HANDLER.exec(handler);
  if (!m) return undefined;
  const args = m[2];
  if (!args) return m[1];
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const c = args[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0 && i < args.length - 1) return undefined;
  }
  return m[1];
}
/** An event passed on: `$emit('save', car)`, `(car) => emit('save', car)`. */
const REEMIT_HANDLER = /^(?:(?:\([^()]*\)|[\w$]+)\s*=>\s*)?\$?emit\s*\(/;

/** The project calls an event binding spells: each callee, or the member a bare reference names. */
function eventCalls(handler: string): string[] {
  const plain = plainChains(handler);
  const bare = plain.replace(/^(?:void|await)\s+/, "");
  const names = CHAIN.test(bare) ? [bare] : [...plain.matchAll(CALLEE)].map((m) => m[1]!);
  return [...new Set(names)].filter(projectCallee);
}

/** The name of the function a prop or event binding defines: `<ClubList:add@14>`, `<ClubList@delete@14>`. */
export function propFunctionName(component: string, event: string, line: number): string {
  return `<${component}${event}@${line}>`;
}

/**
 * The functions a Vue/Svelte template hands components as props: each inline
 * function is a function of its own, named for its tag, prop and line, holding
 * the calls its body spells — what runs when the child calls the prop. A
 * child's event bound to an expression is one too (`isEventFunction`).
 */
export function markupFunctions(elements: readonly InteractiveElementInfo[], filePath: string, declared?: ReadonlySet<string>): FunctionInfo[] {
  if (!SFC.test(filePath)) return [];
  const out: FunctionInfo[] = [];
  for (const el of elements) {
    if (isEventFunction(el, declared)) {
      const calls = eventCalls(el.handler!.trim()).map((name): CallInfo => ({ name, kind: "internal", target: null, line: el.line }));
      out.push({ name: propFunctionName(el.component!, el.event, el.line), params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls, line: el.line, endLine: el.line });
      continue;
    }
    if (!isPropFunction(el) || !el.handler) continue;
    const calls: CallInfo[] = [];
    const seen = new Set<string>();
    for (const m of plainChains(el.handler).matchAll(CALLEE)) {
      const name = m[1]!;
      if (!projectCallee(name) || seen.has(name)) continue;
      seen.add(name);
      calls.push({ name, kind: "internal", target: null, line: el.line });
    }
    out.push({ name: propFunctionName(el.component!, el.event, el.line), params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls, line: el.line, endLine: el.line });
  }
  return out;
}
