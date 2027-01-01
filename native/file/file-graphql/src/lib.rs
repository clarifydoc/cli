//! GraphQL files (`src/extractors/plugins/graphql/`). A schema declares the entities of an API and, as the fields of its
//! root types, its routes. A document of a client names the fields that its operations ask for. How both are read is in
//! `file-schema`.

mod records;

use file_core::{Facts, Reading, Relation, Spec};
use file_schema::{requests, types, without_descriptions, SchemaType, BUILTIN};
use lookup::LookupSet;

use records::{entity, Asked, Route};

/// The language of this crate by its name in an analysis.
pub const LANGUAGES: [(&str, &Spec); 1] = [("graphql", &GRAPHQL)];

const GRAPHQL: Spec = Spec { facts: Some(read), ..Spec::NONE };

// port: src/extractors/plugins/graphql/index.ts#graphqlSpec@998438932987
fn read(reading: &Reading, facts: &mut Facts) {
    let types = types(reading.whole());
    facts.list("routes", &routes(&types));
    let entities: Vec<&SchemaType> = types.iter().filter(|of| of.is_entity()).collect();
    facts.classes(&entities.iter().copied().map(entity).collect::<Vec<_>>(), &relations(&entities));
    let asked: Vec<Asked> = requests(&without_descriptions(reading.whole())).into_iter().map(Asked).collect();
    facts.list("dataSources", &asked);
}

/// Each field of a root type is a route.
// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlRoutes@b8fdea9d7b76
fn routes<'t>(types: &'t [SchemaType<'t>]) -> Vec<Route<'t>> {
    types.iter().filter(|of| of.is_root()).flat_map(|of| of.fields.iter().map(|field| Route { of, field })).collect()
}

/// The fields that hold other entities of the file.
// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlRelations@4d392e0b30d5
fn relations<'t>(entities: &[&'t SchemaType<'t>]) -> Vec<Relation<'t>> {
    let known: LookupSet<&str> = entities.iter().map(|of| of.name).collect();
    let mut relations = Vec::new();
    for of in entities {
        for field in &of.fields {
            let to = field.named();
            if !BUILTIN.contains(&to) && known.contains(to) && to != of.name {
                relations.push(Relation {
                    cardinality: if field.kind.contains('[') { "one-to-many" } else { "many-to-one" },
                    orm: "graphql",
                    ..Relation::certain(of.name, field.name, to)
                });
            }
        }
    }
    relations
}

#[cfg(test)]
mod tests;
