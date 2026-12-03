import { appendFileSync } from "fs";
import { stat } from "fs/promises";
import { join, resolve } from "path";
import { LazyMcpServer, serveStdio, type McpServer } from "./protocol.js";
import { TOOL_VERSION } from "../core/version.js";
import { INSTRUCTIONS } from "./guidance.js";
import { usageLine } from "./usage.js";
import { defaultAnalysisDir } from "./project-root.js";
import type { McpServerConfig } from "./server.js";

/**
 * Starting `clarifydoc mcp`, kept apart from `server.ts` on purpose: that module imports every tool, and the tools import the
 * analyzer's helpers, which import the plugin registry and the tree-sitter runtime (96 modules). Here nothing but the protocol, the
 * instructions and the project-root helpers is loaded statically; `server.js` is imported when the first request that is not
 * `initialize` or `ping` arrives (`core/cli-startup.test.ts` fails when the registry is loaded before that). HTTP and a narrowed
 * `--tools` profile (whose instructions name the tools left out) build the server up front, as they always did.
 */
export const MCP_SERVER_NAME = "clarifydoc";

/** Whether the profile is the default one, whose server instructions do not depend on the tool list. */
const defaultProfile = (tools: string | undefined): boolean => {
  const spec = (tools ?? "all").trim();
  return !spec || spec === "all";
};

/**
 * Serve MCP on stdio until the client disconnects, or over HTTP until stopped.
 *
 * The analyzer and its plugins log freely, and stdout is the protocol wire, so
 * `console.log`/`info` are pinned to stderr for the whole session (the store
 * does the same around an analysis run, which also catches library writes).
 */
export async function startMcpServer(config: McpServerConfig = {}): Promise<void> {
  const stderrLog = (message: string) => {
    process.stderr.write(`[clarifydoc-mcp] ${message}\n`);
  };
  const log = config.log ?? stderrLog;

  const projectRoot = resolve(config.projectRoot ?? process.cwd());
  const analysisDir = config.analysisDir ? resolve(config.analysisDir) : defaultAnalysisDir(projectRoot, config.outputBase);
  const summaryPath = join(analysisDir, "project-summary.json");
  const allowAnalyze = config.allowAnalyze !== false;
  const build = async () => (await import("./server.js")).buildMcpServer({ ...config, log });

  let session: Pick<McpServer, "handleMessage" | "setNotifier" | "usage">;
  let built: Awaited<ReturnType<typeof build>> | undefined;
  if (!config.http && defaultProfile(config.tools)) {
    session = new LazyMcpServer(
      {
        name: MCP_SERVER_NAME,
        version: config.version ?? TOOL_VERSION,
        instructions: INSTRUCTIONS,
        listChanged: false,
        // The real server always lists resources and workflow prompts.
        resources: true,
        prompts: true,
        log,
      },
      async () => (await build()).server,
    );
  } else {
    built = await build();
    session = built.server;
  }

  // Take the only handle on the real stdout, then divert the descriptor for the
  // rest of the session: anything that writes to it by habit (console, the
  // analyzer's progress line, a chatty plugin) becomes a stderr diagnostic
  // instead of a byte in the middle of a JSON-RPC frame.
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const toStderr =
    (level: string) =>
    (...args: unknown[]) =>
      log(`[${level}] ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`);
  console.log = toStderr("log");
  console.info = toStderr("info");
  console.debug = toStderr("debug");
  process.stdout.write = ((
    chunk: unknown,
    encoding?: unknown,
    callback?: unknown,
  ): boolean => {
    const text = typeof chunk === "string" ? chunk : String(chunk);
    const cleaned = text.replace(/[\r\n]+/g, " ").trim();
    if (cleaned) log(`[stdout] ${cleaned}`);
    const done = typeof encoding === "function" ? encoding : callback;
    if (typeof done === "function") (done as () => void)();
    return true;
  }) as typeof process.stdout.write;

  log(`serving ${projectRoot}`);
  log(`analysis dir ${analysisDir}${allowAnalyze ? "" : " (read-only)"}`);
  if ((await statSummary(summaryPath)) === null) {
    log(
      allowAnalyze
        ? "no analysis yet — the first tool call will run one"
        : "no analysis yet and analysis is disabled — tools will report that",
    );
  }

  if (config.http) {
    const { serveHttp } = await import("./http.js");
    const { server, store } = built!;
    const handle = await serveHttp(server, { ...config.http, log });
    // A refreshed analysis changes what the lists answer: tell every open stream.
    const pushChanged = () => {
      for (const method of ["notifications/tools/list_changed", "notifications/resources/list_changed"]) handle.broadcast({ method });
    };
    // The summary also changes when another process (the editor, the CLI) re-analyzes.
    let seen = (await statSummary(store.summaryPath))?.mtimeMs;
    store.onAnalysisChanged(() => {
      void statSummary(store.summaryPath).then((info) => {
        if (info) seen = info.mtimeMs;
        pushChanged();
      });
    });
    const watcher = setInterval(() => {
      void statSummary(store.summaryPath).then((info) => {
        if (info && seen !== undefined && info.mtimeMs !== seen) pushChanged();
        if (info) seen = info.mtimeMs;
      });
    }, 5000);
    watcher.unref();
    log(`listening on ${handle.url}${config.http.token ? " (bearer token required)" : ""}`);
    await new Promise<void>((resolve) => {
      const stop = () => void handle.close().then(() => (clearInterval(watcher), resolve()));
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return;
  }

  await serveStdio(session, {
    writeLine: (line) => void stdoutWrite(line),
    onClose: () => {
      const summary = usageLine([...session.usage()]);
      log(`client disconnected — session: ${summary}`);
      const file = process.env.CLARIFYDOC_MCP_LOG;
      if (file) {
        try {
          appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), session: summary }) + "\n");
        } catch {
          // Logging must never fail the shutdown.
        }
      }
    },
  });
}

async function statSummary(path: string): Promise<{ mtimeMs: number } | null> {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}
