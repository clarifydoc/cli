//! What is read of one file, as a WebAssembly module: a text goes in, and the JSON of its analysis comes out. The modules
//! of the readers are made of this crate: each lists its languages and exports `reader_open` with them.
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
//! | `owner` | the language whose file it is, where that one has handed it on |
//! | `other` | the path of another file that the reading has asked for; one field for each |
//! | `holds` | the text of the `other` before it; without one there is no such file |
//! | `module` | a module as the file writes its name, which the project calls by another one; one field for each |
//! | `required` | the same for a module that the file asks for with `require`: a package can give another file then |
//! | `component` | the same for the file of a component that a route loads |
//! | `named` | what the project calls the `module`, `required` or `component` before it |
//! | `scoped` | the path of the file in its part of the project, in a language whose routes follow from where a file lies |
//! | `framework` | a framework of that part, in such a language; one field for each |
//!
//! What a language needs more is a field more, and a new `VERSION`: a feature that is switched on (one field for each). A
//! field that a file does not need is left out, so it costs that file nothing.
//!
//! **What a language says of all its files** as plain data, and not as a pattern or a function, comes from its plugin (`tell`)
//! and is not written down here once more: whether they are searched, and the types that are none of a project. It comes before
//! the first file of the language, for a plugin is loaded with that and not with the module. A file that is handed on keeps what
//! its own language says.
//!
//! **Files that are none of a language.** Many formats share an ending. A language says in `Spec::claim` what it makes of
//! a file before anything is read. Where it refuses it, `read_file` gives the reason (status 3): the same text as the
//! TypeScript has, for a user reads it. Where another language reads it, `read_file` gives the name of that one (status
//! 4). The other side loads it and calls again for that language, with the first as the `owner`, or reads the file itself
//! where the module does not know it. The text stays the one on disk: what a language changes in it before it is read is
//! the matter of its own crate. A language that is asked with an `owner` claims nothing.
//!
//! **Other files.** A module opens none. A language says while it reads which files it needs next to the one it reads
//! (`Answer::Asks`). As long as one of them was not handed over, `read_file` gives their paths (status 2) in place of the JSON, each
//! as a field `other`. The other side opens them, and it is the one that looks whether a path leaves the project. It calls
//! again with the same input and, for each path, `other` with or without `holds`. A language can then ask for what those
//! files name in turn. A path is asked for once, so it comes to an end. A path that ends in `/` is a folder: what it
//! `holds` are the paths of the scripts in it from the root of the project, each on a line.
//!
//! **Names of modules.** What the project calls a module, by its configuration, only the other side knows. It looks at the
//! imports of an analysis it got, and where a language has them at the modules that a test replaces and the components of the
//! routes. Where a kind of call or a framework follows from the name (`Spec::read`), it calls again
//! with each `module` that has another one.

mod exports;
mod input;
mod reader;

pub use exports::Open;
pub use reader::{Language, Reader};

/// What the two sides agree on: the exports and what goes through them. `READER_VERSION` of
/// `src/core/file-reader-module.ts` is the same number.
pub const VERSION: u32 = 10;

/// Why there is no output.
pub type Done<T> = Result<T, String>;
