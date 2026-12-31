//! The tables of Diesel and SeaORM (`src/extractors/plugins/rust/entities.ts`).

mod blocks;
mod diesel;
mod names;
mod sea_orm;
#[cfg(test)]
mod tests;

use file_program::{statements, Class, Draft, Entities, Field, Forms, Texts};
use js_regex::js_regex;

/// The tables of a file and how they belong to each other.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.extract@139669090a89
pub fn entities<'t>(texts: &Texts<'t>, _draft: &Draft<'t>) -> Entities<'t> {
    // port: src/extractors/entities/index.ts#LANGUAGE_MARKERS@99efb6a39295
    if !js_regex!(r"\btable!\s*\{|\bdiesel\b|\bQueryable\b|\bInsertable\b|\bDeriveEntityModel\b|\bsea_orm\b").test(texts.text) {
        return Entities::default();
    }
    find(texts.forms)
}

/// They are read without comments: a macro, a model or a relation written in one declares nothing.
fn find<'t>(forms: &Forms) -> Entities<'t> {
    let lines = &*forms.kept_from(0).collect::<Vec<_>>();
    let statements = statements(lines.iter().copied(), &[]);
    let mut found = Entities { entities: diesel::tables(lines, &forms.code), relations: diesel::relations(&statements) };
    sea_orm::read(lines, &statements, &mut found);
    found
}

/// The entity of a table. Its rows are from 0, its lines from 1.
fn entity<'t>(name: String, mapper: &'static str, rows: (usize, usize), fields: Vec<Field<'t>>) -> Class<'t> {
    Class { name: name.into(), line: rows.0 as u32 + 1, end_line: rows.1 as u32 + 1, fields, ..Class::entity("", mapper) }
}

/// A column with the type that the code writes for it.
fn column<'t>(name: &str, of: Option<String>) -> Field<'t> {
    Field { of: of.map(Into::into), ..Field::column(name.to_string(), None) }
}
