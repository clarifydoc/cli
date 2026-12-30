//! What is read of one file, as a WebAssembly module: a text goes in, and the JSON of its analysis comes out.
//!
//! `src/core/file-reader-module.ts` is the other side. One instance reads one file after the other and keeps nothing of
//! any of them but the last JSON. What the module cannot do is an error with its text; a panic ends the instance.
//!
//! The input of a file is named fields and its text (`input`):
//!
//! | Field | Value |
//! |---|---|
//! | `path` | the path of the file in the project |
//! | `project` | the part of the project it lies in |
//! | `tests` | a folder declared test code; one field for each |
//! | `other` | the path of another file that the reading has asked for; one field for each |
//! | `holds` | the text of the `other` before it; without one there is no such file |
//!
//! What a language needs more is a field more, and a new `VERSION`: a feature that is switched on (one field for each), or
//! what a language makes of the text before it is read, while the text at the end stays the one on disk. A field that a
//! file does not need is left out, so it costs that file nothing.
//!
//! **Other files.** A module opens none. A language says in `Spec::other_files` which files it needs next to the one it
//! reads. As long as one of them was not handed over, `read_file` gives their paths (status 2) in place of the JSON, each
//! as a field `other`. The other side opens them, and it is the one that looks whether a path leaves the project. It calls
//! again with the same input and, for each path, `other` with or without `holds`. A language can then ask for what those
//! files name in turn. A path is asked for once, so it comes to an end. No language does so yet, and `src/core/` has no
//! answer: there, status 2 is an error like any other.

mod exports;
mod input;
mod reader;

pub use reader::{languages, Reader};

/// What the two sides agree on: the exports and what goes through them. `READER_VERSION` of
/// `src/core/file-reader-module.ts` is the same number.
pub const VERSION: u32 = 4;

/// Why there is no output.
pub type Done<T> = Result<T, String>;
