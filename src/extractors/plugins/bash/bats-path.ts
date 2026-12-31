import { createHash } from "node:crypto";
import { posix, relative } from "node:path";
import { insideRoot } from "../../../core/inside-root.js";
import { readText, scriptNames } from "../../../core/other-files.js";

/**
 * The programs a bats test finds through `PATH`. The test, or the helper it `load`s, writes
 * `PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"`; `run club-park` then starts the extension-less script
 * `libexec/club-park`. Only the folders the test states with its own directory (`$BATS_TEST_DIRNAME`) are read, and
 * only inside the project root; a folder spelled through any other variable is unknown and stays out.
 */

/** Helpers read for a `PATH` line. */
const MAX_HELPERS = 8;
const LOAD_NAME = /^[ \t]*load[ \t]+(?:"([^"$`\\]+)"|'([^'$`\\]+)'|([^\s"'$`\;|&<>()]+))[ \t]*(?:#.*)?$/;
const PATH_ASSIGN = /^[ \t]*(?:export[ \t]+)?PATH=(?:"([^"\n]*)"|'([^'\n]*)'|([^\s;]+))/;
const TEST_START = /^[ \t]*@test\b/;
const PATH_REF = /^\$\{?PATH\}?$/;
const OWN_DIR = /^\$\{?BATS_TEST_DIRNAME\}?(?=\/|$)/;
/** `name()` / `function name` / `alias name=` at the start of a line: a command the test defines itself, which a `PATH` script never shadows. */
const ALIAS_DEF = /^[ \t]*alias[ \t]+([\w.+-]+)=/;
const FUNCTION_DEF = /^[ \t]*(?:function[ \t]+([\w.+-]+)|([\w.+-]+)[ \t]*\(\))/;

export interface BatsPathCommands {
  /** Command name → the script's path from the project root (posix). The first folder of the `PATH` wins. */
  commands: ReadonlyMap<string, string>;
  /** What the commands were read from, for the incremental cache. */
  stamp: string;
}

/** The helper files a test `load`s, as the text of each (helper.bash or helper.sh, beside the test). */
function loadedHelpers(raw: string, testDir: string, root: string): string[] {
  const out: string[] = [];
  for (const line of raw.split("\n")) {
    if (out.length >= MAX_HELPERS) break;
    if (!line.includes("load")) continue;
    const m = LOAD_NAME.exec(line);
    if (!m) continue;
    const name = m[1] ?? m[2] ?? m[3]!;
    const base = posix.join(testDir, name);
    for (const rel of /\.(?:bash|sh)$/.test(name) ? [base] : [`${base}.bash`, `${base}.sh`]) {
      const abs = insideRoot(root, rel);
      const text = abs ? readText(abs) : null;
      if (text !== null) { out.push(text); break; }
    }
  }
  return out;
}

/** The folders (root-relative) a text puts in front of `PATH`, last assignment first; a `PATH=` that drops the old value starts again. */
function pathFolders(text: string, testDir: string, folders: string[], inTests: boolean): string[] {
  let dirs = folders;
  // A `PATH=` inside one `@test` body is that test's own; it is no state of the file, so it leaves the folders alone.
  let inTest = false;
  for (const line of text.split("\n")) {
    if (inTests) {
      if (inTest) {
        if (line.startsWith("}")) inTest = false;
        continue;
      }
      if (line.includes("@test") && TEST_START.test(line)) {
        inTest = !/\}[ \t]*$/.test(line);
        continue;
      }
    }
    if (!line.includes("PATH=")) continue;
    const m = PATH_ASSIGN.exec(line);
    if (!m) continue;
    const segments = (m[1] ?? m[2] ?? m[3]!).split(":");
    const ref = segments.findIndex((s) => PATH_REF.test(s));
    if (ref < 0) { dirs = []; continue; }
    const added: string[] = [];
    for (const seg of segments.slice(0, ref)) {
      const own = OWN_DIR.exec(seg);
      if (!own || /[$`*?]/.test(seg.slice(own[0].length))) continue;
      added.push(posix.normalize(posix.join(testDir || ".", seg.slice(own[0].length))));
    }
    dirs = [...added, ...dirs];
  }
  return dirs;
}

/** The scripts a bats file reaches by name through its `PATH`, or none when it states no folder or the root refuses it. */
export function batsPathCommands(raw: string, relativePath: string, projectRoot: string): BatsPathCommands {
  const testDir = posix.dirname(relativePath.replace(/\\/g, "/")).replace(/^\.$/, "");
  const helpers = loadedHelpers(raw, testDir, projectRoot);
  let folders: string[] = [];
  for (const text of helpers) folders = pathFolders(text, testDir, folders, false);
  folders = pathFolders(raw, testDir, folders, true);
  const own = new Set<string>();
  for (const text of [raw, ...helpers]) {
    for (const line of text.split("\n")) {
      if (line.includes("alias")) {
        const a = ALIAS_DEF.exec(line);
        if (a) own.add(a[1]!);
      }
      if (!line.includes("()") && !line.includes("function")) continue;
      const f = FUNCTION_DEF.exec(line);
      if (f) own.add((f[1] ?? f[2])!);
    }
  }
  const commands = new Map<string, string>();
  const stamp = createHash("sha256");
  for (const h of helpers) stamp.update(h).update("\0");
  for (const folder of folders) {
    const abs = insideRoot(projectRoot, folder);
    if (!abs) continue;
    let names: string[];
    try {
      names = scriptNames(projectRoot, folder, abs);
    } catch {
      continue;
    }
    stamp.update(`${folder}\0${names.join("\0")}\0`);
    for (const name of names) {
      if (own.has(name) || commands.has(name)) continue;
      commands.set(name, posix.join(relative(projectRoot, abs).split("\\").join("/"), name));
    }
  }
  return { commands, stamp: stamp.digest("hex").slice(0, 16) };
}
