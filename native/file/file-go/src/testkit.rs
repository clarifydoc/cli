//! What the tests of this crate read a text with.

use file_core::{write_record, Record};
use file_program::{Blankings, Forms, Language};

use model::Writer;

use crate::text::Text;
use crate::Go;

pub fn with_forms<R>(text: &str, read: impl FnOnce(&Forms) -> R) -> R {
    let all = Blankings::new(text.split('\n'), &Go::LEXICON, Go::call_code);
    let forms = all.forms();
    read(&forms)
}

pub fn with_text<R>(text: &str, read: impl FnOnce(&Text) -> R) -> R {
    with_forms(text, |forms| read(&Text::new(forms)))
}

/// A record as it stands in the analysis.
pub fn record<R: Record>(of: &R) -> String {
    Writer::text_of(|out| write_record(out, of))
}
