//! Statements, requests, messages and variables of the environment (`src/extractors/plugins/rust/data-sources.ts`).

use file_program::{DataSource, Forms};

use crate::request_wrappers;
use crate::rust_code::RustCode;

/// The places where a file reads and writes data.
pub fn sources<'t>(forms: &'t Forms<'t>) -> Vec<DataSource<'t>> {
    request_wrappers::client_requests(&RustCode::of(forms))
}
