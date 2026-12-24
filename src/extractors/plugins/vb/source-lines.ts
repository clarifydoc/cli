/**
 * What a line of VB source holds: its code without texts and comments (`vbCodeText`), and what the line alone does not
 * tell: markup inside a text (`vbDeclarationLines`), a lambda whose body follows (`vbLambdaOpens`), and the statement
 * block it sits in (`vbStatementBlocks`).
 */

/**
 * `line` with every string literal's contents and any `'` comment replaced by
 * spaces — same length, so a match column in the result indexes the raw line.
 * `""` inside a string is an escaped quote.
 */
export function vbCodeText(line: string): string {
  if (!line.includes('"') && !line.includes("'")) return line;
  let out = "";
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (inString) {
      if (c === '"' && line[i + 1] === '"') { out += "  "; i++; continue; }
      if (c === '"') inString = false;
      out += c === '"' ? c : " ";
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === "'") return out + " ".repeat(line.length - i);
    out += c;
  }
  return out;
}

// ─── Markup in a text ───────────────────────────────────────────────────────

/** A line that starts like an attribute list, and like a tag. */
const ANGLE_START = /^\s*</;
/** A whole line `End Sub`: no text of a string goes on past the end of the block it is written in. */
const BLOCK_END_LINE = /^\s*End\s+(?:Sub|Function|Property|Operator|Class|Module|Structure|Interface|Namespace)\s*(?:'.*)?$/i;
const REM_LINE = /^\s*REM\b/i;
/** A tag, or its start where it runs on: `<li class="a">`, `</li>`, `<br/>`, `<a href=<%= link %>`. */
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)([^<>]*)(>?)/g;
/** Most lines an XML literal is read over. */
const MAX_LITERAL_LINES = 500;

/** A place in the file, 0-based. */
interface Place {
  line: number;
  column: number;
}

/**
 * The file's lines as its declarations are read from them (`RegexLangSpec.declarationLines`). A line that starts with `<`
 * is an attribute list, except inside a string that runs over lines or an XML literal: there `<li>Class schedule` is text,
 * and its `<` is blanked, so no header pattern reads it. An XML literal is told from an attribute list by its closing tag.
 */
export function vbDeclarationLines(lines: string[]): string[] {
  if (!lines.some((line) => ANGLE_START.test(line))) return lines;
  const out = [...lines];
  const ends = elementEnds(lines);
  let inString = false;
  /** Where the XML literal being read ends. */
  let literal: Place | null = null;
  /** The last code before the line, for a literal that starts its line. */
  let before = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (inString && BLOCK_END_LINE.test(line)) inString = false;
    if (ANGLE_START.test(line) && (inString || literal)) out[i] = line.replace("<", " ");
    let k = 0;
    if (literal) {
      if (literal.line > i) continue;
      k = literal.column;
      literal = null;
    } else if (!inString && REM_LINE.test(line)) continue;
    let from = k;
    for (; k < line.length; k++) {
      const c = line[k]!;
      if (c === '"') {
        inString = !inString;
      } else if (inString) {
        continue;
      } else if (c === "'") {
        break;
      } else if (c === "<") {
        const end = ends[i]?.get(k);
        if (!end || !(valueExpected(line, from, k) ?? (from === 0 && valueExpected(before, 0, before.length)))) continue;
        out[i] = out[i]!.replace(ANGLE_START, (start) => (start.length === k + 1 ? start.replace("<", " ") : start));
        if (end.line > i) {
          literal = end;
          break;
        }
        k = end.column - 1;
        from = end.column;
      }
    }
    const code = line.slice(from, k);
    if (code.trim() !== "") before = code;
  }
  return out;
}

/** Per line, the elements that open on it by column, each with the place just past the tag that closes it. An attribute list and a comparison (`goals <limit`) have none. */
function elementEnds(lines: readonly string[]): Array<Map<number, Place> | undefined> {
  const out: Array<Map<number, Place> | undefined> = [];
  if (!lines.some((line) => line.includes("</"))) return out;
  /** The elements still open, innermost last, by name. */
  const open = new Map<string, Place[]>();
  for (const [i, line] of lines.entries()) {
    for (const tag of line.matchAll(TAG)) {
      const name = tag[2]!;
      const column = tag.index + tag[0].length;
      if (tag[1]) {
        const start = open.get(name)?.pop();
        if (start && i - start.line < MAX_LITERAL_LINES) (out[start.line] ??= new Map()).set(start.column, { line: i, column });
      } else if (tag[4] && tag[3]!.endsWith("/")) {
        (out[i] ??= new Map()).set(tag.index, { line: i, column });
      } else {
        const started = open.get(name);
        if (started) started.push({ line: i, column: tag.index });
        else open.set(name, [{ line: i, column: tag.index }]);
      }
    }
  }
  return out;
}

/**
 * Whether a value is expected after `code` between `from` and `to` (`page = `, `Render(`, `Return `), so a `<` there starts
 * an XML literal and compares nothing; undefined where nothing but spaces stands there.
 */
function valueExpected(code: string, from: number, to: number): boolean | undefined {
  const spaces = (at: number): number => {
    while (at > from && /\s/.test(code[at - 1]!)) at--;
    return at;
  };
  let at = spaces(to);
  if (at > from && code[at - 1] === "_") at = spaces(at - 1);
  if (at === from) return undefined;
  return "=(,{&".includes(code[at - 1]!) || /\bReturn$/i.test(code.slice(Math.max(from, at - 7), at));
}

// ─── Lambdas and statement blocks ───────────────────────────────────────────

/** `Sub(` / `Function(` where a value or a statement stands: after an operator, a bracket or a keyword, or first on its line; `squad.Function(` is a member. */
const LAMBDA_HEAD = /(?:^|[=(,{)&+]|\b(?:Async|Iterator|Return|Yield|Then|Else)\b)\s*(Sub|Function)\s*\(/gi;
/** Most lines a lambda's parameter list is read over. */
const MAX_LAMBDA_HEADER = 30;

/**
 * The keyword of the lambda that starts on `lines[i]` and has its body below (`KeywordEndConfig.lambdaOpens`):
 * `squad.ForEach(Sub(p)`, `= Async Function(p) As Task`. Its parameter list, on one line or several, is read to the
 * bracket that closes it; after it comes the end of the line or a return type, which only such a lambda states.
 * A lambda followed by its value or statement (`Function(p) p.Goals`) is whole on its line and closes nothing.
 */
export function vbLambdaOpens(lines: readonly string[], i: number): string | undefined {
  if (!/\b(?:Sub|Function)\s*\(/i.test(lines[i]!) || REM_LINE.test(lines[i]!)) return undefined;
  const code = vbCodeText(lines[i]!);
  for (const head of code.matchAll(LAMBDA_HEAD)) {
    let text = code;
    let depth = 0;
    let k = head.index + head[0].length - 1;
    for (let j = i; ; ) {
      for (; k < text.length; k++) {
        if (text[k] === "(") depth++;
        else if (text[k] === ")" && --depth === 0) break;
      }
      if (depth === 0) break;
      if (++j >= lines.length || j - i > MAX_LAMBDA_HEADER) return undefined;
      text = vbCodeText(lines[j]!);
      k = 0;
    }
    if (/^\s*(?:$|As\b|REM\b)/i.test(text.slice(k + 1))) return head[1];
  }
  return undefined;
}

/** A block of statements, by the 0-based lines it starts and ends on. */
export interface StatementBlock {
  from: number;
  to: number;
}

const BLOCK_OPEN = /^\s*(If|For|While|Do|Using|With(?!\s*\{)|SyncLock|Try|Select(?=\s+Case))\b/i;
/** The other arms of a block, by the keyword of the block. */
const BLOCK_ARMS: ReadonlyArray<readonly [RegExp, string]> = [[/^\s*Else(?:If)?\b/i, "if"], [/^\s*(?:Catch|Finally)\b/i, "try"], [/^\s*Case\b/i, "select"]];
const BLOCK_CLOSE = /^\s*(?:End\s*(If)|End\s+(While|Using|With|SyncLock|Try|Select|Sub|Function)|(Next|Loop|Wend))\b/i;
const CLOSED_BY: Readonly<Record<string, string>> = { next: "for", loop: "do", wend: "while" };
const IS_LAMBDA = /^(?:sub|function)$/;
/** Most lines the condition of an `If` is read over. */
const MAX_CONDITION_LINES = 20;

/**
 * The innermost statement block each line of a procedure's body sits in (its header's line included), undefined for a
 * line of the body itself. A local belongs to the block that declares it: each arm of an `If`, `Try` or `Select` is one,
 * and so is the body of a lambda.
 */
export function vbStatementBlocks(lines: readonly string[]): Array<StatementBlock | undefined> {
  const code = lines.map(vbCodeText);
  const out: Array<StatementBlock | undefined> = [];
  const open: Array<StatementBlock & { kind: string }> = [];
  /** How many blocks of each kind are open, per lambda body: a lambda's body closes no block around it. */
  const bodies: Array<{ lambda?: string; count: Map<string, number> }> = [{ count: new Map() }];
  /** Ends the nearest open block of `kind`, and those left open in it. */
  const close = (kind: string, to: number): boolean => {
    const body = bodies.at(-1)!;
    if (body.lambda === kind) bodies.pop();
    else if (!body.count.get(kind)) return false;
    for (let block = open.pop(); block; block = open.pop()) {
      block.to = to;
      if (block.kind === body.lambda) break;
      body.count.set(block.kind, body.count.get(block.kind)! - 1);
      if (block.kind === kind) break;
    }
    return true;
  };
  for (let i = 0; i < code.length; i++) {
    const line = code[i]!;
    let opened: StatementBlock | undefined;
    const start = (kind: string): void => {
      const block = { kind, from: i, to: code.length - 1 };
      open.push(block);
      if (IS_LAMBDA.test(kind)) bodies.push({ lambda: kind, count: new Map() });
      else bodies.at(-1)!.count.set(kind, (bodies.at(-1)!.count.get(kind) ?? 0) + 1);
      opened = block;
    };
    // A directive is no statement, and a line continued with `_` starts none.
    const parts = /^\s*#/.test(line) || (i > 0 && /\s_\s*$/.test(code[i - 1]!)) ? [] : line.split(/:(?!=)/);
    for (const [n, part] of parts.entries()) {
      const closes = BLOCK_CLOSE.exec(part);
      if (closes) {
        const word = (closes[1] ?? closes[2] ?? closes[3])!.toLowerCase();
        // `Next row, column` ends two loops.
        const times = word === "next" ? part.split(",").length : 1;
        for (let t = 0; t < times; t++) close(CLOSED_BY[word] ?? word, i);
        continue;
      }
      const arm = BLOCK_ARMS.find(([word]) => word.test(part))?.[1];
      if (arm) {
        if (close(arm, i - 1)) start(arm);
        continue;
      }
      const word = BLOCK_OPEN.exec(part)?.[1]!.toLowerCase();
      if (word && (word !== "if" || conditionOpens(code, i, part, n === parts.length - 1))) start(word);
    }
    const lambda = vbLambdaOpens(lines, i);
    if (lambda) start(lambda.toLowerCase());
    out.push(opened ?? open.at(-1));
  }
  return out;
}

/** Whether the `If` written in `part` of line `i` has its statements below: nothing stands after its `Then`, on a later line where the condition wraps. */
function conditionOpens(code: readonly string[], i: number, part: string, last: boolean): boolean {
  let text = part;
  for (let j = i; ; text = code[j]!) {
    const after = /\bThen\b(.*)$/i.exec(text)?.[1];
    if (after !== undefined) return after.trim() === "";
    // `Then` may be left out of a block `If`.
    if (!last || ++j >= code.length || j - i > MAX_CONDITION_LINES || BLOCK_OPEN.test(code[j]!) || BLOCK_CLOSE.test(code[j]!)) return true;
  }
}
