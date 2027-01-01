//! Tables of Drizzle: `const players = pgTable("players", { clubId: integer("club_id").references(() => clubs.id) })`. The
//! variable is the table, since that is what a query names.

use file_program::add_once;
use js_regex::js_regex;

use super::{balanced_block, Entities, Written};
use crate::node_utils::owned;
use crate::records::{EntityRelation, Property};
use crate::shared::entities::{column, entity, items, WrittenEntity};
use crate::shared::node_helpers::unquoted;

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.extractDrizzle@1c94546a0427
pub fn extract<'t>(file: &Written<'_, 't>, found: &mut Entities<'t>) {
    let declared = js_regex!(r#"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:pg|mysql|sqlite|singlestore)Table\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*\{"#);
    for statement in file.statements {
        let Some(table) = declared.exec(&*statement.text, 0) else { continue };
        let (Some(name), Some(table_name)) = (table.get(1), table.get(2)) else { continue };
        let block = balanced_block(&statement.text, table.end() - 1);
        let (mut properties, mut targets) = (Vec::new(), Vec::new());
        for field in items(unquoted(block)) {
            let Some(property) = property(field) else { continue };
            let target = js_regex!(r"\.references\s*\(\s*\(\s*\)\s*(?::\s*[\w.<>]+\s*)?=>\s*([A-Za-z_$][\w$]*)\s*\.").first_group(field);
            if let Some(target) = target.filter(|target| *target != name) {
                found.relations.push(EntityRelation {
                    from_entity: owned(name),
                    from_field: property.name.clone(),
                    to_entity: owned(target),
                    cardinality: "many-to-one",
                    foreign_key: Some(Some(property.name.clone())),
                    orm: Some("drizzle".into()),
                    confidence: Some("EXTRACTED"),
                    ..EntityRelation::default()
                });
                add_once(&mut targets, owned(target));
            }
            properties.push(property);
        }
        found.entities.push(entity(WrittenEntity {
            name: owned(name),
            orm: "drizzle".into(),
            properties,
            implements: targets,
            line: statement.row as u32 + 1,
            table_name: Some(owned(table_name)),
            ..WrittenEntity::default()
        }));
    }
}

/// The column of `shortName: text("short_name")`: with the name in the database where that is another one.
fn property<'t>(field: &str) -> Option<Property<'t>> {
    let made = js_regex!(r#"^\s*["']?([A-Za-z_$][\w$]*)["']?\s*:\s*([A-Za-z_$][\w$]*)\s*\("#).exec(field, 0)?;
    let name = made.get(1)?;
    let physical = js_regex!(r#"^\s*["']?[A-Za-z_$][\w$]*["']?\s*:\s*[A-Za-z_$][\w$]*\s*\(\s*["'`]([^"'`]+)["'`]"#).first_group(field);
    let physical = physical.filter(|physical| *physical != name).map(owned);
    Some(Property { column: physical, ..column(owned(name), made.get(2).map(owned)) })
}
