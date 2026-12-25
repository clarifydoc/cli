import { existsSync } from "fs";
import { fileURLToPath } from "url";

/** Test helper: the built CLI. A case that starts it needs a build (`npm run build`) and is skipped without one. */
export const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
export const CLI_BUILT = existsSync(CLI);
/** A run with a worker pool needs the built worker script too: from source the pool has none and runs inline. */
export const WORKER_BUILT = CLI_BUILT && existsSync(fileURLToPath(new URL("../../dist/analyze-worker.js", import.meta.url)));
