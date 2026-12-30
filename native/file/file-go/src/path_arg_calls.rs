//! The calls that are given the path of a request: `src/extractors/plugins/go/path-arg-calls.ts`, whose functions are in
//! `functions.rs`. Not written yet: no file has one.

use file_program::PathCall;

use crate::functions::GoFunction;
use crate::text::Text;

/// `extractGoPathArgCalls`.
pub fn calls<'t>(_text: &Text<'t>, _functions: &[GoFunction<'t>]) -> Vec<PathCall<'t>> {
    Vec::new()
}
