//! The types that Supabase writes for a database: `Database = { public: { Tables: { clubs: { Row: { … }, … } } } }`. A table
//! has the members of its `Row` as columns, and the keys that its `Relationships` list.

use file_program::add_once;
use js_regex::{js_regex, offset_of};
use lookup::LookupSet;
use model::{closing, outside, trim, Hidden, BRACKETS};

use super::Entities;
use crate::index::Index;
use crate::records::EntityRelation;
use crate::shared::entities::{column, entity, WrittenEntity};
use crate::shared::node_helpers::unquoted;

struct Table<'t> {
    name: &'t str,
    line: u32,
    /// The columns, each with its type.
    columns: Vec<(&'t str, String)>,
    foreign_keys: Vec<ForeignKey<'t>>,
}

struct ForeignKey<'t> {
    column: &'t str,
    table: &'t str,
}

/// A member of an object type.
struct Member<'t> {
    key: &'t str,
    /// Where its name begins in the text that it was read from.
    at: usize,
    value: &'t str,
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.extractSupabase@ad8a9719886b
pub fn extract<'t>(index: &Index<'t>, found: &mut Entities<'t>) {
    let tables = read_tables(index);
    let names: LookupSet<&str> = tables.iter().map(|table| table.name).collect();
    for table in tables {
        let mut targets = Vec::new();
        for key in table.foreign_keys.iter().filter(|key| names.contains(key.table) && key.table != table.name) {
            found.relations.push(EntityRelation {
                from_entity: table.name.into(),
                from_field: key.column.into(),
                to_entity: key.table.into(),
                cardinality: "many-to-one",
                foreign_key: Some(Some(key.column.into())),
                orm: Some("supabase".into()),
                confidence: Some("EXTRACTED"),
                ..EntityRelation::default()
            });
            add_once(&mut targets, key.table.into());
        }
        found.entities.push(entity(WrittenEntity {
            name: table.name.into(),
            orm: "supabase".into(),
            properties: table.columns.into_iter().map(|(name, of)| column(name.into(), Some(of.into()))).collect(),
            implements: targets,
            line: table.line,
            ..WrittenEntity::default()
        }));
    }
}

/// The tables of each `Tables: { … }` of a file. Of two with one name the first one counts.
///
// port: src/extractors/plugins/javascript/supabase-types.ts#readSupabaseTables@054651a0bdf3
fn read_tables<'t>(index: &Index<'t>) -> Vec<Table<'t>> {
    let text = index.text;
    let mut tables = Vec::new();
    if !js_regex!(r"\bRow\s*:\s*\{").test(text) {
        return tables;
    }
    let mut seen = LookupSet::new();
    for map in js_regex!(r"\bTables\s*:\s*\{", "g").match_all(text) {
        let open = map.end() - 1;
        let Some(close) = match_close(text, open) else { continue };
        for member in members(&text[open + 1..close]) {
            let Some(parts) = object(member.value).map(members) else { continue };
            let part = |key| parts.iter().find(|part| part.key == key).map(|part| part.value);
            let Some(row) = part("Row").and_then(object) else { continue };
            if !seen.insert(member.key) {
                continue;
            }
            let type_of = |value| js_regex!(r"\s+", "g").replace(value, " ");
            tables.push(Table {
                name: member.key,
                line: index.line_of(open + 1 + member.at),
                columns: members(row).into_iter().map(|column| (column.key, type_of(column.value))).collect(),
                foreign_keys: part("Relationships").filter(|list| list.starts_with('[')).map(foreign_keys).unwrap_or_default(),
            });
        }
    }
    tables
}

/// What stands between the braces of an object type.
fn object(value: &str) -> Option<&str> {
    let inner = value.strip_prefix('{')?;
    Some(inner.rfind('}').map_or_else(|| unquoted(value), |close| &inner[..close]))
}

fn foreign_keys(list: &str) -> Vec<ForeignKey<'_>> {
    let key_of = |written| {
        let table = js_regex!(r#"\breferencedRelation\s*:\s*["'`]([^"'`]+)["'`]"#).first_group(written)?;
        let column = js_regex!(r#"\bcolumns\s*:\s*\[\s*["'`]([^"'`]+)["'`]"#).first_group(written)?;
        Some(ForeignKey { column, table })
    };
    js_regex!(r"\{[^{}]*\}", "g").match_all(list).filter_map(|found| key_of(&list[found.range()])).collect()
}

/// Where the brace at `open` is closed: the first bracket of any kind behind which none is open, if that is a brace.
///
// port: src/extractors/plugins/javascript/supabase-types.ts#matchClose@37e7efb76af2
fn match_close(text: &str, open: usize) -> Option<usize> {
    closing(text, open, Hidden::ESCAPED, BRACKETS).filter(|close| text.as_bytes()[*close] == b'}')
}

/// The members of the outermost object in a text without its braces.
///
// port: src/extractors/plugins/javascript/supabase-types.ts#members@d7802e066f5f
fn members(body: &str) -> Vec<Member<'_>> {
    let named = js_regex!(r#"(?:^|[;,\n{])\s*["']?([A-Za-z_$][\w$]*)["']?\??\s*:\s*"#, "g");
    let mut members = Vec::new();
    let mut from = 0;
    while from < body.len() {
        let Some(found) = named.exec(body, from) else { break };
        let end = end_of_value(body, found.end());
        if let (Some(key), Some(span)) = (found.get(1), found.span(1)) {
            members.push(Member { key, at: span.start, value: trim(&body[found.end()..end]) });
        }
        from = end.max(from + 1);
    }
    members
}

/// Where a type ends: at the next `;`, `,` or line end outside of brackets. One that goes on in the next line, as `| null`
/// does, does not end there.
fn end_of_value(body: &str, from: usize) -> usize {
    let mut depth = 0_u32;
    for (at, byte) in outside(body, from, Hidden::ESCAPED) {
        match byte {
            b'{' | b'[' | b'(' | b'<' => depth += 1,
            b'}' | b']' | b')' | b'>' => depth = depth.saturating_sub(1),
            b';' | b',' if depth == 0 => return at,
            b'\n' if depth == 0 && !goes_on(&body[at + 1..]) => return at,
            _ => {}
        }
    }
    body.len()
}

/// How far into a line is looked for the sign of a type that goes on, in UTF-16 units.
const NEAR: usize = 39;

fn goes_on(line: &str) -> bool {
    js_regex!(r"^\s*[|&]").test(&line[..offset_of(line, NEAR).unwrap_or(line.len())])
}
