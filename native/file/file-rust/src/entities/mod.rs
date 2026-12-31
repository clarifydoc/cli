//! The tables of Diesel and SeaORM (`src/extractors/plugins/rust/entities.ts`).

mod blocks;
mod diesel;
mod names;
mod sea_orm;
#[cfg(test)]
mod tests;

use file_program::{statements, Class, Draft, Entities, Field, Texts};
use file_core::Line;
use js_regex::js_regex;

/// What begins a comment in the lines that are read here.
const COMMENTS: &[&str] = &["//"];

/// The tables of a file and how they belong to each other.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.extract@0869b1bdd76a
pub fn entities<'t>(texts: &Texts<'t>, _draft: &Draft<'t>) -> Entities<'t> {
    // port: src/extractors/entities/index.ts#LANGUAGE_MARKERS@99efb6a39295
    if !js_regex!(r"\btable!\s*\{|\bdiesel\b|\bQueryable\b|\bInsertable\b|\bDeriveEntityModel\b|\bsea_orm\b").test(texts.text) {
        return Entities::default();
    }
    let texts_of = |lines: &[Line<'t>]| lines.iter().map(|line| line.text).collect::<Vec<_>>();
    find(&texts_of(&texts.forms.raw), &texts_of(&texts.forms.code))
}

fn find<'t>(lines: &[&str], code: &[&str]) -> Entities<'t> {
    let statements = statements(lines.iter().copied(), COMMENTS);
    let mut found = Entities { entities: diesel::tables(lines, code), relations: diesel::relations(&statements) };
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
