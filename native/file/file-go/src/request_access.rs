//! What a handler reads of a request: `src/extractors/plugins/go/request-access.ts`. Not written yet: no function reads any.

use std::ops::Range;

use file_program::RequestAccess;

use crate::text::Text;

/// `extractGoRequestAccess`. `rows` are the lines behind the one of the declaration, as they are written (`Text::raw`).
pub fn access<'t>(_text: &Text<'t>, _rows: Range<usize>) -> Vec<RequestAccess<'t>> {
    Vec::new()
}
