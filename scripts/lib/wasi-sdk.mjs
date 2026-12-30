import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cargoHome } from "./build-module.mjs";

/** The release of the wasi-sdk the C parts of a module are built with. The CI workflow reads it from this line. */
const WASI_SDK = "34.0";

/**
 * The C compiler of a module with C in it (the tree-sitter runtime, a grammar), as cargo's build scripts read it from
 * the environment: WASI_SDK_PATH, else the copy the tree-sitter CLI keeps in ~/.cache/tree-sitter/wasi-sdk
 * (`tree-sitter build --wasm` fetches it).
 */
export function wasiCompiler(root) {
  const sdk = process.env.WASI_SDK_PATH ?? join(homedir(), ".cache", "tree-sitter", "wasi-sdk");
  if (!existsSync(join(sdk, "bin", "clang"))) throw new Error(`no wasi-sdk at ${sdk}: set WASI_SDK_PATH, or run \`tree-sitter build --wasm\` once to fetch one`);
  const version = readFileSync(join(sdk, "VERSION"), "utf8").split("\n")[0].trim();
  if (version !== WASI_SDK) throw new Error(`the wasi-sdk at ${sdk} is ${version}, the modules are built with ${WASI_SDK}: set WASI_SDK_PATH to that release`);
  return {
    CC_wasm32_wasip1: join(sdk, "bin", "clang"),
    AR_wasm32_wasip1: join(sdk, "bin", "llvm-ar"),
    // An assert message names its source file: spelled from fixed roots, as `buildModule` does for the Rust sources.
    CFLAGS_wasm32_wasip1: `--sysroot=${join(sdk, "share", "wasi-sysroot")} -O3 -ffile-prefix-map=${cargoHome()}=/cargo -ffile-prefix-map=${root}=/cli`,
  };
}
