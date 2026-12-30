//! The statements in SQL that stand in strings: the rest of `src/extractors/plugins/shared/sql-string-sources.ts`, whose
//! reading of one statement is `file_core::queries`. Not written yet: no string has one.

use crate::data::DataSource;

/// The statements in the strings of these lines, in the order of the lines.
pub fn sources(_lines: &[&str]) -> Vec<DataSource<'static>> {
    Vec::new()
}
