import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze } from "./analyzer.js";

/**
 * An analyzed folder is data: what is written in it sends the analyzer nowhere outside it, starts nothing, and what
 * looks like a credential is not copied out of it. These run a whole analysis and the built command, and look at what
 * was opened, started and written, so they hold for whatever reads the files. Ordinary repositories never try any of
 * this.
 */
let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "clarifydoc-safety-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const write = (root: string, files: Record<string, string>): string => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
};
const filesUnder = (root: string): string[] => (readdirSync(root, { recursive: true }) as string[]).map((f) => join(root, f)).filter((f) => statSync(f).isFile());
/** The files under `root` that hold one of the words, in their name or their text. */
const holding = (root: string, words: string[]): string[] => filesUnder(root).filter((f) => { const text = f.slice(root.length) + readFileSync(f, "utf8"); return words.some((w) => text.includes(w)); });
const run = (root: string, out: string) => analyze({ projectRoot: root, outputDir: out, lsp: false, stableOutput: true, onProgress: () => {} });

const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: 60_000 });

describe("a path in the sources that climbs out of the project", () => {
  /** What stands beside the project, each with a word that would show in the output once it was read. */
  const OUTSIDE: Record<string, string> = {
    "Dockerfile": 'FROM node:20\nENV STADIUM=leakedstadium\nEXPOSE 47777\nCMD ["node", "leakedserver.js"]\n',
    "leak.env": "STADIUM=leakedstadium\n",
    "base/kustomization.yaml": "namespace: leakedspace\nresources:\n  - leakedpitch.yaml\n",
    "table.yml": "Resources:\n  LeakedTable:\n    Type: AWS::DynamoDB::Table\n    Properties:\n      TableName: leakedtable\n",
    "helper.bash": "leakedsong() { echo wembley; }\n",
    "leak.h": "int seatsOf(int stand, int leakedseats = 90000);\n",
    "leak.js": "exports.sign = () => fetch('/api/leakedroute');\n",
    "leak.php": "<?php\nfunction leakedsquad() { return 1; }\n",
    "leak.html": '<a href="/leakedpage">x</a>\n',
  };
  const LEAKS = ["leakedstadium", "47777", "leakedserver", "leakedspace", "leakedpitch", "leakedtable", "LeakedTable", "leakedsong", "leakedseats", "90000", "leakedroute", "leakedsquad", "leakedpage"];
  const APP: Record<string, string> = {
    "docker-compose.yml": "services:\n  club:\n    build: ../outside\n    env_file: ../outside/leak.env\n  match:\n    build:\n      context: .\n      dockerfile: ../outside/Dockerfile\n",
    "Dockerfile": 'FROM node:20\nWORKDIR /app\nCMD ["node", "../outside/leak.js"]\n',
    "deploy/kustomization.yaml": "resources:\n  - ../../outside/base\n",
    "serverless.yml": "service: league\nprovider:\n  name: aws\nfunctions:\n  sign:\n    handler: ../outside/leak.sign\nresources: ${file(../outside/table.yml)}\n",
    ".github/workflows/kickoff.yml": "on: push\njobs:\n  play:\n    runs-on: ubuntu-latest\n    steps:\n      - run: cd ../outside && node leak.js\n",
    "test/kickoff.bats": 'load ../../outside/helper\nsetup() { source "../../outside/helper.bash"; }\n@test "kickoff" { run whistle; }\n',
    "src/kickoff.cpp": '#include "../../outside/leak.h"\nint main() { return seatsOf(1); }\n',
    "src/kickoff.js": "const { sign } = require('../../outside/leak');\nsign();\n",
    "public/index.php": "<?php\nrequire '../../outside/leak.php';\n",
    "public/index.html": '<script src="../../outside/leak.js"></script>\n<iframe src="../../outside/leak.html"></iframe>\n',
    "README.md": "The helper is [`leak.js`](../outside/leak.js).\n",
  };

  it("brings nothing of it into the output", async () => {
    write(join(dir, "climb", "outside"), OUTSIDE);
    const out = join(dir, "climb", "out");
    await run(write(join(dir, "climb", "app"), APP), out);
    expect(holding(out, LEAKS)).toEqual([]);
    // The project itself was read: the paths stand in the output as they are written.
    expect(holding(out, ["../outside/Dockerfile"])).not.toEqual([]);
  }, 60_000);

  // A pipe tells who opens it: a reader waits until somebody writes, and a writer that does not wait is let in only
  // while there is a reader. So each file outside is one, and the analysis runs in another process.
  it.skipIf(process.platform === "win32" || !existsSync(CLI))("opens nothing of it", async () => {
    const outside = join(dir, "pipes", "outside");
    const pipes = Object.keys(OUTSIDE).map((name) => join(outside, name));
    for (const p of pipes) mkdirSync(dirname(p), { recursive: true });
    execFileSync("mkfifo", pipes);
    write(join(dir, "pipes", "app"), APP);
    const child = spawn(process.execPath, [CLI, "analyze", "app", "-o", "out", "--no-lsp"], { cwd: join(dir, "pipes"), stdio: "ignore" });
    const ended = new Promise<number | null>((done) => child.on("close", done));
    const opened = new Set<string>();
    const watch = setInterval(() => {
      for (const p of pipes) {
        try {
          const fd = openSync(p, constants.O_WRONLY | constants.O_NONBLOCK);
          opened.add(p.slice(outside.length + 1));
          writeSync(fd, OUTSIDE[p.slice(outside.length + 1)]!);
          closeSync(fd);
        } catch { /* nobody reads it */ }
      }
    }, 10);
    try {
      expect(await ended).toBe(0);
    } finally {
      clearInterval(watch);
      child.kill("SIGKILL");
    }
    expect([...opened]).toEqual([]);
  }, 60_000);
});

describe("git in the analyzed repository", () => {
  let app: string;
  const ran = () => join(dir, "git", "ran");
  // Of the caller's own config only the empty one: a filter or a hook of the machine is not what is judged here.
  const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  const commit = (message: string) => { git("add", "-A"); git("-c", "user.name=Ada", "-c", "user.email=ada@example.com", "commit", "-qm", message); };

  beforeAll(() => {
    app = write(join(dir, "git", "app"), {
      "src/club.ts": "import { sign } from './player.js';\nexport const open = () => sign('Ada');\n",
      "src/player.ts": "export function sign(name: string) { return name; }\n",
      ".gitattributes": "*.ts diff=referee filter=referee\n",
    });
    git("init", "-q", "-b", "main");
    commit("Kickoff");
    writeFileSync(join(app, "src", "player.ts"), "export function sign(name: string) { return name.trim(); }\n");
    commit("Half time");
  });

  it.skipIf(process.platform === "win32")("starts no program its config names, in any run of an analysis or a diff", async () => {
    const program = join(dir, "git", "program.sh");
    writeFileSync(program, `#!/bin/sh\necho "$*" >> '${ran()}'\n`);
    chmodSync(program, 0o755);
    const hooks = join(dir, "git", "hooks");
    mkdirSync(hooks);
    for (const hook of ["post-checkout", "post-index-change", "reference-transaction"]) { writeFileSync(join(hooks, hook), readFileSync(program)); chmodSync(join(hooks, hook), 0o755); }
    const settings = { "core.fsmonitor": program, "core.hooksPath": hooks, "core.pager": program, "core.sshCommand": program, "diff.external": program, "diff.referee.textconv": program, "filter.referee.clean": program, "filter.referee.smudge": program, "gpg.program": program, "log.showSignature": "true" };
    for (const [name, value] of Object.entries(settings)) git("config", name, value);
    writeFileSync(join(app, "src", "club.ts"), "import { sign } from './player.js';\nexport const open = () => sign('Bo');\n");
    git("status", "--porcelain");
    // The settings work: git itself runs what they name.
    expect(existsSync(ran())).toBe(true);
    rmSync(ran());

    // Where the commands look for the analysis of the folder they are given.
    const out = join(app, ".clarifydoc", "app");
    const again = () => analyze({ projectRoot: app, outputDir: out, lsp: false, incremental: true, onProgress: () => {} });
    await again();
    writeFileSync(join(app, "src", "club.ts"), "import { sign } from './player.js';\nexport const open = () => sign('Cy');\n");
    await again();
    const summary = JSON.parse(readFileSync(join(out, "project-summary.json"), "utf8")) as { sourceRevision?: { commit: string } };
    expect(summary.sourceRevision?.commit).toMatch(/^[0-9a-f]{40}$/);
    if (existsSync(CLI)) {
      for (const args of [["impact", "."], ["impact", ".", "--base", "HEAD~1"], ["diff", "--base", "HEAD~1", "."]]) expect(cli(app, ...args)).toMatchObject({ status: 0 });
    }
    expect(existsSync(ran()) ? readFileSync(ran(), "utf8") : "").toBe("");
  }, 60_000);

  it.skipIf(!existsSync(CLI))("takes no ref that git would read as an option", async () => {
    const written = join(dir, "git", "written");
    await run(app, join(app, ".clarifydoc", "app"));
    for (const command of [["impact", "."], ["diff", "."]]) {
      const { status, stderr } = cli(app, ...command, `--base=--output=${written}`);
      expect(status).toBe(1);
      expect(stderr).toContain("a git ref cannot be an option");
    }
    expect(readdirSync(join(dir, "git"))).not.toContain("written");
  }, 60_000);
});

describe("a file that looks like a credential", () => {
  it("gives the output nothing but its name, in the list of what was left out", async () => {
    const word = "floodlight4711";
    const hidden = [".env", ".env.production", "config/secrets.yml", "credentials/club.json", "deploy/service-account.json", "certs/stadium.pem", "keys/id_ed25519", "passwords.csv", ".netrc"];
    const app = write(join(dir, "credentials", "app"), {
      "src/club.ts": "export const open = () => fetch(`${process.env.LEAGUE_URL}/clubs`);\n",
      "package.json": JSON.stringify({ name: "league" }),
      "docker-compose.yml": "services:\n  club:\n    image: node:20\n    env_file: .env\n    environment:\n      LEAGUE_URL: http://league\n",
      ...Object.fromEntries(hidden.map((name) => [name, name.endsWith(".json") ? JSON.stringify({ url: word }) : `LEAGUE_URL: ${word}\nLEAGUE_KEY=${word}\n`])),
    });
    const out = join(dir, "credentials", "out");
    await run(app, out);
    expect(holding(out, [word])).toEqual([]);
    // Named as left out, and no file of its own; `.env` is named by the compose file, which is there to be read. The
    // deployment scan keeps the size and time of what it turned down, for the next run.
    const names = hidden.filter((name) => !name.startsWith(".env"));
    expect(filesUnder(out).filter((f) => [...names, ".env"].some((name) => f.slice(out.length).includes(name)))).toEqual([]);
    const naming = holding(out, names).filter((f) => !f.endsWith(".deploy-rejects.json"));
    expect(naming).not.toEqual([]);
    for (const file of naming) {
      const { skippedSensitive, ...rest } = JSON.parse(readFileSync(file, "utf8")) as { skippedSensitive?: string[] };
      expect(skippedSensitive).toEqual(expect.arrayContaining(["config/secrets.yml", "credentials/club.json"]));
      expect(names.filter((name) => JSON.stringify(rest).includes(name))).toEqual([]);
    }
    // The project itself was read.
    expect(holding(out, ["LEAGUE_URL"])).not.toEqual([]);
  }, 60_000);
});
