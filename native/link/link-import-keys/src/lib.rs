//! The languages that give the linker nothing yet but how an import names a package. Each has a file with its hooks and moves
//! out to a crate of its own when it gives more.

pub mod crystal;
pub mod dlang;
pub mod haskell;
pub mod haxe;
pub mod julia;
pub mod lisp;
pub mod lua;
pub mod mojo;
pub mod nim;
pub mod ocaml;
pub mod perl;
pub mod powershell;
pub mod r;
pub mod raku;
pub mod vlang;
pub mod zig;

/// What stands before the first separator, or all of it.
fn first_part(source: &str, separator: char) -> &str {
    source.split(separator).next().unwrap_or(source)
}
