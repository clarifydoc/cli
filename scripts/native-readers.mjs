import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// The WebAssembly readers of native/: crate `native/<name>/` (package name with underscores) → module
// `native/<name>.wasm`. `links` are the npm packages whose licences cover what the module links statically:
// tree-sitter's (web-tree-sitter carries the same runtime) and the grammar's.
export const NATIVE_READERS = [
  { name: "go-reader", links: ["web-tree-sitter", "tree-sitter-go"] },
  { name: "rust-reader", links: ["web-tree-sitter", "tree-sitter-rust"] },
];

/** The custom section of a module that holds the hash of the sources it was built from. */
const SECTION = "sources";

/** The hash of what the modules are built from: the workspace's sources, manifests and pins, and the build script. */
export function sourcesHash(root) {
  const under = (folder) =>
    readdirSync(folder, { withFileTypes: true }).flatMap((e) => {
      if (e.isDirectory()) return e.name === "target" ? [] : under(join(folder, e.name));
      return /\.(?:rs|toml|lock)$/.test(e.name) ? [join(folder, e.name)] : [];
    });
  const files = [...under(join(root, "native")), join(root, "scripts", "build-native.mjs")]
    .map((file) => ({ file, path: relative(root, file).split(sep).join("/") }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const hash = createHash("sha256");
  for (const { file, path } of files) hash.update(`${path}\0${readFileSync(file, "utf8").replaceAll("\r\n", "\n")}\0`);
  return hash.digest("hex");
}

/** A module's bytes with `hash` in its custom section. */
export function stamped(bytes, hash) {
  const text = (s) => [s.length, ...Buffer.from(s, "latin1")];
  const content = [...text(SECTION), ...Buffer.from(hash, "latin1")];
  // One byte holds the length of a section shorter than 128: the name and a SHA-256 in hex are 72.
  return Buffer.concat([bytes, Buffer.from([0, content.length, ...content])]);
}

/** The hash a module was stamped with, or null. */
export function stampOf(module) {
  const [section] = WebAssembly.Module.customSections(module, SECTION);
  return section ? Buffer.from(section).toString("latin1") : null;
}
