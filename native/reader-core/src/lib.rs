//! What every WebAssembly reader in `native/` shares: the module's exports, the tree walk helpers, call names, the
//! records of a reading and their JSON. A reader crate adds its grammar and the walk of its language, and calls
//! `export_reader!`; the JavaScript side is `src/extractors/plugins/shared/native-reader.ts`.

pub mod abi;
mod grammar;
pub mod json;
pub mod lookup;
pub mod names;
pub mod records;
pub mod tree;

pub use abi::parse;
pub use grammar::Grammar;

#[cfg(test)]
mod tests;
