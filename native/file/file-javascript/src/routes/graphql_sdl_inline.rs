//! Schemas of GraphQL that stand in a text of the code: typeDefs = gql`type Query { clubs: [Club] }`.

use file_schema::types;
use js_regex::js_regex;

use super::graphql_code_first::field_route;
use crate::index::Index;
use crate::records::{RequestParam, Route};

/// Whether a text declares one of the types that a client asks.
///
// port: src/extractors/plugins/javascript/routes/graphql-sdl-inline.ts#ROOT_TYPE_RE@c8b5ee846091
fn has_root_type(text: &str) -> bool {
    js_regex!(r"\b(?:extend\s+)?type\s+(?:Query|Mutation|Subscription)\b").test(text)
}

/// Each field of a root type is a route, on its line of the file. The holes of the text are no part of the schema.
///
// port: src/extractors/plugins/javascript/routes/graphql-sdl-inline.ts#extractInlineSdlRoutes@6d933c624d37
// port: src/extractors/plugins/javascript/routes/graphql-sdl-inline.ts#SDL_TEMPLATE_RE@844bc66a7cad
// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlRoutes@b8fdea9d7b76
pub fn extract_inline_sdl_routes<'t>(index: &Index<'t>) -> Vec<Route<'t>> {
    let text = index.text;
    let mut routes = Vec::new();
    if !has_root_type(text) {
        return routes;
    }
    for found in js_regex!(r"(?:\b(?:gql|graphql)\s*|=\s*|\(\s*)`(\s*(?:#graphql)?[^`]*)`", "g").match_all(text) {
        let Some((schema, span)) = found.get(1).zip(found.span(1)).filter(|(schema, _)| has_root_type(schema)) else { continue };
        let schema = js_regex!(r"\$\{[^}]*\}", "g")
            .replace_with(schema, |hole| -> String { hole.as_str().chars().map(|sign| if sign == '\n' { sign } else { ' ' }).collect() });
        let before = index.line_of(span.start) - 1;
        for of in types(&schema).iter().filter(|of| of.is_root()) {
            for field in &of.fields {
                let params = field.arguments.iter().map(|(name, kind)| RequestParam {
                    name: name.to_string().into(),
                    of: Some(kind.clone().into()),
                    binding: Some("body"),
                    ..RequestParam::default()
                });
                let guards = (of.directives.guards.clone(), field.directives.guards.clone());
                let mut route = field_route(field.name.to_string().into(), Some(field.name.to_string().into()), before + field.line, params.collect(), guards);
                route.middleware.extend(field.directives.deprecated.iter().map(|text| text.clone().into()));
                routes.push(route);
            }
        }
    }
    routes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let route = |route: &Route| {
                let params: Vec<_> = route.params.iter().map(|param| format!("{}: {}", param.name, param.of.as_deref().unwrap_or_default())).collect();
                format!("{} {} ({}) {}", route.line, route.path, params.join(", "), route.middleware.join(" "))
            };
            extract_inline_sdl_routes(index).iter().map(route).collect()
        })
    }

    #[test]
    fn the_fields_of_a_root_type_are_routes_on_their_lines() {
        let text = "import { gql } from 'kit';\nconst typeDefs = gql`\n  ${Club\n}\n  type Query {\n    clubs(first: Int = 9, in: [ID!]!): [Club!]!\n\
            old: Club @deprecated(reason: \"é\")\n  }\n  type Club { name: String }`;\nmake(`#graphql\nextend type Mutation { sign: Club }`);\n\
            const other = gql`query { clubs }`; const plain = `type Club { name: String }`;";
        let found = read(text);
        assert!(found[1].starts_with("7 /graphql/old () ") && found[1].ends_with("@deprecated(reason: \"é\")"));
        assert_eq!((&*found[0], &*found[2], found.len()), ("6 /graphql/clubs (first: Int, in: [ID!]!) ", "11 /graphql/sign () ", 3));
        assert!(read("const a = gql`type Club { name: String }`;").is_empty());
    }
}
