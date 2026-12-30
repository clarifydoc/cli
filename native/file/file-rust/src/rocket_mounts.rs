//! Where Rocket's routes are mounted (`src/extractors/plugins/rust/rocket-mounts.ts`).

use file_program::{Forms, RouteFact};

/// The mounts, the functions that give routes and the names that they get, for the project to follow. Read of the lines
/// without comments.
pub fn fact<'t>(_forms: &'t Forms<'t>) -> Option<RouteFact<'t>> {
    None
}
