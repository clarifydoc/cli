//! What a field that stands for other entities says, and how it stands in the analysis.

use std::borrow::Cow;

use lookup::LookupMap;
use model::Writer;

use super::keys::{write_keys, Order};
use crate::records::Record;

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
    pub order: Order,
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

impl<'t> Relation<'t> {
    /// One that the file says itself. How many it holds and what declares it stand beside this.
    pub fn certain(from_entity: impl Into<Cow<'t, str>>, from_field: impl Into<Cow<'t, str>>, to_entity: impl Into<Cow<'t, str>>) -> Self {
        Relation { from_entity: from_entity.into(), from_field: from_field.into(), to_entity: to_entity.into(), confidence: "EXTRACTED", ..Relation::default() }
    }
}

/// The relations by the entity whose fields they are, each in the order in which they come.
pub fn by_entity<'r>(relations: &'r [Relation]) -> LookupMap<&'r str, Vec<&'r Relation<'r>>> {
    let mut all: LookupMap<&str, Vec<&Relation>> = LookupMap::new();
    for relation in relations {
        all.entry(&relation.from_entity).or_default().push(relation);
    }
    all
}

impl Record for Relation<'_> {
    fn write(&self, out: &mut Writer) {
        write_keys(
            self,
            &[
                ("fromEntity", |of, key, out| out.key(key).text(&of.from_entity)),
                ("fromField", |of, key, out| out.key(key).text(&of.from_field)),
                ("toEntity", |of, key, out| out.key(key).text(&of.to_entity)),
                ("cardinality", |of, key, out| out.key(key).text(of.cardinality)),
                ("inverseField", |of, key, out| of.inverse_field.write(key, out)),
                ("foreignKey", |of, key, out| of.foreign_key.write(key, out)),
                ("joinTable", |of, key, out| of.join_table.write(key, out)),
                ("optional", |of, key, out| {
                    if let Some(optional) = of.optional {
                        out.key(key).boolean(optional);
                    }
                }),
                ("orm", |of, key, out| out.key(key).text(of.orm)),
                ("confidence", |of, key, out| out.key(key).text(of.confidence)),
            ],
            &self.order,
            out,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::json;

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
            order: vec![("confidence", "optional")],
            ..relation
        };
        assert_eq!(json(&relation), [head, r#""inverseField":"Club","joinTable":"squads","confidence":"EXTRACTED","orm":"mapper"}"#].concat());
        relation = Relation {
            foreign_key: Said::Unknown,
            join_table: Said::Nothing,
            order: vec![("foreignKey", "cardinality"), ("confidence", "optional")],
            ..relation
        };
        assert_eq!(json(&relation), [head, r#""foreignKey":null,"inverseField":"Club","confidence":"EXTRACTED","orm":"mapper"}"#].concat());
    }
}
