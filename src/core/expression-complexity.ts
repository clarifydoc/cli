import type { ExpressionRole } from "../types/language-plugin.js";

/** What decides something in a body: how many places do, how hard they make it to follow, and how deep they nest. */
export interface ExpressionComplexity {
  decisions: number;
  cognitive: number;
  nestingDepth: number;
}

/** A construct whose head is being read: the next `{` on its level opens its block. What its head holds is in it too. */
interface Pending {
  role: ExpressionRole;
  /** How many brackets were open where it began. */
  level: number;
  /** The nesting it stands at, and the closures open there. */
  nesting: number;
  closures: number;
  /** Its head is in a pattern, where a brace opens no block (`if let Kit { size } = kit {`). */
  pattern: boolean;
}

/** An open bracket, with what holds again once it is closed. */
interface Frame {
  nesting: number;
  /** Closures open on the level outside. */
  closures: number;
  /** The part of an arm that was read on the level outside. */
  arm: Arm;
  /** The nesting of the `if` whose block this is; an `else` may follow. */
  chain: number | undefined;
  /** A block, not the fields of a value: an arm that is one ends with it. */
  block: boolean;
}

/** Where in an arm of a choice a level is; null outside of one. */
type Arm = "label" | "guard" | "value" | null;

/** Brackets in one another that the parameters or the types of a head hold at most: what is deeper is no head, and is read once. */
const DEEPEST = 50;

const isWord = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || (c > 127 && !/\s/.test(String.fromCharCode(c)));

/**
 * The complexity of the function in `code`, for a language whose constructs are expressions and stand anywhere in a line:
 * `let goals = if home { 2 } else { 1 };`, `kick(match foot { … })`, `Shot::High => for … { … }`. Its brackets and words
 * are read one after the other, whatever the lines are. The rules are those of `measureBody` in complexity-analyzer.ts: a
 * construct adds one and its nesting, an `else` one, a logical operator one; a closure and a function in the function
 * nest what they hold. The guard of an arm is a decision and nests nothing.
 *
 * `code` has comments and literals blanked, `shown` only comments: what is blank in the one alone is a value, which
 * decides whether `||` behind it is an operator or a closure without parameters.
 */
export function expressionComplexity(code: string, shown: string, roles: ReadonlyMap<string, ExpressionRole>): ExpressionComplexity {
  const m: ExpressionComplexity = { decisions: 0, cognitive: 0, nestingDepth: 0 };
  const stack: Frame[] = [];
  const pending: Pending[] = [];
  let nesting = 0;
  let closures = 0;
  let arm: Arm = null;
  /** A value ends here, so that an operator can follow. */
  let operand = false;
  /** The role of the word just read. */
  let last: ExpressionRole | undefined;
  /** The nesting of the `if` whose block has just been closed. */
  let chain: number | undefined;
  /** The nesting of the `if` that an `else` just read goes on with. */
  let other: number | undefined;
  /** An arm that is a block has just been closed. */
  let armEnded = false;

  const head = (): Pending | undefined => (pending[pending.length - 1]?.level === stack.length ? pending[pending.length - 1] : undefined);
  const open = (frame: Pick<Frame, "chain" | "block">, inside: number, within: Arm): void => {
    stack.push({ nesting, closures, arm, ...frame });
    nesting = inside;
    closures = 0;
    arm = within;
  };
  /** Begins a head. What it holds stands `deeper` than the construct itself. */
  const begin = (role: ExpressionRole, at: number, deeper: number): void => {
    pending.push({ role, level: stack.length, nesting: at, closures, pattern: role === "each" });
    nesting = at + deeper;
    closures = 0;
  };
  /** Ends the head that this level is in. */
  const ended = (): Pending => {
    const now = pending.pop()!;
    ({ nesting, closures } = now);
    return now;
  };

  // The function's own head: what stands before its word is not of it, and its body is the first block behind it.
  let i = Math.max(0, functionAt(code, roles));
  let depth = 0;
  for (; i < code.length; i++) {
    const c = code[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && c === ";") return m;
    else if (depth === 0 && c === "{") break;
  }

  for (i++; i < code.length; i++) {
    const c = code[i]!;
    const at = code.charCodeAt(i);
    if (/\s/.test(c)) {
      if (!/\s/.test(shown[i]!)) {
        operand = true;
        last = chain = other = undefined;
        if (armEnded) arm = "label";
        armEnded = false;
      }
      continue;
    }
    const follows = chain;
    const goesOn = other;
    const before = last;
    chain = other = last = undefined;
    if (armEnded) {
      armEnded = false;
      if (c !== "," && c !== "?" && (c !== "." || code[i + 1] === ".") && !(follows !== undefined && roles.get(wordAt(code, i)) === "else")) arm = "label";
    }
    if (isWord(at)) {
      const word = wordAt(code, i);
      const role = code[i - 1] === "#" && code[i - 2] === "r" ? undefined : roles.get(word);
      i += word.length - 1;
      operand = role === undefined;
      last = role;
      if (role === undefined) continue;
      if (role === "else") {
        if (follows === undefined) continue;
        m.cognitive++;
        other = follows;
      } else if (role === "branch" || role === "loop" || role === "each" || role === "choice") {
        if (role === "each" && (head()?.role === "type" || code[behindSpace(code, i + 1)] === "<")) continue;
        m.decisions++;
        if (role === "branch" && arm === "label") {
          arm = "guard";
          continue;
        }
        if (goesOn === undefined) {
          m.cognitive += 1 + nesting;
          m.nestingDepth = Math.max(m.nestingDepth, nesting + 1);
        }
        begin(role, goesOn ?? nesting, 1);
      } else if (role === "function" || role === "type") {
        // A type of a function (`fn(u8) -> bool`) has no name behind the word.
        if (!head() && (role === "type" || isWord(code.charCodeAt(behindSpace(code, i + 1))))) begin(role, nesting, 0);
      } else if (role === "pattern" || role === "value") {
        const now = head();
        if (now) now.pattern = role === "pattern";
      }
      continue;
    }
    switch (c) {
      case "(":
      case "[":
        open({ chain: undefined, block: false }, nesting, null);
        operand = false;
        break;
      case "{": {
        operand = false;
        if (goesOn !== undefined) {
          open({ chain: undefined, block: true }, goesOn + 1, null);
          break;
        }
        const now = before === "block" ? undefined : head();
        if (!now || now.pattern) {
          open({ chain: undefined, block: before === "block" || behindArrow(code, i) }, nesting, null);
          break;
        }
        ended();
        open(
          { chain: now.role === "branch" ? now.nesting : undefined, block: true },
          now.role === "type" ? now.nesting : now.nesting + 1,
          now.role === "choice" ? "label" : null,
        );
        break;
      }
      case ")":
      case "]":
      case "}": {
        const frame = stack.pop();
        if (!frame) return m;
        while (pending.length > 0 && pending[pending.length - 1]!.level > stack.length) pending.pop();
        ({ nesting, closures, arm } = frame);
        operand = true;
        if (c !== "}") break;
        chain = frame.chain;
        armEnded = arm === "value" && frame.block && head() === undefined;
        break;
      }
      case ";":
      case ",":
        if (c === ";") while (head()) ended();
        nesting -= closures;
        closures = 0;
        if (arm !== null) arm = "label";
        operand = false;
        break;
      case "=":
        operand = false;
        if (code[i + 1] === ">") {
          i++;
          while (head()) ended();
          if (arm !== null) arm = "value";
        } else if (code[i + 1] === "=") i++;
        else if (!/[!<>.]/.test(code[i - 1]!)) {
          const now = head();
          if (now) now.pattern = false;
        }
        break;
      case "&":
      case "|": {
        const twice = code[i + 1] === c;
        if (twice) i++;
        if (operand) {
          if (twice && arm !== "label") {
            m.decisions++;
            m.cognitive++;
          }
          operand = false;
          break;
        }
        if (c === "&" || arm === "label" || head()?.pattern) break;
        const end = twice ? i : closingBar(code, i + 1);
        if (end === -1) break;
        i = behindResultType(code, end);
        nesting++;
        closures++;
        break;
      }
      case "<":
        // The commas of `::<Club, Kit>` end nothing.
        if (code[i - 1] === ":") i = closingAngle(code, i);
        operand = false;
        break;
      default:
        // `size > 1024. && home`
        operand = c === "?" || (c === "." && /\d/.test(code[i - 1]!));
    }
  }
  return m;
}

/** The place of the first sign from `at` on that is no white space. */
function behindSpace(code: string, at: number): number {
  let k = at;
  while (k < code.length && /\s/.test(code[k]!)) k++;
  return k;
}

/** The word that begins at `at`. */
function wordAt(code: string, at: number): string {
  let end = at;
  while (end < code.length && isWord(code.charCodeAt(end))) end++;
  return code.slice(at, end);
}

/** Where the first word that begins a function stands, -1 where none does. */
function functionAt(code: string, roles: ReadonlyMap<string, ExpressionRole>): number {
  for (const hit of code.matchAll(/\w+/g)) if (roles.get(hit[0]) === "function") return hit.index;
  return -1;
}

/** Whether `=>` stands before the brace at `at`. */
function behindArrow(code: string, at: number): boolean {
  let k = at - 1;
  while (k >= 0 && /\s/.test(code[k]!)) k--;
  return code[k] === ">" && code[k - 1] === "=";
}

/** The last place of a closure's head whose parameters end at `at`: a type of its result stands up to the brace of its block. */
function behindResultType(code: string, at: number): number {
  if (!code.startsWith("->", behindSpace(code, at + 1))) return at;
  const brace = code.indexOf("{", at);
  return brace === -1 ? code.length : brace - 1;
}

/** Where the `>` stands that closes the `<` at `at`; `at` itself where none does before a brace or a `;`. */
function closingAngle(code: string, at: number): number {
  let depth = 0;
  for (let k = at; k < code.length && !/[{};]/.test(code[k]!); k++) {
    if (code[k] === "<" && ++depth > DEEPEST) return at;
    if (code[k] === ">" && code[k - 1] !== "-" && --depth === 0) return k;
  }
  return at;
}

/** Where the `|` stands that ends the parameters of a closure from `from` on, -1 where none does before its bracket closes. */
function closingBar(code: string, from: number): number {
  let depth = 0;
  for (let k = from; k < code.length; k++) {
    const c = code[k];
    if (c === "(" || c === "[" || c === "{") {
      if (++depth > DEEPEST) return -1;
    } else if (c === ")" || c === "]" || c === "}") {
      if (--depth < 0) return -1;
    } else if (depth === 0 && c === ";") return -1;
    else if (depth === 0 && c === "|") return k;
  }
  return -1;
}
