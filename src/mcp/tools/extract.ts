/*
 * `clarifydoc_extract`: a function's source and its callees within a token budget — the one tool that reads source
 * text, at the analyzed spans. A route written with an inline handler (`RouteInfo.handlerEndLine`, no `handler`) is a
 * definition too, named `route:<METHOD> <path>`, spanning `line`..`handlerEndLine`; `inlineRouteDefinitions`
 * (core/route-symbol.ts, over the final `routeMap`, memoized) is the one list every symbol tool reads: `extract`,
 * `explain`'s Handler source, `trace`'s miss ("defined at …"), `search kinds=["symbol"]` and `rename_plan`.
 *
 * A class whose body exceeds `maxTokens` returns its member signatures — fields from the facts, each method from its
 * declaration at its start line, cut before the body, with `[line N]` — up to the budget or 120 members and a count of
 * the rest, plus the call that extracts one member; a class that fits is printed whole. With `package=` it reads an
 * installed package's export through `package-api.ts`.
 */
import { symbolAnswersTo } from "../../core/owner-paths.js";
import { ownerIndex } from "../../core/owner-paths.js";
import { readFile } from "fs/promises";
import { join } from "path";
import { cutText } from "../../core/visible-text.js";
import type { McpTool } from "../protocol.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, PropertyInfo, SymbolLink } from "../../types/analysis.js";
import { symbolKey } from "../store.js";
import { confidenceNote, fenced, joinLines, loc, numberArg, plural, requiredStringArg, stringArg } from "../format.js";
import { isTestPath, mustResolveFile, nearSymbols, requireAnalysis, resolveSymbolArg, stalenessHint, type ToolContext } from "./context.js";
import { bestNamed } from "../search-rank.js";
import { noResults } from "../empty.js";
import { packageApiText } from "../package-api.js";
import { declarationHeadLine } from "../../core/doc-comments.js";
import { manifestFor } from "../../extractors/registry.js";
import { analyzeWorkingFiles } from "../../core/changed-symbols.js";
import { untrackedAmong } from "../../core/source-revision.js";
import { inlineRouteDefinitions, inlineRouteSpan } from "../../core/route-symbol.js";

/** Rough tokens per character of source — the usual 4-characters-per-token rule. */
const CHARS_PER_TOKEN = 4;
/** Definitions of one name listed when it is ambiguous. */
const MAX_CANDIDATES = 12;
/** Callees withheld from the budget, listed by location. */
const MAX_WITHHELD = 25;

/** One function or method body to print: where it is and how it was reached. */
interface Span {
  file: string;
  symbol: string;
  line: number;
  endLine: number;
  depth: number;
  /** The call that reached it (absent for the seed). */
  via?: SymbolLink;
  /** What the definition's head above `line` holds: its decorators and the first words of its doc comment. */
  head?: Head;
  /** The class this span is, when it is one: what a body over the budget is replaced by the members of. */
  cls?: ClassInfo;
}

/** The definition's own decorators and doc, which say how far above `line` its head starts. */
interface Head {
  decorators?: readonly string[];
  doc?: string;
  language?: FileAnalysis["language"];
}

/** A definition the per-file analysis holds: its span and its head. */
interface Definition {
  symbol: string;
  line: number;
  endLine: number;
  head: Head;
  cls?: ClassInfo;
}

/** Member signatures listed for one class that does not fit; the rest is counted. */
const MAX_SIGNATURES = 120;
/** One signature's length, in characters. */
const MAX_SIGNATURE_CHARS = 200;

/**
 * `clarifydoc_extract`: a function's source and the source of what it calls,
 * cut at a token budget — the context an agent needs to change one function,
 * without reading whole files. Spans come from the per-file analysis (every
 * overload of the name), callees from the resolved call graph breadth-first;
 * what does not fit is listed by location with its size, so the agent can ask
 * for it. Read-only: source is read from disk at the analyzed spans, and a file
 * whose length changed since the analysis is flagged.
 */
export function extractTool(ctx: ToolContext): McpTool {
  return {
    name: "clarifydoc_extract",
    title: "Source of a function and what it calls",
    description: "Use for what one function does: its source, decorators and doc included, and its callees' within `maxTokens`. `depth` 0-3; `package`: an installed package's API (`symbol`: one export).",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "`Class.method` or a name." },
        file: { type: "string", description: "When the name is not unique." },
        depth: { type: "number" },
        maxTokens: { type: "number" },
        package: { type: "string" },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const loaded = await requireAnalysis(ctx);
      const pkg = stringArg(args, "package");
      if (pkg) return { text: await packageApiText(loaded, ctx.store.projectRoot, pkg.trim(), stringArg(args, "symbol")) };
      const symbol = resolveSymbolArg(loaded.summary, requiredStringArg(args, "symbol"));
      const fileArg = stringArg(args, "file");
      const depth = numberArg(args, "depth", 1, { min: 0, max: 3 });
      const maxTokens = numberArg(args, "maxTokens", 6000, { min: 200, max: 30000 });
      const file = fileArg ? mustResolveFile(loaded, fileArg) : undefined;
      const links = loaded.summary.symbolLinks ?? [];

      // Files that may define it: the one named, else every file a link
      // places a symbol of that name in.
      const want = symbol.toLowerCase();
      const named = (s: string) => symbolAnswersTo(s, want);
      const files = new Set<string>();
      if (file) files.add(file);
      else {
        for (const l of links) {
          if (named(l.targetSymbol)) files.add(l.targetFile);
          if (named(l.sourceSymbol)) files.add(l.sourceFile);
        }
        // A definition nothing links to: a function by its complexity row, a class by its node.
        for (const d of inlineRouteDefinitions(loaded.summary)) if (d.symbol.toLowerCase() === want) files.add(d.file);
        for (const c of loaded.summary.complexity ?? []) if (c.functions.some((f) => named(f.functionName))) files.add(c.filePath);
        for (const n of loaded.summary.classGraph?.nodes ?? []) if (!n.isFile && !n.isExternal && named(n.name)) files.add(n.filePath);
      }
      // The inline-handler routes the analysis states for a file, as definitions at their own span.
      const routeDefinitions = (f: string, a: FileAnalysis | null): Definition[] =>
        inlineRouteDefinitions(loaded.summary).filter((d) => d.file === f).map((d) => ({ symbol: d.symbol, line: d.line, endLine: d.endLine, head: { language: a?.language } }));
      const analyses = new Map<string, FileAnalysis | null>();
      const analysisOf = async (f: string) => {
        if (!analyses.has(f)) analyses.set(f, await ctx.store.fileAnalysis(f));
        return analyses.get(f) ?? null;
      };
      // A class is a definition the name can mean too (`Car`), though never a callee's span.
      const matched: Span[] = [];
      for (const f of [...files].sort()) {
        const a = await analysisOf(f);
        for (const def of [...definitions(a), ...classDefinitions(a)]) if (named(def.symbol)) matched.push({ file: f, ...def, depth: 0 });
        // A route written with an inline handler is a definition at its own span.
        for (const def of routeDefinitions(f, a)) if (def.symbol.toLowerCase() === want) matched.push({ file: f, ...def, depth: 0 });
      }
      // The definition the name names: the exact spelling first, production code before tests.
      const seeds = bestNamed(symbol, matched, (s) => s.symbol, (s) => isTestPath(loaded.summary, s.file));
      const definedIn = new Set(seeds.map((s) => `${s.file}::${s.symbol}`));
      if (seeds.length === 0) {
        const near = nearSymbols(loaded.summary, symbol);
        return {
          text: noResults({
            headline: `No function or method named \`${symbol}\`${file ? ` in ${file}` : ""} in the analysis.`,
            holds: [file ? "The file's analysis lists no definition of that name." : "No resolved call reaches or leaves a symbol of that name.", near?.line],
            next: [
              !!near && `clarifydoc_extract symbol="${near.first.name}" file="${near.first.file}"`,
              `clarifydoc_search query="${symbol}" kinds=["symbol"] — check the spelling`,
              !file && `clarifydoc_extract symbol="${symbol}" file="<the file that defines it>"`,
              await stalenessHint(ctx.store),
            ],
          }),
        };
      }
      if (definedIn.size > 1 && !file) {
        // Files git tracks first: an untracked copy is rarely the one meant, and is said to be one.
        const untracked = (await untrackedAmong(ctx.store.projectRoot, [...new Set(seeds.map((x) => x.file))])) ?? new Set<string>();
        const keys = [...definedIn].sort((a, b) => Number(untracked.has(a.split("::")[0]!)) - Number(untracked.has(b.split("::")[0]!)));
        const candidates = keys.slice(0, MAX_CANDIDATES).map((k) => {
          const [f, s] = k.split("::") as [string, string];
          const span = seeds.find((x) => x.file === f && x.symbol === s)!;
          return `- ${s}() ${loc(f, span.line)}${untracked.has(f) ? " (untracked)" : ""} → clarifydoc_extract symbol="${s}" file="${f}"`;
        });
        return {
          text: joinLines([
            `# \`${symbol}\` is defined in ${plural(definedIn.size, "place")} — pick one`,
            ...candidates,
            definedIn.size > MAX_CANDIDATES ? `  … ${definedIn.size - MAX_CANDIDATES} more (pass \`file\`)` : "",
          ]),
        };
      }

      // Callees, breadth-first, function/method spans only (a class's body is
      // not "what it calls"). Every overload of a name the call can mean is included.
      const bySource = new Map<string, SymbolLink[]>();
      for (const l of links) {
        if (l.relation && l.relation !== "calls" && l.relation !== "passes") continue;
        const k = symbolKey(l.sourceFile, l.sourceSymbol);
        const list = bySource.get(k);
        if (list) list.push(l);
        else bySource.set(k, [l]);
      }
      const spans: Span[] = [...seeds];
      const seen = new Set(seeds.map((s) => symbolKey(s.file, s.symbol)));
      let frontier = seeds;
      for (let d = 1; d <= depth; d++) {
        const next: Span[] = [];
        for (const node of frontier) {
          for (const l of bySource.get(symbolKey(node.file, node.symbol)) ?? []) {
            const k = symbolKey(l.targetFile, l.targetSymbol);
            if (seen.has(k)) continue;
            seen.add(k);
            const a = await analysisOf(l.targetFile);
            const defs = [...definitions(a), ...routeDefinitions(l.targetFile, a)].filter((x) => x.symbol === l.targetSymbol);
            // The overload the linker picked, when it did; else every one.
            const picked = defs.filter((x) => x.line === l.targetLine);
            for (const def of picked.length ? picked : defs) next.push({ file: l.targetFile, ...def, depth: d, via: l });
          }
        }
        spans.push(...next);
        frontier = next;
      }

      // Read the bodies and spend the budget in walk order; the seed always prints.
      const sources = new Map<string, string[] | null>();
      const linesOf = async (f: string): Promise<string[] | null> => {
        if (!sources.has(f)) {
          try {
            sources.set(f, (await readFile(join(ctx.store.projectRoot, f), "utf-8")).replace(/^\uFEFF/, "").split(/\r?\n/));
          } catch {
            sources.set(f, null);
          }
        }
        return sources.get(f) ?? null;
      };
      // Each file's content against the manifest before any of its lines is quoted: a span read from a file
      // that changed since is looked up again by name in what the file says now.
      const moved = await ctx.store.changedSinceAnalysis(new Set(spans.map((s) => s.file)));
      const current = new Map<string, Definition[]>();
      const currentDefinitions = async (f: string): Promise<Definition[]> => {
        if (!current.has(f)) {
          const now = (await analyzeWorkingFiles(ctx.store.projectRoot, [f]).catch(() => new Map())).get(f);
          const language = analyses.get(f)?.language;
          // An inline route is found again by its symbol among the working file's own routes.
          const known = new Set(inlineRouteDefinitions(loaded.summary).filter((d) => d.file === f).map((d) => d.symbol));
          const routesNow: Definition[] = [];
          for (const r of now?.routes ?? []) {
            const span = inlineRouteSpan(r);
            if (span && known.has(span.symbol)) routesNow.push({ ...span, head: { language } });
          }
          current.set(f, now && language ? [...definitions({ ...now, language } as FileAnalysis), ...classDefinitions({ ...now, language } as FileAnalysis), ...routesNow] : []);
        }
        return current.get(f)!;
      };
      const blocks: string[] = [];
      const withheld: Array<{ span: Span; tokens: number }> = [];
      const stale = new Set<string>();
      const refound = new Set<string>();
      const removed = new Set<string>();
      let used = 0;
      for (const original of spans) {
        let span = original;
        let unverified = false;
        if (moved.get(span.file) === "removed") {
          removed.add(span.file);
          continue;
        }
        if (moved.get(span.file) === "changed") {
          const again = (await currentDefinitions(span.file)).filter((d) => d.symbol === span.symbol);
          const nearest = again.sort((a, b) => Math.abs(a.line - span.line) - Math.abs(b.line - span.line))[0];
          if (nearest) {
            span = { ...span, line: nearest.line, endLine: nearest.endLine, head: nearest.head, ...(nearest.cls ? { cls: nearest.cls } : {}) };
            refound.add(span.file);
          } else unverified = true;
        }
        const lines = await linesOf(span.file);
        if (!lines) continue;
        const lineCount = analyses.get(span.file)?.lineCount;
        // No manifest to judge by: the line count is the only sign left.
        if (!moved.has(span.file) && lineCount !== undefined && Math.abs(lineCount - lines.length) > 1) stale.add(span.file);
        // The decorators, attributes and doc comment above the definition are part of what it says.
        const from = span.head ? declarationHeadLine(lines, span.line, span.head.language ? manifestFor(span.head.language)?.docComments : undefined, span.head) : span.line;
        const body = lines.slice(from - 1, span.endLine).join("\n");
        const tokens = Math.ceil(body.length / CHARS_PER_TOKEN);
        if (span.depth > 0 && used + tokens > maxTokens) {
          withheld.push({ span, tokens });
          continue;
        }
        if (span.depth === 0 && span.cls && tokens > maxTokens) {
          // A class whose body does not fit: its API, not its first screenful.
          const { lines: sigs, tokens: sigTokens } = memberSignatures(span.cls, lines, span.line, Math.max(200, maxTokens - used));
          used += sigTokens;
          blocks.push(
            `## ${span.symbol} (class) — ${span.file}:${from}-${span.endLine} — body ≈${tokens} tokens, over the ${maxTokens}-token budget: member signatures`,
            ...(unverified ? ["⚠ Lines unverified: the file changed since the analysis and no definition of this name is in it now."] : []),
            fenced(sigs.join("\n")),
            `Extract one member by name: clarifydoc_extract symbol="${span.symbol}.<member>" file="${span.file}", or raise \`maxTokens\` for the whole body.`,
            "",
          );
          continue;
        }
        used += tokens;
        const how = span.via
          ? ` — ${span.via.viaMacro ? `reached through the macro ${span.via.viaMacro}, used` : `called as ${span.via.callName}`} at ${loc(span.via.sourceFile, span.via.sourceLine)}${confidenceNote(span.via.confidence, span.via.resolvedBy, span.via.strategy)}`
          : "";
        blocks.push(
          `## ${span.symbol}() — ${span.file}:${from}-${span.endLine}${span.depth ? ` (hop ${span.depth})` : ""}${how}`,
          ...(unverified ? ["⚠ Lines unverified: the file changed since the analysis and no definition of this name is in it now."] : []),
          fenced(span.depth === 0 && tokens > maxTokens ? `${cutText(body, maxTokens * CHARS_PER_TOKEN)}\n… (cut at the budget)` : body),
          "",
        );
      }

      const callees = spans.length - seeds.length;
      return {
        text: joinLines([
          `# ${symbol} — ${plural(seeds.length, "definition")}${depth ? `, ${plural(callees, "callee")} within ${plural(depth, "hop")}` : ""} · ≈${used} tokens`,
          stale.size ? `(changed since the analysis — lines may be off: ${[...stale].join(", ")})` : "",
          refound.size ? `(changed since the analysis — definitions found again by name in the current text: ${[...refound].join(", ")})` : "",
          removed.size ? `(removed since the analysis, not quoted: ${[...removed].join(", ")})` : "",
          "",
          ...blocks,
          withheld.length ? `## Withheld — over the ${maxTokens}-token budget (${withheld.length})` : "",
          ...withheld.slice(0, MAX_WITHHELD).map(({ span, tokens }) =>
            `- ${span.symbol}() ${span.file}:${span.line}-${span.endLine} ≈${tokens} tokens (hop ${span.depth})`),
          withheld.length > MAX_WITHHELD ? `  … ${withheld.length - MAX_WITHHELD} more` : "",
          withheld.length ? "Raise `maxTokens`, or extract one of them by name." : "",
        ]),
      };
    },
  };
}

/** The head of a function, method or class: what `declarationHeadLine` reads above it. */
function headOf(a: FileAnalysis, item: { decorators?: readonly string[]; doc?: string }): Head {
  return { language: a.language, ...(item.decorators?.length ? { decorators: item.decorators } : {}), ...(item.doc ? { doc: item.doc } : {}) };
}

/** Every class a file defines, by name — a definition a name can mean, though never a callee's span. */
function classDefinitions(a: FileAnalysis | null): Definition[] {
  if (!a) return [];
  const ids = ownerIndex(a);
  return (a.classes ?? []).filter((c) => c.line > 0 && c.endLine >= c.line).map((c) => ({ symbol: ids.classSymbol(c.name, c.line), line: c.line, endLine: c.endLine, head: headOf(a, c), cls: c }));
}

/** Every function and method a file defines, keyed the way symbol links name them (`Class.method`). */
function definitions(a: FileAnalysis | null): Definition[] {
  if (!a) return [];
  const out: Definition[] = [];
  // A nested or function-local declaration is named by its owner path, as the links name it.
  const ids = ownerIndex(a);
  for (const fn of a.functions ?? []) out.push({ symbol: ids.functionSymbol(fn.name, fn.line), line: fn.line, endLine: fn.endLine, head: headOf(a, fn) });
  for (const cls of a.classes ?? []) {
    for (const m of cls.methods ?? []) out.push({ symbol: ids.functionSymbol(`${cls.name}.${m.name}`, m.line), line: m.line, endLine: m.endLine, head: headOf(a, m) });
  }
  return out;
}

/**
 * A class's members as signatures: fields and properties from the facts (name, type, modifiers), methods as
 * the source writes their declaration at the member's own line — whatever the language, up to the end of the
 * parameter list and before any body — or, where the file has moved on, from the facts. Capped at the budget.
 */
function memberSignatures(cls: ClassInfo, lines: string[], classLine: number, maxTokens: number): { lines: string[]; tokens: number } {
  const out: string[] = [declarationText(lines, classLine) ?? cls.name];
  const fields = (cls.properties ?? []).map(propertySignature);
  const methods = (cls.methods ?? []).map((m) => `${functionSignature(m, lines)}  [line ${m.line}]`);
  const all = [...fields, ...methods];
  let chars = out[0]!.length;
  let listed = 0;
  for (const sig of all) {
    if (listed >= MAX_SIGNATURES || (chars + sig.length) / CHARS_PER_TOKEN > maxTokens) break;
    out.push(`  ${sig}`);
    chars += sig.length + 3;
    listed++;
  }
  if (listed < all.length) out.push(`  … ${all.length - listed} more member${all.length - listed === 1 ? "" : "s"}`);
  return { lines: out, tokens: Math.ceil(chars / CHARS_PER_TOKEN) };
}

function propertySignature(p: PropertyInfo): string {
  const mods = [p.visibility, p.isStatic ? "static" : "", p.isReadonly ? "readonly" : ""].filter(Boolean).join(" ");
  return `${mods ? `${mods} ` : ""}${p.name}${p.type ? `: ${p.type}` : ""}`;
}

/** The method's declaration as the source spells it, else `name(params): return` from the facts. */
function functionSignature(m: FunctionInfo, lines: string[]): string {
  const written = m.line > 0 ? declarationText(lines, m.line) : null;
  if (written && written.includes(m.name)) return written;
  const params = (m.params ?? []).map((q) => `${q.name}${q.type ? `: ${q.type}` : ""}`).join(", ");
  return `${m.name}(${params})${m.returnType ? `: ${m.returnType}` : ""}`;
}

/**
 * The declaration that starts at a 1-based line: its first line, continued while parentheses are open (up to
 * six lines), cut before a body opened with `{`, whitespace collapsed, capped.
 */
function declarationText(lines: string[], line: number): string | null {
  const first = lines[line - 1];
  if (first === undefined) return null;
  let text = first;
  let depth = 0;
  for (let i = line; ; i++) {
    for (const ch of lines[i - 1] ?? "") {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
    }
    if (depth <= 0 || i - line >= 5 || i >= lines.length) break;
    text += ` ${lines[i]}`;
  }
  let cut = -1;
  depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "{" && depth <= 0) {
      cut = i;
      break;
    }
  }
  if (cut >= 0) text = text.slice(0, cut);
  text = text.replace(/\s+/g, " ").trim();
  return text.length > MAX_SIGNATURE_CHARS ? `${cutText(text, MAX_SIGNATURE_CHARS)}…` : text;
}
