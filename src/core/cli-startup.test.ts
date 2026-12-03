import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The start-up paths stay light: `--version`, `hook <event>` (run on every agent action) and `mcp` up to its `initialize` answer must
 * not load the extractors, the tree-sitter runtime, a grammar, the ANTLR runtime or the report viewer. The modules each command
 * loads are read from a `module.register` resolve hook that writes every resolved URL to a file — never from a timer, so a loaded
 * machine cannot flake it. The hook case covers the path with no analysis present; with an analysis, the hook loads the MCP server by
 * design. The deny patterns name chunks of the build, so a last case fails when a pattern matches no file of `dist/` (a renamed or
 * merged chunk would otherwise pass vacuously). Needs the built CLI (`npm run build`); without it the cases are skipped.
 */
const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const BUILT = existsSync(CLI);

/** What no start-up path may load (a resolved URL matching). */
const NEVER = [/\/node_modules\/antlr4ng\//, /\.wasm$/, /report-template/, /\/html-report/, /\/(file-)?analyzer-[\w-]+\.js$/];
/** What `--version`, `hook` and `mcp` up to `initialize` may not load either: the plugin registry (its plugins' metas) and the tree-sitter runtime. */
const NOT_LIGHT = [/\/node_modules\/web-tree-sitter\//, /\/registry-[\w-]+\.js$/, /\/meta-[\w-]+\.js$/];

const INITIALIZE = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "gate", version: "1" } } });

let dir: string;
let register: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cd-startup-"));
  const hooks = join(dir, "trace-hooks.mjs");
  await writeFile(hooks, `import { appendFileSync } from "node:fs";\nexport async function resolve(specifier, context, next) {\n  const r = await next(specifier, context);\n  appendFileSync(process.env.CLARIFYDOC_TRACE_FILE, r.url + "\\n");\n  return r;\n}\n`);
  register = join(dir, "register.mjs");
  await writeFile(register, `import { register } from "node:module";\nregister(${JSON.stringify(pathToFileURL(hooks).href)});\n`);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs the built CLI with the resolve hook; `done` says when to stop (an MCP server never exits on its own). Returns the resolved URLs. */
async function loaded(args: string[], stdin: string, done: (stdout: string) => boolean): Promise<string[]> {
  const trace = join(dir, `trace-${Math.random().toString(36).slice(2)}.txt`);
  await writeFile(trace, "");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(register).href, CLI, ...args], {
      cwd: dir,
      env: { ...process.env, CLARIFYDOC_TRACE_FILE: trace },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let out = "";
    // A stuck child is a failure, not a hang; this bounds the run, it is no timing assertion.
    const guard = setTimeout(() => { child.kill(); reject(new Error(`${args.join(" ")}: no answer in 60 s`)); }, 60_000);
    child.stdout.on("data", (d) => {
      out += d;
      if (done(out)) child.kill();
    });
    child.on("close", () => { clearTimeout(guard); resolve(); });
    child.stdin.write(stdin);
    if (!stdin.includes("initialize")) child.stdin.end();
  });
  return [...new Set((await readFile(trace, "utf8")).split("\n").filter(Boolean))];
}

const offenders = (urls: string[], deny: RegExp[]) => urls.filter((u) => deny.some((d) => d.test(u))).map((u) => u.replace(/^.*\/(dist|node_modules)\//, "$1/"));

describe.skipIf(!BUILT)("start-up imports of the built CLI", () => {
  it("every deny pattern still matches a file of the build or of node_modules", () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name).replace(/\\/g, "/")]));
    const built = walk(dirname(CLI));
    const modules = ["antlr4ng", "web-tree-sitter"].map((m) => `/node_modules/${m}/${existsSync(fileURLToPath(new URL(`../../node_modules/${m}`, import.meta.url))) ? "x" : ""}`);
    const stale = [...NEVER, ...NOT_LIGHT].filter((re) => !built.some((f) => re.test(f)) && !modules.some((m) => re.test(m) && m.endsWith("/x")));
    expect(stale.map(String)).toEqual([]);
  });

  it("--version loads neither the extractors, the registry nor tree-sitter", async () => {
    const urls = await loaded(["--version"], "", () => false);
    expect(urls.some((u) => u.endsWith("/dist/cli.js"))).toBe(true);
    expect(offenders(urls, [...NEVER, ...NOT_LIGHT])).toEqual([]);
  }, 90_000);

  it("hook <event> with an empty payload loads neither the extractors, the registry nor tree-sitter", async () => {
    const urls = await loaded(["hook", "session-start"], "{}", () => false);
    expect(urls.some((u) => u.endsWith("/dist/cli.js"))).toBe(true);
    expect(offenders(urls, [...NEVER, ...NOT_LIGHT])).toEqual([]);
  }, 90_000);

  it("mcp up to its initialize answer loads no analyzer, grammar, ANTLR runtime, report viewer, plugin registry or tree-sitter", async () => {
    const urls = await loaded(["mcp", dir, "--no-cold-start"], INITIALIZE + "\n", (out) => out.includes('"serverInfo"'));
    expect(urls.some((u) => u.endsWith("/dist/cli.js"))).toBe(true);
    expect(urls.some((u) => /\/(mcp-?[\w-]*|serve-[\w-]+|server-[\w-]+)\.js$/.test(u))).toBe(true);
    expect(offenders(urls, [...NEVER, ...NOT_LIGHT])).toEqual([]);
  }, 90_000);
});
