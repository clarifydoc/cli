//! What the tests of this crate read a text with.

use file_core::{write_record, Record};
use file_program::{Blankings, Forms, Language};
use model::Writer;

use crate::Rust;

pub fn with_forms<R>(text: &str, read: impl FnOnce(&Forms) -> R) -> R {
    let all = Blankings::new(text.split('\n'), &Rust::LEXICON, Rust::call_code);
    let forms = all.forms();
    read(&forms)
}

/// A record as it stands in the analysis.
pub fn record<R: Record>(of: &R) -> String {
    Writer::text_of(|out| write_record(out, of))
}
