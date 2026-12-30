//! The routes of axum, actix-web and Rocket (`src/extractors/plugins/rust/routes.ts`).

use file_program::{Forms, Route, RouteFact};

/// The routes that a file registers, read of its lines without comments. What only the project can follow goes to `facts`.
pub fn routes<'t>(_forms: &'t Forms<'t>, _facts: &mut Vec<RouteFact<'t>>) -> Vec<Route<'t>> {
    Vec::new()
}
