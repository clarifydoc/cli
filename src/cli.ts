import { Command, InvalidArgumentError } from "commander";
import { enableFeatures, KNOWN_FEATURES } from "./core/feature-flags.js";
import { TOOL_VERSION } from "./core/version.js";
import { resolve, relative, join, basename, dirname } from "path";
import { existsSync } from "fs";
import { visibleJson, visibleName, visibleNames, visibleText } from "./core/visible-text.js";
// The analyzer, the git readers and the control-flow modules are imported inside the commands that use them: `--version`,
// `hook` and `mcp` must not load the extractors or the tree-sitter runtime (`cli-startup.test.ts` checks it).

/** Prints a row about the analysis on one line: code in it written over several lines as one, a name with its break shown. */
async function rowPrinter(summary: import("./types/analysis.js").ProjectAnalysis): Promise<(row: string) => string> {
  const { brokenNames, joinBrokenNames } = await import("./mcp/broken-names.js");
  const names = brokenNames(summary, summary.files ?? []);
  return (row) => visibleName(joinBrokenNames(row, names));
}

/** All of stdin, as UTF-8 text. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf-8");
}

/** A whole number ≥ `min` — `parseInt` alone turns "abc" into NaN, which silently disabled the bound it set. */
const wholeNumber = (min = 0) => (value: string): number => {
  if (!/^\d+$/.test(value.trim()) || Number(value) < min) throw new InvalidArgumentError(`Expected a whole number${min ? ` ≥ ${min}` : ""}.`);
  return Number(value);
};

const program = new Command();

program
  .name("clarifydoc")
  .description(
    "Extract structured information from any codebase — routes, endpoints, data flow, components",
  )
  .version(TOOL_VERSION);

program
  .command("analyze")
  .description("Analyze a codebase and generate per-file JSON reports")
  .argument("<path>", "Path to project root")
  .option("-o, --output <dir>", "Output directory", ".clarifydoc")
  .option("--include <globs...>", "Additional file patterns to include")
  .option("--exclude <globs...>", "Additional file patterns to exclude")
  .option("--max-files <n>", "Maximum number of files to analyze", wholeNumber(1))
  .option("--pretty", "Pretty-print JSON output", true)
  .option("--no-pretty", "Output compact JSON (no formatting)")
  .option("--verbose", "Show progress and debug info", false)
  .option("--dry-run", "List files that would be analyzed without analyzing", false)
  .option("--no-lsp", "Disable LSP-based symbol resolution")
  .option("--lsp-timeout <ms>", "Timeout for LSP server startup in ms", wholeNumber())
  .option("--html", "Generate an HTML report after analysis", false)
  .option("--sarif <file>", "Also write the findings as SARIF 2.1.0 (GitHub code scanning): security, request contracts, calls that reach no route, forbidden imports, performance, dead code")
  .option("--junit <file>", "Also write the findings as a JUnit XML report (one test case per rule)")
  .option("--codequality <file>", "Also write the findings as a GitLab Code Quality report")
  .option("--progress <format>", "Report progress as `json`: one event per line on stderr (stage, files done, done) instead of the status line")
  .option("--fail-on <gate>", "Exit with code 2 when a finding matches: a level (error | warning | note), finding categories (security, contract, route-miss, performance, dead-code, import-rule, vacuous-rule, a rule id…), or both, comma-separated")
  .option("--min-confidence <level>", "Dead-code findings in the SARIF / --fail-on gate at or above this confidence: ambiguous | inferred | extracted (default: unreachable files inferred, every unused export)")
  .option("--baseline <sarif-or-analysis>", "Findings of the base (its SARIF, or its analysis directory): reports mark each finding new or unchanged, and --fail-on counts only new ones")
  .option("--import-sarif <files...>", "Join other tools' SARIF findings (Semgrep, CodeQL, gosec…) to the map: each gets the routes that reach it")
  .option("--spec <files...>", "API specs outside the tree (an OpenAPI document the backend publishes) to check the code's calls against")
  .option("--history-secrets", "Also read every commit's added lines for credentials (cloud keys, tokens, private keys): a key deleted from the tree is still in every clone")
  .option("--coverage <files...>", "Test coverage reports (lcov, Cobertura, JaCoCo, Clover, Go coverprofile, coverage.py JSON or .coverage); without it the usual report paths are tried")
  .option("--osv", "Check the installed package versions against OSV (api.osv.dev) — a network call", false)
  .option("--incremental", "Reuse cached per-file analysis for unchanged files (mtime + SHA-256)", false)
  .option("--no-git-history", "Skip git churn/hotspot collection")
  .option(
    "--stable-output",
    "Write a fixed timestamp and a relative project root, so repeated runs produce identical artifacts (for committed fixtures)",
  )
  .option(
    "--feature <names...>",
    `Extraction paths to switch (also CLARIFYDOC_FEATURES): ${Object.entries(KNOWN_FEATURES).map(([n, f]) => `${n} (${f.default ? "on" : "off"} by default) — ${f.description}`).join("; ")}. \`no-antlr\` switches one off, \`antlr:go\` names one language`,
  )
  .action(async (path: string, options) => {
    if (options.feature) enableFeatures(options.feature as string[]);
    const projectRoot = resolve(path);
    const projectName = projectRoot.replace(/\\/g, "/").split("/").pop()!;
    const outputDir = resolve(options.output, projectName);

    if (options.verbose) {
      console.log(`Analyzing: ${projectRoot}`);
      console.log(`Output:    ${outputDir}`);
    }

    try {
      if (options.progress !== undefined && options.progress !== "json") throw new Error(`--progress takes json, not "${options.progress}"`);
      const progressJson = options.progress === "json";
      const { analyze } = await import("./core/analyzer.js");
      const result = await analyze({
        projectRoot,
        outputDir,
        include: options.include,
        exclude: options.exclude,
        maxFiles: options.maxFiles,
        pretty: options.pretty,
        verbose: options.verbose,
        dryRun: options.dryRun,
        lsp: options.lsp,
        lspTimeout: options.lspTimeout,
        incremental: options.incremental,
        gitHistory: options.gitHistory,
        ...(options.importSarif ? { importSarif: (options.importSarif as string[]).map((f) => resolve(f)) } : {}),
        ...(options.spec ? { specs: (options.spec as string[]).map((f) => resolve(f)) } : {}),
        ...(options.coverage ? { coverage: (options.coverage as string[]).map((f) => resolve(f)) } : {}),
        ...(options.historySecrets ? { historySecrets: true } : {}),
        osv: options.osv,
        stableOutput: options.stableOutput,
        ...(progressJson ? { onProgress: (e: object) => process.stderr.write(visibleJson(e) + "\n") } : {}),
      });

      if (options.dryRun) {
        console.log(`Would analyze ${result.fileCount} files:`);
        for (const f of result.files) {
          console.log(`  ${visibleName(f)}`);
        }
      } else {
        console.log(
          result.upToDate
            ? "Up to date: nothing changed since the last run, so nothing was rebuilt."
            : result.docsOnly
              ? "Done. Only documentation changed: doc drift re-checked, the rest kept from the last run."
              : "Done. Analysis complete.",
        );
        console.log(`  Files:       ${String(result.fileCount).padStart(4)}`);
        console.log(`  Elements:    ${String(result.interactiveElementCount).padStart(4)} interactive`);
        console.log(`  Screens:     ${String(result.screenCount).padStart(4)}`);
        console.log(`  Routes:      ${String(result.routeCount).padStart(4)}`);
        console.log(`  Links:       ${String(result.linkCount).padStart(4)}`);
        console.log(`  Traces:      ${String(result.symbolLinkCount).padStart(4)}`);
        if (result.healthGrade) {
          console.log(`  Health:      ${result.healthGrade.padStart(4)}`);
        }
        if (result.patternCount != null) {
          console.log(`  Patterns:    ${String(result.patternCount).padStart(4)}`);
        }
        if (result.securityIssueCount != null) {
          console.log(`  Security:    ${String(result.securityIssueCount).padStart(4)} issue(s)`);
        }
        if (result.suggestionCount != null) {
          console.log(`  Suggestions: ${String(result.suggestionCount).padStart(4)}`);
        }
        {
          const { unreadCodeLine } = await import("./core/unread-code.js");
          const unread = unreadCodeLine(result.unreadCode);
          if (unread) console.log(`  Not read:    ${unread}`);
        }
        console.log(`  Output: ${outputDir}`);

        let failed = 0;
        if (options.sarif || options.failOn || options.junit || options.codequality) {
          const [{ loadReportSummary }, sarifLib, { TOOL_VERSION }, { writeFile, readFile, stat }] = await Promise.all([
            import("./core/report-payload.js"),
            import("./core/sarif.js"),
            import("./core/version.js"),
            import("fs/promises"),
          ]);
          const { buildSarif, structuralFindings, parseFailOn, isKnownCategory, failingResults, applyBaseline, sarifToJunit, sarifToCodeQuality } = sarifLib;
          // Refuse a gate it cannot honour before reporting anything.
          const gate = options.failOn ? parseFailOn(String(options.failOn)) : undefined;
          const { SECURITY_CATEGORIES, ruleIdOf } = await import("./core/security-rules.js");
          const summary = await loadReportSummary(outputDir);
          const { parseConfidence } = await import("./core/dead-code.js");
          const deadCodeMinConfidence = options.minConfidence === undefined ? undefined : parseConfidence(String(options.minConfidence));
          if (options.minConfidence !== undefined && !deadCodeMinConfidence) throw new Error("--min-confidence is ambiguous, inferred or extracted");
          const sarif = buildSarif(summary.securityIssues ?? [], TOOL_VERSION, structuralFindings(summary, { deadCodeMinConfidence }));
          const ruleIds = [...SECURITY_CATEGORIES.map(ruleIdOf), ...sarifLib.STRUCTURAL_RULE_IDS];
          const unknown = (gate?.categories ?? []).filter((c) => !isKnownCategory(c, ruleIds));
          if (unknown.length) throw new Error(`--fail-on: unknown categor${unknown.length === 1 ? "y" : "ies"} ${unknown.join(", ")}`);
          if (options.baseline) {
            let base = resolve(String(options.baseline));
            // `-o base` writes base/<project>/: accept the directory given to -o as well.
            if ((await stat(base)).isDirectory() && !existsSync(join(base, "project-summary.json")) && existsSync(join(base, basename(outputDir), "project-summary.json"))) {
              base = join(base, basename(outputDir));
            }
            const baseLog = (await stat(base)).isDirectory()
              ? (() => loadReportSummary(base).then((b) => buildSarif(b.securityIssues ?? [], TOOL_VERSION, structuralFindings(b, { deadCodeMinConfidence }))))()
              : readFile(base, "utf8").then((t) => JSON.parse(t));
            const fresh = applyBaseline(sarif, await baseLog);
            console.log(`  Baseline: ${fresh} new finding(s), ${sarif.runs[0]!.results.length - fresh} also in the base`);
          }
          if (options.sarif) {
            await writeFile(resolve(options.sarif), JSON.stringify(sarif, null, 2));
            console.log(`  SARIF:  ${resolve(options.sarif)} (${sarif.runs[0]!.results.length} result(s))`);
          }
          if (options.junit) {
            await writeFile(resolve(options.junit), sarifToJunit(sarif, gate ?? {}));
            console.log(`  JUnit:  ${resolve(options.junit)}`);
          }
          if (options.codequality) {
            await writeFile(resolve(options.codequality), sarifToCodeQuality(sarif));
            console.log(`  Code Quality: ${resolve(options.codequality)}`);
          }
          if (gate) {
            failed = failingResults(sarif, gate).length;
            const what = [gate.categories?.join(", "), gate.level && `${gate.level} or above`].filter(Boolean).join(", at ");
            console.log(`  Fail-on: ${failed}${options.baseline ? " new" : ""} finding(s) — ${what}`);
          }
        }

        if (options.html) {
          const { generateHtmlReport } = await import("./core/html-report.js");
          const reportPath = await generateHtmlReport({
            analysisDir: outputDir,
            openBrowser: true,
          });
          console.log(`  Report: ${reportPath}`);
        }
        // 2, not 1: a gate that tripped, as opposed to an analysis that failed.
        if (failed > 0) process.exitCode = 2;
      }
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exit(1);
    }
  });

program
  .command("lsp-update")
  .description("Run LSP enhancement on an existing analysis. Writes lsp-enhancement.json alongside project-summary.json.")
  .argument("<analysis-dir>", "Path to analysis output directory (contains project-summary.json)")
  .option("--pretty", "Pretty-print JSON output", true)
  .option("--no-pretty", "Output compact JSON (no formatting)")
  .option("--verbose", "Show progress and debug info", false)
  .option("--lsp-timeout <ms>", "Timeout for LSP server startup in ms", wholeNumber())
  .option("--project-root <path>", "Override projectRoot (otherwise read from summary)")
  .option("--emit-queries <file>", "Write the definition questions to <file> and stop (no server starts) — for an editor to answer")
  .option("--answers <file>", "Take definitions from <file> (answers to --emit-queries) instead of the Docker servers")
  .option("--scip <file>", "Take definitions from a SCIP index (index.scip from scip-typescript, scip-java, …) instead of the Docker servers; repeat for a polyglot repository's several indexes", (v: string, prev: string[] = []) => [...prev, v])
  .option("--lsif <file>", "Take definitions from an LSIF dump (dump.lsif) instead of the Docker servers")
  .action(async (analysisDir: string, options) => {
    try {
      const { updateLsp } = await import("./core/lsp-updater.js");
      const dir = resolve(analysisDir);
      if (options.verbose) console.log(`LSP update: ${dir}`);
      const result = await updateLsp({
        analysisDir: dir,
        projectRoot: options.projectRoot ? resolve(options.projectRoot) : undefined,
        pretty: options.pretty,
        verbose: options.verbose,
        lspTimeout: options.lspTimeout,
        ...(options.emitQueries ? { emitQueries: options.emitQueries } : {}),
        ...(options.answers ? { answers: options.answers } : {}),
        ...(options.scip ? { scip: options.scip } : {}),
        ...(options.lsif ? { lsif: options.lsif } : {}),
      });
      if (result.source === "queries") {
        console.log(`Done. ${result.queryCount} definition queries written to ${result.outputPath}`);
        return;
      }
      console.log(`Done. LSP enhancement written.`);
      console.log(`  Source:  ${result.source}${result.abstained ? ` (${result.abstained} ambiguous answers abstained)` : ""}`);
      console.log(`  Servers: ${result.serversUsed.join(", ") || "(none)"}`);
      console.log(`  +Defs:   ${result.lspResolvedCount}`);
      console.log(`  +Refs:   ${result.referenceLinksCount}`);
      console.log(`  Time:    ${(result.elapsedMs / 1000).toFixed(1)}s`);
      console.log(`  Output:  ${result.outputPath}`);
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exit(1);
    }
  });

program
  .command("report")
  .description("Generate an HTML report from an existing analysis")
  .argument("<analysis-dir>", "Path to analysis output directory (contains project-summary.json)")
  .option("--no-open", "Don't auto-open the report in the browser")
  .option("--editor-scheme <scheme>", "URL scheme file links open in: vscode (default), cursor, windsurf, vscodium, …")
  .action(async (analysisDir: string, options) => {
    const dir = resolve(analysisDir);
    try {
      const { generateHtmlReport } = await import("./core/html-report.js");
      const reportPath = await generateHtmlReport({
        analysisDir: dir,
        openBrowser: options.open !== false,
        editorScheme: options.editorScheme,
      });
      console.log(`Report generated: ${reportPath}`);
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exit(1);
    }
  });

program
  .command("impact")
  .description(
    "Project a set of changed files onto an existing analysis: impacted screens, API routes, entities, queues and tests",
  )
  .argument("<path>", "Path to project root (a git repository unless --files is given)")
  .option("-o, --output <dir>", "Analysis output directory (same value as `analyze -o`)", ".clarifydoc")
  .option("--base <ref>", "Git ref to diff the working tree against", "HEAD")
  .option("--staged", "Use staged changes only (git diff --cached)", false)
  .option("--files <files...>", "Explicit changed-file list, project-relative (skips git)")
  .option("--json", "Print the raw JSON result", false)
  .option("--md", "Print a markdown summary (PR-comment ready)", false)
  .option("--brief", "Print only the top three review priorities (file:line, risk, callers, tests that reach it); with --md as Markdown, with --json added as `priorities`", false)
  .option("--author <name>", "The change's author, left out of the suggested reviewers (default: git config user.name)")
  .option("--analysis-dir <dir>", "Exact directory containing project-summary.json (overrides --output)")
  .option("--baseline <dir>", "An analysis of the base (another checkout's or worktree's): also diff the API surface against it")
  .action(async (path: string, options) => {
    const projectRoot = resolve(path);
    const projectName = projectRoot.replace(/\\/g, "/").split("/").pop()!;
    const analysisDir = options.analysisDir ? resolve(options.analysisDir) : resolve(options.output, projectName);
    try {
      const { loadReportSummary } = await import("./core/report-payload.js");
      let summary;
      try {
        summary = await loadReportSummary(analysisDir);
      } catch {
        throw new Error(
          `No analysis found at ${analysisDir}.\n` +
            `Run first: clarifydoc analyze ${path} -o ${options.output} --incremental`,
        );
      }

      let changed: string[];
      let label: string;
      let added: string[] | undefined;
      const git = await import("./core/git-changed-files.js");
      let renamed: Awaited<ReturnType<typeof git.gitChangedFiles>>["renamed"] | undefined;
      let notes: string[] | undefined;
      let submodules: Awaited<ReturnType<typeof git.gitChangedFiles>>["submodules"] | undefined;
      if (options.files?.length) {
        changed = options.files;
        label = "--files";
      } else {
        ({ files: changed, label, added, renamed, notes, submodules } = await git.gitChangedFiles(projectRoot, {
          base: options.base,
          staged: options.staged,
        }));
      }

      const { computeImpactDiff, renderImpactText, renderImpactMarkdown } = await import(
        "./core/impact-diff.js"
      );
      const author = options.author ?? (options.files?.length ? undefined : await git.gitUserName(projectRoot));
      // The diff's lines, so the change is also judged function by function.
      let symbols: Awaited<ReturnType<typeof import("./core/changed-symbols.js").symbolsOfChange>> | undefined;
      if (!options.files?.length) {
        try {
          const { symbolsOfChange } = await import("./core/changed-symbols.js");
          const hunks = await git.gitChangedHunks(projectRoot, { base: options.base, staged: options.staged, submodules });
          // The files the diff's lines and the changed list touch, as the MCP tools judge them.
          symbols = await symbolsOfChange(projectRoot, analysisDir, summary, [...new Set([...hunks.keys(), ...changed])], hunks);
        } catch (e) {
          // No line ranges: the file-level impact stands alone.
          if (process.env.CLARIFYDOC_DEBUG) console.error(e);
        }
      }
      const impact = computeImpactDiff(summary, changed, { baseLabel: label, ...(added ? { addedFiles: added } : {}), ...(renamed ? { renamedFiles: renamed } : {}), ...(notes ? { notes } : {}), ...(author ? { author } : {}), ...(symbols ? { symbols } : {}) });
      let surface: import("./core/surface-diff.js").SurfaceDiff | undefined;
      const sd = options.baseline ? await import("./core/surface-diff.js") : null;
      if (sd) surface = sd.diffSurface(await loadAnalysisAt(options.baseline, options.output), summary);
      if (options.brief) {
        const { reviewPriorities, renderImpactBrief } = await import("./core/impact-diff.js");
        const priorities = reviewPriorities(summary, impact);
        if (options.json) console.log(visibleJson({ ...impact, priorities }, 2));
        else console.log(renderImpactBrief(visibleNames(impact), visibleNames(priorities), options.md));
      } else if (options.json) console.log(visibleJson(surface ? { ...impact, surface } : impact, 2));
      else if (options.md) console.log(renderImpactMarkdown(visibleNames(impact)) + (surface ? `\n${sd!.renderSurfaceMarkdown(visibleNames(surface), { base: "baseline", head: "working tree" })}` : ""));
      else console.log(renderImpactText(visibleNames(impact)) + (surface ? `\n${sd!.renderSurfaceText(visibleNames(surface))}` : ""));
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exit(1);
    }
  });

program
  .command("lint")
  .description(
    "Check an analysis output for contradictions in its own facts — a link whose end is no function of its file, " +
      "a call past the file's last line, two routes with one identity, a link to a missing route or call. Exits 1 when any is found",
  )
  .argument("<outputDir>", "Analysis output directory (holds project-summary.json)")
  .option("--json", "Print JSON instead of text")
  .option(
    "--carets [file]",
    "Caret assertions beside the source (`// ^^^ call -> src/club.ts::save`): with a file (project-relative), print it with a caret line for every fact; " +
      "without, check every assertion in the analyzed files instead of linting (exit 1 on a failed or unmatched one)",
  )
  .action(async (outputDir: string, opts: { json?: boolean; carets?: string | boolean }) => {
    const { loadReportSummary } = await import("./core/report-payload.js");
    const { lintAnalysis, loadFileAnalyses, countByRule } = await import("./core/analysis-lint.js");
    const dir = resolve(outputDir);
    let summary;
    try {
      summary = await loadReportSummary(dir);
    } catch {
      console.error(`lint: no project-summary.json in ${dir} — run \`clarifydoc analyze\` first.`);
      process.exitCode = 1;
      return;
    }
    if (opts.carets !== undefined) {
      const { readFile } = await import("fs/promises");
      const { checkCaretAssertions, formatCaretFailures, renderCarets } = await import("./core/caret-assertions.js");
      const wanted = typeof opts.carets === "string" ? [opts.carets.replace(/\\/g, "/")] : (summary.files ?? []);
      const analyses = await loadFileAnalyses(dir, wanted);
      const files = new Map<string, { source: string; analysis: import("./types/analysis.js").FileAnalysis }>();
      for (const p of wanted) {
        const analysis = analyses.get(p);
        if (!analysis) continue;
        try {
          files.set(p, { source: await readFile(resolve(summary.projectRoot, p), "utf-8"), analysis });
        } catch {
          // The source moved since the analysis: nothing to read assertions from.
        }
      }
      if (typeof opts.carets === "string") {
        const file = files.get(wanted[0]!);
        const text = file && renderCarets(summary, wanted[0]!, file);
        if (text === undefined) {
          console.error(`lint: ${wanted[0]} is not an analyzed file with a readable source and a comment syntax.`);
          process.exitCode = 1;
          return;
        }
        console.log(visibleText(text));
        return;
      }
      const results = checkCaretAssertions(summary, files);
      const bad = formatCaretFailures(results);
      if (opts.json) console.log(visibleJson({ results: results.map((r) => ({ file: r.assertion.file, line: r.assertion.commentLine, kind: r.assertion.kind, text: r.assertion.text, status: r.status, message: r.message, found: r.found })) }, 2));
      else {
        for (const line of bad) console.log(visibleText(line));
        console.log(results.length === 0 ? "No caret assertions found." : `${results.length - bad.length} of ${results.length} caret assertion(s) passed.`);
      }
      if (bad.length > 0) process.exitCode = 1;
      return;
    }
    const findings = lintAnalysis(summary, await loadFileAnalyses(dir, summary.files ?? []));
    if (opts.json) {
      console.log(visibleJson({ findings, byRule: countByRule(findings) }, 2));
    } else {
      const onOneLine = await rowPrinter(summary);
      for (const f of findings) console.log(onOneLine(`${f.rule}  ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""}  ` : ""}${f.message}`));
      console.log(findings.length === 0 ? "No contradictions found." : `${findings.length} finding(s): ${Object.entries(countByRule(findings)).map(([r, n]) => `${r} ${n}`).join(", ")}`);
    }
    if (findings.length > 0) process.exitCode = 1;
  });

program
  .command("detect")
  .description(
    "Detect languages and frameworks in a project. With --json and no path, print only " +
      "what the analyzer can read (its file extensions and extension-less file names), without scanning",
  )
  .argument("[path]", "Path to project root")
  .option("--json", "Print JSON instead of text")
  .action(async (path: string | undefined, opts: { json?: boolean }) => {
    const { analyzableFiles, detectProject } = await import("./core/detect-project.js");
    if (path === undefined) {
      if (!opts.json) {
        console.error("detect: a project path is required (or pass --json for the analyzable file types).");
        process.exitCode = 1;
        return;
      }
      console.log(JSON.stringify(analyzableFiles(), null, 2));
      return;
    }

    const detected = await detectProject(path);
    if (opts.json) {
      console.log(visibleJson(detected, 2));
      return;
    }

    const { frameworks } = detected;
    console.log("Project info:");
    console.log(`  Root: ${detected.root}`);
    console.log(`  File extensions: ${visibleName(detected.fileExtensions.join(", "))}`);

    if (frameworks.length === 0) {
      console.log("  No frameworks detected.");
    } else {
      console.log("  Detected frameworks:");
      for (const fw of frameworks) {
        console.log(`    - ${visibleName(`${fw.name} (${fw.detectedVia})`)}`);
      }
    }
  });

program
  .command("schema")
  .description("Print the fields of the per-file JSON and of project-summary.json")
  .action(async () => {
    const { outputSchema } = await import("./core/output-schema.js");
    console.log(JSON.stringify(outputSchema(), null, 2));
  });

program
  .command("cfg")
  .description(
    "Print the control flow of one function as a Mermaid flowchart — the structure behind its complexity number. Reads a single file; writes nothing",
  )
  .argument("[file]", "Path to the source file")
  .option("-f, --function <name>", "Function to draw (`Class.method` or the bare method name)")
  .option("-l, --line <n>", "Draw the function whose body covers this 1-based line", wholeNumber(1))
  .option("--format <format>", "mermaid | markdown | json", "mermaid")
  .option("--slice <line>", "Instead of the graph: the statements that can affect the values used at this line (backward slice)", wholeNumber(1))
  .option("--stdin", "Read the file's text from stdin (an editor's unsaved buffer); <file> still names the file and its language")
  .option(
    "--no-styled",
    "Leave the colour table out of the Mermaid, keeping only the category classes — for a host that themes the diagram itself",
  )
  .option(
    "--capabilities",
    "Print the languages and file extensions that can have a control-flow graph drawn, as JSON, and exit",
  )
  .action(async (file: string | undefined, options) => {
    const { controlFlowForFile, controlFlowCapabilities, ControlFlowUnavailableError } = await import("./core/control-flow-file.js");
    const { toMermaidFlowchart, toMarkdown } = await import("./core/control-flow-mermaid.js");
    if (options.capabilities) {
      console.log(JSON.stringify(await controlFlowCapabilities()));
      return;
    }
    if (!file) {
      console.error("Missing <file>. Pass --capabilities to list the supported languages.");
      process.exitCode = 1;
      return;
    }
    const target = resolve(file);
    const source = options.stdin ? await readStdin() : undefined;
    try {
      const result = await controlFlowForFile({
        filePath: target,
        displayPath: relative(process.cwd(), target) || file,
        functionName: options.function,
        line: Number.isFinite(options.line) ? options.line : undefined,
        source,
      });

      const listFunctions = (): void => {
        if (result.available.length === 0) return;
        console.error("Functions in this file:");
        for (const fn of result.available) {
          console.error(`  ${visibleName(fn.functionName)}  (lines ${fn.line}-${fn.endLine}, complexity ${fn.complexity})`);
        }
      };

      if (result.cfgs.length === 0) {
        console.error(
          options.function || options.line
            ? `No function matched in ${file}.`
            : `Nothing in ${file} has a body to draw.`,
        );
        listFunctions();
        process.exitCode = 1;
        return;
      }

      if (Number.isFinite(options.slice)) {
        const sliceLine = options.slice as number;
        const cfg = result.cfgs.find((c) => c.line <= sliceLine && sliceLine <= c.endLine) ?? (result.cfgs.length === 1 ? result.cfgs[0] : undefined);
        if (!cfg) {
          console.error(`Line ${sliceLine} is in none of the functions drawn — name the one it is in with --function or --line.`);
          listFunctions();
          process.exitCode = 1;
          return;
        }
        const { backwardSlice } = await import("./core/control-flow-slice.js");
        const { readFile } = await import("fs/promises");
        const slice = backwardSlice(cfg, (source ?? (await readFile(target, "utf-8"))).split(/\r?\n/), sliceLine);
        if (!slice) {
          console.error(`No statement of ${visibleName(cfg.functionName)} covers line ${sliceLine}.`);
          process.exitCode = 1;
          return;
        }
        if (options.format === "json") {
          console.log(visibleJson({ filePath: result.filePath, functionName: cfg.functionName, approximate: cfg.approximate === true, ...slice }, 2));
          return;
        }
        console.log(visibleName(`Backward slice of ${cfg.functionName} at line ${sliceLine}${slice.variables.length ? ` — values: ${slice.variables.join(", ")}` : ""}${cfg.approximate ? " (approximate graph)" : ""}`));
        const width = String(Math.max(...slice.statements.map((s) => s.line), 1)).length;
        for (const s of slice.statements) {
          const first = s.text.split("\n")[0]!;
          console.log(`  ${String(s.line).padStart(width)}  ${visibleText(first)}${s.text.includes("\n") ? " …" : ""}  (${visibleName(s.why)})`);
        }
        if (slice.fromOutside.length) console.log(`From parameters or the enclosing scope: ${visibleName(slice.fromOutside.join(", "))}`);
        return;
      }

      // Several flowcharts concatenated are not one Mermaid document, so the
      // raw format draws exactly one function. Markdown and JSON are containers
      // and can hold the whole file.
      if (options.format === "mermaid" && result.cfgs.length > 1) {
        console.error(
          `${file} has ${result.cfgs.length} functions — name one with --function or --line, or use --format markdown for all of them.`,
        );
        listFunctions();
        process.exitCode = 1;
        return;
      }

      // JSON carries the graph AND its rendering: a caller that wants to draw
      // the diagram should not have to re-implement the renderer, and one that
      // wants to navigate it needs the per-node source lines the Mermaid text
      // has no room for.
      if (options.format === "json") {
        console.log(
          visibleJson(
            {
              filePath: result.filePath,
              language: result.language,
              diagrams: result.cfgs.map((cfg) => {
                const diagram = toMermaidFlowchart(cfg, { classDefs: options.styled });
                return { cfg, mermaid: diagram.text, note: diagram.note };
              }),
            },
            2,
          ),
        );
        return;
      }
      for (const cfg of result.cfgs) {
        if (options.format === "markdown") {
          console.log(visibleText(toMarkdown(cfg)));
          continue;
        }
        const diagram = toMermaidFlowchart(cfg, { classDefs: options.styled });
        console.log(visibleText(diagram.text));
        // The note goes to stderr so `clarifydoc cfg … > flow.mmd` stays valid
        // Mermaid while the caveats still reach a human at a terminal.
        if (diagram.note) console.error(`note: ${diagram.note}.`);
      }
    } catch (error) {
      if (error instanceof ControlFlowUnavailableError) {
        console.error(error.message);
      } else {
        console.error("Failed to build control flow:", error instanceof Error ? error.message : error);
      }
      process.exitCode = 1;
    }
  });

program
  .command("seq")
  .description("Draw what a route (or a function) does, in order, as a Mermaid sequence diagram: calls, data access, HTTP hops to other tiers")
  .argument("<path>", "Path to project root")
  .option("--route <route>", 'The route, e.g. "POST /api/orders" (a path alone when it is unique)')
  .option("--symbol <symbol>", 'A function or method instead, e.g. "OrderService.create"')
  .option("--file <file>", "The file that declares the route or symbol, when the name is not unique")
  .option("--depth <n>", "Hops of calls to follow (default 8)", wholeNumber())
  .option("--no-frames", "Draw the calls unframed — without the loop / alt / opt frames read from each function's control flow")
  .option("--lanes <level>", "Lane per class (class, the default) or per directory (package)")
  .option("--expand <dirs...>", "With --lanes package: directories to keep at class level")
  .option("--diff <base-analysis-dir>", "Print how the flow changed against another analysis (the base of a change) instead of drawing it: steps added, removed and moved")
  .option("--lock <file>", "Write every API route's flow to <file> as a baseline to commit (no --route needed)")
  .option("--check <file>", "Compare every API route's flow with the baseline in <file>; exit 1 and say what changed when any did")
  .option("-o, --output <dir>", "Analysis output directory (same value as `analyze -o`)", ".clarifydoc")
  .option("--analysis-dir <dir>", "Exact directory containing project-summary.json (overrides --output)")
  .action(async (path: string, options) => {
    const projectRoot = resolve(path);
    const projectName = projectRoot.replace(/\\/g, "/").split("/").pop()!;
    const analysisDir = options.analysisDir ? resolve(options.analysisDir) : resolve(options.output, projectName);
    try {
      const { loadReportSummary } = await import("./core/report-payload.js");
      const { buildSequence, routeAnchor, sequenceFiles, sequenceRows, sequenceSeed } = await import("./core/sequence.js");
      let summary;
      try {
        summary = await loadReportSummary(analysisDir);
      } catch {
        throw new Error(`No analysis found at ${analysisDir}.\nRun first: clarifydoc analyze ${path} -o ${options.output}`);
      }
      if (options.lanes && options.lanes !== "class" && options.lanes !== "package") throw new Error(`--lanes is class or package, not ${options.lanes}`);
      const base = {
        ...(options.depth ? { depth: options.depth as number } : {}),
        ...(options.lanes ? { lanes: options.lanes as "class" | "package" } : {}),
        ...(options.expand ? { expand: options.expand as string[] } : {}),
      };
      // Loops and branches from each walked file's control flow, unless asked not to.
      const withFrames = async (seed: { file: string; symbol: string }, rows: ReturnType<typeof sequenceRows>) => {
        if (options.frames === false) return base;
        const { sequenceReading } = await import("./core/sequence-frames.js");
        const { frames, sources } = await sequenceReading(projectRoot, sequenceFiles(summary, seed, base, rows));
        return { ...base, frames, sources };
      };
      if (options.lock || options.check) {
        const { checkFlowLock, flowLock } = await import("./core/sequence-diff.js");
        const { readFile, writeFile } = await import("fs/promises");
        const current = flowLock(summary, (r) => routeAnchor(r, summary.symbolLinks ?? []), base);
        if (options.lock) {
          await writeFile(resolve(options.lock), `${JSON.stringify(current, null, 2)}\n`);
          console.log(`wrote ${resolve(options.lock)} (${Object.keys(current.flows).length} flows)`);
          return;
        }
        let lock;
        try {
          lock = JSON.parse(await readFile(resolve(options.check), "utf8"));
        } catch {
          throw new Error(`No flow lock at ${resolve(options.check)} — write one with --lock`);
        }
        const changed = checkFlowLock(lock, current);
        if (!changed.length) {
          console.log(`Every flow matches ${options.check} (${Object.keys(current.flows).length} routes).`);
          return;
        }
        process.stdout.write(visibleText(changed.join("")));
        process.exitCode = 1;
        return;
      }
      // The seed in an analysis: the route's call-graph anchor, or the one file declaring the symbol.
      const seedIn = (an: typeof summary, route: string | undefined, file: string | undefined) => sequenceSeed(an, { route, symbol: options.symbol, file });
      const seed = seedIn(summary, options.route, options.file);
      if (options.diff) {
        const { diffSequences, renderSequenceDiff, sequenceTree } = await import("./core/sequence-diff.js");
        let baseSummary;
        try {
          baseSummary = await loadReportSummary(resolve(options.diff));
        } catch {
          throw new Error(`No analysis found at ${resolve(options.diff)} to compare with`);
        }
        // The same route (method and path as the head names it) or symbol in the base, declared in the same file.
        const head = sequenceTree(summary, seed, base);
        let before;
        try {
          const old = seedIn(baseSummary, options.route ? seed.title : undefined, seed.file);
          before = sequenceTree(baseSummary, old, base);
        } catch (err) {
          process.stdout.write(`${visibleName(`${seed.title}: not in the base analysis (${(err as Error).message.split("\n")[0]}) — the whole flow is new.`)}\n`);
          return;
        }
        process.stdout.write(visibleText(renderSequenceDiff(visibleName(seed.title), diffSequences(before, head))));
        return;
      }
      const rows = sequenceRows(summary);
      process.stdout.write(visibleText(buildSequence(summary, seed, await withFrames(seed, rows), rows)));
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exitCode = 1;
    }
  });

program
  .command("export")
  .description("Render an analysis as committed artifacts: ARCHITECTURE.md, DATA-MODEL.md, FLOWS.md, Mermaid diagrams, GraphML, Cypher, CSV, an Obsidian vault")
  .argument("<path>", "Path to project root")
  .option("-o, --output <dir>", "Analysis output directory (same value as `analyze -o`)", ".clarifydoc")
  .option("--analysis-dir <dir>", "Exact directory containing project-summary.json (overrides --output)")
  .option("--format <names...>", "Formats to render (file names, e.g. ARCHITECTURE.md er.mmd files.graphml); default: the three Markdown documents")
  .option("--out-dir <dir>", "Write the files here (default: print one format to stdout, or write several to the current directory)")
  .option("--list", "List the formats", false)
  .action(async (path: string, options) => {
    const { EXPORT_BUNDLES, EXPORT_FORMATS, findExportBundle, renderExport, visibleExport } = await import("./export/index.js");
    if (options.list) {
      for (const f of EXPORT_FORMATS) console.log(`${f.name.padEnd(22)} ${f.description}`);
      for (const b of EXPORT_BUNDLES) console.log(`${`${b.name}/`.padEnd(22)} ${b.description}`);
      return;
    }
    const projectRoot = resolve(path);
    const projectName = projectRoot.replace(/\\/g, "/").split("/").pop()!;
    const analysisDir = options.analysisDir ? resolve(options.analysisDir) : resolve(options.output, projectName);
    try {
      const { loadReportSummary } = await import("./core/report-payload.js");
      let summary;
      try {
        summary = await loadReportSummary(analysisDir);
      } catch {
        throw new Error(`No analysis found at ${analysisDir}.\nRun first: clarifydoc analyze ${path} -o ${options.output}`);
      }
      const names: string[] = options.format ?? ["ARCHITECTURE.md", "DATA-MODEL.md", "FLOWS.md"];
      if (names.length === 1 && !options.outDir && !findExportBundle(names[0]!)) {
        process.stdout.write(visibleExport(names[0]!, renderExport(names[0]!, summary)));
        return;
      }
      const { mkdir, writeFile } = await import("fs/promises");
      const dir = resolve(options.outDir ?? ".");
      await mkdir(dir, { recursive: true });
      for (const name of names) {
        const bundle = findExportBundle(name);
        if (bundle) {
          const root = resolve(dir, bundle.name);
          const files = bundle.render(summary as never);
          for (const f of files) {
            await mkdir(dirname(resolve(root, f.path)), { recursive: true });
            await writeFile(resolve(root, f.path), f.content);
          }
          console.log(`wrote ${root}/ (${files.length} files)`);
          continue;
        }
        const file = resolve(dir, name);
        await writeFile(file, renderExport(name, summary));
        console.log(`wrote ${file}`);
      }
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exitCode = 1;
    }
  });

const rulesCommand = program.command("rules").description("The team's dependency rules in .clarifydoc/config.json");
rulesCommand
  .command("init")
  .description("Draft the `rules` section from today's folder dependencies (no folder imports one that depends on it; no new import inside a cycle) and record today's violations as a SARIF baseline for `analyze --baseline`. Shows what would be added; writes only with --write")
  .argument("<path>", "Path to project root")
  .option("-o, --output <dir>", "Analysis output directory (same value as `analyze -o`); analyzed first when it holds none", ".clarifydoc")
  .option("--analysis-dir <dir>", "Exact directory containing project-summary.json (overrides --output)")
  .option("--depth <n>", "Folder depth that cuts the units (as `clarifydoc_architecture view=modules`)", wholeNumber(1), 2)
  .option("--baseline-file <file>", "Where the baseline SARIF goes (default: <path>/.clarifydoc/baseline.sarif)")
  .option("--write", "Write the rules into the config and the baseline file (without it: show the diff only)", false)
  .action(async (path: string, options) => {
    const projectRoot = resolve(path);
    const projectName = projectRoot.replace(/\\/g, "/").split("/").pop()!;
    const analysisDir = options.analysisDir ? resolve(options.analysisDir) : resolve(options.output, projectName);
    try {
      const [{ loadReportSummary }, { readFile, writeFile, mkdir }, ri, pc, sarifLib, { TOOL_VERSION }] = await Promise.all([
        import("./core/report-payload.js"), import("fs/promises"), import("./core/rules-init.js"),
        import("./core/project-config.js"), import("./core/sarif.js"), import("./core/version.js"),
      ]);
      if (!existsSync(join(analysisDir, "project-summary.json"))) {
        console.log(`No analysis at ${analysisDir}: analyzing ${projectRoot} first.`);
        const { analyze } = await import("./core/analyzer.js");
        await analyze({ projectRoot, outputDir: analysisDir, pretty: true, verbose: false, lsp: false, gitHistory: false });
      }
      const summary = await loadReportSummary(analysisDir);
      const configPath = join(projectRoot, pc.PROJECT_CONFIG_RELATIVE_PATH);
      let raw: Record<string, unknown> = {};
      if (existsSync(configPath)) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(await readFile(configPath, "utf8"));
        } catch (err) {
          throw new Error(`${configPath} is not valid JSON (${(err as Error).message}); fix it first, nothing was changed`);
        }
        if (!pc.isPlainObject(parsed)) throw new Error(`${configPath} is not a JSON object; nothing was changed`);
        raw = parsed;
      }
      if (raw.rules !== undefined && !Array.isArray(raw.rules)) throw new Error(`${configPath}: "rules" is not an array; nothing was changed`);
      const existing = (raw.rules as unknown[] | undefined) ?? [];

      const graph = summary.componentGraph ?? {};
      const drafted = ri.initialRules(graph, options.depth);
      const { added, kept } = ri.mergeRules(existing, drafted.rules);
      console.log(`${drafted.units} folder(s) at depth ${options.depth}, ${drafted.edges} dependency edge(s), ${drafted.cycles.length} cycle group(s)${drafted.cycles.map((c) => `\n  cycle: ${visibleName(c.join(", "))}`).join("")}`);
      if (kept.length) console.log(`Kept as the config has them (same name): ${kept.length} rule(s)`);
      const baselineFile = resolve(options.baselineFile ?? join(projectRoot, ".clarifydoc", "baseline.sarif"));
      if (added.length === 0) {
        console.log(drafted.rules.length === 0 ? "No rule to add: no folder depends on another." : "No rule to add: the config already holds every one.");
      } else {
        console.log(`\n${configPath} — rules to add (${added.length}):`);
        for (const r of added) {
          const { description: _d, ...shown } = r;
          console.log(visibleJson(shown, 2).split("\n").map((l) => `+ ${l}`).join("\n"));
        }
      }
      // The baseline covers every drafted rule (kept ones too), so --write again rebuilds a lost baseline.
      const breaches = ri.violationsOf(graph, drafted.rules);
      const known = new Set((summary.layerViolations ?? []).map((v) => `${v.rule}\u0000${v.sourceFile}\u0000${v.targetFile}`));
      const fresh = breaches.filter((v) => !known.has(`${v.rule}\u0000${v.sourceFile}\u0000${v.targetFile}`));
      console.log(`\nBaseline ${baselineFile}: today's findings plus ${fresh.length} import(s) the drafted rules forbid (all inside cycles).`);
      if (!options.write) {
        console.log("Nothing written. Run again with --write to merge the rules and write the baseline.");
        return;
      }
      // Baseline first: a config with rules and no baseline would fail on every existing cycle import.
      const findings = sarifLib.structuralFindings({ ...summary, layerViolations: [...(summary.layerViolations ?? []), ...fresh] });
      await mkdir(dirname(baselineFile), { recursive: true });
      await writeFile(baselineFile, JSON.stringify(sarifLib.buildSarif(summary.securityIssues ?? [], TOOL_VERSION, findings), null, 2));
      if (added.length) {
        raw.rules = [...existing, ...added];
        await mkdir(dirname(configPath), { recursive: true });
        await writeFile(configPath, JSON.stringify(raw, null, 2) + "\n");
      }
      console.log(`Wrote ${added.length ? `${configPath} and ` : ""}${baselineFile}.\nGate with: clarifydoc analyze ${path} --sarif out.sarif --baseline ${baselineFile} --fail-on import-rule`);
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exitCode = 1;
    }
  });

program
  .command("facts")
  .description("List the analysis's facts with their stable IDs, or check the IDs a document cites ([R-3fa2c1]) against them")
  .argument("<path>", "Path to project root")
  .option("-o, --output <dir>", "Analysis output directory (same value as `analyze -o`)", ".clarifydoc")
  .option("--analysis-dir <dir>", "Exact directory containing project-summary.json (overrides --output)")
  .option("--check <file>", "A document (- for stdin): resolve every fact ID it cites; exit 1 when one names nothing the analysis holds")
  .option("--kind <kind>", "List only route | screen | entity | relation | link | access")
  .action(async (path: string, options) => {
    const projectRoot = resolve(path);
    const analysisDir = options.analysisDir ? resolve(options.analysisDir) : resolve(options.output, projectRoot.replace(/\\/g, "/").split("/").pop()!);
    try {
      const { loadReportSummary } = await import("./core/report-payload.js");
      const { checkCitations, factsOf } = await import("./core/fact-ids.js");
      let summary;
      try {
        summary = await loadReportSummary(analysisDir);
      } catch {
        throw new Error(`No analysis found at ${analysisDir}.\nRun first: clarifydoc analyze ${path} -o ${options.output}`);
      }
      const facts = factsOf(summary);
      const onOneLine = await rowPrinter(summary);
      if (options.check) {
        const text = options.check === "-" ? await readStdin() : await (await import("fs/promises")).readFile(resolve(options.check), "utf8");
        const cited = checkCitations(text, facts);
        if (!cited.length) {
          console.log("The document cites no fact IDs.");
          return;
        }
        const missing = cited.filter((c) => !c.fact);
        for (const c of cited) console.log(onOneLine(c.fact ? `  ${c.id}  ${c.fact.text}${c.fact.file ? ` (${c.fact.file}${c.fact.line ? `:${c.fact.line}` : ""})` : ""}` : `✗ ${c.id}  (line ${c.line}) — no such fact in this analysis`));
        console.log(missing.length ? `${missing.length} of ${cited.length} cited facts are not in the analysis.` : `All ${cited.length} cited facts are in the analysis.`);
        if (missing.length) process.exitCode = 1;
        return;
      }
      for (const f of facts.values()) {
        if (options.kind && f.kind !== options.kind) continue;
        console.log(onOneLine(`${f.id}  ${f.text}${f.file ? `  (${f.file}${f.line ? `:${f.line}` : ""})` : ""}`));
      }
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exitCode = 1;
    }
  });

program
  .command("hook")
  .description("Agent-host hook (Claude Code protocol): reads the hook payload on stdin, prints context from the analysis. Wired by `clarifydoc install --hooks`")
  .argument("<event>", "pre-search | post-search | pre-write | post-edit | post-git | session-start | subagent-start")
  .option("--dialect <name>", "The host's payload and answer format: claude (Claude Code, Codex) | copilot (GitHub Copilot CLI and VS Code)", "claude")
  .action(async (event: string, options) => {
    // A hook must never stand in the agent's way: any failure is silence.
    try {
      const { HOOK_DIALECTS, HOOK_EVENTS, runHook, readHookInput } = await import("./agents/hooks.js");
      if (!(HOOK_EVENTS as readonly string[]).includes(event)) return;
      if (!(HOOK_DIALECTS as readonly string[]).includes(options.dialect)) return;
      const timer = setTimeout(() => process.exit(0), 8000);
      // How a subagent's shell starts this CLI: the way this hook was started.
      const { selfCommand } = await import("./agents/install.js");
      const self = selfCommand();
      const ask = [self.command, ...self.args].map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : JSON.stringify(w))).join(" ");
      const out = await runHook(event as never, readHookInput(), process.cwd(), options.dialect, ask);
      clearTimeout(timer);
      if (out) process.stdout.write(out + "\n");
    } catch {
      /* silent */
    }
  });

program
  .command("install")
  .description("Wire ClarifyDoc into agent hosts: the MCP server entry, Claude Code hooks, skills, and the AGENTS.md section")
  .argument("[path]", "Project root", ".")
  .option("--client <names...>", "claude-code | cursor | vscode | windsurf | gemini | codex | claude-desktop | zed | opencode | cline | kilo | copilot (default claude-code)")
  .option("--hooks", "Also add the hooks of the clients named: Claude Code (.claude/settings.json, or .claude/settings.local.json for a launcher that names a path of this machine: before searches, after edits, at session and subagent start), Codex (shell searches) and GitHub Copilot — `copilot` or `vscode` (after searches)", false)
  .option("--skills", "Also write .claude/skills/clarifydoc-* from the MCP workflow prompts", false)
  .option("--guidance [file]", "Also add or update the ClarifyDoc section of AGENTS.md (or the file named)")
  .option("--git-hooks", "Also add git hooks (post-commit, post-merge, post-checkout, post-rewrite) that refresh the analysis in the background", false)
  .option("-o, --output <dir>", "Analysis output directory, for the project facts in the guidance", ".clarifydoc")
  .option("--print", "Print what would be written instead of writing it", false)
  .option("--command <launcher>", "Start ClarifyDoc with this command in the entries and hooks written (default: the way this CLI was started). A command that names an absolute path never goes into a shared project file: hooks go to .claude/settings.local.json, project MCP entries get npx -y clarifydoc")
  .option("--no-mcp", "Write no MCP server entry — only the hooks, skills, guidance or git hooks asked for")
  .option("--plugin <dir>", "Write an agent plugin into <dir> instead (Claude Code, Codex, Copilot CLI): the MCP server entry, the skills and an explorer subagent")
  .option("--remove", "Undo install instead: take ClarifyDoc's entries out of the agent configs (every client and kind unless named: --client, --hooks, --skills, --guidance, --git-hooks, --no-mcp, --plugin), leaving everything else as it was. With --print, only say what would change", false)
  .option("--json", "With --remove: print the report (removed, edited, skipped, errors) as JSON", false)
  .action(async (path: string, options) => {
    const root = resolve(path);
    if (options.remove) {
      const { CLIENTS: known } = await import("./agents/install.js");
      const { applyRemoval, planRemoval, renderRemovalReport } = await import("./agents/remove.js");
      const named = options.client as string[] | undefined;
      const bad = (named ?? []).filter((c) => !(known as readonly string[]).includes(c));
      if (bad.length) {
        console.error(`Unknown client(s): ${bad.join(", ")}. Known: ${known.join(", ")}.`);
        process.exitCode = 1;
        return;
      }
      // Flags that name a kind narrow the removal to those kinds (an MCP entry when a client is named); none names everything.
      const kinds = Boolean(options.hooks || options.skills || options.guidance || options.gitHooks || named);
      let plugin: { dir: string; tools: Array<{ name: string; readOnly?: boolean }> } | undefined;
      if (options.plugin) {
        const { buildMcpServer } = await import("./mcp/server.js");
        plugin = { dir: resolve(options.plugin), tools: buildMcpServer({ projectRoot: root, allowAnalyze: false, allowColdStart: false }).tools };
      }
      const actions = planRemoval({
        root,
        ...(named ? { clients: named as never } : {}),
        mcp: options.mcp !== false && (!kinds || Boolean(named)),
        hooks: !kinds || Boolean(options.hooks),
        skills: !kinds || Boolean(options.skills),
        gitHooks: !kinds || Boolean(options.gitHooks),
        guidance: kinds ? (options.guidance ? (typeof options.guidance === "string" ? options.guidance : true) : false) : true,
        ...(plugin ? { plugin } : {}),
      });
      const report = applyRemoval(actions, options.print, root);
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else for (const line of renderRemovalReport(report, options.print)) console.log(line);
      if (report.errors.length) process.exitCode = 1;
      return;
    }
    const { CLIENTS, applyPlans, planGitHooks, planGuidance, planHooks, planMcpConfig, planPlugin, planSkills, projectFacts, selfCommand } = await import("./agents/install.js");
    // A launcher that outlives this install (an editor's stable shim) instead of this process's own path.
    const self = options.command ? { command: options.command as string, args: [] } : selfCommand();
    if (options.plugin) {
      const { buildMcpServer } = await import("./mcp/server.js");
      const { tools } = buildMcpServer({ projectRoot: root, allowAnalyze: false, allowColdStart: false });
      for (const line of applyPlans(planPlugin(resolve(options.plugin), tools, self), options.print)) console.log(line);
      return;
    }
    const clients = (options.client as string[] | undefined) ?? ["claude-code"];
    const unknown = clients.filter((c) => !(CLIENTS as readonly string[]).includes(c));
    if (unknown.length) {
      console.error(`Unknown client(s): ${unknown.join(", ")}. Known: ${CLIENTS.join(", ")}.`);
      process.exitCode = 1;
      return;
    }
    // `install --git-hooks` alone is about git, not an agent host: no MCP entry unless a client is named.
    const gitOnly = options.gitHooks && !options.client && !options.hooks && !options.skills && !options.guidance;
    const plans = gitOnly || options.mcp === false ? [] : clients.map((c) => planMcpConfig(c as never, root, self));
    if (options.hooks) plans.push(...planHooks(clients as never, root, self, plans));
    if (options.skills) plans.push(...planSkills(root));
    if (options.gitHooks) {
      try {
        plans.push(...planGitHooks(root, { output: options.output }, self));
      } catch {
        console.error(`${root} is not a git repository: --git-hooks needs one.`);
        process.exitCode = 1;
        return;
      }
    }
    if (options.guidance) {
      let facts: string[] = [];
      try {
        const { loadReportSummary } = await import("./core/report-payload.js");
        const name = root.replace(/\\/g, "/").split("/").pop()!;
        facts = projectFacts(await loadReportSummary(resolve(root, options.output, name)));
      } catch {
        // No analysis yet: the generic section alone.
      }
      plans.push(planGuidance(root, typeof options.guidance === "string" ? options.guidance : "AGENTS.md", facts));
    }
    for (const line of applyPlans(plans, options.print)) console.log(line);
  });

program
  .command("diff")
  .description("Diff the API surface of two analyses: routes, parameters, request bodies, guards, versions, cross-tier links, data reached, and the import cycles the head introduced")
  .argument("[base]", "The base analysis: a directory holding project-summary.json, or a project root (its -o analysis is used). With --base, the project instead (default: the one around the working directory)")
  .argument("[head]", "The head analysis, the same way")
  .option("--base <ref>", "Compare the project with itself at a git ref (main, HEAD~1, a commit): the ref is analyzed in a temporary worktree, kept for the next diff against it")
  .option("-o, --output <dir>", "Analysis output directory for a project-root argument (same value as `analyze -o`)", ".clarifydoc")
  .option("--json", "Print the raw JSON result", false)
  .option("--md", "Print markdown (PR-comment ready)", false)
  .option("--fail-on <level>", "Exit with code 2 when a change at this level exists: breaking | risky")
  .action(async (base: string | undefined, head: string | undefined, options) => {
    try {
      if (options.failOn && options.failOn !== "breaking" && options.failOn !== "risky") throw new Error("--fail-on is breaking or risky");
      const { diffSurface, renderSurfaceMarkdown, renderSurfaceText } = await import("./core/surface-diff.js");
      let baseLabel = base;
      let headLabel = head;
      let pair: [Awaited<ReturnType<typeof loadAnalysisAt>>, Awaited<ReturnType<typeof loadAnalysisAt>>];
      if (options.base) {
        if (head) throw new Error("With --base, pass at most the project: clarifydoc diff --base main [path]");
        const { locateProjectRoot, defaultAnalysisDir } = await import("./mcp/server.js");
        const { analysisAtRef } = await import("./core/base-ref.js");
        const { join } = await import("path");
        const root = base ? resolve(base) : locateProjectRoot(process.cwd()).root;
        const headDir = defaultAnalysisDir(root, options.output);
        const headSummary = await loadAnalysisAt(headDir).catch(() => {
          throw new Error(`No analysis of ${root} to compare: run clarifydoc analyze ${root} first`);
        });
        const at = await analysisAtRef(root, options.base, { headAnalysisDir: headDir, cacheBase: join(headDir, ".base"), log: (l) => console.error(l) });
        pair = [await loadAnalysisAt(at.dir), headSummary];
        // Loading the base replaced the folders; the diff reads both sides with the head's.
        (await import("./core/test-file-detector.js")).setProjectTestDirectories(headSummary.testDirectories ?? []);
        baseLabel = `${options.base} (${at.commit.slice(0, 12)})`;
        headLabel = "the working tree's analysis";
      } else {
        if (!base || !head) throw new Error("Pass two analyses, or --base <ref>");
        pair = [await loadAnalysisAt(base, options.output), await loadAnalysisAt(head, options.output)];
      }
      const d = diffSurface(...pair);
      if (options.json) console.log(visibleJson(d, 2));
      else if (options.md) process.stdout.write(renderSurfaceMarkdown(visibleNames(d), { base: baseLabel, head: headLabel }));
      else process.stdout.write(renderSurfaceText(visibleNames(d)));
      if (options.failOn === "breaking" && d.counts.breaking > 0) process.exitCode = 2;
      if (options.failOn === "risky" && d.counts.breaking + d.counts.risky > 0) process.exitCode = 2;
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exitCode = 1;
    }
  });

program
  .command("ask")
  .description("Call one MCP tool from a shell or CI and print its answer: clarifydoc ask routes path=/api/users")
  .argument("[tool]", "Tool name, with or without the clarifydoc_ prefix (routes, trace, impact, …)")
  .argument("[args...]", "Arguments as key=value (a value that reads as JSON — 3, true, [..] — is taken as such)")
  .option("-p, --project <path>", "Project root (default: the project containing the working directory)")
  .option("-o, --output <dir>", "Analysis output directory (same value as `analyze -o`)", ".clarifydoc")
  .option("--analysis-dir <dir>", "Exact directory containing project-summary.json (overrides --output)")
  .option("--args <json>", "Arguments as one JSON object (merged before the key=value pairs)")
  .option("--analyze", "Allow the call to run an analysis when there is none or it is stale (default: read-only)", false)
  .option("--list", "List the tools and their arguments", false)
  .option("--from-issue <file>", "With explain: read an issue (a file, or - for stdin), find the routes, files and functions it names, and explain the likeliest")
  .action(async (tool: string | undefined, pairs: string[], options) => {
    const { askFromIssue, askTool, listTools, parseAskArgs } = await import("./mcp/ask.js");
    const { locateProjectRoot } = await import("./mcp/server.js");
    const root = options.project ? resolve(options.project) : locateProjectRoot(process.cwd()).root;
    const config = {
      projectRoot: root,
      analysisDir: options.analysisDir,
      outputBase: options.output,
      allowAnalyze: options.analyze === true,
      allowColdStart: options.analyze === true,
      version: program.version() ?? undefined,
    };
    if (options.list || !tool) {
      for (const t of listTools(config)) {
        console.log(`${t.name.replace(/^clarifydoc_/, "").padEnd(14)} ${t.args.join(" ")}`);
        console.log(`${"".padEnd(14)} ${t.description.split(/(?<=\.)\s/)[0]}`);
      }
      return;
    }
    try {
      const args = parseAskArgs(options.args, pairs);
      // stdout carries only the answer; an analysis this call runs logs to stderr.
      const out = process.stdout.write.bind(process.stdout);
      console.log = (...a: unknown[]) => process.stderr.write(a.map(String).join(" ") + "\n");
      if (options.fromIssue && tool.replace(/^clarifydoc_/, "") !== "explain") throw new Error("--from-issue goes with explain: clarifydoc ask explain --from-issue <file>");
      const issue = options.fromIssue ? (options.fromIssue === "-" ? await readStdin() : await (await import("fs/promises")).readFile(resolve(options.fromIssue), "utf8")) : null;
      const r = issue !== null
        ? await askFromIssue(config, issue, { ...(typeof args.maxTokens === "number" ? { maxTokens: args.maxTokens } : {}), ...(typeof args.explain === "number" ? { explain: args.explain } : {}) })
        : await askTool(config, tool, args);
      out(r.text.endsWith("\n") ? r.text : r.text + "\n");
      if (r.isError) process.exitCode = 1;
    } catch (err) {
      console.error("Error:", visibleText((err as Error).message));
      process.exitCode = 1;
    }
  });

program
  .command("mcp")
  .description(
    "Serve the analysis to an AI agent over the Model Context Protocol (stdio, or --http for several local agents at once). Used by the VS Code extension and by any MCP client. stdio accepts newline-delimited JSON and Content-Length framing.",
  )
  .argument("[path]", "Path to project root. Omit to use the project containing the working directory", "")
  .option("-o, --output <dir>", "Analysis output directory (same value as `analyze -o`)", ".clarifydoc")
  .option(
    "--analysis-dir <dir>",
    "Exact directory containing project-summary.json (overrides --output; what the VS Code extension passes)",
  )
  .option(
    "--no-auto-analyze",
    "Do not re-analyze on request. The first analysis still runs when the project has none — pass --no-cold-start to forbid that too",
  )
  .option("--no-cold-start", "Never analyze, not even when no analysis exists yet")
  .option("--lsp", "Allow the optional LSP enhancement when this server runs an analysis (needs Docker)", false)
  .option("--no-git-history", "Skip git churn/hotspot collection when this server runs an analysis")
  .option("--max-files <n>", "Maximum number of files to analyze", wholeNumber(1))
  .option("--include <globs...>", "Additional file patterns to include")
  .option("--exclude <globs...>", "Additional file patterns to exclude")
  .option("--pin", "With --print-config: start ClarifyDoc as `npx -y clarifydoc@<this version>` — the same on every machine, for an entry that is committed or shared — instead of this machine's launcher (an app that does not see the shell PATH may not find npx)", false)
  .option("--print-config <client>", "Print the MCP entry for a client and exit, without serving: claude-code | cursor | vscode | windsurf | gemini | codex | claude-desktop | zed | opencode | cline | kilo | copilot | all")
  .option("--http", "Serve over HTTP (POST /mcp, plus a GET event stream for notifications) instead of stdio; one analysis shared by every client", false)
  .option("--port <n>", "HTTP port with --http (0 = any free port)", wholeNumber(0), 3737)
  .option("--host <host>", "HTTP bind address with --http. Anything but loopback needs --token", "127.0.0.1")
  .option("--token <token>", "Bearer token HTTP clients must send; visible in the process list, so prefer --token-file or CLARIFYDOC_MCP_TOKEN. Required for a non-loopback --host")
  .option("--token-file <path>", "Read the bearer token from a file (first line, trimmed). Wins over CLARIFYDOC_MCP_TOKEN, which wins over --token")
  .option("--tools <profile>", "Tools to offer: all, core (status, search, explain, trace, file, extract, impact, analyze), or names comma-separated", "all")
  .action(async (path: string, options) => {
    if (options.printConfig) {
      const { CLIENTS, mcpSnippet, selfCommand, versionPinnedLauncher } = await import("./agents/install.js");
      const self = options.pin ? versionPinnedLauncher() : selfCommand();
      const { locateProjectRoot: locate } = await import("./mcp/project-root.js");
      const root = path ? resolve(path) : locate(process.cwd()).root;
      const wanted = options.printConfig === "all" ? [...CLIENTS] : [options.printConfig];
      const unknown = wanted.filter((c) => !(CLIENTS as readonly string[]).includes(c));
      if (unknown.length) {
        console.error(`Unknown client: ${unknown.join(", ")}. Known: ${CLIENTS.join(", ")}, all.`);
        process.exitCode = 1;
        return;
      }
      for (const c of wanted) {
        const { file, snippet } = mcpSnippet(c as (typeof CLIENTS)[number], root, self);
        console.log(`# ${c} — add to ${file} (or: clarifydoc install --client ${c})\n${snippet}`);
      }
      return;
    }
    // Token precedence: --token-file, then CLARIFYDOC_MCP_TOKEN, then --token.
    let httpToken: string | undefined;
    if (options.http) {
      try {
        if (options.tokenFile) {
          const { readTokenFile } = await import("./mcp/http.js");
          httpToken = readTokenFile(resolve(options.tokenFile), (m) => process.stderr.write(`[clarifydoc-mcp] warning: ${m}\n`));
        } else if (process.env.CLARIFYDOC_MCP_TOKEN) {
          httpToken = process.env.CLARIFYDOC_MCP_TOKEN;
        } else if (options.token) {
          httpToken = options.token;
          process.stderr.write("[clarifydoc-mcp] warning: --token is visible in the process list; use --token-file or CLARIFYDOC_MCP_TOKEN instead\n");
        }
      } catch (err) {
        process.stderr.write(`[clarifydoc-mcp] fatal: ${(err as Error).message}\n`);
        process.exit(1);
      }
    }
    // Nothing may write to stdout from here on — it is the JSON-RPC wire.
    const { startMcpServer } = await import("./mcp/serve.js");
    const { locateProjectRoot } = await import("./mcp/project-root.js");
    // With no path given, serve the project the working directory sits in, so
    // an argument-free client config works from anywhere inside it. With no
    // project around it either, serve the directory but never scan it unasked.
    const located = path ? { root: resolve(path), marked: true } : locateProjectRoot(process.cwd());
    try {
      await startMcpServer({
        projectRoot: located.root,
        coldStartRefusal: located.marked
          ? undefined
          : `${located.root} is not inside a project (no .git, package.json or other project marker above it)`,
        analysisDir: options.analysisDir,
        outputBase: options.output,
        allowAnalyze: options.autoAnalyze !== false,
        allowColdStart: options.coldStart !== false,
        version: program.version() ?? undefined,
        tools: options.tools,
        ...(options.http
          ? { http: { host: options.host, port: options.port, token: httpToken } }
          : {}),
        analyzeSettings: {
          incremental: true,
          lsp: options.lsp === true,
          gitHistory: options.gitHistory,
          maxFiles: options.maxFiles,
          include: options.include,
          exclude: options.exclude,
        },
      });
    } catch (err) {
      process.stderr.write(`[clarifydoc-mcp] fatal: ${(err as Error).message}\n`);
      process.exit(1);
    }
  });

// `from: "node"` explicitly. Commander otherwise sniffs `process.versions.electron`
// and treats argv as Electron-style (script path NOT skipped) — but the VS Code
// extension runs this very file on VS Code's own runtime with
// ELECTRON_RUN_AS_NODE=1 when the machine has no Node, where argv IS
// node-shaped. Without this, that fallback fails with "unknown command
// '…/cli.js'".
program.parse(process.argv, { from: "node" });

/** An analysis by its directory (holding project-summary.json) or by its project root (`<root>/<output>/<name>`). */
async function loadAnalysisAt(arg: string, output = ".clarifydoc") {
  const { existsSync } = await import("fs");
  const { join } = await import("path");
  const { loadReportSummary } = await import("./core/report-payload.js");
  const dir = resolve(arg);
  const candidates = [dir, join(dir, output, dir.replace(/\\/g, "/").split("/").pop()!)];
  const found = candidates.find((d) => existsSync(join(d, "project-summary.json")));
  if (!found) throw new Error(`No analysis at ${arg} (looked for project-summary.json in ${candidates.join(" and ")})`);
  return loadReportSummary(found);
}
