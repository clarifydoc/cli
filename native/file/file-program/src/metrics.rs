//! How hard the body of a function is to follow, and how deep it nests: `src/core/control-flow-regex.ts`, which reads the
//! blocks of a body from its lines. Not written yet: no function has either.

use crate::forms::Forms;

pub struct Metrics {
    pub cognitive: u32,
    pub nesting_depth: u32,
}

/// The measures of the function on these lines, from 1. None: it has no body that can be read.
pub fn of(_forms: &Forms, _line: u32, _end_line: u32) -> Option<Metrics> {
    None
}
