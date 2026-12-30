//! GraphQL files (`src/extractors/plugins/graphql/`). A schema declares the entities of an API and, as the fields of its
//! root types, its routes. A document of a client names the fields that its operations ask for.

mod directives;
mod document;
mod records;
mod schema;
mod text;

use file_core::{Facts, Reading, Relation, SaidBy, Spec};
use lookup::LookupSet;

use records::{entity, Route};
use schema::{SchemaType, BUILTIN};

/// The language of this crate by its name in an analysis.
pub const LANGUAGES: [(&str, &Spec); 1] = [("graphql", &GRAPHQL)];

/// Nothing in such a file runs, so it is not searched for what code should not hold.
const GRAPHQL: Spec = Spec { searched: false, facts: Some(read), ..Spec::NONE };

// port: src/extractors/plugins/graphql/index.ts#graphqlSpec@998438932987
fn read(reading: &Reading, facts: &mut Facts) {
    let whole = reading.lines.iter().map(|line| line.text).collect::<Vec<_>>().join("\n");
    let text = text::without_descriptions(&whole);
    let types = schema::types(&text);
    facts.list("routes", &routes(&types));
    let entities: Vec<&SchemaType> = types.iter().filter(|of| of.is_entity()).collect();
    facts.classes(entities.iter().copied().map(entity).collect(), &relations(&entities));
    facts.list("dataSources", &document::requests(&text));
}

/// Each field of a root type is a route.
// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlRoutes@b8fdea9d7b76
fn routes(types: &[SchemaType]) -> Vec<Route<'_>> {
    types.iter().filter(|of| of.is_root()).flat_map(|of| of.fields.iter().map(|field| Route { of, field })).collect()
}

/// The fields that hold other entities of the file.
// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlRelations@fb161c92594f
fn relations<'t>(entities: &[&'t SchemaType]) -> Vec<Relation<'t>> {
    let known: LookupSet<&str> = entities.iter().map(|of| &*of.name).collect();
    let mut relations = Vec::new();
    for of in entities {
        for field in &of.fields {
            let to = field.named();
            if !BUILTIN.contains(&to) && known.contains(to) && to != of.name {
                relations.push(Relation {
                    from_entity: &of.name,
                    from_field: &field.name,
                    to_entity: to,
                    many: field.kind.contains('['),
                    orm: "graphql",
                    said_by: SaidBy::Schema,
                });
            }
        }
    }
    relations
}

#[cfg(test)]
mod tests;
