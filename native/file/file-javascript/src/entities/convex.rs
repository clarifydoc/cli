//! Tables of Convex: `defineSchema({ clubs: defineTable({ name: v.string(), leagueId: v.id("leagues") }) })`.

use file_program::add_once;
use js_regex::{dynamic, escape, js_regex};
use model::trim;

use super::mongoose::balanced_block;
use super::{Entities, Written};
use crate::records::{EntityRelation, Property, Text};
use crate::shared::entities::{column, entity, items, WrittenEntity};
use crate::shared::node_helpers::unquoted;

/// A field of a table and what may stand in it.
struct Field<'f> {
    name: &'f str,
    /// The kind of value: `string` of `v.string()`.
    kind: Option<&'f str>,
    /// The table that it holds a key of.
    target: Option<&'f str>,
    is_array: bool,
    is_optional: bool,
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.extractConvex@87b8a6d6d9b4
pub fn extract<'t>(file: &Written<'_, 't>, found: &mut Entities<'t>) {
    let text = file.statements.iter().map(|statement| &*statement.text).collect::<Vec<_>>().join("\n");
    let tables = js_regex!(r#"(?:^|[\s{,])["']?([A-Za-z_$][\w$]*)["']?\s*:\s*defineTable\s*\(\s*(?:v\s*\.\s*object\s*\(\s*)?\{"#, "g");
    for table in tables.match_all(&*text) {
        let Some(name) = table.get(1) else { continue };
        let (mut properties, mut targets) = (Vec::new(), Vec::new());
        for field in items(unquoted(balanced_block(&text, table.end() - 1))).into_iter().filter_map(Field::of) {
            properties.push(field.column());
            if let Some(target) = field.target {
                found.relations.push(field.relation(name, target));
                add_once(&mut targets, target.to_string().into());
            }
        }
        found.entities.push(entity(WrittenEntity {
            name: name.to_string().into(),
            orm: "convex".into(),
            properties,
            implements: targets,
            line: line_of(file, name),
            ..WrittenEntity::default()
        }));
    }
}

/// The first line that declares a table of the name.
fn line_of(file: &Written, name: &str) -> u32 {
    let declares = dynamic(&format!(r#"\b{}\b["']?\s*:\s*defineTable"#, escape(name)), "");
    declares.ok().and_then(|declares| file.lines.iter().position(|line| declares.test(&**line))).map_or(1, |row| row as u32 + 1)
}

impl<'f> Field<'f> {
    fn of(written: &'f str) -> Option<Self> {
        let found = js_regex!(r#"^\s*["']?([A-Za-z_$][\w$]*)["']?\s*:\s*([\s\S]+)$"#).exec(written, 0)?;
        let validator = trim(found.get(2)?);
        let optional = js_regex!(r"^v\s*\.\s*optional\s*\(\s*").exec(validator, 0);
        let inner = optional.as_ref().map_or(validator, |optional| &validator[optional.end()..]);
        Some(Field {
            name: found.get(1)?,
            kind: js_regex!(r"^v\s*\.\s*(\w+)").first_group(inner),
            target: js_regex!(r#"^v\s*\.\s*(?:array\s*\(\s*v\s*\.\s*)?id\s*\(\s*["'](\w+)["']"#).first_group(inner),
            is_array: js_regex!(r"^v\s*\.\s*array\s*\(").test(inner),
            is_optional: optional.is_some(),
        })
    }

    fn column<'t>(&self) -> Property<'t> {
        let of = match self.target {
            Some(target) => Some(Text::from(format!("Id<\"{target}\">{}", if self.is_array { "[]" } else { "" }))),
            None => self.kind.map(|kind| kind.to_string().into()),
        };
        column(self.name.to_string().into(), of)
    }

    fn relation<'t>(&self, table: &str, target: &str) -> EntityRelation<'t> {
        let name = Text::from(self.name.to_string());
        EntityRelation {
            from_entity: table.to_string().into(),
            from_field: name.clone(),
            to_entity: target.to_string().into(),
            cardinality: if self.is_array { "one-to-many" } else { "many-to-one" },
            foreign_key: Some((!self.is_array).then_some(name)),
            optional: self.is_optional.then_some(true),
            orm: Some("convex".into()),
            confidence: Some("EXTRACTED"),
            ..EntityRelation::default()
        }
    }
}
