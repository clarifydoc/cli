//! SeaORM: the types that derive an entity, and the variants of their `Relation`.

use file_program::{core_type, members, statements, Entities, Field, Member, Relation, Said, Statement};
use js_regex::js_regex;
use lookup::LookupSet;
use model::{outside, trim, Hidden};

use super::blocks::Block;
use super::names::{column_of_path, entity_name, entity_of_path, lower_first, upper_first};
use super::{column, entity};

/// The bracket that an attribute begins with.
const ATTRIBUTE: &str = "#[";

/// How many lines the word `struct` can stand behind the first attribute of its type, with that line.
const NEAR: usize = 12;

/// Adds the entities of the types and the relations of the variants. Those belong to the last entity of the file.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.extractSeaOrm@a76b483d431f
pub fn read(lines: &[&str], all: &[Statement], found: &mut Entities) {
    let mut last = None;
    for member in members(all, ATTRIBUTE) {
        let Some(name) = name_of_entity(&member) else { continue };
        let row = type_row(lines, member.row);
        let block = Block::from(lines, row);
        let fields = block.map_or(Vec::new(), |block| fields(&block.inside(lines)));
        found.entities.push(entity(name.clone(), "sea-orm", (row, block.map_or(row, |block| block.last)), fields));
        last = Some(name);
    }
    let of = last.as_deref().unwrap_or("Model");
    let mut row = 0;
    while row < lines.len() {
        let block = Some(row).filter(|&row| js_regex!(r"\benum\s+Relation\b").test(lines[row])).and_then(|row| Block::from(lines, row));
        if let Some(block) = block {
            add_relations(&variants(&block.inside(lines)), of, &mut found.relations);
        }
        row = block.map_or(row, |block| block.last) + 1;
    }
}

/// The name of the entity that a type is, from its table where one is written.
fn name_of_entity(member: &Member) -> Option<String> {
    let name = js_regex!(r"\bstruct\s+([A-Za-z_][A-Za-z0-9_]*)").first_group(member.declaration)?;
    let attributes = member.attributes.join("\n");
    if !attributes.contains("DeriveEntityModel") && !js_regex!(r"#\[\s*sea_orm\s*\([^]*table_name").test(&*attributes) {
        return None;
    }
    let table = js_regex!(r#"table_name\s*=\s*"([^"]+)""#).first_group(&*attributes);
    Some(table.map_or_else(|| upper_first(name), entity_name))
}

/// The line of a type, looked for from its first attribute on.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.findStructLine@d7baf8b49c96
fn type_row(lines: &[&str], row: usize) -> usize {
    (row..lines.len().min(row + NEAR)).find(|&row| js_regex!(r"\b(?:struct|enum)\s+[A-Za-z_]").test(lines[row])).unwrap_or(row)
}

/// The columns of a type: its fields but for those that stand for another entity.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.parseSeaOrmFields@cc4283581dab
fn fields<'t>(body: &[&str]) -> Vec<Field<'t>> {
    let is_field = js_regex!(r"^\s*(?:pub(?:\s*\([^)]*\))?\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^]+?)\s*,?\s*$");
    let statements = statements(body.iter().copied(), &[]);
    let mut seen = LookupSet::new();
    let mut all = Vec::new();
    for member in members(&statements, ATTRIBUTE) {
        let is_relation = js_regex!(r"\b(?:belongs_to|has_many|has_one|relation)\b").test(&*member.attributes.join("\n"));
        if is_relation || js_regex!(r"\bstruct\b").test(member.declaration) {
            continue;
        }
        for written in split_top_level(member.declaration) {
            let Some(found) = is_field.exec(trim(written), 0) else { continue };
            let (name, of) = (found.get(1).unwrap_or_default(), trim(found.get(2).unwrap_or_default()));
            if !js_regex!(r"^Related\b").test(of) && seen.insert(name.to_string()) {
                all.push(column(name, clean_type(of)));
            }
        }
    }
    all
}

/// The parts of a text between its commas. One in brackets or in a string parts nothing.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.splitTopLevel@b3209e9adbaa
fn split_top_level(text: &str) -> Vec<&str> {
    let mut all = Vec::new();
    let (mut depth, mut from) = (0, 0);
    for (at, byte) in outside(text, 0, Hidden::ESCAPED) {
        match byte {
            b'<' | b'(' | b'[' | b'{' => depth += 1,
            b'>' | b')' | b']' | b'}' => depth -= 1,
            b',' if depth <= 0 => {
                all.push(&text[from..at]);
                from = at + 1;
            }
            _ => {}
        }
    }
    all.push(&text[from..]);
    all
}

/// The type of a column without `&` and `Option`, and without what stands around it.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.cleanType@8dad9c2235e3
fn clean_type(written: &str) -> Option<String> {
    let of = js_regex!(r"&\s*(?:'\w+\s+)?(?:mut\s+)?", "g").replace(trim(written).trim_end_matches(','), "");
    let of = trim(&of);
    let of = js_regex!(r"^Option\s*<\s*([^]+)\s*>$").first_group(of).map_or(of, trim);
    if of.is_empty() {
        return None;
    }
    let is_name = js_regex!(r"^[A-Za-z_][A-Za-z0-9_]*$").test(of);
    Some(if is_name { None } else { core_type(of) }.unwrap_or_else(|| of.to_string()))
}

/// A variant of `Relation` that stands for an entity.
struct Variant {
    field: String,
    cardinality: &'static str,
    to: String,
    key: Option<String>,
    is_optional: bool,
}

// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.parseSeaOrmRelations@06576704bd4f
fn variants(body: &[&str]) -> Vec<Variant> {
    members(&statements(body.iter().copied(), &[]), ATTRIBUTE).iter().filter_map(variant).collect()
}

fn variant(member: &Member) -> Option<Variant> {
    let name = js_regex!(r"^([A-Za-z_][A-Za-z0-9_]*)").first_group(member.declaration).filter(|name| !matches!(*name, "enum" | "pub"))?;
    let said = member.attributes.iter().copied().filter(|attribute| attribute.contains("sea_orm")).collect::<Vec<_>>().join(" ");
    let ways = [
        ("many-to-one", js_regex!(r#"belongs_to\s*=\s*"([^"]+)""#)),
        ("one-to-many", js_regex!(r#"has_many\s*=\s*"([^"]+)""#)),
        ("one-to-one", js_regex!(r#"has_one\s*=\s*"([^"]+)""#)),
        ("one-to-many", js_regex!(r#"\brelation\s*=\s*"([^"]+)""#)),
    ];
    let (cardinality, path) = ways.iter().find_map(|(cardinality, says)| Some((*cardinality, says.first_group(&*said)?)))?;
    Some(Variant {
        field: lower_first(name),
        cardinality,
        to: entity_of_path(path).unwrap_or_else(|| entity_name(name)),
        key: js_regex!(r#"\bfrom\s*=\s*"([^"]+)""#).first_group(&*said).map(column_of_path),
        is_optional: js_regex!(r"\boptional\b").test(&*said),
    })
}

/// Each variant is a relation. One that leads to the same entity the other way round is its inverse.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.emitSeaOrmRelations@e6310d1f9d6c
fn add_relations(variants: &[Variant], of: &str, all: &mut Vec<Relation>) {
    for (at, variant) in variants.iter().enumerate() {
        let back = match variant.cardinality {
            "one-to-many" => "many-to-one",
            "many-to-one" => "one-to-many",
            same => same,
        };
        let is_inverse = |&(other, mate): &(usize, &Variant)| other != at && mate.cardinality == back && mate.to == variant.to;
        let inverse = variants.iter().enumerate().find(is_inverse).map(|(_, mate)| mate.field.clone());
        all.push(Relation {
            from_entity: of.to_string().into(),
            from_field: variant.field.clone().into(),
            to_entity: variant.to.clone().into(),
            cardinality: variant.cardinality,
            inverse_field: Said::of(inverse),
            foreign_key: Said::of(variant.key.clone()),
            optional: variant.is_optional.then_some(true),
            orm: "sea-orm",
            confidence: "EXTRACTED",
            order: vec![("foreignKey", "cardinality")],
            ..Relation::default()
        });
    }
}
