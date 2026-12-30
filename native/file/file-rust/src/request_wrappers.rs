//! Requests through a function of the project (`src/extractors/plugins/rust/request-wrappers.ts`).

use file_program::{DataSource, Forms, PathCall};

use crate::rust_code::RustCode;

/// The requests of a client whose verb is an argument (`client.request(Method::POST, url)`).
pub fn client_requests<'t>(_code: &RustCode<'t>) -> Vec<DataSource<'t>> {
    Vec::new()
}

/// The calls that are given a path.
pub fn path_calls<'t>(_forms: &'t Forms<'t>) -> Vec<PathCall<'t>> {
    Vec::new()
}
