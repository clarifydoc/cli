//! What the build script of a language with a grammar of tree-sitter does: it compiles the C sources of the grammar's npm
//! package, the version that the TypeScript side runs (`package-lock.json`).
//!
//! The crate names the folder in its manifest, seen from the crate, where `sourcesHash` of `scripts/native-readers.mjs`
//! reads it too:
//!
//! ```toml
//! [package.metadata]
//! c-sources = ["../../../node_modules/tree-sitter-<language>/src"]
//! ```

use std::path::Path;

/// Compiles the parser in `sources`, and the scanner where there is one.
pub fn compile(sources: &str) {
    let folder = Path::new(&std::env::var("CARGO_MANIFEST_DIR").expect("cargo runs the build script")).join(sources);
    println!("cargo:rerun-if-changed={}", folder.display());
    let parser = folder.join("parser.c");
    assert!(parser.exists(), "there is no {}: `npm ci` in the folder above native/ brings the grammars", parser.display());
    let mut build = cc::Build::new();
    build.std("c11").include(&folder).file(parser).warnings(false);
    let scanner = folder.join("scanner.c");
    if scanner.exists() {
        build.file(scanner);
    }
    build.compile("grammar");
}
