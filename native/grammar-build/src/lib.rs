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
//!
//! The parser is compiled for size, with the lexer in parts (`split`): the engine that runs the module optimizes each part
//! by itself, where one function with hundreds of states takes it seconds or gigabytes. A build whose module still holds a
//! function over the limit fails (`scripts/lib/build-module.mjs`).

mod split;

use std::path::Path;

use split::{split, PART};

/// Compiles the parser in the folder that the crate names, and the scanner where there is one. The sources stay as they are:
/// the parser that is compiled is written to the build's own folder.
pub fn compile() {
    let own = std::env::var("CARGO_MANIFEST_DIR").expect("cargo runs the build script");
    let own = Path::new(&own);
    let read = |file: &Path| std::fs::read_to_string(file).unwrap_or_else(|error| panic!("{} cannot be read: {error}", file.display()));
    let manifest = own.join("Cargo.toml");
    let folder = own.join(c_sources(&read(&manifest)).unwrap_or_else(|| panic!("{} names no folder in `c-sources`, or not one alone", manifest.display())));
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rerun-if-changed={}", folder.display());
    let parser = folder.join("parser.c");
    assert!(parser.exists(), "there is no {}: `npm ci` in the folder above native/ brings the grammars", parser.display());
    let cut = split(&read(&parser), &read(&folder.join("tree_sitter").join("parser.h")), PART)
        .unwrap_or_else(|reason| panic!("{} is not a parser this build can cut into parts: {reason}", parser.display()));
    let own = Path::new(&std::env::var("OUT_DIR").expect("cargo names the build's folder")).join("parser.c");
    std::fs::write(&own, cut).unwrap_or_else(|error| panic!("{} cannot be written: {error}", own.display()));
    let mut build = cc::Build::new();
    // The flag comes behind those of the environment, which the runtime of tree-sitter is compiled with.
    build.std("c11").include(&folder).file(own).opt_level_str("s").flag_if_supported("-Os").warnings(false);
    let scanner = folder.join("scanner.c");
    if scanner.exists() {
        build.file(scanner);
    }
    build.compile("grammar");
}

/// The folder that a manifest names, on the line of its own that it has for that.
fn c_sources(manifest: &str) -> Option<&str> {
    let named = manifest.lines().find_map(|line| line.strip_prefix("c-sources = ["))?;
    let folder = named.trim_end().strip_prefix('"')?.strip_suffix("\"]")?;
    (!folder.contains('"')).then_some(folder)
}

#[cfg(test)]
mod tests;
