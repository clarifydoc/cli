/** Whether a value that C code sets at one place is still there at a later one, read off the text of the function. */

/** Runs whenever the later place is reached, may have run before it, or cannot have. */
export type Reach = "always" | "sometimes" | "never";

const DIRECTIVE_LINE = /^[ \t]*#(?:.*\\\n)*.*$/gm;
/** The labels a statement starts with: `case 1:`, `default:`, `show:`. */
const LABELS = /^\s*(?:(?:case\b(?:[^:;]|::)*|[A-Za-z_]\w*[ \t]*):(?!:)\s*)+/;
const TOKEN = /^[ \t]*#[ \t]*(?:if|ifdef|ifndef|elif|elifdef|elifndef|else|endif)\b.*$|[{}();]|\bcase\b(?:[^:;]|::)*:(?!:)|\b(?:return|break|continue|goto)\b|\b[A-Za-z_]\w*[ \t]*:(?!:)/gm;
const CONDITION_FIRST = /^\s*(?:if|while|switch)\b[\s(!]*$/;
const ELSE_NEXT = /^\s*else\b/;

/** Where the statement around `at` starts. */
export function statementAt(code: string, at: number): number {
  // Char by char: looking for each of the three alone may read back to the start of the file.
  let i = at;
  while (i >= 0 && code[i] !== ";" && code[i] !== "{" && code[i] !== "}") i--;
  return i + 1;
}

/** What stands before `at` in its statement, without the lines of the preprocessor. */
export const leadOf = (code: string, at: number): string => code.slice(statementAt(code, at), at).replace(DIRECTIVE_LINE, "");

/** What the innermost block still open at `at` belongs to: `switch`, `for`, `if`, `do`, or nothing known. */
export function blockAround(code: string, at: number): { open: number; word: string } {
  let open = at - 1;
  for (let deep = 0; open >= 0; open--) {
    if (code[open] === "}") deep++;
    else if (code[open] === "{" && deep-- === 0) break;
  }
  let end = open - 1;
  while (end >= 0 && /\s/.test(code[end]!)) end--;
  if (code[end] === ")") {
    for (let deep = 0; end >= 0; end--) {
      if (code[end] === ")") deep++;
      else if (code[end] === "(" && --deep === 0) break;
    }
  } else end++;
  return { open, word: /([A-Za-z_]\w*)\s*$/.exec(code.slice(Math.max(0, end - 40), Math.max(0, end)))?.[1] ?? "" };
}

/**
 * How what is set at `at` stands at `offset`, both in one function. `code` is without comments and strings. What another
 * arm of the same `if`, `switch` or `#if` sets, and what a `return` or `break` follows, never gets there; the way back to
 * the head of a loop is not followed.
 */
export function reachOf(code: string, at: number, offset: number): Reach {
  // A declaration's own words may stand before the name (`LPSTR lpBox = …`), a branch's may not.
  // The first thing a condition does runs whichever way it then goes: `if ((lpBox = …) != NULL)`.
  const lead = leadOf(code, at).replace(LABELS, "");
  let always = CONDITION_FIRST.test(lead) || !/[():?#]|\b(?:else|do)\b/.test(lead);
  const text = code.slice(at, offset);
  let depth = 0;
  let parens = 0;
  /** Where the statement being read starts; the one of `at` has its start behind it. */
  let start = -1;
  let block = at;
  /** The jump that ended the way on: nothing after it is reached until the block it leaves closes. */
  let jump = "";
  /** The jump of the statement being read: what is in it still runs (`return DialogBox(…)`). */
  let leaving = "";
  /** Inside the other arms of an `if` that has set the value: how deep. */
  let elsewhere = -1;
  /** Inside the other arms of an `#if` that has set the value: how deep. */
  let otherBuild = -1;
  const builds: number[] = [];
  const endsArm = (end: number): void => {
    start = end;
    // The offset may stand right behind an `else`: the text is read past it.
    elsewhere = ELSE_NEXT.test(code.slice(at + end, at + end + 200)) ? 0 : -1;
  };
  for (const m of text.matchAll(TOKEN)) {
    const word = m[0];
    const end = m.index + word.length;
    const directive = /^[ \t]*#[ \t]*(\w+)/.exec(word)?.[1];
    if (directive) {
      if (otherBuild >= 0) {
        if (directive.startsWith("if")) otherBuild++;
        else if (directive === "endif") otherBuild--;
      } else if (directive.startsWith("if")) builds.push(depth);
      else if (builds.length === 0) {
        always = false;
        if (directive !== "endif") otherBuild = 0;
      } else if (directive === "endif") builds.pop();
      else depth = builds.at(-1)!;
      if (start >= 0 && !text.slice(start, m.index).trim()) start = end;
      continue;
    }
    if (otherBuild >= 0) continue;
    if (word === "(") parens++;
    else if (word === ")") parens = Math.max(0, parens - 1);
    else if (word === "{") {
      if (elsewhere >= 0) elsewhere++;
      else depth++;
      start = end;
    } else if (word === "}") {
      if (elsewhere > 0) {
        start = end;
        if (--elsewhere === 0) endsArm(end);
        continue;
      }
      elsewhere = -1;
      start = end;
      if (depth > 0) {
        depth--;
        continue;
      }
      // The block that set the value ends.
      always = false;
      const { open, word: kind } = blockAround(code, block);
      block = Math.max(0, open);
      if (/^(?:for|while|do)$/.test(kind) || (kind === "switch" && jump === "break")) jump = /^(?:break|continue)$/.test(jump) ? "" : jump;
      endsArm(end);
    } else if (word === ";") {
      if (parens > 0) continue;
      const isOwn = start < 0;
      jump ||= leaving;
      leaving = "";
      start = end;
      if (elsewhere === 0 || (isOwn && !always && depth === 0)) endsArm(end);
    } else if (elsewhere < 0 && depth === 0 && start >= 0 && !text.slice(start, m.index).trim()) {
      if (/^(?:return|break|continue|goto)$/.test(word)) leaving = word;
      else {
        start = end;
        if (!jump) always = false;
        // A `goto` may lead to any label.
        else if (jump === "goto" && !/^(?:case|default)\b/.test(word)) {
          jump = "";
          always = false;
        }
      }
    }
  }
  if (jump || elsewhere >= 0 || otherBuild >= 0) return "never";
  return always ? "always" : "sometimes";
}
