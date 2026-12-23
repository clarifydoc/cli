/** Shared plumbing for the tool implementations. */

import { bareSymbol } from "../../core/owner-paths.js";
import type { ProjectAnalysis } from "../../types/analysis.js";
import { assessFreshness, type FreshnessReport } from "../../core/manifest.js";
import { AnalysisStore, normalizePath, resolveFilePath, type LoadedAnalysis } from "../store.js";
import { ago, countMap, facts, plural, tally } from "../format.js";
import { STATUS_HINT } from "../empty.js";
import { distance, nearNames } from "../validate.js";
import { contextIndex } from "./decisions.js";
import type { ToolCallRecord } from "../usage.js";
import { commitRelation, describeCommitRelation } from "../../core/source-revision.js";
import { visibleName } from "../../core/visible-text.js";
import { isTestFile } from "../../core/test-file-detector.js";
import { unreadCodeLine } from "../../core/unread-code.js";
import { ignoreSuggestionLines, ignoreSuggestions } from "../../core/ignore-suggestions.js";

export interface ToolContext {
  store: AnalysisStore;
  /** The session's tool calls so far (the server wires it); absent in a bare context. */
  usage?: () => readonly ToolCallRecord[];
}

/** The loaded analysis, or a thrown message the model can act on. */
export async function requireAnalysis(ctx: ToolContext): Promise<LoadedAnalysis> {
  return ctx.store.load();
}

/**
 * Resolve a caller-supplied path against the analysis. Ambiguous or unknown
 * paths throw with the near misses listed — the model's next call then has the
 * exact path instead of guessing again.
 */
export function mustResolveFile(loaded: LoadedAnalysis, query: string): string {
  const { path, candidates } = resolveFilePath(loaded.index, loaded.summary.projectRoot, query);
  if (path) return path;
  if (candidates.length === 0) {
    const near = nearFiles(loaded.index.pathLookup.values(), query, loaded.summary.projectRoot);
    throw new Error(
      `No analyzed file matches "${query}". Paths are project-relative (e.g. src/api/users.ts). ` +
        (near.length ? `Did you mean ${near.map((n) => `\`${n}\``).join(", ")}? ` : "") +
        `Use clarifydoc_search to find one.`,
    );
  }
  throw new Error(
    `"${query}" matches ${candidates.length} files — pass one of:\n` +
      candidates.map((c) => `  ${c}`).join("\n"),
  );
}

/** Suggestions offered for a file that does not exist — more and the list is noise. */
const NEAR_FILES = 3;

/** A name's comparable stem: no extension, lower case, letters and digits only (`club_service` = `ClubService`). */
const stemOf = (path: string): { stem: string; ext: string } => {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : "";
  return { stem: (dot > 0 ? base.slice(0, dot) : base).toLowerCase().replace(/[^a-z0-9]/g, ""), ext };
};

/**
 * Up to three analyzed files a mistyped path may mean: the same extension (never another language's
 * file), a basename within two edits or the same once case and separators are ignored; the query's own
 * folder first. Empty when none is near.
 */
export function nearFiles(paths: Iterable<string>, query: string, projectRoot?: string): string[] {
  const q = normalizePath(query, projectRoot);
  const want = stemOf(q);
  if (!want.stem || !want.ext) return [];
  const dir = q.slice(0, Math.max(0, q.lastIndexOf("/")));
  const hits: Array<{ path: string; d: number; sameDir: number }> = [];
  for (const path of new Set(paths)) {
    const have = stemOf(path);
    if (have.ext !== want.ext || have.stem === "") continue;
    const d = distance(want.stem, have.stem);
    if (d > 2) continue;
    hits.push({ path, d, sameDir: path.toLowerCase().startsWith(`${dir}/`) || !dir ? 0 : 1 });
  }
  hits.sort((a, b) => a.d - b.d || a.sameDir - b.sameDir || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return hits.slice(0, NEAR_FILES).map((h) => h.path);
}

/** A symbol argument's spellings, in the order they are tried: as written, then `::` and `->` read as `.` (`Garage::park` is `Garage.park`). */
export function symbolSpellings(symbol: string): string[] {
  const dotted = symbol.replace(/::|->/g, ".");
  return dotted === symbol ? [symbol] : [symbol, dotted];
}

const symbolNames = new WeakMap<ProjectAnalysis, Set<string>>();

/** Every definition name the analysis holds, lower-cased, each with the dotted tails it can be asked by (`a.b.c`, `b.c`, `c`). */
function knownSymbolNames(summary: ProjectAnalysis): Set<string> {
  let names = symbolNames.get(summary);
  if (names) return names;
  names = new Set<string>();
  const add = (n: string | undefined): void => {
    if (!n) return;
    // An overload's id carries its parameter types (`Squad.Pick(int)`); the name alone asks for every one.
    const bare = bareSymbol(n);
    if (bare !== n) add(bare);
    let rest = n.toLowerCase();
    for (;;) {
      if (names!.has(rest)) return;
      names!.add(rest);
      const dot = rest.indexOf(".");
      if (dot < 0) return;
      rest = rest.slice(dot + 1);
    }
  };
  for (const c of summary.complexity ?? []) for (const f of c.functions) add(f.functionName);
  for (const n of summary.classGraph?.nodes ?? []) if (!n.isFile && !n.isExternal) add(n.name);
  for (const l of summary.symbolLinks ?? []) {
    add(l.sourceSymbol);
    add(l.targetSymbol);
  }
  symbolNames.set(summary, names);
  return names;
}

/**
 * The spelling of a symbol argument the analysis knows: as written first (our own ids use `::` for C++
 * nested types and Rust inline-module functions), else with `::`/`->` read as `.`. The argument as
 * written when neither is known, so a miss names what was asked (`Garage::park` finds `Garage.park`). Used by
 * `extract`, `trace`, `explain` and `rename_plan`.
 */
export function resolveSymbolArg(summary: ProjectAnalysis, symbol: string): string {
  const spellings = symbolSpellings(symbol);
  if (spellings.length === 1) return symbol;
  const known = knownSymbolNames(summary);
  return spellings.find((s) => known.has(s.toLowerCase())) ?? symbol;
}

export function projectName(summary: ProjectAnalysis): string {
  const root = (summary.projectRoot ?? "").replace(/\\/g, "/").replace(/\/$/, "");
  return root.split("/").pop() || root || "project";
}

/** ` — current` / ` — HEAD is N commits ahead…`; empty without git. */
async function commitRelationNote(store: AnalysisStore, analyzed: string): Promise<string> {
  const r = await commitRelation(store.projectRoot, analyzed).catch(() => null);
  if (!r) return "";
  return r.state === "current" ? " — current with HEAD" : ` — ${describeCommitRelation(r)}`;
}

/**
 * Whether the analysis still describes the source on disk. Wall-clock age
 * ("analyzed 3 hours ago") says nothing about whether the code moved, and the
 * manifest already carries an mtime and a hash per file, so this is the answer
 * the caller actually needs before deciding to re-analyze.
 */
async function sourceFreshness(store: AnalysisStore): Promise<string | undefined> {
  const f = await assessFreshness(store.analysisDir, store.projectRoot);
  switch (f.state) {
    case "fresh":
      return `unchanged since the analysis (${f.checked} files checked${f.head ? `; HEAD moved to ${f.head.now.slice(0, 8)} without touching them` : ""})`;
    case "changed": {
      const eg = [...f.changed, ...f.added, ...f.removed].slice(0, 3).map(visibleName).join(", ");
      return `${changeSummary(f)} since the analysis${eg ? ` (e.g. ${eg})` : ""}${f.sampled ? ", sampled" : ""} — call clarifydoc_analyze`;
    }
    case "extractor-changed":
      return "the extractor changed since this analysis — call clarifydoc_analyze with full=true";
    case "engine-older":
      return engineOlderNote(f);
    default:
      return undefined; // no manifest: nothing to compare against
  }
}

/**
 * The `Next:` suggestion for a result that came back empty.
 *
 * "Maybe nothing is analyzed" is the question behind most empty results, and
 * naming `clarifydoc_status` only delegates it. The manifest can answer it
 * here for the price of a few hundred stats — and an empty result is a rare
 * enough path to afford them, which is why this is called from misses and not
 * from every call. The stat budget is deliberately a tenth of the status
 * report's: a hint may be sampled, a status line should not be.
 */
export async function stalenessHint(store: AnalysisStore): Promise<string> {
  let report;
  try {
    report = await assessFreshness(store.analysisDir, store.projectRoot, { maxStats: 500 });
  } catch {
    return STATUS_HINT;
  }
  if (report.state === "extractor-changed") {
    return "clarifydoc_analyze full=true — the extractor changed since this analysis";
  }
  if (report.state === "engine-older") return `restart or reconnect the MCP server — ${engineOlderNote(report)}`;
  if (report.state === "changed") {
    return `clarifydoc_analyze — ${changeSummary(report)} since the analysis${report.sampled ? " (sampled)" : ""}`;
  }
  return STATUS_HINT;
}

/**
 * The analysis was written by a newer engine than this server runs: the server
 * is what is out of date, and re-analyzing from it would write the older
 * reading over the newer one (`clarifydoc_analyze` refuses to).
 */
export function engineOlderNote(f: Pick<FreshnessReport, "engine">): string {
  const running = f.engine?.running ?? "an older engine";
  const analysis = f.engine?.analysis ?? "a newer one";
  return `this server runs engine ${running}, older than the ${analysis} that wrote the analysis — restart or reconnect the MCP server to load the newer engine; the analysis itself is not stale`;
}

/** "3 changed, 1 added, 2 removed" — the parts that are non-zero, HEAD's move last. */
export function changeSummary(f: FreshnessReport): string {
  return [
    f.changed.length ? `${f.changed.length} changed` : "",
    f.added.length ? `${f.added.length} added` : "",
    f.removed.length ? `${f.removed.length} removed` : "",
    f.head ? `HEAD ${f.head.analyzed.slice(0, 8)} → ${f.head.now.slice(0, 8)}` : "",
  ].filter(Boolean).join(", ");
}

/**
 * The per-file side of freshness: one line for a subject file the manifest
 * says moved since the analysis, so an agent reading its facts knows the line
 * numbers and calls may be off before it acts on them. Null while it matches,
 * or when nothing can be compared.
 */
export async function fileChangedNote(store: AnalysisStore, path: string): Promise<string | null> {
  const state = (await store.changedSinceAnalysis([path])).get(path);
  if (!state) return null;
  const refresh = store.allowAnalyze ? "clarifydoc_analyze refreshes it" : "re-run `clarifydoc analyze --incremental` to refresh it";
  return state === "removed"
    ? `⚠ ${path} was removed or renamed since the analysis — what follows describes the file as it was; ${refresh}.`
    : `⚠ ${path} changed since the analysis — its facts and line numbers may be out of date; ${refresh}.`;
}

/** A row suffix for each listed file that moved since the analysis (`" (changed since the analysis)"`), "" for the rest. */
export async function rowFreshness(store: AnalysisStore, paths: Iterable<string>): Promise<(path: string) => string> {
  const moved = await store.changedSinceAnalysis(paths);
  return (path) => {
    const state = moved.get(path);
    return state ? ` (${state} since the analysis)` : "";
  };
}

/**
 * The line every answer ends with while the analysis no longer describes the
 * source: what moved, and how to refresh. Null while it is fresh, or when
 * nothing can be compared (no manifest). Checked at most every few seconds,
 * so a burst of calls costs one stat pass. `McpServerOptions.annotate` appends it to each tool's text; `clarifydoc_status`
 * and `clarifydoc_analyze` are left alone, being about exactly that.
 *
 * `assessFreshness` judges files changed, removed or added since the analysis (added files come from `git ls-files`,
 * in directories the analysis covers, written after its manifest — an extension-less one when it is a script
 * discovery would read by its `#!` line (`shebangScriptAt`) — never one discovery refuses: the manifest's `skipped`
 * files, a credential-looking name, a `.clarifydoc-ignore` match, or a file its plugin's `preprocess` skips, such as
 * a `package.json`), and HEAD against the commit it was made at (`sourceRevision`, also in the manifest); then one
 * bounded `rev-list --left-right --count` (`commitRelation`, core/source-revision.ts) says how: HEAD N commits ahead,
 * older, diverged, or the analyzed commit gone (rebased away). `clarifydoc_status` shows it on its commit row even when
 * HEAD moved without touching an analyzed file. An analysis a NEWER engine wrote is not stale (`engine-older`,
 * versions compared as numbers): the banner says the server is older and wants a restart, and `clarifydoc_analyze`
 * refuses to write the older reading over it (`EngineOlderError`). Per file, the subject of `clarifydoc_file`,
 * `clarifydoc_blast_radius` and `clarifydoc_explain` gets a `⚠ … changed since the analysis` line under the heading and
 * each listed dependent a `(changed since the analysis)` suffix (`AnalysisStore.changedSinceAnalysis`: a stat per path
 * against the manifest, a hash only where the mtime moved, verdicts kept per mtime). No manifest, no note. The
 * `post-git` hook (agents/hooks.ts) keeps it current: after a shell git command that moves the tree it starts one
 * detached incremental `analyze`, coalesced by a lock file, with the options the analysis was made with
 * (`Manifest.runOptions`, written by the analyzer: the output directory relative to the root, LSP on/off, git history,
 * the `--feature` deviations, the `--spec` / `--coverage` files given as project-relative paths (one outside the root
 * is dropped) — never a path outside the root or a secret; `refreshArgs`; the plain default for an older manifest).
 * Codex gets it in `hooks.json` and in the `config.toml` block alike.
 */
export function freshnessBanner(store: AnalysisStore, ttlMs = 10_000): () => Promise<string | null> {
  let at = 0;
  let last: Promise<string | null> = Promise.resolve(null);
  return () => {
    if (Date.now() - at < ttlMs) return last;
    at = Date.now();
    last = assessFreshness(store.analysisDir, store.projectRoot, { maxStats: 2000 })
      .then(async (f) => {
        if (f.state === "engine-older") return `⚠ Server older than the analysis: ${engineOlderNote(f)}.`;
        if (f.state === "extractor-changed") return `⚠ Stale: the extractor changed since this analysis — ${store.allowAnalyze ? "clarifydoc_analyze full=true" : "re-run `clarifydoc analyze`"} refreshes it.`;
        // The commit relation costs one `rev-list`, and only where HEAD moved.
        // A HEAD that moved without touching an analyzed file leaves the analysis right: no banner (status still says so).
        if (f.state !== "changed") return null;
        const rel = f.head ? await commitRelation(store.projectRoot, f.head.analyzed).then((r) => (r && r.state !== "behind" ? describeCommitRelation(r) : null), () => null) : null; // "behind" is the HEAD → clause already in changeSummary
        const refresh = store.allowAnalyze ? "clarifydoc_analyze" : "re-run `clarifydoc analyze --incremental`";
        return `⚠ Stale: ${changeSummary(f)}${rel ? ` and ${rel}` : ""} since this analysis — ${refresh} refreshes it.`;
      })
      .catch(() => null);
    return last;
  };
}

/**
 * The one-screen overview every session should start from: what was analyzed,
 * how stale it is, and how much of each dimension exists — so the model knows
 * which follow-up tool is worth calling.
 */
export async function statusReport(loaded: LoadedAnalysis, store: AnalysisStore): Promise<string> {
  const { summary } = loaded;
  const routes = summary.routeMap ?? [];
  // Routes served here: a contract operation the project only calls is counted apart.
  const apiRoutes = routes.filter((r) => r.kind === "api" && !r.consumed);
  const consumedContracts = routes.filter((r) => r.kind === "api" && r.consumed).length;
  const frontendRoutes = routes.filter((r) => r.kind === "frontend");
  const security = summary.securityIssues ?? [];
  const severities = tally(security, (s) => s.severity);
  const health = summary.healthScore;

  const lines: string[] = [
    `# ClarifyDoc — ${projectName(summary)}`,
    facts([
      ["root", summary.projectRoot],
      ["analyzed", `${summary.analyzedAt} (${ago(summary.analyzedAt)})`],
      ["commit", summary.sourceRevision ? `${summary.sourceRevision.commit.slice(0, 12)}${summary.sourceRevision.branch ? ` on ${summary.sourceRevision.branch}` : ""}${summary.sourceRevision.dirty ? `, ${plural(summary.sourceRevision.dirty, "uncommitted file")}` : ""}${await commitRelationNote(store, summary.sourceRevision.commit)}` : undefined],
      ["source", await sourceFreshness(store)],
      ["read", coverageLine(summary.coverage)],
      ["tests run", summary.testCoverage?.total
        ? `${Math.round((summary.testCoverage.covered / summary.testCoverage.total) * 100)}% of ${summary.testCoverage.total} counted lines in ${plural(summary.testCoverage.files.length, "file")}, from ${summary.testCoverage.sources.map((x) => `${x.file}${x.stale ? " (older than the sources)" : ""}`).join(", ")}`
        : undefined],
      ["files", summary.files.length],
      ["entry points", summary.entryPoints?.length
        ? Object.entries(summary.entryPoints.reduce<Record<string, number>>((m, e) => ({ ...m, [e.kind]: (m[e.kind] ?? 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join(", ")
        : undefined],
      ["health", health ? `${health.score}/100 (${health.grade})` : undefined],
      ["context docs", await contextLine(loaded, store)],
    ]),
    "",
  ];

  const prov = summary.provenance;
  if (prov) {
    lines.push(
      `signals: extractor ${prov.extractorVersion} · lsp ${prov.signals.lsp} · git history ${prov.signals.gitHistory}` +
        (prov.signals.gitSkipReason ? ` (${prov.signals.gitSkipReason})` : "") +
        (prov.parseFallbacks ? ` · parse fallbacks ${Object.values(prov.parseFallbacks).reduce((a, b) => a + b, 0)}` : ""),
    );
    // Config problems were verbose-console only, i.e. invisible to exactly the
    // people who configure a project and then analyze it from an editor.
    if (prov.config.warnings.length) {
      lines.push(
        ...prov.config.warnings.slice(0, 5).map((w) => `config warning: ${w}`),
        ...(prov.config.warnings.length > 5 ? [`config warning: +${prov.config.warnings.length - 5} more`] : []),
      );
    }
    lines.push("");
  }

  const frameworks = summary.detectedFrameworks ?? [];
  if (frameworks.length) {
    lines.push(
      `frameworks: ${frameworks
        .slice(0, 14)
        .map((f) => f.name)
        .join(", ")}${frameworks.length > 14 ? `, +${frameworks.length - 14} more` : ""}`,
    );
  }
  const subProjects = summary.subProjects ?? [];
  if (subProjects.length > 1) {
    lines.push(
      `sub-projects (${subProjects.length}): ${subProjects
        .slice(0, 8)
        .map((p) => `${p.name} [${p.kind}] ${p.root || "."}`)
        .join(" · ")}${subProjects.length > 8 ? " · …" : ""}`,
    );
  }

  lines.push(...orientation(summary));

  lines.push(
    "",
    `map: ${countMap(
      {
        "api routes": apiRoutes.length,
        "consumed contract operations": consumedContracts,
        "frontend routes": frontendRoutes.length,
        screens: (summary.screens ?? []).length,
        "outbound api calls": (summary.apiCalls ?? []).length,
        "frontend→backend links": (summary.apiRouteLinks ?? []).filter((l) => !l.sourceRole).length,
        "links from tests": (summary.apiRouteLinks ?? []).filter((l) => l.sourceRole === "test").length,
        "project dependencies": (summary.projectDependencies ?? []).length,
        "call traces": (summary.symbolLinks ?? []).length,
        entities: (summary.entityGraph?.nodes ?? []).length,
        "er relations": (summary.entityGraph?.edges ?? []).length,
        "data flows": (summary.dataFlows ?? []).length,
        migrations: (summary.migrations ?? []).length,
        "external packages": (summary.externalPackages ?? []).length,
      },
      // Keep the tier order (routes → screens → links → data), not size order.
      { sort: false },
    )}`,
  );
  lines.push(
    `findings: ${
      countMap({
        security: security.length,
        "layer violations": (summary.layerViolations ?? []).length,
        "duplicate groups": (summary.duplicates ?? []).length,
        hotspots: (summary.hotspots ?? []).length,
        suggestions: (summary.suggestions ?? []).length,
        "unused files": (summary.unusedFiles ?? []).length,
        "unreachable files": summary.deadCode?.files.length ?? 0,
        "unused exports": summary.deadCode?.exports.length ?? 0,
      }) || "none"
    }`,
  );
  if (security.length) {
    lines.push(`security by severity: ${countMap(severities)}`);
  }
  if (summary.lspStats) {
    lines.push(
      summary.lspStats.stale
        ? `lsp: stale — the enhancement predates this analysis and was not applied; run \`clarifydoc lsp-update\` to refresh it`
        : `lsp: ${summary.lspStats.serversUsed.join(", ") || "none"} (${summary.lspStats.lspResolvedCount} extra links)`,
    );
  }
  const unread = unreadCodeLine(summary.unreadCode);
  if (unread) lines.push(`not read: ${unread}${summary.unreadCode!.slice(0, 2).map((u) => `\n  e.g. ${u.examples[0]}`).join("")}`);
  const toIgnore = ignoreSuggestionLines(ignoreSuggestions(summary.files ?? [], summary.generatedRoots), 3);
  if (toIgnore.length) lines.push("", ...toIgnore);
  lines.push("", `analysis dir: ${store.analysisDir}`);
  // A project with no frameworks or sub-projects would otherwise leave a gap.
  return lines.filter((line, i) => line !== "" || lines[i - 1] !== "").join("\n");
}

/** "2 decision records, 1 context document (1 may be stale) — clarifydoc_context_docs", or undefined when none. */
async function contextLine(loaded: LoadedAnalysis, store: AnalysisStore): Promise<string | undefined> {
  try {
    const { docs, staleness } = await contextIndex(store, loaded);
    if (!docs.length) return undefined;
    const counts = countMap(tally(docs, (d) => ({ decision: "decision records", context: "context documents", schema: "schema dumps" })[d.kind]));
    const stale = docs.filter((d) => staleness.get(d.path)?.changedSince.length).length;
    return `${counts}${stale ? ` (${stale} may be stale)` : ""} — clarifydoc_context_docs`;
  } catch {
    return undefined;
  }
}

/**
 * Where to start, per sub-project: the files that start it (the entry files
 * the reachability pass found, with why) and how it is built, tested and
 * started (`projectCommands`, from its own manifests). What a newcomer — or
 * an agent's first turn — orients by.
 */
export function orientation(summary: Pick<ProjectAnalysis, "subProjects" | "fileProjects" | "deadCode" | "projectCommands">): string[] {
  const entries = summary.deadCode?.entries ?? [];
  const commands = summary.projectCommands ?? [];
  if (!entries.length && !commands.length) return [];
  const projects = summary.subProjects?.length ? summary.subProjects : [{ id: "root", name: "", root: "", kind: "unknown" as const }];
  const rows: string[] = [];
  for (const p of projects.slice(0, 8)) {
    const starts = entries.filter((e) => (summary.fileProjects?.[e.filePath] ?? "root") === p.id).slice(0, 3);
    const cmds = commands.filter((c) => c.projectId === p.id);
    if (!starts.length && !cmds.length) continue;
    const parts = [
      starts.length && `starts at ${starts.map((e) => `${e.filePath} (${e.reason})`).join(", ")}`,
      ...cmds.map((c) => `${c.kind} \`${c.command}\``),
    ].filter(Boolean);
    rows.push(`- ${projects.length > 1 ? `${p.name} (${p.root || "."}): ` : ""}${parts.join(" · ")}`);
  }
  return rows.length ? ["", "## Where to start", ...rows] : [];
}

/**
 * How much was actually read, when something was not: files the parser
 * recovered from, local imports that resolve nowhere, and frameworks a
 * sub-project depends on that yielded no route or screen — so an empty
 * answer is not taken for an empty project.
 */
export function coverageLine(c: ProjectAnalysis["coverage"]): string | undefined {
  if (!c) return undefined;
  const parts: string[] = [];
  if (c.parseErrors.files) {
    const w = c.parseErrors.worst[0]!;
    parts.push(`${plural(c.parseErrors.files, "file")} parsed with syntax errors (worst ${w.file}, ${Math.round(w.ratio * 100)}% unread)`);
  }
  if (c.imports.local && c.imports.resolved < c.imports.local) parts.push(`${c.imports.resolved}/${c.imports.local} relative imports resolved`);
  for (const g of c.gaps.slice(0, 3)) {
    const handlers = g.handlers ? ` — ${plural(g.handlers.count, "function")} shaped like a handler, e.g. ${g.handlers.examples[0]}` : "";
    parts.push(`${g.dependencies.slice(0, 2).join(", ")} in ${g.project || "the project"} yet no ${g.kind === "routes" ? "API route" : "screen"} found${handlers}`);
  }
  if (c.approximate) {
    const langs = c.approximate.languages.slice(0, 3).map((l) => `${l.language} ${l.files}`).join(", ");
    parts.push(`${plural(c.approximate.files, "file")} read by pattern matching, not a parser (${langs}${c.approximate.languages.length > 3 ? ", …" : ""}): their calls and routes are approximate`);
  }
  return parts.length ? parts.join(" · ") : `every file parsed cleanly${c.imports.local ? `, ${c.imports.local} relative imports resolved` : ""}`;
}

/** Whether a file is test code: its architecture layer, else its path. */
export function isTestPath(summary: ProjectAnalysis, file: string): boolean {
  return summary.fileLayerMap?.[file] === "test" || isTestFile(file);
}

/** Near names offered on a miss — more and the list is noise. */
const NEAR_LISTED = 3;

/**
 * The functions, methods and classes the analysis defines whose names are near `name` (a prefix, or a typo
 * away), each with where it is defined — production code before tests — rendered for a miss's second line:
 * `Near names: \`createOrder\` (src/orders.ts:12), …`. Null when none is near.
 */
export function nearSymbols(summary: ProjectAnalysis, name: string): { line: string; first: { name: string; file: string } } | null {
  const where = new Map<string, { file: string; line: number }>();
  const add = (n: string, file: string, line: number) => {
    if (!n || n.startsWith("<") || n.startsWith("(") || /\s/.test(n)) return;
    const had = where.get(n);
    if (!had || (isTestPath(summary, had.file) && !isTestPath(summary, file))) where.set(n, { file, line });
  };
  for (const c of summary.complexity ?? []) for (const f of c.functions) add(f.functionName, c.filePath, f.line);
  for (const n of summary.classGraph?.nodes ?? []) if (!n.isFile && !n.isExternal) add(n.name, n.filePath, 0);
  for (const l of summary.symbolLinks ?? []) {
    add(l.targetSymbol, l.targetFile, l.targetLine);
    add(l.sourceSymbol, l.sourceFile, l.sourceLine);
  }
  const near = nearNames(name, where.keys(), NEAR_LISTED);
  if (!near.length) return null;
  const at = (n: string) => where.get(n)!;
  return {
    line: `Near names: ${near.map((n) => `\`${n}\` (${at(n).line ? `${at(n).file}:${at(n).line}` : at(n).file})`).join(", ")}`,
    first: { name: near[0]!, file: at(near[0]!).file },
  };
}
