//! What is read of one file, as a WebAssembly module: a text goes in, and the JSON of its analysis comes out.
//!
//! `src/core/file-reader-module.ts` is the other side. One instance reads one file after the other and keeps nothing of
//! any of them but the last JSON, which it is asked to change where an import gets another source. What the module cannot do
//! is an error with its text; a panic ends the instance.

mod exports;
mod reader;

pub use reader::{languages, Reader};

/// What the two sides agree on: the exports and what goes through them. `READER_VERSION` of
/// `src/core/file-reader-module.ts` is the same number.
pub const VERSION: u32 = 1;

/// Why there is no output.
pub type Done<T> = Result<T, String>;
