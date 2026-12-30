//! What the tests of this crate use.

use file_core::{write_record, Record};
use model::Writer;

/// A record in JSON.
pub fn json(record: &impl Record) -> String {
    let mut out = Writer::default();
    write_record(&mut out, record);
    out.finish()
}
