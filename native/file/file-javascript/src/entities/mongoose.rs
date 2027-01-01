//! Collections of Mongoose: a schema, and the model that names it.

use js_regex::js_regex;
use lookup::LookupMap;
use model::trim;

use super::{balanced_block, named_values, Entities, Written};
use crate::node_utils::owned;
use crate::records::{EntityRelation, Property, Text};
use crate::shared::entities::{column, core_type, entity, WrittenEntity};

/// What the object of a schema says.
#[derive(Default)]
struct Schema<'s, 't> {
    properties: Vec<Property<'t>>,
    refs: Vec<Ref<'s>>,
    line: u32,
}

/// A field that holds the key of a document in another collection.
struct Ref<'s> {
    field: &'s str,
    target: &'s str,
    is_array: bool,
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.extractMongoose@27074c19766a
pub fn extract<'t>(file: &Written<'_, 't>, found: &mut Entities<'t>) {
    let declared = js_regex!(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*new\s+(?:[A-Za-z_$][\w$]*\.)?Schema\s*(?:<[^>]*>)?\s*\(\s*\{");
    let mut schemas = LookupMap::new();
    for statement in file.statements {
        let Some(schema) = declared.exec(&*statement.text, 0) else { continue };
        let (Some(name), Some(open)) = (schema.get(1), statement.text[schema.start()..].find('{')) else { continue };
        schemas.insert(name, Schema::of(balanced_block(&statement.text, schema.start() + open), statement.row as u32 + 1));
    }
    let first = found.relations.len();
    for statement in file.statements {
        model(&statement.text, statement.row as u32 + 1, &schemas, found);
    }
    link_inverse_relations(&mut found.relations[first..]);
}

/// The collection of `model("Player", playerSchema)` or `model("Player", new Schema({ … }))`.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.processMongooseModel@03733c71b193
fn model<'s, 't>(text: &'s str, line: u32, schemas: &LookupMap<&'s str, Schema<'s, 't>>, found: &mut Entities<'t>) {
    let Some(call) = js_regex!(r#"\bmodel\s*(?:<[^>]*>)?\s*\(\s*["'`]([^"'`]+)["'`]\s*,\s*([^]*)$"#).exec(text, 0) else { return };
    let (name, rest) = (call.get(1).unwrap_or_default(), trim(call.get(2).unwrap_or_default()));
    let is_inline = js_regex!(r"^new\s+(?:[A-Za-z_$][\w$]*\.)?Schema\s*(?:<[^>]*>)?\s*\(\s*\{").test(rest);
    let inline = rest.find('{').filter(|_| is_inline).map(|open| Schema::of(balanced_block(rest, open), line));
    let of_name = || schemas.get(js_regex!(r"^([A-Za-z_$][\w$]*)").first_group(rest)?);
    let nothing = Schema { line, ..Schema::default() };
    let schema = inline.as_ref().or_else(of_name).unwrap_or(&nothing);

    let mut targets = Vec::new();
    for of in &schema.refs {
        found.relations.push(EntityRelation {
            from_entity: owned(name),
            from_field: owned(of.field),
            to_entity: owned(of.target),
            cardinality: if of.is_array { "one-to-many" } else { "many-to-one" },
            orm: Some("mongoose".into()),
            confidence: Some("EXTRACTED"),
            ..EntityRelation::default()
        });
        file_program::add_once(&mut targets, owned(of.target));
    }
    found.entities.push(entity(WrittenEntity {
        name: owned(name),
        orm: "mongoose".into(),
        properties: schema.properties.clone(),
        implements: targets,
        line: schema.line,
        ..WrittenEntity::default()
    }));
}

impl<'s> Schema<'s, '_> {
    /// Reads `{ … }`.
    ///
    // port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.parseSchemaFields@be96cfb0d99e
    fn of(block: &'s str, line: u32) -> Self {
        let inner = block.strip_prefix('{').unwrap_or(block);
        let inner = inner.strip_suffix('}').unwrap_or(inner);
        let mut schema = Schema { line, ..Schema::default() };
        for (name, value) in named_values(inner) {
            schema.properties.push(column(owned(name), type_of(value)));
            schema.refs.extend(Ref::of(name, value));
        }
        schema
    }
}

/// The type of a field: of `{ type: String }`, `{ type: [Number] }`, `String` or `[String]`.
fn type_of<'t>(value: &str) -> Option<Text<'t>> {
    let of_option = js_regex!(r"\btype\s*:\s*\[?\s*([A-Za-z_$][\w$.]*)").first_group(value);
    core_type(of_option.or_else(|| js_regex!(r"^\[?\s*([A-Za-z_$][\w$.]*)").first_group(trim(value))))
}

impl<'s> Ref<'s> {
    // port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.parseRefs@790b9ac16151
    fn of(field: &'s str, value: &'s str) -> Option<Self> {
        let target = js_regex!(r#"\bref\s*:\s*["'`]([A-Za-z_$][\w$]*)["'`]"#).first_group(value)?;
        let is_array = js_regex!(r"^\s*\[").test(value) || js_regex!(r"\btype\s*:\s*\[").test(value);
        Some(Ref { field, target, is_array })
    }
}

/// Connects the two fields where two collections hold keys of each other, and each only one. The code does not say that they
/// belong together, so the relation is a guess from then on.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.linkInverseRelations@fa7eb574c251
fn link_inverse_relations(relations: &mut [EntityRelation]) {
    let mut by_ends: LookupMap<(Text, Text), Vec<usize>> = LookupMap::new();
    for (at, relation) in relations.iter().enumerate() {
        by_ends.entry((relation.from_entity.clone(), relation.to_entity.clone())).or_default().push(at);
    }
    for at in 0..relations.len() {
        let back = by_ends.get(&(relations[at].to_entity.clone(), relations[at].from_entity.clone()));
        let mut others = back.into_iter().flatten().filter(|other| **other != at);
        let (Some(&other), None) = (others.next(), others.next()) else { continue };
        let field = relations[other].from_field.clone();
        let relation = &mut relations[at];
        relation.inverse_field = Some(Some(field));
        relation.confidence = Some("INFERRED");
        relation.order = vec![("inverseField", "confidence")];
    }
}
