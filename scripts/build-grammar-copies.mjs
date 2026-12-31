#!/usr/bin/env node
/**
 * Makes the grammars that have rules of our own: the npm package with its patch (grammar-patches.mjs), its parser
 * generated anew and compiled. They are committed in grammars/<package>/, `src/` for the crates that compile it and the
 * wasm for web-tree-sitter, so neither a build nor a test needs the generator.
 *
 *   node scripts/build-grammar-copies.mjs            writes them
 *   node scripts/build-grammar-copies.mjs --check    fails on a committed parser that is not the one generated now
 *
 * Needs the binary of the tree-sitter CLI (`npm run setup` fetches it), which brings its own wasi-sdk for the wasm.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyGrammarPatches } from "./grammar-patches.mjs";
import { CLI_ROOT, isMain } from "./lib/files.mjs";

/** The packages kept as a copy, each with the files of the parser. */
const HEADERS = ["src/tree_sitter/parser.h", "src/tree_sitter/alloc.h", "src/tree_sitter/array.h"];
const COPIES = {
  "tree-sitter-go": ["src/parser.c", "src/tree_sitter/parser.h"],
  "tree-sitter-rust": ["src/parser.c", "src/scanner.c", ...HEADERS],
};

const cli = join(CLI_ROOT, "node_modules", "tree-sitter-cli", process.platform === "win32" ? "tree-sitter.exe" : "tree-sitter");

/** Whether the generator is here: an install that skips scripts has none. */
export const hasGenerator = () => existsSync(cli);

function run(args, cwd) {
  const done = spawnSync(cli, args, { cwd, encoding: "utf8" });
  if (done.status !== 0) throw new Error(`tree-sitter ${args.join(" ")} failed: ${done.error?.message ?? done.stderr}`);
}

/** Calls `use` with a folder that holds `pkg` patched and generated. */
function generated(pkg, use) {
  const folder = mkdtempSync(join(tmpdir(), `${pkg}-`));
  try {
    cpSync(join(CLI_ROOT, "node_modules", pkg), folder, { recursive: true });
    applyGrammarPatches(pkg, folder);
    run(["generate"], folder);
    return use(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The committed files that differ from what the generator writes now. */
export function staleCopies() {
  const textOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").replaceAll("\r\n", "\n") : null);
  return Object.entries(COPIES).flatMap(([pkg, files]) =>
    generated(pkg, (folder) => files.filter((file) => textOf(join(folder, file)) !== textOf(join(CLI_ROOT, "grammars", pkg, file))).map((file) => `grammars/${pkg}/${file}`)),
  );
}

function writeCopies() {
  for (const [pkg, files] of Object.entries(COPIES)) {
    const out = join(CLI_ROOT, "grammars", pkg);
    mkdirSync(out, { recursive: true });
    generated(pkg, (folder) => {
      for (const file of [...files, "LICENSE"]) cpSync(join(folder, file), join(out, file));
      run(["build", "--wasm", "-o", join(out, `${pkg}.wasm`), folder], folder);
    });
    console.log(`build-grammar-copies: wrote grammars/${pkg}/`);
  }
}

if (isMain(import.meta.url)) {
  if (process.argv.includes("--check")) {
    const stale = staleCopies();
    for (const file of stale) console.error(`build-grammar-copies: ${file} is not what the patched grammar generates — run node scripts/build-grammar-copies.mjs`);
    process.exit(stale.length > 0 ? 1 : 0);
  }
  writeCopies();
}
