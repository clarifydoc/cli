//! What a function stores in and reads of fields, and of the `static mut` items of the file.

use file_program::{Forms, Function};
use lookup::LookupSet;

/// The names of the `static mut` items.
pub fn statics<'t>(_forms: &Forms<'t>) -> LookupSet<&'t str> {
    LookupSet::new()
}

/// Adds to a function what its body stores and reads.
pub fn add<'t>(_function: &mut Function<'t>, _forms: &'t Forms<'t>, _statics: &LookupSet<&'t str>) {}
