//! The schemas of a document: the entities that it declares, what their fields hold, and the text of a type.

use std::borrow::Cow;

use file_core::{Class, Field, Node, Relation, SaidBy};
use js_regex::js_regex;
use lookup::LookupSet;

/// What a schema is made of, where it is made of others.
const PARTS: [&str; 3] = ["allOf", "oneOf", "anyOf"];

/// The name that a reference gives to a schema: `Club` of `#/components/schemas/Club`, and that of the file where the
/// schema is one of its own. A reference to a part of a schema names none.
// port: src/extractors/plugins/openapi/index.ts#refName@dfcd43fd9af2
pub fn ref_name(to: &str) -> Option<&str> {
    const INSIDE: [&str; 8] = ["properties", "items", "additionalProperties", "allOf", "oneOf", "anyOf", "not", "patternProperties"];
    let inside = to.split_once('#').map_or("", |(_, inside)| inside);
    if inside.split('/').skip(1).any(|part| INSIDE.contains(&part)) {
        return None;
    }
    let name = without_ending(to.rsplit('/').next().unwrap_or_default());
    name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_').then_some(name)
}

/// A name of a file without the ending of a document.
pub fn without_ending(name: &str) -> &str {
    let ending = |ending: &str| {
        let at = name.len().checked_sub(ending.len())?;
        name.as_bytes()[at..].eq_ignore_ascii_case(ending.as_bytes()).then(|| &name[..at])
    };
    [".yaml", ".yml", ".json"].into_iter().find_map(ending).unwrap_or(name)
}

/// Whether a reference is to the whole of another file.
// port: src/extractors/plugins/openapi/index.ts#isFileRef@e3f929bf5667
fn is_file(to: &str) -> bool {
    !to.contains('#') && without_ending(to).len() < to.len()
}

fn reference(node: Node<'_>) -> Option<&str> {
    node.text("$ref").filter(|to| !to.is_empty())
}

/// The type that a schema stands for: the name of another, `string(date)`, `[]` behind what a list holds, `?` behind what
/// can be nothing.
// port: src/extractors/plugins/openapi/index.ts#schemaTypeText@80be31f2ee22
pub fn type_text(schema: Option<Node>) -> Option<Cow<str>> {
    let mut at = schema;
    // For each list on the way in, whether it can be nothing.
    let mut lists = Vec::new();
    let held = loop {
        let Some(schema) = at else { break None };
        if let Some(name) = reference(schema).and_then(ref_name) {
            break Some(name.into());
        }
        let can_be_nothing = schema.text("nullable") == Some("true");
        let text: Cow<str> = match schema.text("type").filter(|text| !text.is_empty()) {
            Some("array") => {
                lists.push(can_be_nothing);
                at = schema.get("items");
                continue;
            }
            Some(text) => match schema.text("format").filter(|format| !format.is_empty()) {
                Some(format) => format!("{text}({format})").into(),
                None => text.into(),
            },
            None => match only_part(schema) {
                Some(name) => name.into(),
                None if schema.get("properties").is_some() => "object".into(),
                None => break None,
            },
        };
        break Some(if can_be_nothing { text + "?" } else { text });
    };
    if lists.is_empty() {
        return held;
    }
    let mut text = held.unwrap_or("any".into()).into_owned();
    for can_be_nothing in lists.into_iter().rev() {
        text.push_str(if can_be_nothing { "[]?" } else { "[]" });
    }
    Some(text.into())
}

/// The name of the one schema that another is made of.
fn only_part(schema: Node<'_>) -> Option<&str> {
    let mut parts = PARTS.iter().find_map(|key| schema.get(key)?.list().filter(|parts| parts.len() > 0))?;
    let first = parts.next()?;
    if parts.len() > 0 {
        return None;
    }
    ref_name(reference(first)?)
}

/// The schemas that a document declares, by their names: those of OpenAPI 3, or those of Swagger before it.
// port: src/extractors/plugins/openapi/index.ts#schemasNode@2caf4f6dbe4b
fn schemas(root: Node<'_>) -> impl Iterator<Item = (&str, Node<'_>)> {
    let schemas = root.get("components").and_then(|components| components.get("schemas")).or_else(|| root.get("definitions"));
    schemas.into_iter().flat_map(|schemas| schemas.children())
}

/// The schemas that are entities.
// port: src/extractors/plugins/openapi/index.ts#extractOpenApiEntities@e607508f688a
pub fn named_schemas(root: Node<'_>) -> impl Iterator<Item = (&str, Node<'_>)> {
    schemas(root).filter(|(name, _)| name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_'))
}

/// The fields of a schema, and those of the parts it is put together from.
// port: src/extractors/plugins/openapi/index.ts#propertyNodes@ddb6a52735aa
fn fields(schema: Node<'_>) -> impl Iterator<Item = (&str, Node<'_>)> {
    with_parts(schema).filter_map(|of| of.get("properties")).flat_map(|fields| fields.children())
}

fn with_parts(schema: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    std::iter::once(schema).chain(schema.get("allOf").into_iter().flat_map(|parts| parts.items()))
}

/// A schema as an entity. What it is put together from by name is what it takes over from.
// port: src/extractors/plugins/openapi/index.ts#schemaClass@346d32766b28
pub fn entity<'t>(name: &'t str, schema: Node<'t>) -> Class<'t> {
    // port: src/extractors/plugins/openapi/index.ts#requiredNames@537c74f217cb
    let required = with_parts(schema).filter_map(|of| of.get("required")).flat_map(|names| names.items()).filter_map(|name| name.value());
    let required: LookupSet<&str> = required.filter(|name| !name.is_empty()).collect();
    let fields = fields(schema).map(|(name, field)| Field {
        name,
        of: type_text(Some(field)),
        read_only: field.text("readOnly") == Some("true"),
        required: required.contains(name),
        copy_of: reference(field).filter(|to| is_field_of_another(to)),
    });
    let mut parents: Vec<&str> = Vec::new();
    let mut seen: LookupSet<&str> = [name].into_iter().collect();
    for parent in schema.get("allOf").into_iter().flat_map(|parts| parts.items()).filter_map(|part| ref_name(reference(part)?)) {
        if seen.insert(parent) {
            parents.push(parent);
        }
    }
    let mut parents = parents.into_iter();
    Class {
        name,
        extends: parents.next(),
        implements: parents.collect(),
        markers: &["entity", "openapi"],
        fields: fields.collect(),
        line: schema.line(),
        end_line: schema.line(),
    }
}

fn is_field_of_another(to: &str) -> bool {
    to.contains("/properties/") && js_regex!(r"#.*\/properties\/[^/]+$").test(to)
}

/// The fields of a document's schemas that hold others of `known`, or one that is a file of its own.
// port: src/extractors/plugins/openapi/index.ts#extractOpenApiRelations@9d44a2b70bde
pub fn relations<'t>(root: Node<'t>, known: &LookupSet<&str>) -> Vec<Relation<'t>> {
    let mut relations = Vec::new();
    for (name, schema) in schemas(root) {
        relations_of(name, schema, known, &mut relations);
    }
    relations
}

// port: src/extractors/plugins/openapi/index.ts#schemaRelations@5bcd01a71d2c
pub fn relations_of<'t>(name: &'t str, schema: Node<'t>, known: &LookupSet<&str>, relations: &mut Vec<Relation<'t>>) {
    for (field, of) in fields(schema) {
        let itself = held(Some(of));
        // The items of a list, or the values of a map.
        let each = held(of.get("items")).or_else(|| held(of.get("additionalProperties")));
        let (one, several) = (itself.and_then(ref_name), each.and_then(ref_name));
        let Some(to) = one.or(several) else { continue };
        let said = if one.is_some() { itself } else { each };
        if to != name && (known.contains(to) || said.is_some_and(is_file)) {
            relations.push(Relation { from_entity: name, from_field: field, to_entity: to, many: several.is_some(), orm: "openapi", said_by: SaidBy::Schema });
        }
    }
}

/// The reference that a schema is: its own, or that of the one part it has.
// port: src/extractors/plugins/openapi/index.ts#refOf@28a8e4db2992
fn held(schema: Option<Node<'_>>) -> Option<&str> {
    let schema = schema?;
    let of_part = |key: &&str| {
        let mut parts = schema.get(key)?.list()?;
        let first = parts.next()?;
        if parts.len() > 0 {
            return None;
        }
        reference(first)
    };
    reference(schema).or_else(|| PARTS.iter().find_map(of_part))
}

#[cfg(test)]
mod tests {
    use file_core::pieces::each_text;

    use super::*;

    #[test]
    fn a_reference_is_read_as_the_patterns_read_it() {
        const PIECES: [&str; 11] = ["#", "/", "Club", "9", "é", "items", "properties", ".yaml", ".YML", ".json", "\n"];
        each_text(&PIECES, 5, |to| {
            let inside = to.split_once('#').map_or("", |(_, inside)| inside);
            let part = js_regex!(r"\/(?:properties|items|additionalProperties|allOf|oneOf|anyOf|not|patternProperties)(?:\/|$)").test(inside);
            let ending = js_regex!(r"\.(?:ya?ml|json)$", "i");
            let name = ending.replace(to.split('/').next_back().unwrap(), "");
            let name = (!part && js_regex!(r"^[A-Za-z_]").test(&*name)).then_some(name);
            assert_eq!(ref_name(to), name.as_deref(), "{to:?}");
            assert_eq!(is_file(to), !to.contains('#') && ending.test(to), "{to:?}");
            assert_eq!(is_field_of_another(to), js_regex!(r"#.*\/properties\/[^/]+$").test(to), "{to:?}");
        });
    }
}
