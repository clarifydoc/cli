//! What a reader of functions and calls (`native/reader-core`) is written with, for a crate that takes one in as a part of
//! itself: its source is the one of the reader's own module, so there is one walk of a tree and not two. The only thing
//! that is different is `export_reader!`: it makes a function of the walk where a module has exports.

pub use reader_core::{abi, json, lookup, names, parse, records, tree, Grammar};

/// A function that gives the JSON of a text, or none where there is no tree. The names are those of `reader_core`'s macro.
#[macro_export]
macro_rules! export_reader {
    ($grammar:expr, $version:expr, $file:expr) => {
        const _: u32 = $version;

        /// The reading of a text, with `\n` at the end of each line, as the module gives it: `{"e":1}` where a part of it is no code.
        pub fn read_text(text: &str) -> Option<String> {
            $crate::abi::read(text.as_bytes(), &$grammar, $file)
        }
    };
}
