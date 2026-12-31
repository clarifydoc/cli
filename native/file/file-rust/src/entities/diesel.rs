//! Diesel: the tables of `table!`, and what `joinable!`, `belongs_to` and `allow_tables_to_appear_in_same_query!` say of them.

use file_program::{statements, without_comments, Class, Field, Relation, Said, Statement};
use js_regex::js_regex;
use lookup::LookupSet;
use model::trim;

use super::blocks::Block;
use super::names::{entity_name, field_of_key, last_segment, lower_first, plural, snake};
use super::{column, entity, COMMENTS};

/// How many statements the type of a `belongs_to` can stand behind it, with its own.
const NEAR: usize = 8;

/// The entities of the `table!` blocks. `code`: the lines without comments and strings, as one in a comment is no table.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.extractDieselTables@3fca3419c22e
pub fn tables<'t>(lines: &[&str], code: &[&str]) -> Vec<Class<'t>> {
    let mut all = Vec::new();
    let mut row = 0;
    while row < lines.len() {
        let block = Some(row).filter(|&row| js_regex!(r"\btable!").test(code[row])).and_then(|row| Block::from(lines, row));
        let Some(block) = block else {
            row += 1;
            continue;
        };
        if let Some((head, table)) = (block.first..=block.last).find_map(|row| Some((row, table_name(lines[row])?))) {
            let columns = Block::from(lines, head).map_or(Vec::new(), |block| columns(&block.inside(lines)));
            let mut entity = entity(entity_name(&table), "diesel", (row, block.last), columns);
            // port: src/extractors/plugins/rust/entities.ts#DIESEL_TABLE_DECORATOR@7078251d03ef
            entity.markers.push(["diesel-table:", &table].concat().into());
            all.push(entity);
        }
        row = block.last + 1;
    }
    all
}

/// The name of the table that begins on a line: `clubs (id) {` or `clubs {`. `table! {` and an attribute begin none.
fn table_name(line: &str) -> Option<String> {
    let line = without_comments(line, COMMENTS);
    js_regex!(r"^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|\{)").first_group(trim(&line)).map(str::to_string)
}

// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.parseDieselColumns@1ecae15def1d
fn columns<'t>(body: &[&str]) -> Vec<Field<'t>> {
    let is_column = js_regex!(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*->\s*([^,]+(?:<[^]*?>)?[^,]*?)\s*,?\s*$");
    let mut seen = LookupSet::new();
    let mut all = Vec::new();
    for statement in statements(body.iter().copied(), COMMENTS) {
        let Some(found) = is_column.exec(trim(&statement.text), 0) else { continue };
        let (name, of) = (found.get(1).unwrap_or_default(), trim(found.get(2).unwrap_or_default()));
        if seen.insert(name.to_string()) {
            all.push(column(name, Some(of.to_string()).filter(|of| !of.is_empty())));
        }
    }
    all
}

/// How the tables belong to each other.
pub fn relations<'t>(statements: &[Statement]) -> Vec<Relation<'t>> {
    let mut all: Vec<Relation> = statements.iter().filter_map(|statement| joinable(&statement.text)).collect();
    all.extend((0..statements.len()).filter_map(|at| belongs_to(&statements[at..])));
    all.extend(statements.iter().filter_map(|statement| same_query(&statement.text)));
    all
}

/// `joinable!(players -> clubs (club_id));`
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.extractDieselJoinables@e20428a23f94
fn joinable<'t>(text: &str) -> Option<Relation<'t>> {
    let found =
        js_regex!(r"\bjoinable!\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*->\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\)").exec(text, 0)?;
    let key = found.get(3)?;
    Some(Relation {
        from_entity: entity_name(found.get(1)?).into(),
        from_field: field_of_key(key).to_string().into(),
        to_entity: entity_name(found.get(2)?).into(),
        cardinality: "many-to-one",
        foreign_key: Said::Name(key.to_string().into()),
        orm: "diesel",
        confidence: "EXTRACTED",
        ..Relation::default()
    })
}

/// `#[belongs_to(Club, foreign_key = "home_id")]` on the first of some statements, with the first type from there on.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.extractDieselBelongsTo@fb9f7a480d75
fn belongs_to<'t>(statements: &[Statement]) -> Option<Relation<'t>> {
    let found = js_regex!(r"#\[\s*belongs_to\s*\(\s*([A-Za-z_][A-Za-z0-9_:]*)\s*(?:,([^)]*))?\)").exec(&*statements.first()?.text, 0)?;
    let parent = last_segment(found.get(1)?)?;
    let key = js_regex!(r#"foreign_key\s*=\s*"([^"]+)""#).first_group(found.get(2).unwrap_or_default());
    let is_type = js_regex!(r"\bstruct\s+([A-Za-z_][A-Za-z0-9_]*)");
    let child = statements.iter().take(NEAR).find_map(|statement| is_type.first_group(&*statement.text))?;
    Some(Relation {
        from_entity: child.to_string().into(),
        from_field: lower_first(parent).into(),
        to_entity: parent.to_string().into(),
        cardinality: "many-to-one",
        foreign_key: Said::Name(key.map_or_else(|| [&*snake(parent), "_id"].concat(), str::to_string).into()),
        orm: "diesel",
        confidence: if key.is_some() { "EXTRACTED" } else { "INFERRED" },
        ..Relation::default()
    })
}

/// `allow_tables_to_appear_in_same_query!(clubs, players);` with two tables. A list of more names the whole schema.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.extractDieselAllowSameQuery@f431d2e3695b
fn same_query<'t>(text: &str) -> Option<Relation<'t>> {
    let tables = js_regex!(r"\ballow_tables_to_appear_in_same_query!\s*\(([^)]*)\)").first_group(text)?;
    let mut tables = tables.split(',').map(trim).filter(|table| !table.is_empty());
    let (Some(one), Some(other), None) = (tables.next(), tables.next(), tables.next()) else { return None };
    let other = entity_name(other);
    Some(Relation {
        from_entity: entity_name(one).into(),
        from_field: lower_first(&plural(&other)).into(),
        to_entity: other.into(),
        cardinality: "many-to-many",
        orm: "diesel",
        confidence: "INFERRED",
        ..Relation::default()
    })
}
