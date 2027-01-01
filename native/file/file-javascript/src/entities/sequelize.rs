//! Tables of Sequelize: `sequelize.define("Player", { … })`, `Player.init({ … })`, and the calls that connect them.

use js_regex::{dynamic, js_regex};
use lookup::LookupSet;
use model::trim;

use super::decorated::lc_first;
use super::{Entities, Written};
use crate::records::{Class, EntityRelation, Property, Text};
use crate::shared::entities::{column, entity, items, match_bracket, WrittenEntity};

/// How many tables stand on the two sides of a relation that a call declares.
///
// port: src/extractors/plugins/javascript/entities.ts#SEQUELIZE_CARDINALITY@067fba83c154
fn cardinality(method: &str) -> &'static str {
    match method {
        "hasMany" => "one-to-many",
        "belongsTo" => "many-to-one",
        "hasOne" => "one-to-one",
        _ => "many-to-many",
    }
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.extractSequelize@eb85c095a984
pub fn extract<'t>(file: &Written<'_, 't>, found: &mut Entities<'t>) {
    let is_sequelize = file.analysis.imports.iter().any(|import| import.source.contains("sequelize"));
    let mut known: LookupSet<Text> = found.entities.iter().map(|entity| entity.name.clone()).collect();
    for statement in file.statements {
        let text = &*statement.text;
        let line = statement.row as u32 + 1;
        if is_sequelize || text.contains("DataTypes") {
            let table = defined(text, line).or_else(|| initialized(text, line, &file.analysis.classes));
            if let Some(table) = table {
                if known.insert(table.name.clone()) {
                    found.entities.push(entity(table));
                }
                continue;
            }
        }
        if let Some(relation) = association(text) {
            let of = found.entities.iter_mut().find(|entity| entity.name == relation.from_entity);
            if let Some(of) = of {
                file_program::add_once(&mut of.implements, relation.to_entity.clone());
            }
            found.relations.push(relation);
        }
    }
}

/// The table of `sequelize.define("Player", { … })`.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.processSequelizeStatement@9e0b43eaef23
fn defined<'t>(text: &str, line: u32) -> Option<WrittenEntity<'t>> {
    let call = js_regex!(r#"\.define\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*\{"#).exec(text, 0)?;
    Some(WrittenEntity { name: call.get(1)?.to_string().into(), line, ..table(text, call.start()) })
}

/// The table of `Player.init({ … }, { sequelize })`, which stands where its class does.
fn initialized<'t>(text: &str, line: u32, classes: &[Class<'t>]) -> Option<WrittenEntity<'t>> {
    let call = js_regex!(r"\b([A-Za-z_$][\w$]*)\s*\.\s*init\s*\(\s*\{").exec(text, 0)?;
    let name = call.get(1)?;
    let class = classes.iter().find(|class| class.name == name);
    Some(WrittenEntity {
        name: name.to_string().into(),
        extends: class.and_then(|class| class.extends.clone()),
        line: class.map_or(line, |class| class.line),
        end_line: class.map(|class| class.end_line),
        ..table(text, call.start())
    })
}

/// What both calls say: the columns, and the name in the database.
fn table<'t>(text: &str, call: usize) -> WrittenEntity<'t> {
    let columns = text[call..].find('{').map(|open| field_columns(text, call + open));
    WrittenEntity { orm: "sequelize".into(), properties: columns.unwrap_or_default(), table_name: table_name(text), ..WrittenEntity::default() }
}

// port: src/extractors/plugins/javascript/entities.ts#sequelizeTableName@22ee4c98c119
fn table_name<'t>(text: &str) -> Option<Text<'t>> {
    js_regex!(r#"\btableName\s*:\s*["'`]([^"'`]+)["'`]"#).first_group(text).map(|name| name.to_string().into())
}

/// The relation of `Club.hasMany(Player, { as: "squad", foreignKey: "clubId" })`.
fn association<'t>(text: &str) -> Option<EntityRelation<'t>> {
    let call = js_regex!(r"\b([A-Za-z_$][\w$]*)\s*\.\s*(hasMany|belongsTo|hasOne|belongsToMany)\s*\(\s*([A-Za-z_$][\w$]*)").exec(text, 0)?;
    let (method, to_entity) = (call.get(2)?, call.get(3)?);
    let options = call_options(text, call.start());
    let option = |name| options.and_then(|options| string_option(options, name));
    Some(EntityRelation {
        from_entity: call.get(1)?.to_string().into(),
        from_field: option("as").unwrap_or_else(|| lc_first(to_entity)),
        to_entity: to_entity.to_string().into(),
        cardinality: cardinality(method),
        foreign_key: Some(option("foreignKey")),
        join_table: Some(if method == "belongsToMany" { option("through") } else { None }),
        orm: Some("sequelize".into()),
        confidence: Some("EXTRACTED"),
        ..EntityRelation::default()
    })
}

/// The columns of an object: `name: DataTypes.STRING` or `name: { type: DataTypes.STRING }`.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.parseFieldColumns@44d55e7b90aa
fn field_columns<'t>(text: &str, open: usize) -> Vec<Property<'t>> {
    let Some(close) = match_bracket(text, open) else { return Vec::new() };
    let fields = items(&text[open + 1..close]).into_iter().filter_map(|part| named_value(trim(part)));
    let type_of = |value| js_regex!(r"(?:DataTypes|Sequelize)\s*\.\s*([A-Za-z_$][\w$]*)").first_group(value);
    fields.map(|(name, value)| column(name.to_string().into(), type_of(value).map(|of| of.to_string().into()))).collect()
}

/// A name and what stands behind its colon.
pub fn named_value(part: &str) -> Option<(&str, &str)> {
    let found = js_regex!(r#"^["'`]?([A-Za-z_$][\w$]*)["'`]?\s*:\s*([^]*)$"#).exec(part, 0)?;
    Some((found.get(1)?, found.get(2)?))
}

/// The object that a call has as its last argument.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.callOptions@dfc68cd342b2
fn call_options(text: &str, from: usize) -> Option<&str> {
    let open = from + text[from..].find('(')?;
    let last = trim(items(&text[open + 1..match_bracket(text, open)?]).last()?);
    last.starts_with('{').then_some(last)
}

/// The text that an option is given: `as: "squad"`.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.optStringValue@18d345102790
fn string_option<'t>(options: &str, name: &str) -> Option<Text<'t>> {
    let value = dynamic(&format!(r#"\b{name}\s*:\s*["'`]([^"'`]+)["'`]"#), "").ok()?;
    value.first_group(options).map(|value| value.to_string().into())
}
