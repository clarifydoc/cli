//! The types of a file.

use file_program::{Class, Forms, Function};

pub fn classes<'t>(_forms: &'t Forms<'t>, _functions: &mut Vec<Function<'t>>, _is_parsed: bool) -> Vec<Class<'t>> {
    Vec::new()
}
