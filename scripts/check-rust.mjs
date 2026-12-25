// The cargo checks of the crates in native/, all of them even when one fails:
//
//   node scripts/check-rust.mjs
//
// `cargo fmt` (native/rustfmt.toml), `cargo clippy` with every warning an error (native/clippy.toml refuses the maps
// whose order changes from run to run) and `cargo test`, on this machine's own target: the vitest suite covers the
// WebAssembly modules. Needs rustup's cargo; native/rust-toolchain.toml pins the compiler and names the components.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cargoPath } from "./native-readers.mjs";

const CHECKS = [
  ["fmt", "--all", "--check"],
  ["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings", "-D", "clippy::iter_over_hash_type"],
  ["test", "--workspace", "--locked"],
];

const native = join(dirname(fileURLToPath(import.meta.url)), "..", "native");
const failed = CHECKS.filter((args) => {
  const { status, error } = spawnSync("cargo", args, { cwd: native, env: { ...process.env, PATH: cargoPath() }, stdio: "inherit" });
  if (error) console.error(`check-rust: cargo did not start: ${error.message}`);
  return status !== 0;
});
if (failed.length > 0) {
  console.error(`check-rust: failed: ${failed.map(([command]) => `cargo ${command}`).join(", ")}`);
  process.exit(1);
}
console.log("check-rust: ok");
