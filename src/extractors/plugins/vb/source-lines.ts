/**
 * What a line of VB source holds: its code without texts and comments (`vbCodeText`), and what the line alone does not
 * tell: markup inside a text (`vbDeclarationLines`), a lambda whose body follows (`vbLambdaOpens`), and the statement
 * block it sits in (`vbStatementBlocks`).
 */
import { matchingParen } from "../shared/text-scan.js";
import { ownValue } from "../../shared/own-value.js";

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
/** The keywords that open a declaration or a lambda. */
const OPENING_WORDS = /\b(?:Function|Sub|Property|Operator|Class|Module|Structure|Interface|Enum|Namespace)\b/gi;
/** What ends an XML literal. */
const LITERAL_END = /<\/|\/>|\?>|--!?>|\]\]>/;
/** A whole line `End Sub`: no text of a string goes on past the end of the block it is written in. */
const BLOCK_END_LINE = /^[ \t]*End[ \t]+(?:Sub|Function|Property|Operator|Class|Module|Structure|Interface|Namespace)[ \t]*(?:'.*)?\r?$/im;
/** What the code outside texts is made of. */
const TOKEN = /[\p{L}_][\p{L}\p{N}_]*|\d[\w.]*|\n|\S/gu;
/** The keywords and signs a value follows: `Return <ul>`, `Select <tr>`, `title:=<b>`. */
const VALUE_AFTER: ReadonlySet<string> = new Set([
  "and", "andalso", "await", "by", "call", "case", "else", "elseif", "equals", "if", "in", "is", "isnot", "let", "like", "mod",
  "not", "on", "or", "orelse", "return", "select", "step", "synclock", "then", "throw", "to", "until", "using", "when", "where",
  "while", "with", "xor", "yield", ..."=(,{&+-*/\\^",
]);
/** What a keyword is a name after, or ends or leaves the block of. */
const NAME_AFTER: ReadonlySet<string> = new Set([".", "!", "[", "end", "exit", "continue"]);

/** A stretch of the file, by offsets: `to` is just past it. */
interface TextSpan {
  from: number;
  to: number;
}

/**
 * The file's lines as its declarations are read from them (`RegexLangSpec.declarationLines`). A string that runs over
 * lines and an XML literal are text and declare nothing: the `<` that starts a line there (`<li>Class schedule`) is no
 * attribute list, and `Function rank(clip)` or `ready(function ()` of a script opens nothing, so both are blanked. A
 * value written in a literal (`<%= squad.Select(Function(p)`) is code.
 */
export function vbDeclarationLines(lines: string[]): string[] {
  let read = declarationLines.get(lines);
  if (!read) declarationLines.set(lines, (read = readDeclarationLines(lines)));
  return read;
}

/** Per file's lines, their reading: the structure and the local calls both ask for it. */
const declarationLines = new WeakMap<string[], string[]>();

function readDeclarationLines(lines: string[]): string[] {
  if (!lines.some(mayHoldText)) return lines;
  const { texts, values } = textSpans(lines.join("\n"));
  if (texts.length === 0) return lines;
  const inText = spanReader(texts);
  const inValue = spanReader(values);
  let start = 0;
  return lines.map((line) => {
    const lineStart = start;
    start += line.length + 1;
    const angle = ANGLE_START.exec(line)?.[0].length;
    const read = angle !== undefined && inText(lineStart + angle - 1) ? " ".repeat(angle) + line.slice(angle) : line;
    return read.replace(OPENING_WORDS, (word, at: number) => (inText(lineStart + at) && !inValue(lineStart + at) ? " ".repeat(word.length) : word));
  });
}

/** Whether a string may run on past the end of `line`, or an XML literal end on it. */
function mayHoldText(line: string): boolean {
  if (/^\s*'/.test(line)) return false;
  let quotes = 0;
  for (let at = line.indexOf('"'); at >= 0; at = line.indexOf('"', at + 1)) quotes++;
  return quotes % 2 === 1 || LITERAL_END.test(line);
}

/** Whether an offset lies in one of `spans`, for offsets asked in order. */
function spanReader(spans: readonly TextSpan[]): (at: number) => boolean {
  let next = 0;
  return (at) => {
    while (next < spans.length && spans[next]!.to <= at) next++;
    return next < spans.length && spans[next]!.from <= at;
  };
}

/**
 * The strings over several lines and the XML literals of a file, in order, with the values written in the literals
 * (`<%= p.Name %>`). A `<` starts a literal where the statement expects a value: after an
 * operator, an opening bracket, a keyword (`Select <tr>`) or the head of a lambda (`Function(p) <tr>`), on the next line
 * too where the statement goes on there. Elsewhere it compares, reads the children of an element (`page.<li>`) or opens
 * an attribute list; the attributes of a parameter, which stand after a bracket too, are no element that closes.
 */
function textSpans(text: string): { texts: TextSpan[]; values: TextSpan[] } {
  const texts: TextSpan[] = [];
  const values: TextSpan[] = [];
  const literalEnd = xmlLiteralReader(text, values);
  /** Whether a value is expected next, and whether the statement goes on past the end of the line. */
  let value = false;
  let carriesOn = false;
  /** The word or sign before; "" for a member (`page.Select`) and a name in brackets. */
  let before = "";
  /** Per open bracket, whether it holds the parameters of a lambda. */
  const brackets: boolean[] = [];
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    const token = m[0];
    if (token === "\n") {
      if (carriesOn) continue;
      value = false;
      if (before !== ".") before = "";
      continue;
    }
    if (token === "_") {
      carriesOn = true;
      continue;
    }
    // `page.Select` and `[Select]` are names, and `End Select` expects nothing.
    const name = NAME_AFTER.has(before) ? "" : token.toLowerCase();
    if (token === "'" || name === "rem") {
      const end = text.indexOf("\n", m.index);
      if (end < 0) break;
      TOKEN.lastIndex = end;
      continue;
    }
    const end = token === '"' ? stringEnd(text, m.index) : token === "<" && value ? literalEnd(m.index) : undefined;
    if (end !== undefined) {
      if (token === "<" || text.slice(m.index, end).includes("\n")) texts.push({ from: m.index, to: end });
      TOKEN.lastIndex = end;
      value = carriesOn = false;
      before = "";
      continue;
    }
    if (token === "(") brackets.push(before === "function" || before === "sub");
    const lambda = token === ")" && !!brackets.pop();
    value = lambda || VALUE_AFTER.has(name);
    carriesOn = value && !lambda && name !== "then" && name !== "else";
    before = name;
  }
  return { texts, values };
}

/** Where the string that opens at `start` ends; an unbalanced quote is over where the block it is written in is. */
function stringEnd(text: string, start: number): number {
  let end = text.indexOf('"', start + 1);
  while (end >= 0 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
  end = end < 0 ? text.length : end + 1;
  const inside = text.slice(start, end);
  const cut = inside.includes("\n") ? inside.search(BLOCK_END_LINE) : -1;
  return cut < 0 ? end : start + cut;
}

/** An XML name where a tag is: `<li class="a">`, `<br/>`; not `<MarshalAs(…)>`. */
const TAG_NAME = /[\p{L}_][\p{L}\p{N}_:.-]*(?=[\s/>])/uy;
/** How many times over the text may be read for literals that never close. */
const MAX_REREADS = 20;

/**
 * Reads the XML literal that starts at a `<`: an element, a document (`<?xml version="1.0"?>` and its element), a comment
 * or character data. Answers the place just past it, undefined where the `<` starts none: an element ends at the tag that
 * closes it (`</li>`, `</>`), and an attribute list has no such tag. The values written in a literal are added to `values`.
 */
function xmlLiteralReader(text: string, values: TextSpan[]): (start: number) => number | undefined {
  /** Per name, where its last closing tag stands ("" is `</>`): past it no element of the name closes. */
  const lastClose = new Map<string, number>();
  for (const close of text.matchAll(/<\/([^\s<>]*)/g)) lastClose.set(close[1]!, close.index);
  const closesAfter = (name: string, at: number): boolean => Math.max(lastClose.get(name) ?? -1, lastClose.get("") ?? -1) >= at;
  let budget = MAX_REREADS * text.length;
  /** The answer of a search from `from` that met the end of the file. */
  const unfound = (from: number): undefined => {
    budget -= text.length - from;
    return undefined;
  };

  /** Just past the next `mark`. */
  const past = (mark: string, from: number): number | undefined => {
    const at = text.indexOf(mark, from);
    return at < 0 ? unfound(from) : at + mark.length;
  };
  /** Just past the `%>` of the value that starts at `at` (`<%= p.Name %>`); the literals in it may hold values too. */
  const pastValue = (at: number): number | undefined => {
    const marks = /<%=|%>/g;
    marks.lastIndex = at;
    let depth = 0;
    for (let m = marks.exec(text); m; m = marks.exec(text)) {
      depth += m[0] === "%>" ? -1 : 1;
      if (depth > 0) continue;
      values.push({ from: at, to: marks.lastIndex });
      return marks.lastIndex;
    }
    return unfound(at);
  };
  /** The tag that opens at `at`: its name ("" where a value states it) and the place just past its `>`. */
  const openTag = (at: number): { name: string; end: number } | undefined => {
    TAG_NAME.lastIndex = at + 1;
    const name = TAG_NAME.exec(text)?.[0] ?? "";
    let k = name ? at + 1 + name.length : text.startsWith("<%=", at + 1) ? pastValue(at + 1) : undefined;
    while (k !== undefined) {
      const c = text[k];
      if (c === undefined) return unfound(at);
      if (c === ">") return { name, end: k + 1 };
      if (c === '"' || c === "'") k = past(c, k + 1);
      else if (c === "<") k = text.startsWith("<%=", k) ? pastValue(k) : undefined;
      else k++;
    }
    return undefined;
  };

  return (start) => {
    let at = start;
    /** The end of a document's part before its element, which is the value where no element follows. */
    let prolog: number | undefined;
    const valuesBefore = values.length;
    /** The answer where the literal reads no further than `at`. */
    const stopped = (): number | undefined => {
      budget -= at - start;
      values.length = valuesBefore;
      return prolog;
    };
    /** The names of the elements open at `at`, innermost last, and how many of each. */
    const open: string[] = [];
    const held = new Map<string, number>();
    /** Ends the innermost element of `name`, and any left open in it; `</>` ends the innermost of all. */
    const close = (name: string | undefined): void => {
      if (name === undefined || !held.get(name)) return;
      for (let last = open.pop(); last !== undefined; last = open.pop()) {
        held.set(last, held.get(last)! - 1);
        if (last === name) return;
      }
    };
    while (budget > 0) {
      const inProlog = open.length === 0 && (text[at + 1] === "?" || text[at + 1] === "!");
      let next: number | undefined;
      if (text.startsWith("<?", at)) next = past("?>", at);
      else if (text.startsWith("<!--", at)) next = past("-->", at);
      else if (text.startsWith("<![CDATA[", at)) next = past("]]>", at);
      else if (open.length > 0 && text.startsWith("<%=", at)) next = pastValue(at);
      else if (open.length > 0 && text.startsWith("</", at)) {
        next = past(">", at);
        if (next !== undefined) close(text.slice(at + 2, next - 1).trim() || open.at(-1));
      } else {
        const tag = openTag(at);
        next = tag?.end;
        if (tag && text[tag.end - 2] !== "/") {
          if (open.length === 0 && !closesAfter(tag.name, tag.end)) return stopped();
          open.push(tag.name);
          held.set(tag.name, (held.get(tag.name) ?? 0) + 1);
        }
      }
      if (next === undefined) return stopped();
      if (inProlog && (prolog !== undefined || text[at + 1] === "?")) {
        prolog = next;
        while (/\s/.test(text[next] ?? "")) next++;
        at = next;
        if (text[at] !== "<") return prolog;
        continue;
      }
      if (open.length === 0) return next;
      const mark = past("<", next);
      if (mark === undefined) return stopped();
      at = mark - 1;
    }
    return undefined;
  };
}

// ─── Lambdas and statement blocks ───────────────────────────────────────────

/** `Sub(` / `Function(` where a value or a statement stands: after an operator, a bracket or a keyword, or first on its line; `squad.Function(` is a member. */
const LAMBDA_HEAD = /(?:^|[=(,{)&+]|\b(?:Async|Iterator|Return|Yield|Then|Else)\b)\s*(Sub|Function)\s*\(/gi;
const REM_LINE = /^\s*REM\b/i;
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
    const open = head.index + head[0].length - 1;
    let text = code;
    let close = matchingParen(text, open);
    for (let j = i + 1; close < 0; j++) {
      if (j >= lines.length || j - i > MAX_LAMBDA_HEADER) return undefined;
      text += `\n${vbCodeText(lines[j]!)}`;
      close = matchingParen(text, open);
    }
    if (/^\s*(?:$|As\b|REM\b)/i.test(text.slice(close + 1))) return head[1];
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
        for (let t = 0; t < times; t++) close(ownValue(CLOSED_BY, word) ?? word, i);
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
