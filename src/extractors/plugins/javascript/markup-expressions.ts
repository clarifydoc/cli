/**
 * Parses a Vue template's expressions in place: `{{ … }}`, bound attributes and a handler that sends a request in one
 * statement (`@click="axios.post(`/api/clubs/${club.id}/archive`)"` — `sendsRequest`: `fetch(…)` or a client verb
 * called with a URL, no top-level `;`) become `<setup>` statements, so the data-source reader reads the api-call at
 * the handler's line. Markup calls come from markup-calls.ts; handler text is cleaned per framework (Svelte
 * `cleanHandler` in `parsers/svelte-sfc.ts`).
 */

import { astroFrontmatter } from "../../../parsers/astro-sfc.js";
import { projectCalleeIn, sendsRequest } from "./markup-calls.js";
import { templateScopes } from "./template-scopes.js";
import { encodeTargets, templateTargets } from "./template-targets.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * The expressions a Vue or Svelte template evaluates when it renders — `{{ label(club) }}`,
 * `:msg="badge(m)"`, `v-for="p in sorted(players)"`, Svelte's `{fmtScore(n)}`, `{#if badge()}`,
 * `{#each rows() as r}`, `{@html crest(n)}`, `class={tone(n)}` — each kept in the parsed text
 * at its own place as a top-level statement (`;(label(club));`), so its calls are the
 * component's `<setup>` calls like those of its script, at their own lines. Handlers
 * (`@click`, `on:click`, `onfocus`) are the interactive elements' (`markupCalls`; a Vue handler sending a request in one statement is also an expression), a slot's
 * destructured parameters and a snippet's declaration are no expressions, and one that calls
 * nothing a project could define is left out.
 */
export function withMarkupExpressions(raw: string, blanked: string, kind: "vue" | "svelte" | "astro"): string {
  const vueTemplate = kind === "vue" ? templateText(raw, true) : "";
  const spans = kind === "vue" ? [...vueExpressions(vueTemplate), ...vueHandlerRequests(vueTemplate), ...vueTemplateWrites(vueTemplate)] : kind === "astro" ? astroExpressions(raw) : svelteExpressions(raw);
  let out = blanked;
  // Back to front: a replacement changes the columns after it, never the lines.
  for (const { start, end, expr, mark } of spans.sort((a, b) => b.start - a.start)) {
    if (!mark && !projectCalleeIn(expr)) continue;
    // Only in the template: the blanked text is blank there (a script keeps its own text).
    if (!/^\s*$/.test(out.slice(start, end))) continue;
    // A statement that spans lines keeps them (after the comment), so the lines below do not move.
    const text = mark ? mark + out.slice(start, end).replace(/[^\n\r]/g, "") : `;(${decodeEntities(expr)});`;
    out = `${out.slice(0, start)}${text}${out.slice(end)}`;
  }
  return out;
}

/**
 * The lines the template statements of `withMarkupExpressions` (and a Svelte `{#await}`) took: where the parsed text
 * differs from the file with only its scripts kept. A script statement sharing a line with a template one is read
 * as the template's (a one-line component).
 */
function templateLines(scriptsOnly: string, parsed: string): Set<number> {
  const a = scriptsOnly.split("\n");
  const b = parsed.split("\n");
  const lines = new Set<number>();
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) lines.add(i + 1);
  return lines;
}

/**
 * Marks the `<setup>` calls a template wrote (`CallInfo.fromTemplate`): those on a line `withMarkupExpressions` filled.
 * `scriptsOnly` is the file with everything but its scripts blanked, `parsed` the text the scan read.
 */
export function markTemplateCalls(analysis: { functions: readonly { name: string; calls: { line: number; fromTemplate?: true }[] }[] }, scriptsOnly: string, parsed: string): void {
  const setup = analysis.functions.find((f) => f.name === "<setup>");
  if (!setup || setup.calls.length === 0) return;
  const lines = templateLines(scriptsOnly, parsed);
  if (lines.size === 0) return;
  for (const c of setup.calls) if (lines.has(c.line)) c.fromTemplate = true;
}

interface Span { start: number; end: number; expr: string; /** Written in place of the statement: a comment the reactive-cell reader finds. */ mark?: string }

/** The comment a template write leaves in the parsed text: what the reactive-cell reader looks for. */
export const TEMPLATE_WRITE_MARK = "/*tpl-write ";

/** An expression that may change a value: an assignment, an increment, a collection mutator. */
const WRITES = /(?<![=!<>])(?:[-+*\/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)?=(?![=>])|\+\+|--|\.\s*(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear)\s*\(/;

/**
 * The inline statements a template runs that write the component's state: `@click="page = 2"`,
 * `@click="filters.league = 3"`, `@input="showAll = !showAll"`, `v-model="query"` (the user's input writes it).
 * Each leaves a block comment at its place (`TEMPLATE_WRITE_MARK`, then the names it writes — `encodeTargets`) —
 * never the statement: the script's own cells and watchers are read from the parsed text, a statement there would
 * alias or declare names, and its calls and strings would be read by every text scan. A name the template binds
 * below the element (a `v-for` variable, a slot parameter) is not the component's and is left out.
 */
function vueTemplateWrites(t: string): Span[] {
  if (!t.includes("@") && !t.includes("v-on:") && !t.includes("v-model")) return [];
  const scopes = templateScopes(t);
  const spans: Span[] = [];
  const tagRegex = /<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>/g;
  for (const tag of t.matchAll(tagRegex)) {
    const attrs = tag[2] ?? "";
    if (!attrs.includes("@") && !attrs.includes("v-on:") && !attrs.includes("v-model")) continue;
    const attrsStart = tag.index! + 1 + tag[1]!.length;
    const bound = new Set((scopes.get(tag.index!) ?? []).flatMap((s) => s.names));
    for (const m of attrs.matchAll(/(?:^|\s)(@[\w:.-]+|v-on:[\w:.-]+|v-model(?::[\w-]+)?(?:\.\w+)*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      const model = m[1]!.startsWith("v-model");
      let expr = decodeEntities((m[3] ?? m[4] ?? "").replace(/\s+/g, " ").trim());
      // `v-model="query"` is the assignment `query = $event` the input's change runs.
      if (model && expr) expr = `${expr} = $event`;
      if (!expr || (!model && !WRITES.test(expr))) continue;
      const targets = encodeTargets(templateTargets(expr, bound));
      if (!targets) continue;
      const start = attrsStart + m.index! + m[0].length - m[2]!.length;
      spans.push({ start, end: start + m[2]!.length, expr, mark: `${TEMPLATE_WRITE_MARK}${targets} */` });
    }
  }
  return spans;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** One pass, so a decoded `&` never starts another entity (`&amp;lt;` is `&lt;`, not `<`). */
const decodeEntities = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ownValue(ENTITIES, e)!);

const blankOf = (m: string) => m.replace(/[^\n\r]/g, " ");

/** The template part of a file: scripts, styles and comments blanked, offsets kept. */
function templateText(raw: string, vue: boolean): string {
  let t = raw.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>|<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>|<!--[\s\S]*?--!?>/gi, blankOf);
  if (vue) {
    const m = /<template\b([^>]*)>([\s\S]*)<\/template>/i.exec(t);
    // A `lang="pug"` template is not HTML.
    if (!m || /\blang\s*=/.test(m[1]!)) return "";
    const from = m.index + m[0].indexOf(">") + 1;
    t = blankOf(t.slice(0, from)) + m[2] + blankOf(t.slice(from + m[2]!.length));
  }
  return t;
}

function vueExpressions(t: string): Span[] {
  const spans: Span[] = [];
  for (const m of t.matchAll(/\{\{([\s\S]*?)\}\}/g)) spans.push({ start: m.index!, end: m.index! + m[0].length, expr: m[1]! });
  // Bound attributes: `:msg`, `v-bind:x`, `v-if`, `v-else-if`, `v-show`, `v-html`, `v-text`, `v-for` — never `@x`/`v-on`, `v-model`, a slot's parameters.
  for (const m of t.matchAll(/\s(:[^\s=]+|v-(?:bind|if|else-if|show|html|text|for|memo)[^\s=]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    let expr = m[3] ?? m[4] ?? "";
    // `p in players` / `(p, i) of players`: the collection is what is evaluated.
    if (m[1]!.startsWith("v-for")) expr = expr.replace(/^[\s\S]*?\s(?:in|of)\s+/, "");
    const quote = m.index! + m[0].length - m[2]!.length;
    spans.push({ start: quote, end: m.index! + m[0].length, expr });
  }
  return spans;
}

/**
 * The handlers that send a request themselves (`@click="axios.post(`/api/clubs/${club.id}/archive`)"`,
 * `@click="(c) => fetch(…)"`): kept at their own place like any expression, so the data-source reader sees the
 * call. Handlers are otherwise the interactive elements' (`markupCalls`); one with several statements is
 * left to them.
 */
function vueHandlerRequests(t: string): Span[] {
  if (!t.includes("@") && !t.includes("v-on:")) return [];
  const spans: Span[] = [];
  for (const m of t.matchAll(/\s(@[\w:.-]+|v-on:[\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    const expr = decodeEntities(m[3] ?? m[4] ?? "");
    if (!sendsRequest(expr)) continue;
    const quote = m.index! + m[0].length - m[2]!.length;
    spans.push({ start: quote, end: m.index! + m[0].length, expr });
  }
  return spans;
}

/** Attribute names whose braces are handlers, actions or bindings, never a value the markup computes. */
const NOT_VALUE = /\s(?:on[\w:.|-]*|(?:bind|use|transition|in|out|animate|let):[\w.|-]+)\s*=\s*["']?$/;

function svelteExpressions(raw: string): Span[] {
  const t = templateText(raw, false);
  const spans: Span[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== "{") continue;
    const end = closingBrace(t, i);
    if (end < 0) continue;
    const open = i;
    i = end;
    if (NOT_VALUE.test(t.slice(Math.max(0, open - 60), open))) continue;
    const expr = svelteExpression(t.slice(open + 1, end));
    if (expr) spans.push({ start: open, end: end + 1, expr });
  }
  return spans;
}

/**
 * An Astro component's markup: every `{expression}` outside the frontmatter, scripts and styles
 * (`{fmtScore(n)}`, `<Crest src={crestUrl(club)} />`, `{clubs.map((c) => <li>{label(c)}</li>)}`).
 * An expression that holds markup of its own is not TypeScript: its nested `{…}` are read, and
 * the head before the first element (`getClubs().map((c) => `) is read with `null` for the markup.
 */
function astroExpressions(raw: string): Span[] {
  const fence = astroFrontmatter(raw);
  const blankOfFm = fence ? blankOf(raw.slice(0, fence.close)) + raw.slice(fence.close) : raw;
  const t = templateText(blankOfFm, false);
  const spans: Span[] = [];
  const scan = (from: number, to: number): void => {
    for (let i = from; i < to; i++) {
      if (t[i] !== "{") continue;
      const end = closingBrace(t, i);
      if (end < 0 || end >= to) continue;
      const open = i;
      i = end;
      const inner = t.slice(open + 1, end);
      const markup = inner.search(/<[A-Za-z][\w.:-]*[\s/>]/);
      if (markup >= 0) {
        // The callback's head (`getClubs().map((c) => `) is evaluated too: read it with `null` for the markup.
        const head = headExpression(inner.slice(0, markup));
        if (head && !NOT_VALUE.test(t.slice(Math.max(0, open - 60), open))) spans.push({ start: open, end: open + 1 + markup, expr: head });
        scan(open + 1, end);
        continue;
      }
      if (NOT_VALUE.test(t.slice(Math.max(0, open - 60), open))) continue;
      const expr = inner.trim().replace(/^\.\.\./, "");
      if (expr) spans.push({ start: open, end: end + 1, expr });
    }
  };
  scan(0, t.length);
  return spans;
}

/** `getClubs().map((c) => ` → `getClubs().map((c) => null)`: the text before markup, its open brackets closed; null when it is no call. */
function headExpression(head: string): string | null {
  const stack: string[] = [];
  for (let i = 0; i < head.length; i++) {
    const ch = head[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const stop = head.indexOf(ch, i + 1);
      if (stop < 0) return null;
      i = stop;
    } else if (ch === "(" || ch === "[" || ch === "{") stack.push(ch === "(" ? ")" : ch === "[" ? "]" : "}");
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.pop() !== ch) return null;
    }
  }
  const text = head;
  return stack.length === 0 && !/\(/.test(text) ? null : `${text}null${stack.reverse().join("")}`;
}

/** The index of the `}` closing the `{` at `open`, strings and nested braces aware; -1 when none. */
function closingBrace(t: string, open: number): number {
  let depth = 0;
  for (let i = open; i < t.length; i++) {
    const ch = t[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const stop = t.indexOf(ch, i + 1);
      // A lone apostrophe in text between braces is no string: keep the scan inside the line.
      if (stop < 0 || t.slice(i, stop).includes("\n") && ch !== "`") continue;
      i = stop;
    } else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i;
  }
  return -1;
}

/** What the markup tag `{…}` evaluates, or null for a block's close, a declaration, a debug tag, an await (its own hook). */
function svelteExpression(inner: string): string | null {
  const s = inner.trim();
  if (!s) return null;
  let m: RegExpExecArray | null;
  if ((m = /^#(?:if|key)\s+([\s\S]+)$/.exec(s))) return m[1]!;
  if ((m = /^#each\s+([\s\S]+?)\s+as\s[\s\S]*$/.exec(s))) return m[1]!;
  if ((m = /^:else\s+if\s+([\s\S]+)$/.exec(s))) return m[1]!;
  if (/^[#:/]/.test(s)) return null;
  if ((m = /^@(?:html|render)\s+([\s\S]+)$/.exec(s))) return m[1]!;
  if ((m = /^@const\s+[^=]+=\s*([\s\S]+)$/.exec(s))) return m[1]!;
  if (s.startsWith("@")) return null;
  return s.replace(/^\.\.\./, "");
}
