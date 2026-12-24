import type { FunctionInfo } from "../../../types/analysis.js";
import { javaLibraryChain, type ChainCall } from "../shared/jdk-types.js";
import { blankStringLiterals } from "../shared/regex-base.js";

/**
 * States on a call (`CallInfo.receiverDeclared`) that its receiver is a value of the JDK: `job` of
 * `def job = new ProcessBuilder(cmd).start()`. A `def` holds any value and a call is known by its line alone, so it is
 * stated only for a name the method binds this once, in its outermost block, for the calls after that line.
 */

/** The offset past the `)` that ends the list opened before `from`; -1 when `text` does not hold it. */
function closing(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

/** The JDK classes a chain off a construction goes through (`new ProcessBuilder().directory(dir).start()`, as `constructedChain` writes it: no bracket stands in a string). */
function libraryClasses(from: string): string[] | null {
  const made = /^new\s+(?:\w+\.)*(\w+)\s*\(\)/.exec(from);
  if (!made) return null;
  const calls: ChainCall[] = [];
  let rest = from.slice(made[0].length);
  while (rest) {
    const step = /^\.(\w+)\(/.exec(rest);
    if (!step) return null;
    const end = closing(rest, step[0].length);
    if (end < 0) return null;
    calls.push({ name: step[1]!, args: rest.slice(step[0].length, end - 1).trim() !== "" });
    rest = rest.slice(end);
  }
  return calls.length > 0 ? javaLibraryChain(made[1]!, calls) : null;
}

/** How much text beside a name is read. */
const SPAN = 200;
/** What after a name binds it: an assignment, a closure's parameter list up to its `->`, the rest of a tuple. */
const BOUND_AFTER = /^(?:\s*(?:[-+*/%&|^?]|\*\*|<<|>>>?)?=(?![=~])|[^{};]*->|[^(){};=]*\)\s*=(?![=~]))/;
/** What before a name binds it, or may name another one: a type or a command call before it, the list of a loop, a tuple or a `catch`, a member's owner. */
const BOUND_BEFORE = /(?:\.\s*|(?:(?<!-)>|\])[ \t]+|\b(?!(?:return|assert|in|instanceof|as|throw|case|else)\b)\w+[ \t]+|\b(?:def|var|final|for|catch)\s*\([^()]*)$/;

/** Whether `body` may write a class body at a construction (`new Shift(club) { … }`), whose base may hold a member of any name. */
function writesClassBody(body: string): boolean {
  for (const m of body.matchAll(/\bnew\s+[\w.]+(?:<[^()]{0,200}>)?\s*\(/g)) {
    const rest = body.slice(m.index + m[0].length, m.index + m[0].length + 5 * SPAN);
    const end = closing(rest, 0);
    if (end < 0 || /^\s*\{/.test(rest.slice(end))) return true;
  }
  return false;
}

/** The offset of the one declaration of each of `names` in `body`, for the names nothing else there may bind. */
function boundOnce(body: string, names: ReadonlySet<string>): Map<string, number> {
  const at = new Map<string, number>();
  const again = new Set<string>();
  for (const m of body.matchAll(/(?<![\w$])[a-z_]\w*/g)) {
    const name = m[0];
    if (!names.has(name) || again.has(name)) continue;
    const end = m.index + name.length;
    if (!BOUND_AFTER.test(body.slice(end, end + SPAN)) && !BOUND_BEFORE.test(body.slice(Math.max(0, m.index - SPAN), m.index))) continue;
    if (at.has(name)) again.add(name);
    else at.set(name, m.index);
  }
  for (const name of again) at.delete(name);
  return at;
}

/** Sets `CallInfo.receiverDeclared` on the calls of `fns` on a local that holds a JDK value. */
export function stateLibraryReceivers(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    const held = new Map<string, string[]>();
    for (const local of fn.localTypes ?? []) {
      const library = local.from ? libraryClasses(local.from) : null;
      if (library) held.set(local.name, library);
    }
    if (held.size === 0) continue;
    const own = lines.slice(fn.line - 1, fn.endLine);
    const body = own.join("\n");
    if (writesClassBody(body)) continue;
    const declared = boundOnce(body, new Set(held.keys()));
    // The line of each declaration in the method's outermost block: what an inner one binds ends with it.
    const lineOf = new Map<string, number>();
    const starts = [...declared].sort((a, b) => a[1] - b[1]);
    let depth = 0;
    let offset = 0;
    let next = 0;
    for (const [i, line] of own.entries()) {
      for (; next < starts.length && starts[next]![1] <= offset + line.length; next++) if (depth === 1) lineOf.set(starts[next]![0], fn.line + i);
      for (const ch of blankStringLiterals(line, ["//"])) depth += ch === "{" ? 1 : ch === "}" ? -1 : 0;
      offset += line.length + 1;
    }
    for (const call of fn.calls) {
      const head = /^([a-z_]\w*)\.\w+$/.exec(call.name)?.[1];
      const from = head ? lineOf.get(head) : undefined;
      if (from !== undefined && call.line > from) call.receiverDeclared = { library: held.get(head!)! };
    }
  }
}
