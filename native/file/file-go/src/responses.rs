//! What a handler answers with: `src/extractors/plugins/go/responses.ts`. Not written yet: no function has an answer.

use std::ops::Range;

use file_program::{Param, Response};

use crate::text::Text;

/// `extractGoResponses`. `rows` are the lines behind the one of the declaration, as they are written (`Text::raw`).
pub fn responses<'t>(_text: &Text<'t>, _rows: Range<usize>, _params: &[Param<'t>]) -> Vec<Response<'t>> {
    Vec::new()
}
