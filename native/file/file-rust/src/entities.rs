//! The tables of Diesel, SeaORM and SQLx (`src/extractors/plugins/rust/entities.ts`).

use file_program::{Draft, Entities, Texts};
use js_regex::js_regex;

/// The tables of a file and how they belong to each other.
pub fn entities<'t>(texts: &Texts<'t>, _draft: &Draft<'t>) -> Entities<'t> {
    // port: src/extractors/entities/index.ts#LANGUAGE_MARKERS@99efb6a39295
    if !js_regex!(r"\btable!\s*\{|\bdiesel\b|\bQueryable\b|\bInsertable\b|\bDeriveEntityModel\b|\bsea_orm\b").test(texts.text) {
        return Entities::default();
    }
    Entities::default()
}
