//! The operations of GraphQL that a file sends: gql`query Squad { club { name } }`.
//!
//! Each field that an operation asks for itself is a request, to the path that the route of the schema's field has.

use file_schema::asked_fields;
use js_regex::js_regex;

use crate::index::Index;
use crate::records::DataSource;

/// A schema in such a text declares fields and asks for none.
///
// port: src/extractors/plugins/shared/graphql-operations.ts#extractGqlOperationCalls@805871a9a2c8
// port: src/extractors/plugins/shared/graphql-operations.ts#GQL_TEMPLATE_RE@4d61b2a16ba0
pub fn extract_gql_operation_calls<'t>(index: &Index<'t>) -> Vec<DataSource<'t>> {
    let text = index.text;
    if !text.contains("gql`") && !text.contains("graphql`") {
        return Vec::new();
    }
    let mut requests = Vec::new();
    for found in js_regex!(r"\b(?:gql|graphql)\s*`([^`]*)`", "g").match_all(text) {
        let operation = found.get(1).unwrap_or_default();
        if js_regex!(r"\b(?:extend\s+)?type\s+(?:Query|Mutation|Subscription)\b|\bschema\s*\{").test(operation) {
            continue;
        }
        let line = index.line_of(found.start());
        let column = index.position(found.start()) - index.line_start(line).map_or(0, |start| index.position(start));
        requests.extend(asked_fields(operation).into_iter().map(|field| DataSource {
            kind: "api-call",
            name: "post".into(),
            target: Some(["/graphql/", &field].concat().into()),
            line,
            column: Some(column),
            order: vec![("calls", "target")],
            ..DataSource::default()
        }));
    }
    requests
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn an_operation_in_a_text_is_a_request_for_each_of_its_fields() {
        let text = "const Q = gql`\n query { clubs { name } best: club(id: 1) { name } }`;\nconst é = '🏆', M = graphql `mutation { sign }`;\n\
            const F = gql`fragment F on Club { name }`;\nconst S = gql`type Query { clubs: [Club] } query { no }`;";
        let requests = with_tree(text, |index| {
            let requests = extract_gql_operation_calls(index);
            requests
                .iter()
                .map(|sent| format!("{}:{} {}", sent.line, sent.column.unwrap_or_default(), sent.target.as_deref().unwrap_or_default()))
                .collect::<Vec<_>>()
        });
        assert_eq!(requests, ["1:10 /graphql/clubs", "1:10 /graphql/club", "3:20 /graphql/sign"]);
        assert!(with_tree("gql `{ clubs }`", |index| extract_gql_operation_calls(index).is_empty()));
    }
}
