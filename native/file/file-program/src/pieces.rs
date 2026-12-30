//! What the tests of this crate use.

use file_core::{write_record, Record};
use model::Writer;

/// A record in JSON.
pub fn json(record: &impl Record) -> String {
    Writer::text_of(|out| write_record(out, record))
}
