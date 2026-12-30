//! The operations that a file registers with Huma: `src/extractors/plugins/go/huma.ts`. Not written yet: no file has one.

use file_program::{Route, RouteFact};

use crate::text::Text;

/// The operations of a file (`extractHumaRoutes`), read from its lines without samples (`Text::served`), and where it serves
/// an API.
pub fn routes<'t>(_text: &Text<'t>, _facts: &mut Vec<RouteFact<'t>>) -> Vec<Route<'t>> {
    Vec::new()
}
