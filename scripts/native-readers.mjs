// The WebAssembly readers of native/: crate `native/<name>/` (package name with underscores) → module
// `native/<name>.wasm`. `links` are the npm packages whose licences cover what the module links statically:
// tree-sitter's (web-tree-sitter carries the same runtime) and the grammar's.
export const NATIVE_READERS = [
  { name: "go-reader", links: ["web-tree-sitter", "tree-sitter-go"] },
  { name: "rust-reader", links: ["web-tree-sitter", "tree-sitter-rust"] },
];
