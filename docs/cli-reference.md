# CLI reference

Every `clarifydoc` command and option. For what the files it writes contain and how to read them, see
[Reading the output](reading-the-output.md).

```text
clarifydoc analyze <path>             Analyze a codebase → per-file JSON, project-summary.json, summary-head.json, report-data.json
clarifydoc impact <path>              What a set of changed files reaches: screens, routes, entities, tests
clarifydoc diff <base> <head>         What changed in the API surface between two analyses, and what breaks
clarifydoc report <analysis-dir>      (Re)build report.html from an existing analysis
clarifydoc lsp-update <analysis-dir>  Add the LSP layer (Docker) to an existing analysis
clarifydoc cfg <file>                 Draw one function's control flow as Mermaid
clarifydoc seq <path> --route <route> Draw what a route does, in order, as a Mermaid sequence diagram
clarifydoc detect <path>              Print detected file types and frameworks; writes nothing
clarifydoc schema                     Print the top-level fields of a per-file analysis
clarifydoc export <path>              Render the analysis as ARCHITECTURE.md, DATA-MODEL.md, FLOWS.md, Mermaid, GraphML, Cypher
clarifydoc facts <path>               List the analysis's facts with stable IDs, or check the IDs a document cites
clarifydoc mcp [path]                 Serve the analysis to an AI agent over MCP (stdio)
clarifydoc ask <tool> [key=value…]    Call one MCP tool from a shell or CI and print its answer
clarifydoc install [path]             Wire ClarifyDoc into agent hosts: MCP entry, hooks, skills, AGENTS.md section
clarifydoc hook <event>               The agent-host hook `install --hooks` registers (reads the payload on stdin)
```

`clarifydoc --version` prints the version; `clarifydoc help <command>` (or `<command> --help`) prints a
command's options. Every example below works the same with `npx clarifydoc`, `npx .` inside a clone, or
`node dist/cli.js` — see [Install](../README.md#install).

## Where the analysis lives

`analyze` writes to **`<output>/<name>/`**, where `<output>` is the `-o` value (default `.clarifydoc`)
resolved against the **current working directory**, and `<name>` is the last folder name of the analyzed
path.

| You run | From | Output directory |
|---------|------|------------------|
| `clarifydoc analyze .` | `~/src/shop` | `~/src/shop/.clarifydoc/shop/` |
| `clarifydoc analyze ./shop` | `~/src` | `~/src/.clarifydoc/shop/` |
| `clarifydoc analyze . -o /tmp/maps` | `~/src/shop` | `/tmp/maps/shop/` |

`impact` and `mcp` find the analysis the same way — from the project path and `-o` — so give them the same
`-o` and run them from the same directory as `analyze`. `report` and `lsp-update` take the analysis directory
itself.

When the output directory is inside the project, the first run drops a `.gitignore` containing `*` into it,
so the analysis never shows up in `git status`. Empty that file to commit the analysis instead; it is only
written when absent. `.clarifydoc/` is always excluded from discovery, so a scan never reads its own output.

## `analyze`

```bash
clarifydoc analyze <path> [options]
```

Discovers every supported source file under `<path>`, extracts it, links the results across files and
sub-projects, and writes the analysis.

| Option | Default | What it does |
|--------|---------|--------------|
| `-o, --output <dir>` | `.clarifydoc` | Parent of the output directory (see above). |
| `--include <globs...>` | every supported extension | Analyze **only** files matching these globs. Replaces the default file set; the default ignores still apply. |
| `--exclude <globs...>` | — | Skip files matching these globs, on top of the default ignores and `.clarifydocignore`. |
| `--max-files <n>` | unlimited | Analyze at most the first `n` discovered files. For a quick look at a huge repo, not for real results — links to the files left out are lost. |
| `--incremental` | off | Reuse the per-file results of files whose content is unchanged since the last run (SHA-256, with an mtime fast path), by the `manifest.json` every run writes — a run without the flag reads every file and leaves one too, so the first `--incremental` run after it already reuses its results. From the second run on it writes `impact-latest.json`. The first run in a linked git worktree starts from the main checkout's analysis (same `-o` layout, same extractor version) and reparses only the files that differ. In a git repository, a run with nothing changed — no file, option, project config, commit, uncommitted or untracked change — stops early and prints "Up to date" (never with `--osv`). |
| `--no-lsp` | LSP on | Skip the LSP layer. It needs Docker; without Docker it is skipped anyway, with a note under `--verbose`. |
| `--lsp-timeout <ms>` | 60000 per server | How long to wait for a language server to start. |
| `--no-git-history` | history on | Skip reading `git log` (24 months). Without it there is no churn, no hotspots, and refactor pressure scores without its churn component. |
| `--html` | off | After the analysis, build `report.html` and open it in the browser. |
| `--import-sarif <files...>` | — | Join other tools' SARIF 2.1 findings (Semgrep, CodeQL, gosec, Bandit, Checkov…) to the map. Each result on an analyzed file becomes a finding tagged with its tool and rule, mapped to a category by its CWE, and gets the API routes that reach it. Results on files the analysis did not read are counted in `importedFindings`, not kept. They stay out of `--sarif` (the tool reported them) and out of the health grade. |
| `--pretty` / `--no-pretty` | `--pretty` | Indented or compact JSON. Compact is roughly 40% smaller. |
| `--stable-output` | off | Write a fixed timestamp and a relative project root, so two runs over the same source produce byte-identical files. For analyses you commit and diff. |
| `--dry-run` | off | List the files that would be analyzed and stop. Writes nothing. |
| `--verbose` | off | Print each pipeline step and per-file progress. |

The ignore list that always applies (`node_modules`, `dist`, `build`, `vendor`, `target`, `*.min.js`, …),
`.clarifydocignore` syntax and `.clarifydoc/config.json` are described in the [README](../README.md#default-ignores).

A run ends with a summary of what it found:

```text
Done. Analysis complete.
  Files:         16
  Elements:       0 interactive
  Screens:        0
  Routes:        10
  Links:          6
  Traces:        30
  Health:         A
  Patterns:       0
  Security:       0 issue(s)
  Suggestions:    3
  Output: /home/me/src/shop/.clarifydoc/shop
```

[Reading the output → the console summary](reading-the-output.md#the-console-summary) says which part of
the analysis each line counts.

```bash
# The first look at a project
clarifydoc analyze . --html

# Day-to-day: only re-extract what changed
clarifydoc analyze . --incremental

# CI: no Docker, no browser, reproducible files
clarifydoc analyze . --no-lsp --stable-output

# Only the TypeScript, with the generated client left out
clarifydoc analyze ./web --include "**/*.ts" "**/*.tsx" --exclude "src/api/generated/**"
```

Only one process writes an analysis directory at a time. A second `analyze` on the same directory fails
straight away with `Another ClarifyDoc analysis is writing …`; the lock is `.analysis-lock.json` inside
the directory and frees itself when its owner dies. Delete it by hand only if the message names a run that
is no longer running.

## `impact`

```bash
clarifydoc impact <path> [options]
```

Projects a set of changed files onto an **existing** analysis and prints what they reach: the screens and API
routes whose code runs through them, the entities and queues they touch, the files that depend on them, and
the tests among those. It reads the analysis and never re-analyzes — run `analyze` first (`--incremental`
keeps that cheap), or the answer describes the code as it was at the last run.

| Option | Default | What it does |
|--------|---------|--------------|
| `-o, --output <dir>` | `.clarifydoc` | Same value you gave `analyze`. |
| `--base <ref>` | `HEAD` | Diff the working tree against this git ref. Untracked files count as changed. |
| `--staged` | off | Use only staged changes (`git diff --cached`). |
| `--files <files...>` | — | Give the changed files yourself, project-relative. Skips git entirely. |
| `--json` | off | Print the full result as JSON. |
| `--md` | off | Print a Markdown summary, ready to paste into a pull-request comment. |
| `--baseline <dir>` | — | An analysis of the base — another checkout's, or a worktree's — to diff the API surface against as well (see [`diff`](#diff)). It appears as `surface` in `--json` and as its own section otherwise. |

```bash
clarifydoc impact . --base origin/main --md
clarifydoc impact . --files src/services/orders.ts
```

```text
Impact of 1 changed file(s)  [base: --files]
Risk: MODERATE — inventory/Controllers/ItemsController.cs is a boundary file (high impact); …; affects 4 API route(s)

Changed:  inventory/Controllers/ItemsController.cs

API routes reached (4):
  GET /api/items  (inventory/Controllers/ItemsController.cs:9)
  GET /api/items/{id}  (inventory/Controllers/ItemsController.cs:12)
  GET /api/orders  (orders/Controllers/OrdersController.cs:19)
  POST /api/orders  (orders/Controllers/OrdersController.cs:26)

Dependent files: 0
```

[Reading the output → impact](reading-the-output.md#impact-latestjson-and-impact---json) explains every field
of the JSON form.

## `diff`

```bash
clarifydoc diff <base> <head> [options]
clarifydoc diff --base <ref> [path] [options]
```

Compares the API surface of two analyses of one project, the base and the head, and says what breaks a
caller. Each argument is a directory holding `project-summary.json`, or a project root whose `-o` analysis is
used. With `--base <ref>` (`main`, `HEAD~1`, a commit) the head is the project's current analysis and the base
is the same project at that ref: checked out in a temporary detached worktree, analyzed starting from the
head's analysis so only the files that differ reparse, and kept under the head's analysis directory
(`.base/<commit>/`) for the next diff against it. The working tree, the index and the branches are not
touched.

| Change | Breaking when |
|--------|---------------|
| route removed, moved (same handler, or the same declaration line, with another method or path) | an API route; a frontend page is a change |
| parameter binds from elsewhere (query → body) | always |
| request body | a new required field, a field made required, or a field's type changed. An optional field added or one dropped is a change |
| guard added (middleware, policy, role, scheme; anonymous access removed) | always: callers without it are refused |
| guard lost (or the route now allows anonymous callers) | never, but **risky** |
| API version removed / deprecated | removed |
| a call that reached a route no longer reaches any, while the call is still made | always |
| a call reaching another route, a newly linked call, the tables a route reaches | never |

```bash
git worktree add ../base origin/main
clarifydoc analyze ../base --incremental
clarifydoc analyze . --incremental
clarifydoc diff ../base . --md --fail-on breaking
```

| Option | Default | What it does |
|--------|---------|--------------|
| `-o, --output <dir>` | `.clarifydoc` | For a project-root argument: where its analysis lives. |
| `--json` | off | Print the changes and counts as JSON. |
| `--md` | off | Print a Markdown table, ready for a pull-request comment. |
| `--fail-on <level>` | — | `breaking`, or `risky` (breaking or risky): exit with code `2` when such a change exists. |

## `report`

```bash
clarifydoc report <analysis-dir> [--no-open]
```

Builds `report.html` in the analysis directory from its `project-summary.json` (merging a current
`lsp-enhancement.json` when there is one) and opens it. `--no-open` only writes it. The report is a single
offline file you can attach or host anywhere; rebuild it after upgrading ClarifyDoc, since an old
`report.html` keeps the viewer it was built with.

## `lsp-update`

```bash
clarifydoc lsp-update <analysis-dir> [options]
```

Runs the optional second layer on an analysis that already exists: real language servers in Docker answer
`textDocument/definition` and `references` for the calls the text linker could not resolve. Writes
`lsp-enhancement.json` beside the summary, plus `lsp-ground-truth.json`, the raw log of every query. `report`
and `mcp` merge the enhancement automatically — unless it is older than the summary, in which case it is
reported as stale and left out, except for the links it added between files that have not changed since
(by the file hashes `manifest.json` keeps); run `lsp-update` again for the rest.

| Option | Default | What it does |
|--------|---------|--------------|
| `--project-root <path>` | the root recorded in the summary | Where the source is, when it is not at that root — it moved, or `--stable-output` recorded it relative. |
| `--lsp-timeout <ms>` | 60000 per server | Language-server startup timeout. |
| `--pretty` / `--no-pretty` | `--pretty` | JSON formatting. |
| `--verbose` | off | Progress and debug output. |
| `--emit-queries <file>` | — | Write the definition questions (file, line, column at the called name, language) to `<file>` and stop. No server starts. |
| `--answers <file>` | — | Take the definitions from `<file>` instead of Docker: `{ "source": "editor", "answers": [{ "file", "line", "column", "targets": [{ "file", "line" }] }] }`. An answer with more than one distinct target is left out, as are targets outside the project. References are not asked, and `lsp-ground-truth.json` is not written. |
| `--scip <file>` | — | Take the definitions from a SCIP index (`index.scip`, as scip-typescript, scip-java, scip-python or rust-analyzer write it) instead of Docker. Each unresolved call is looked up at its position in the index; the symbol's defining occurrence is the target. An index built in a parent or child directory of the project is mapped by its path prefix. Same rules as `--answers`. |
| `--lsif <file>` | — | Take the definitions from an LSIF dump (`dump.lsif`, JSON lines or one array) instead of Docker: the range at each unresolved call follows its result set to the definition result, whose ranges are the targets. Paths and rules as `--scip`. |

`--emit-queries` and `--answers` let an editor that already runs the project's language servers stand in for
Docker: it answers the emitted questions with its own definition provider and hands them back. `--scip` and
`--lsif` do the same from an index a CI job already builds, with no server at all.

Servers exist for TypeScript/JavaScript, Python, Java, Kotlin, C# and VB.NET, Go, Rust, Ruby, PHP and
Pascal/Delphi. Images build on first use and are cached; the first run of a language is slow.

## `seq`

```bash
clarifydoc seq <path> --route "POST /api/orders" [--file <file>] [--depth <n>]
clarifydoc seq <path> --symbol OrderService.create [--file <file>]
```

What an endpoint (or a function) does, in order, as a Mermaid `sequenceDiagram`: its handler, then every
call it makes depth-first in source order, each followed by its return; the tables it reads and writes and
the queues it publishes to; and the HTTP calls it makes to another tier, into the handler that serves them.
Lanes are classes, else files. A call the linker only guessed is drawn with an open arrow and a `?`; a
recursion is marked, not followed. A call made inside a loop, a branch or a `catch` is drawn inside a `loop`,
`alt` (with its `else`), `opt` or `break` frame, read from the control-flow graph of each function the
sequence walks (the files are read for this, as `cfg` reads one). Reads a written analysis (`-o` /
`--analysis-dir`, as `export`), writes nothing, prints to stdout.

| Option | Default | What it does |
|--------|---------|--------------|
| `--route <route>` | — | `METHOD /path`, or a path alone when it is unique. |
| `--symbol <symbol>` | — | A function or method instead of a route. |
| `--file <file>` | — | The declaring file, when the route or name is not unique. |
| `--depth <n>` | 8 | Hops of calls to follow. |
| `--no-frames` | — | Draw the calls unframed, reading no source. |
| `--lanes <level>` | `class` | `class`: a lane per class, else per file. `package`: a lane per directory, so a long flow reads at the level of its modules. |
| `--expand <dirs...>` | — | With `--lanes package`, directories (and those below them) that keep their class lanes. |
| `--diff <base-analysis-dir>` | — | Print how the flow changed against another analysis — the base of a change — instead of drawing it: each step added, removed or moved, named by what it is (`OrderService.create()`, `DB orders: write`, `HTTP POST /payments`), so an edit that only moves lines shows no change. |
| `--lock <file>` | — | Write every API route's flow to `<file>` (JSON) as a baseline to commit. No `--route` needed. |
| `--check <file>` | — | Compare every API route's flow with the baseline in `<file>`; print each that changed, appeared or went, and exit 1 when any did — a CI step that fails when a change alters what an endpoint does. |

## `cfg`

```bash
clarifydoc cfg <file> [--function <name> | --line <n>] [--format mermaid|markdown|json]
```

Draws the control-flow graph of one function — the structure behind its complexity number. Reads one file,
writes nothing, needs no prior analysis.

| Option | Default | What it does |
|--------|---------|--------------|
| `-f, --function <name>` | — | The function to draw: `Class.method` or the bare name. |
| `-l, --line <n>` | — | The function whose body covers this 1-based line. |
| `--format <format>` | `mermaid` | `mermaid` draws exactly one function; `markdown` and `json` can hold every function in the file. |
| `--no-styled` | styled | Leave out the colour definitions, keeping only the class names, for a host that themes the diagram itself. |
| `--capabilities` | — | Print the languages and extensions that can be drawn, as JSON, and exit. |

```bash
clarifydoc cfg src/services/authService.ts --function authenticate > authenticate.mmd
```

```mermaid
flowchart TD
  n0(["authenticate"])
  n1(["end"])
  n2["const user = await getUserByEmail(email);"]
  n3{"(!user)"}
  n4>"throw new Error('Invalid credentials');"]
  n5["const valid = await verifyPassword(password, (user as any).pass…"]
  n6{"(!valid)"}
  n7>"throw new Error('Invalid credentials');"]
  n8["const token = generateToken(user.id, (user as any).role ?? 'use… (+1)"]
  n9>"return { user: { id: user.id, name: user.name, email: user.emai…"]
  n0 --> n2
  n2 --> n3
  n3 -->|"true"| n4
  n4 -->|"throws"| n1
  n3 -->|"false"| n5
  n5 --> n6
  n6 -->|"true"| n7
  n7 -->|"throws"| n1
  n6 -->|"false"| n8
  n8 --> n9
  n9 --> n1
```

Node shapes carry the kind: rounded ends for entry and exit, a diamond for a decision, a hexagon for a loop,
a flag for `return`/`throw`, a slanted box for `break`/`continue`, a double-edged box for `catch`, a circle
where branches merge, and a plain box for any other statement. A `(+1)` on a statement counts branches inside
it that get no node of their own — here the `??` — which is why this function's cyclomatic complexity is 4
while the graph shows two decisions.

In the default `mermaid` format, a file with several functions and no `--function` or `--line` gets a list of
them, with line ranges and complexity, and exit code 1. Caveats go to stderr as `note: …`, so `> file.mmd`
stays valid Mermaid.

Graphs are exact for TypeScript/JavaScript (including Vue and Svelte), C#, Python, PHP, Java, Kotlin and
Pascal/Delphi. Go, Rust, C, C++, Objective-C, Swift, Dart and Perl are drawn from the text and marked
`approximate`.

## `detect`

```bash
clarifydoc detect <path>
```

Prints the file extensions present and the frameworks detected across the root and every sub-project, with
the evidence for each. Fast, and writes nothing — a check of what `analyze` will recognise before you run it.

```text
Project info:
  Root: /home/me/src/shop
  File extensions: .cs, .csproj, .json, .ts, .xml, .yml
  Detected frameworks:
    - ASP.NET (.csproj Web SDK / AspNetCore reference)
    - JAX-RS (build file dependency)
```

## `schema`

Prints the top-level field names of a per-file analysis. The complete, commented definitions of every file
ClarifyDoc writes are the TypeScript types in [src/types/analysis.ts](../src/types/analysis.ts):
`FileAnalysis` for the per-file JSON and `ProjectAnalysis` for the summary.

## `mcp`

```bash
clarifydoc mcp [path] [options]
```

Serves the analysis over the Model Context Protocol on stdio, so an AI agent can query the map instead of
reading files. With no path it serves the project containing the working directory, and runs a first
analysis itself if there is none. Setup and the tool list are in the [README](../README.md#mcp-server--for-ai-agents).

| Option | Default | What it does |
|--------|---------|--------------|
| `-o, --output <dir>` | `.clarifydoc` | Same value you gave `analyze`. |
| `--analysis-dir <dir>` | — | The exact directory holding `project-summary.json`; overrides `-o`. |
| `--no-auto-analyze` | re-analysis allowed | Refuse the agent's requests to re-analyze. The first analysis still runs when none exists. |
| `--no-cold-start` | cold start allowed | Never analyze, not even the first time. |
| `--lsp` | off | Allow the LSP layer in the analyses this server runs. |
| `--no-git-history`, `--max-files`, `--include`, `--exclude` | as `analyze` | Apply to the analyses this server runs (always incremental). |
| `--print-config <client>` | — | Print the server's entry for `claude-code`, `cursor`, `vscode`, `windsurf`, `gemini`, `codex`, `claude-desktop` or `all`, with the file it goes in, and exit. Writes nothing; `install --client` merges it for you. |

## `facts`

```bash
clarifydoc facts <path> [--kind route|screen|entity|relation|link|access]
clarifydoc facts <path> --check ARCHITECTURE-NOTES.md
```

Every fact the analysis holds — routes, screens, entities, their relations, cross-tier links, the data each
function reaches — with a stable ID: `R-3fa2c1`, a hash of the fact's line-free key (a route by method, path
and declaring file), so an edit elsewhere in a file keeps every ID in it. A document written from the map — a
design note, an agent's answer, a PR description — cites them (`[R-3fa2c1]`); `--check` resolves each cited ID
against the current analysis and exits `1` when one names nothing it holds, which is how a narrative is held
to the code it describes. `clarifydoc_explain` shows a route's ID in its heading.

| Option | Default | What it does |
|--------|---------|--------------|
| `--check <file>` | — | A document (`-` for stdin) whose cited IDs to resolve. |
| `--kind <kind>` | all | List only one kind of fact. |
| `-o, --output <dir>` / `--analysis-dir <dir>` | `.clarifydoc` | Where the analysis is, as for `export`. |

## `ask`

```bash
clarifydoc ask <tool> [key=value ...] [options]
clarifydoc ask --list
```

Calls one MCP tool and prints its answer: the same tools, validation and caps an agent gets, with no client.
The tool is named with or without its `clarifydoc_` prefix (`routes`, `blast-radius`). A `key=value` value that
reads as JSON (`3`, `true`, `["route"]`) is taken as JSON, else as a string. Read-only by default: with no
analysis, or a stale one, it answers what the tool would say to an agent that may not re-analyze.

```bash
clarifydoc ask routes path=/api/users method=POST
clarifydoc ask trace --args '{"symbol":"createOrder","direction":"callees","depth":4}'
clarifydoc ask impact files='["src/orders.ts"]' > impact.md
gh issue view 42 --json body -q .body | clarifydoc ask explain --from-issue - maxTokens=8000
```

`ask explain --from-issue <file>` (`-` for stdin) reads an issue for what it names that the analysis knows —
stack frames first, then routes (`POST /api/orders`, or a path such as `/api/users/42` the route map fits),
file paths, and code spans or identifiers the call graph has; a name the analysis lacks is not a subject. It
lists every subject found with what named it, then explains the likeliest two (`explain=<n>` for more) within
`maxTokens`.

| Option | Default | What it does |
|--------|---------|--------------|
| `-p, --project <path>` | the project containing the working directory | The project root. |
| `-o, --output <dir>` | `.clarifydoc` | Same value you gave `analyze`. |
| `--analysis-dir <dir>` | — | The exact directory holding `project-summary.json`; overrides `-o`. |
| `--args <json>` | — | Arguments as one JSON object, merged before the `key=value` pairs. |
| `--analyze` | off | Let the call run an analysis when there is none or it is stale. Its progress goes to stderr. |
| `--list` | — | Each tool with its arguments (`?` marks optional ones). |
| `--from-issue <file>` | — | With `explain`: read an issue (`-` for stdin), find what it names and explain the likeliest. |

Exits `1` when the tool answers with an error (an unknown tool, a bad argument), so a script can test it.

## `install`

```bash
clarifydoc install [path] [options]
```

Wires ClarifyDoc into the tools around a project. Every write merges into what is there and a re-run changes
nothing. With no option it writes the Claude Code MCP entry (`.mcp.json`).

| Option | What it writes |
|--------|----------------|
| `--client <names...>` | The MCP server entry for `claude-code`, `cursor`, `vscode`, `windsurf`, `gemini`, `codex` or `claude-desktop`, started the way this CLI was. |
| `--hooks` | Claude Code hooks in `.claude/settings.json`: what the map knows before a search, who depends on a file after an edit, what it covers at session start (`clarifydoc hook <event>`, never blocking). |
| `--skills` | `.claude/skills/clarifydoc-*`, one per MCP workflow prompt. |
| `--guidance [file]` | A marked ClarifyDoc section of `AGENTS.md` (or the file named), with this project's hub files and gaps when an analysis exists. |
| `--git-hooks` | `post-commit`, `post-merge`, `post-checkout` (branch switches only; all three stay quiet while a rebase replays) and `post-rewrite` (after a rebase) in this repository's hooks directory (`core.hooksPath` when set). Each starts an incremental analysis in the background, so git never waits on it. Linked worktrees share the hooks: a commit in one that has an analysis of its own refreshes that one, otherwise the project the hooks were installed for. The block sits between `# clarifydoc:start` / `# clarifydoc:end` after the shebang; an existing hook keeps its lines. Set `CLARIFYDOC_NO_GIT_HOOK=1` to skip it for one command. Alone, it writes no MCP entry. |
| `-o, --output <dir>` | Where the analysis lives (default `.clarifydoc`): the facts for `--guidance`, the output of `--git-hooks`. |
| `--no-mcp` | Write no MCP server entry: only the hooks, skills, guidance or git hooks asked for. |
| `--command <launcher>` | The command the entries and hooks start ClarifyDoc with — a launcher that outlives this install, such as an editor's stable shim. Default: the way this CLI was started. |
| `--print` | Show what would be written instead. |

## Environment variables

| Variable | Effect |
|----------|--------|
| `CLARIFYDOC_WORKERS=<n>` | Worker threads for per-file extraction. They start at 200 files or more, at most 8 by default; `0` keeps everything in one thread. |
| `CLARIFYDOC_HEAP_GROWING_PERCENT=<n>` | How far, in percent of what is live, a heap may grow past it before the next full collection, during an analysis, in the main thread and the workers (default 50; `0` leaves V8's own heuristic). Lower uses less memory and more collection time. |
| `CLARIFYDOC_GIT=<path>` | The git binary to use, for every git command. Default: the one on `PATH`. |
| `CLARIFYDOC_LSP_DEBUG=1` | Log raw language-server answers and failed queries. |
| `CLARIFYDOC_MCP_LOG=<file>` | Append one JSON line per MCP tool call — tool, arguments (long values cut), answer length, time, error, empty — to a local file. Sent nowhere. |
| `CLARIFYDOC_MCP_WAIT_MS=<ms>` | How long an MCP call waits for an analysis before answering that it is still running (default 20000). |

## What git is asked for

`analyze`, `impact`, `diff --base` and `install` call git and read what it prints. They never change your branches or
index, never fetch, and run no program the analyzed repository names: its hooks, the filters and diff tools of its own
configuration, those of a submodule.

- **Filters.** A content filter from your user configuration works as usual, git-lfs included. One written only in the
  repository's `.git/config` (what `git-crypt unlock` does) stays off: `diff --base` reads such files as they are
  stored, and `impact` can list one as changed when only its time stamp moved.
- **Partial clones** (`git clone --filter=…`) lack old file contents. `analyze` then leaves out the file changes and
  hotspots and says so, `--history-secrets` says how many commits it could read, and `impact --base` or `diff --base`
  stop when they need a missing object. `git fetch --refetch --no-filter` completes the clone (git 2.36 or later).
- **Submodules** with uncommitted edits count as changed, except where their `ignore` setting says otherwise.

## Exit codes

`0` on success. `1` when a command fails — the message goes to stderr — including `impact` with no analysis
to read and `cfg` when no single function matched, and `ask` when the tool answers with an error. A run that
finds problems in your code (security issues, a low health grade) still exits `0` unless you ask:
`analyze --fail-on <level>` and `diff --fail-on <level>` exit `2` when a finding or change at that level
exists. For anything finer, gate on the JSON (see [Reading the output → recipes](reading-the-output.md#recipes)).
