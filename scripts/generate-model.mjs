// Writes the Rust types of what an analysis reads and writes, from the TypeScript types and scripts/lib/model-layout.mjs:
//
//   node scripts/generate-model.mjs            native/model/src/generated/, native/model-output/src/generated/
//   node scripts/generate-model.mjs --check    exit 1 when they are not what the types give
//
// Needs no Rust. The files are calls of the macros of native/model/src/macros.rs, which hold what the code does.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { modelFiles } from "./lib/model-rust.mjs";
import { CLI_ROOT } from "./lib/type-model.mjs";

/** The generated files that are not what the types give, each with its text; `undefined` for one they no longer give. */
export async function staleModelFiles() {
  const files = await modelFiles();
  const there = new Map();
  for (const folder of new Set([...files.keys()].map((path) => dirname(path)))) {
    if (!existsSync(join(CLI_ROOT, folder))) continue;
    for (const name of readdirSync(join(CLI_ROOT, folder))) there.set(`${folder}/${name}`, readFileSync(join(CLI_ROOT, folder, name), "utf-8"));
  }
  const all = new Set([...files.keys(), ...there.keys()]);
  return new Map([...all].filter((path) => files.get(path) !== there.get(path)).map((path) => [path, files.get(path)]));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stale = await staleModelFiles();
  if (process.argv.includes("--check")) {
    if (stale.size > 0) {
      console.error(`generate-model: stale, run node scripts/generate-model.mjs: ${[...stale.keys()].join(", ")}`);
      process.exit(1);
    }
    console.log("generate-model: ok");
  } else {
    for (const [path, text] of stale) {
      if (text === undefined) {
        rmSync(join(CLI_ROOT, path));
      } else {
        mkdirSync(dirname(join(CLI_ROOT, path)), { recursive: true });
        writeFileSync(join(CLI_ROOT, path), text);
      }
      console.log(`generate-model: ${text === undefined ? "removed" : "wrote"} ${path}`);
    }
  }
}
