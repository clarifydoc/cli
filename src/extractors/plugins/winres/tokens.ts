/** The words of a resource script: comments, preprocessor lines and `#if 0` arms are gone, adjacent strings are one. */

export interface Token {
  kind: "word" | "string" | "mark";
  /** A string's text without its quotes, its escapes read; a word or mark as written. */
  text: string;
  line: number;
  /** The first token of its line. */
  first: boolean;
}

const MARKS = new Set([",", "|", "(", ")", "+", "-", "{", "}", "&", "~", "<", ">", ";", "=", "*"]);
const isSpace = (c: string): boolean => c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === "\u001a" || c === "\0";

/** The string that opens at `open`: its text and the index past it. It ends on its line, unless a backslash carries it on. */
function readString(text: string, open: number): { value: string; end: number } {
  let value = "";
  let i = open + 1;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\n") return { value, end: i };
    if (c === '"') {
      if (text[i + 1] !== '"') return { value, end: i + 1 };
      value += '"';
      i++;
    } else if (c === "\\") {
      const next = text[i + 1];
      if (next === "t") value += "\t";
      else if (next === "n" || next === "r") value += " ";
      else if (next === "a") value += "\b";
      else if (next === "\\") value += "\\";
      else if (next === '"') {
        // `"C:\"` closes at its quote; `"\"goal\""` holds one.
        const after = /[^ \t]/.exec(text.slice(i + 2, i + 80))?.[0];
        if (after === undefined || after === "," || after === "\r" || after === "\n") {
          value += "\\";
          continue;
        }
        value += '"';
      } else if (next === "\n") value += "";
      else {
        value += "\\";
        continue;
      }
      i++;
    } else if (c !== "\r") value += c;
  }
  return { value, end: i };
}

/** An open `#if`: whether its arm is dead, and whether an arm before was the one a literal 1 chose. */
interface Arm {
  dead: boolean;
  taken: boolean;
}

/** Only a literal makes an arm dead: a 0, or a 1 on an arm before it. */
function directive(line: string, arms: Arm[]): void {
  const m = /^#[ \t]*(if|ifdef|ifndef|elif|else|endif)\b[ \t]*(\S*)/.exec(line);
  if (!m) return;
  const [, name, value] = m;
  if (name === "endif") arms.pop();
  else if (name === "else" || name === "elif") {
    const arm = arms[arms.length - 1];
    if (!arm) return;
    arm.dead = arm.taken || (name === "elif" && value === "0");
    arm.taken ||= name === "elif" && value === "1";
  } else arms.push({ dead: name === "if" && value === "0", taken: name === "if" && value === "1" });
}

export function tokensOf(text: string): Token[] {
  const out: Token[] = [];
  const arms: Arm[] = [];
  let line = 1;
  let first = true;
  const push = (kind: Token["kind"], value: string): void => {
    out.push({ kind, text: value, line, first });
    first = false;
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (c === "\n") {
      line++;
      first = true;
      i++;
    } else if (isSpace(c)) i++;
    else if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : close + 2;
      for (; i < end; i++) if (text[i] === "\n") line++;
    } else if ((c === "/" && text[i + 1] === "/") || (c === "#" && first) || arms.some((arm) => arm.dead)) {
      let end = text.indexOf("\n", i);
      if (end < 0) end = text.length;
      if (c === "#") directive(text.slice(i, end), arms);
      i = end;
    } else if (c === '"' || (c === "L" && text[i + 1] === '"')) {
      const { value, end } = readString(text, c === "L" ? i + 1 : i);
      const before = out[out.length - 1];
      if (before?.kind === "string") before.text += value;
      else push("string", value);
      for (; i < end; i++) if (text[i] === "\n") line++;
    } else if (MARKS.has(c)) {
      push("mark", c);
      i++;
    } else {
      let end = i + 1;
      while (end < text.length) {
        const n = text[end]!;
        if (n === "\n" || n === '"' || isSpace(n) || MARKS.has(n) || (n === "/" && (text[end + 1] === "*" || text[end + 1] === "/"))) break;
        end++;
      }
      push("word", text.slice(i, end));
      i = end;
    }
  }
  return out;
}
