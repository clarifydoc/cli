//! The types that stand for tables, and how the ones that a language finds become one with the types of the file.

use std::borrow::Cow;

use file_core::{is_column, stands_for_another, Record};
use lookup::{LookupMap, LookupSet};
use model::Writer;

use crate::class::Class;
use crate::names::add_once;

/// What a file says of its tables.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Entities<'t> {
    pub entities: Vec<Class<'t>>,
    pub relations: Vec<Relation<'t>>,
}

/// A field that stands for other entities (`EntityRelation`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Relation<'t> {
    pub from_entity: Cow<'t, str>,
    pub from_field: Cow<'t, str>,
    pub to_entity: Cow<'t, str>,
    pub cardinality: &'static str,
    pub inverse_field: Said<'t>,
    pub foreign_key: Said<'t>,
    pub join_table: Said<'t>,
    pub optional: Option<bool>,
    pub orm: &'static str,
    pub confidence: &'static str,
    /// The TypeScript says it before the mapper.
    pub confidence_first: bool,
    /// The TypeScript says the key before the inverse field.
    pub key_first: bool,
}

/// A name that a record can have, not have, or say to be unknown.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub enum Said<'t> {
    #[default]
    Nothing,
    Unknown,
    Name(Cow<'t, str>),
}

impl<'t> Said<'t> {
    /// The name, or that it is unknown.
    pub fn of(name: Option<impl Into<Cow<'t, str>>>) -> Self {
        name.map_or(Said::Unknown, |name| Said::Name(name.into()))
    }

    fn write(&self, key: &str, out: &mut Writer) {
        match self {
            Said::Nothing => {}
            Said::Unknown => out.key(key).null(),
            Said::Name(name) => out.key(key).text(name),
        }
    }
}

impl Record for Relation<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("fromEntity").text(&self.from_entity);
        out.key("fromField").text(&self.from_field);
        out.key("toEntity").text(&self.to_entity);
        out.key("cardinality").text(self.cardinality);
        let (inverse, key) = (("inverseField", &self.inverse_field), ("foreignKey", &self.foreign_key));
        for (name, said) in if self.key_first { [key, inverse] } else { [inverse, key] } {
            said.write(name, out);
        }
        self.join_table.write("joinTable", out);
        if let Some(optional) = self.optional {
            out.key("optional").boolean(optional);
        }
        if self.confidence_first {
            out.key("confidence").text(self.confidence);
        }
        out.key("orm").text(self.orm);
        if !self.confidence_first {
            out.key("confidence").text(self.confidence);
        }
    }
}

/// Says of the types of the file which ones are entities. One that no type stands for becomes a type of its own.
///
// port: src/extractors/entities/index.ts#mergeEntities@ad40202045a5
pub fn merge<'t>(classes: &mut Vec<Class<'t>>, found: Entities<'t>) -> Vec<Relation<'t>> {
    for entity in found.entities {
        let same_line = classes.iter().position(|class| class.name == entity.name && class.line == entity.line);
        match same_line.or_else(|| classes.iter().position(|class| class.name == entity.name)) {
            Some(at) => add(&mut classes[at], entity),
            None => classes.push(entity),
        }
    }
    drop_relation_fields(classes, &found.relations);
    found.relations
}

fn add<'t>(class: &mut Class<'t>, entity: Class<'t>) {
    entity.markers.into_iter().for_each(|marker| add_once(&mut class.markers, marker));
    let known: LookupSet<Cow<str>> = class.fields.iter().map(|field| field.name.clone()).collect();
    class.fields.extend(entity.fields.into_iter().filter(|field| !known.contains(&field.name)));
    entity.implements.into_iter().for_each(|of| add_once(&mut class.implements, of));
    if class.table.as_deref().unwrap_or_default().is_empty() {
        class.table = entity.table.or(class.table.take());
    }
}

/// A field that stands for another entity is no column, unless a relation of its own has it for a key.
///
// port: src/extractors/entities/index.ts#pruneRelationColumns@082c98d9ca85
fn drop_relation_fields(classes: &mut [Class], relations: &[Relation]) {
    let mut of_entity: LookupMap<&str, Vec<&Relation>> = LookupMap::new();
    for relation in relations {
        of_entity.entry(&relation.from_entity).or_default().push(relation);
    }
    for class in classes.iter_mut().filter(|class| class.markers.iter().any(|marker| marker == "entity")) {
        let own = of_entity.get(&*class.name).map_or(&[][..], |own| own);
        let relations = own.iter().map(|relation| {
            let key = if let Said::Name(key) = &relation.foreign_key { Some(&**key) } else { None };
            (&*relation.from_field, key)
        });
        class.fields.retain(|field| is_column(&field.name) && !stands_for_another(&field.name, relations.clone()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::class::{Field, Layout};
    use crate::pieces::json;

    fn class(name: &'static str, line: u32, fields: &[&'static str]) -> Class<'static> {
        let fields = fields.iter().map(|&name| Field { name: name.into(), is_public: true, ..Field::default() }).collect();
        Class { name: name.into(), line, end_line: line, fields, ..Class::default() }
    }

    fn entity(name: &'static str, line: u32, fields: &[&'static str]) -> Class<'static> {
        Class { markers: vec!["entity".into(), "mapper".into()], layout: Layout::Entity, ..class(name, line, fields) }
    }

    fn fields<'c>(class: &'c Class) -> Vec<&'c str> {
        class.fields.iter().map(|field| &*field.name).collect()
    }

    #[test]
    fn a_type_takes_what_its_entity_says() {
        let mut classes = vec![class("Club", 1, &["Name"]), class("Club", 9, &["Name"]), class("Car", 20, &[])];
        let found = Class { table: Some("clubs".into()), implements: vec!["Player".into()], ..entity("Club", 9, &["Name", "City"]) };
        merge(&mut classes, Entities { entities: vec![found], relations: vec![] });
        assert_eq!((fields(&classes[0]), fields(&classes[1])), (vec!["Name"], vec!["Name", "City"]));
        assert_eq!((&classes[1].markers[..], classes[1].table.as_deref()), (&["entity".into(), "mapper".into()][..], Some("clubs")));
        assert_eq!((&classes[1].implements[..], classes.len()), (&["Player".into()][..], 3));
        // At another line it is the first type of the name. A name that no type has makes one.
        merge(&mut classes, Entities { entities: vec![entity("Club", 7, &["Coach"]), entity("Garage", 30, &["Bays"])], relations: vec![] });
        assert_eq!((fields(&classes[0]), classes.len()), (vec!["Name", "Coach"], 4));
        assert!(json(&classes[3]).starts_with(r#"{"name":"Garage","extends":null,"implements":[],"decorators":[],"markers":["entity","mapper"],"methods":[]"#));
        let named = Class { table: Some("bays".into()), ..entity("Bay", 1, &[]) };
        assert!(json(&named).starts_with(r#"{"name":"Bay","tableName":"bays","extends":null"#));
    }

    #[test]
    fn a_field_for_another_entity_is_no_column() {
        let relation = |field: &'static str, key: Option<&'static str>| Relation {
            from_entity: "Club".into(),
            from_field: field.into(),
            to_entity: "Player".into(),
            foreign_key: Said::of(key),
            ..Relation::default()
        };
        let mut classes = vec![class("Club", 1, &["Players", "CoachID", "table", "Name"]), class("Player", 9, &["table"])];
        let relations = vec![relation("Players", None), relation("CoachID", Some("CoachID"))];
        merge(&mut classes, Entities { entities: vec![entity("Club", 1, &[])], relations });
        // A field with the name of a setting is none of a type that is no entity.
        assert_eq!((fields(&classes[0]), fields(&classes[1])), (vec!["CoachID", "Name"], vec!["table"]));
    }

    #[test]
    fn a_relation_says_what_is_unknown() {
        let mut relation = Relation {
            cardinality: "many-to-one",
            foreign_key: Said::Unknown,
            optional: Some(false),
            orm: "mapper",
            confidence: "EXTRACTED",
            ..Relation::default()
        };
        let head = r#"{"fromEntity":"","fromField":"","toEntity":"","cardinality":"many-to-one","#;
        assert_eq!(json(&relation), [head, r#""foreignKey":null,"optional":false,"orm":"mapper","confidence":"EXTRACTED"}"#].concat());
        relation = Relation {
            inverse_field: Said::Name("Club".into()),
            foreign_key: Said::Nothing,
            join_table: Said::Name("squads".into()),
            optional: None,
            confidence_first: true,
            ..relation
        };
        assert_eq!(json(&relation), [head, r#""inverseField":"Club","joinTable":"squads","confidence":"EXTRACTED","orm":"mapper"}"#].concat());
        relation = Relation { foreign_key: Said::Unknown, join_table: Said::Nothing, key_first: true, ..relation };
        assert_eq!(json(&relation), [head, r#""foreignKey":null,"inverseField":"Club","confidence":"EXTRACTED","orm":"mapper"}"#].concat());
    }
}
