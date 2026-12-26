/**
 * Finds the regular expressions of a Rust file and reads their text: every `js_regex!(…)`, `dynamic(…)`,
 * `JsRegex::new(…)` and `JsRegex::plain(…)`, inside other macros too, and every replace that escapes by hand.
 */
import { boundAt, valueAt } from "./rust-names.mjs";
import { ahead, HOLE, importing, split } from "./rust-source.mjs";

/** Methods that give the text they are called on. */
const SAME_TEXT = new Set(["to_string", "to_owned", "into", "as_str", "as_ref", "clone", "into_owned"]);
/** The characters with a meaning in a pattern, without `|`: a table cell in Markdown escapes that one alone. */
const META = /^[$^*+?.()[\]{}]$/;

/** The text of an expression, `X` for each part that is only known when it runs; null when all of it is. */
function textOf({ tokens, from, to }, constants, depth = 0) {
  while (from < to && /^(?:&|\*|mut)$/.test(tokens[from].text)) from++;
  if (from >= to || depth > 8) return null;
  const read = (part) => textOf(part, constants, depth + 1);
  /** The text of a name, or of a path that ends with one, where this expression stands. */
  const look = (...path) => {
    const value = valueAt(tokens, from, path, constants);
    return value ? read(value) : null;
  };
  const sum = split(tokens, from, to, "+");
  if (sum.length > 1) return joined(sum.map(read), "");
  const last = tokens[to - 1];
  if (to - from === 1) {
    if (last.kind === "string" || last.kind === "char") return last.value;
    if (last.kind !== "word") return null;
  }
  const inside = { tokens, from: last.mate + 1, to: to - 1 };
  if (last.mate === from && last.text === ")") return read(inside);
  if (last.mate > from) {
    const [mark, name] = [tokens[last.mate - 2]?.text, tokens[last.mate - 1].text];
    const front = { tokens, from, to: last.mate - 2 };
    if (mark === "." && SAME_TEXT.has(name)) return read(front);
    // The pattern of another expression is judged where that one is written.
    if (mark === "." && name === "source") return "X";
    if (mark === "." && (name === "concat" || name === "join") && tokens[front.to - 1]?.text === "]" && tokens[front.to - 1].mate <= from + 1) {
      const between = name === "concat" ? "" : read(inside);
      const list = tokens[front.to - 1];
      return between === null ? null : joined(split(tokens, list.mate + 1, front.to - 1, ",").map(read), between);
    }
    if (mark === "::" && /^(?:from|Borrowed|Owned)$/.test(name)) return read(inside);
    if (name === "!" && mark === "concat") return joined(split(tokens, inside.from, inside.to, ",").map(read), "");
    if (name === "!" && mark === "format") return formatted(split(tokens, inside.from, inside.to, ","), read, look);
    if (name === "!" && inside.from === inside.to) return look(`${mark}!`);
    return null;
  }
  const steps = split(tokens, from, to, "::");
  return steps.every((step) => step.to - step.from === 1 && tokens[step.from].kind === "word") ? look(...steps.map((step) => tokens[step.from].text)) : null;
}

const joined = (texts, between) => (texts.every((t) => t === null) ? null : texts.map((t) => t ?? "X").join(between));

/** What `format!` makes of its arguments. */
function formatted([template, ...values], read, look) {
  const text = template && read(template);
  if (text === null || text === undefined) return null;
  const names = new Map(values.filter((v) => v.tokens[v.from + 1]?.text === "=").map((v) => [v.tokens[v.from].text, { ...v, from: v.from + 2 }]));
  let next = 0;
  return text.replace(HOLE, (hole, written) => {
    if (written === undefined) return hole[0];
    const name = written.trim();
    const value = name === "" ? values[next++] : /^\d+$/.test(name) ? values[Number(name)] : names.get(name);
    return (value ? read(value) : look(name)) ?? "X";
  });
}

/** Whether the declaration that starts at `at` can be used from another file. */
const isPublic = (tokens, at) => tokens[at - 1]?.text === "pub" || (tokens[at - 1]?.text === ")" && tokens[tokens[at - 1].mate - 1]?.text === "pub");

/**
 * What a file's code does with patterns. `patterns` are `{ line, source, flags, written }`, `source` null where the text
 * is not in the sources; `escapes` the replaces that write a backslash before what they found; `engines` the lines that
 * name `regress` itself. `tokens` have no comments; `constants` are those of all files (`constantsOf`).
 */
export function rustPatterns(tokens, constants) {
  const read = (part) => (part ? textOf(part, constants) : null);
  const found = { patterns: [], escapes: [], engines: [] };
  const unread = (line, name) => found.patterns.push({ line, source: null, flags: "", written: name });
  const inUse = importing(tokens);
  const called = new Map([["js_regex", "js_regex"], ["JsRegex", "JsRegex"]]);
  // A file's own function of that name is another one, unless the file imports this one.
  const brought = tokens.some((t, i) => inUse[i] && (t.text === "dynamic" || (t.text === "*" && tokens[i - 2]?.text === "js_regex")));
  if (brought || !tokens.some((t, i) => t.text === "dynamic" && tokens[i - 1]?.text === "fn")) called.set("dynamic", "dynamic");
  let use = -1;
  tokens.forEach((token, i) => {
    if (token.text === "use") use = i;
    const of = tokens[i - 1]?.text;
    if (token.text === "as" && called.has(of) && tokens[i + 1]?.kind === "word") {
      called.set(tokens[i + 1].text, called.get(of));
      // Another file's calls under that name would not be seen.
      if (inUse[i] && isPublic(tokens, use)) unread(token.line, `${of} as ${tokens[i + 1].text}`);
    }
    // `type Pattern = JsRegex;`
    if (token.text !== "type" || tokens[i + 2]?.text !== "=" || tokens[ahead(tokens, i + 3, /^;$/) - 1]?.text !== "JsRegex") return;
    called.set(tokens[i + 1].text, "JsRegex");
    if (isPublic(tokens, i)) unread(token.line, `JsRegex as ${tokens[i + 1].text}`);
  });
  /** The pattern and flags given in the brackets at `open`. */
  const given = (open) => {
    const [source, flags] = split(tokens, open + 1, tokens[open].mate, ",");
    // What a macro is called with stands at the call.
    const handed = source && tokens.slice(source.from, source.to).some((t) => t.kind === "word" && /^\$(?!crate$)/.test(t.text));
    return { source: handed ? null : read(source), flags: read(flags) ?? "", written: written(source) };
  };
  const written = (part) => (part ? part.tokens.slice(part.from, part.to).map((t, k, own) => (k > 0 && own[k - 1].end < t.start ? " " : "") + t.text).join("") : "");
  tokens.forEach((token, i) => {
    if (token.text === "regress" && token.kind === "word") found.engines.push(token.line);
    const next = (k) => tokens[i + k]?.text;
    const qualifier = tokens[i - 1]?.text === "::" ? tokens[i - 2]?.text : undefined;
    const what = token.kind === "word" ? called.get(token.text) ?? (token.text === "dynamic" && qualifier === "js_regex" ? "dynamic" : undefined) : undefined;
    if (what === undefined || inUse[i] || tokens[i - 1]?.text === "." || tokens[i - 1]?.text === "fn") return;
    const site = (open, name) => (tokens[open]?.mate > open ? found.patterns.push({ line: token.line, ...given(open) }) : unread(token.line, name));
    if (what === "js_regex" && next(1) === "!" && tokens[i + 2]?.mate > i) site(i + 2);
    // `Club::dynamic(…)` is a type's own function. `let make = dynamic;` takes this one along unseen.
    if (what === "dynamic" && !/^[A-Z]/.test(qualifier ?? "") && boundAt(tokens, i, token.text)?.item !== false) {
      if (next(1) === "(") site(i + 1);
      else if (qualifier === "js_regex" || (brought && !/^(?:[:=]|=>|::)$/.test(next(1)) && !/^(?:let|mut|ref|as)$/.test(tokens[i - 1]?.text))) unread(token.line, token.text);
    }
    // `JsRegex::new(…)` or `<JsRegex>::new(…)`.
    const path = what === "JsRegex" ? i + (next(1) === ">" ? 2 : 1) : -1;
    if (tokens[path]?.text === "::" && /^(?:new|plain)$/.test(tokens[path + 1]?.text)) site(tokens[path + 2]?.text === "(" ? path + 2 : -1, `${token.text}::${tokens[path + 1].text}`);
  });
  tokens.forEach((token, i) => {
    if (token.text !== "." || !/^(?:replace|replacen|replace_with)$/.test(tokens[i + 1]?.text) || tokens[i + 2]?.text !== "(") return;
    const [of, by] = split(tokens, i + 3, tokens[i + 2].mate, ",");
    if (!by) return;
    const [what, replacement] = [read(of), read(by)];
    // What it is called on, back to the start of the statement.
    let from = i;
    while (from > 0 && !/^[;{}=,([]$/.test(tokens[from - 1].text)) from = tokens[from - 1].mate < from ? tokens[from - 1].mate : from - 1;
    const receiver = tokens.slice(from, i);
    const builds = receiver.findIndex((t) => called.get(t.text) === "js_regex" || called.get(t.text) === "dynamic");
    const open = builds < 0 ? -1 : receiver.findIndex((t, k) => k > builds && t.mate !== undefined);
    const pattern = open < 0 ? null : given(from + open);
    const plain = what !== null && META.test(what) && replacement === `\\${what}`;
    const inserted = by.tokens.slice(by.from, by.to).some((t) => t.kind === "string" && /^\\(?:\$|\{[^{])/.test(t.value));
    if (!plain && !(pattern || tokens[i + 1].text === "replace_with" ? inserted : replacement?.startsWith("\\$"))) return;
    // `.replace('\\', "\\\\")` before it: the backslash is escaped too.
    if (receiver.some((t, k) => t.text === "replace" && read(split(tokens, from + k + 2, tokens[from + k + 1].mate, ",")[0]) === "\\")) return;
    found.escapes.push({ line: token.line, pattern, written: written({ tokens, from: i + 1, to: tokens[i + 2].mate + 1 }) });
  });
  return found;
}
