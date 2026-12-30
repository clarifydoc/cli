//! The types that stand for tables: the part of `src/extractors/plugins/go/entities.ts` that reads one file. Not written yet:
//! no type is one.

use file_program::{Draft, Entities};

/// The entities of a file and how they belong to each other, read from its text as it is written. A field that stands for the
/// fields of another type is taken out of its own (`dropEmbeddedColumns`).
pub fn entities<'t>(_source: &'t str, _draft: &mut Draft<'t>) -> Entities<'t> {
    Entities::default()
}
