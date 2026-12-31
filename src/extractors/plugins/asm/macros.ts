import { MACRO_END, MACRO_OPEN, NAME, REPEAT_OPEN, type MacroText } from "./source.js";

/**
 * What a use of a project's macro calls: the calls its body writes, with the arguments in place of the parameters. One
 * level deep: a macro the body uses is not followed. An arm the arguments rule out (`IFB <club>` of a use that gives a
 * club) is not read; of a condition nothing in the use decides (`IFDEF DEBUG`), every arm is. What the body repeats over
 * (`IRP club,<home,away>`) is not known.
 */

const STATEMENT = new RegExp(`^[ \\t]*(?:[\\w$@?&]+[ \\t]*::?[ \\t]*)?(${NAME})(.*)$`);
const LABEL = new RegExp(`^[ \\t]*(${NAME})[ \\t]*:`);
const LOCALS = /^[ \t]*local[ \t]+(.*)$/i;
const REPEATED = /^[ \t]*(?:irpc?|forc?)[ \t]+([\w$@?]+)/i;
const DISTANCE = /^(?:far|near|short)[ \t]+(?:ptr[ \t]+)?/i;
/** The value of a name that is no plain name in any use. */
const UNKNOWN = "<>";
const PLAIN = /^[\w$@?]+$/;
/** An argument that names code, perhaps with its distance (`far ptr kickOff`). */
const PLAIN_OR_DISTANT = new RegExp(`^(?:(?:far|near)[ \\t]+(?:ptr[ \\t]+)?)?${NAME}$`, "i");

/** The arguments of a use or the items of a list: split at commas outside quotes and `<…>`, each without its own `<…>`. */
export function macroArguments(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "<" || c === "(") depth++;
    else if (c === ">" || c === ")") depth = Math.max(0, depth - 1);
    else if ((c === '"' || c === "'") && text.indexOf(c, i + 1) > 0) i = text.indexOf(c, i + 1);
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map(unwrapped);
}

function unwrapped(text: string): string {
  const trimmed = text.trim();
  return trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1).trim() : trimmed;
}

/** Whether the body writes a statement `isCall` knows: only such a macro is worth looking a use up for. */
export function holdsCall(macro: MacroText, isCall: (op: string) => boolean): boolean {
  return macro.body.some((line) => isCall(STATEMENT.exec(line)?.[1]?.toLowerCase() ?? ""));
}

/** A condition on the arguments themselves; null for any other. */
function argumentCondition(op: string, rest: string, values: ReadonlyMap<string, string>): boolean | null {
  const given = macroArguments(rest).map((item) => values.get(item.replace(/&/g, "").toLowerCase()) ?? (PLAIN.test(item) || item === "" ? item : null));
  const [a, b] = given;
  if (a === null || a === undefined) return null;
  if (op === "ifb") return a === "";
  if (op === "ifnb") return a !== "";
  if (b === null || b === undefined) return null;
  const fold = op.endsWith("i");
  const same = fold ? a.toLowerCase() === b.toLowerCase() : a === b;
  return op.startsWith("ifidn") ? same : op.startsWith("ifdif") ? !same : null;
}

/** The operands of the calls a use of `macro` with `args` makes, each as the body writes it, the arguments put in. */
export function macroCalls(macro: MacroText, args: string, isCall: (op: string) => boolean): string[] {
  const given = macroArguments(args);
  const values = new Map<string, string>();
  macroArguments(macro.params).forEach((param, i) => {
    const name = /^[\w$@?]+/.exec(param)?.[0];
    if (!name) return;
    // `club:=<home>` is what a use that gives no club means.
    const preset = /^[ \t]*:=(.*)$/.exec(param.slice(name.length))?.[1];
    values.set(name.toLowerCase(), given[i] || (preset === undefined ? "" : unwrapped(preset)));
  });
  /** Names the expansion makes up or places itself. */
  const own = new Set<string>();
  for (const line of macro.body) {
    const locals = LOCALS.exec(line)?.[1];
    for (const name of locals?.split(",") ?? []) own.add(name.trim().toLowerCase());
    const label = LABEL.exec(line)?.[1];
    if (label) own.add(label.toLowerCase());
    const repeated = REPEATED.exec(line)?.[1];
    if (repeated) values.set(repeated.toLowerCase(), UNKNOWN);
  }
  const calls: string[] = [];
  /** Per open conditional: whether its present arm is read, and whether an arm known to be taken was. */
  const arms: Array<{ read: boolean; taken: boolean; decided: boolean }> = [];
  /** `ENDM`s owed to macros the body defines, whose text is no part of this use. */
  let inner = 0;
  const blocks: boolean[] = [];
  for (const line of macro.body) {
    if (MACRO_END.test(line)) {
      if (blocks.pop()) inner--;
      continue;
    }
    if (MACRO_OPEN.test(line) || REPEAT_OPEN.test(line)) {
      const defines = MACRO_OPEN.test(line);
      blocks.push(defines);
      if (defines) inner++;
      continue;
    }
    if (inner > 0) continue;
    const statement = STATEMENT.exec(line);
    if (!statement) continue;
    const op = statement[1]!.toLowerCase();
    const rest = statement[2]!;
    const arm = arms[arms.length - 1];
    if (op === "endif") arms.pop();
    else if (op === "else" || op.startsWith("elseif")) {
      const holds = op === "else" ? true : argumentCondition(op.slice("else".length), rest, values);
      if (arm) Object.assign(arm, { read: !arm.taken && holds !== false, taken: arm.taken || holds === true, decided: arm.decided && holds !== null });
    } else if (/^if/.test(op)) {
      const holds = /^[ \t]*0[ \t]*$/.test(rest) && op === "if" ? false : argumentCondition(op, rest, values);
      arms.push({ read: holds !== false, taken: holds === true, decided: holds !== null });
    } else if (arms.every((a) => a.read)) {
      if (op === "exitm" && arms.every((a) => a.decided)) break;
      const operand = isCall(op) ? withArguments(rest, values) : null;
      if (operand !== null && !own.has(operand.trim().replace(DISTANCE, "").toLowerCase())) calls.push(operand);
    }
  }
  return calls;
}

/** `text` with each parameter replaced; null where an argument is no plain name, so that what is called is not known. */
function withArguments(text: string, values: ReadonlyMap<string, string>): string | null {
  // What follows the called name is handed to it (`cCall Referee,<club>`).
  const called = macroArguments(text)[0]!;
  let known = true;
  const operand = called.replace(/&?([\w$@?]+)&?/g, (written, word: string) => {
    const value = values.get(word.toLowerCase());
    if (value === undefined) return written;
    // A part of a name (`E&section`) takes any run of its characters, a whole one a name with its distance.
    if (!(PLAIN.test(value) || (written === called && PLAIN_OR_DISTANT.test(value)))) known = false;
    return value;
  });
  return known ? operand.replace(/&/g, "") : null;
}
