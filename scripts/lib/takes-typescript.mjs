/** Scripts that import the TypeScript sources in place: the flags Node needs for it, and a script that starts itself again with them. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TRANSFORM = "--experimental-transform-types";
export const TYPESCRIPT_FLAGS = [TRANSFORM, "--disable-warning=ExperimentalWarning", "--import", new URL("ts-register.mjs", import.meta.url).href];

/**
 * Whether this Node takes TypeScript. Where it does not, the script at `url` has run again in one that does, with the same
 * arguments (and Node's own `flags`), and its exit code is this process's: nothing is left to do.
 */
export function takesTypeScript(url, { flags = [] } = {}) {
  if (process.execArgv.includes(TRANSFORM)) return true;
  const run = spawnSync(process.execPath, [...TYPESCRIPT_FLAGS, ...flags, fileURLToPath(url), ...process.argv.slice(2)], { stdio: "inherit" });
  process.exitCode = run.status ?? 1;
  return false;
}
