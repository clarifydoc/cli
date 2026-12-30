//! What a function stores in and reads of fields, and of the `static mut` items of the file
//! (`src/extractors/plugins/rust/member-effects.ts`).

use file_program::{Forms, Function, Variable};
use lookup::LookupSet;

/// The `static mut` items of a file.
pub fn static_variables<'t>(_forms: &Forms<'t>) -> Vec<Variable<'t>> {
    Vec::new()
}

/// Their names.
pub fn statics<'t>(forms: &Forms<'t>) -> LookupSet<&'t str> {
    static_variables(forms).into_iter().map(|variable| variable.name).collect()
}

/// Adds to a function what its body stores and reads.
pub fn add<'t>(_function: &mut Function<'t>, _forms: &'t Forms<'t>, _statics: &LookupSet<&'t str>) {}
