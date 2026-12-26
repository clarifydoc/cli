// The checks of the crates in native/ that need cargo, all of them even when one fails:
//
//   node scripts/check-rust.mjs
//
// `cargo fmt` (native/rustfmt.toml), `cargo clippy` with every warning an error (native/clippy.toml refuses the maps
// whose order changes from run to run), `cargo test`, and the licence texts of the linked crates
// (scripts/check-licences.mjs). The tests run on this machine's own target: the vitest suite covers the WebAssembly
// modules. Clippy reads the crates for that target too, where the code under `cfg(target_family = "wasm")` is; it needs no
// object of the C parts there, so a compiler that writes nothing stands in for the wasi-sdk. Needs rustup's cargo;
// native/rust-toolchain.toml pins the compiler and names the components. What needs no cargo is checked in the vitest
// suite: check-rust-source.mjs, check-regex-safety.mjs and check-plugin-helpers.mjs.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TARGET, cargoPath } from "./native-readers.mjs";

const native = join(dirname(fileURLToPath(import.meta.url)), "..", "native");
/** Said here and not left to the lints' own level: a manifest or a clippy.toml of one crate cannot take them back. */
const DENIED = ["warnings", "clippy::disallowed_types", "clippy::disallowed_methods", "clippy::iter_over_hash_type"].flatMap((lint) => ["-D", lint]);
const clippy = (...target) => ["cargo", "clippy", "--workspace", "--all-targets", "--locked", ...target, "--", ...DENIED];
const env = {
  ...process.env,
  PATH: cargoPath(),
  CLIPPY_CONF_DIR: native,
  [`CC_${TARGET.replaceAll("-", "_")}`]: "true",
  [`AR_${TARGET.replaceAll("-", "_")}`]: "true",
};

const CHECKS = [
  ["cargo", "fmt", "--all", "--check"],
  clippy(),
  clippy("--target", TARGET),
  ["cargo", "test", "--workspace", "--locked"],
  [process.execPath, "../scripts/check-licences.mjs"],
];

const failed = CHECKS.filter(([command, ...args]) => {
  const { status, error } = spawnSync(command, args, { cwd: native, env, stdio: "inherit" });
  if (error) console.error(`check-rust: ${command} did not start: ${error.message}`);
  return status !== 0;
});
if (failed.length > 0) {
  console.error(`check-rust: failed: ${failed.map(([, command, ...args]) => [command, ...(args.includes(TARGET) ? [TARGET] : [])].join(" ")).join(", ")}`);
  process.exit(1);
}
console.log("check-rust: ok");
