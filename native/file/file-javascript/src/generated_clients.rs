//! Operations of a client that a tool generated: `openapi-generator` writes the method and the path of each into two names
//! of its own, and no call of the file names both.

use file_core::is_http_verb;
use file_tree::Node;

use crate::index::Index;
use crate::records::DataSource;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// The name that such a client gives to what it asks for.
const OPTIONS: &str = "localVarRequestOptions";

/// Whether the file names it.
///
// port: src/extractors/plugins/javascript/generated-clients.ts#GENERATED_CLIENT_MARKER@1e2a99b03949
pub fn is_generated_client<'t>(index: &Index<'t>) -> bool {
    index.text.contains(OPTIONS)
}

/// The operation whose options a declaration makes: `const localVarRequestOptions = { method: 'GET', … }`, with the
/// `localVarPath` of the same block.
///
// port: src/extractors/plugins/javascript/generated-clients.ts#generatedClientCall@335b2e4216dd
pub fn generated_client_call<'t>(index: &Index<'t>, declarator: Node<'t>) -> Option<DataSource<'t>> {
    let (k, f) = (kinds(), fields());
    if declarator.text_of(f.name) != Some(OPTIONS) {
        return None;
    }
    let method = method_of(declarator.child_of(f.value, k.object)?)?;
    // port: src/extractors/plugins/javascript/generated-clients.ts#enclosingBlock@823f9542980f
    let block = declarator.around().find(|node| node.is(k.statement_block))?;
    let declarations = block.named_children().filter(|statement| statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
    let path = declarations.flat_map(Node::named_children).find(|node| node.is(k.variable_declarator) && node.text_of(f.name) == Some("localVarPath"))?;
    Some(DataSource {
        kind: "api-call",
        name: method.into(),
        target: Some(literal_path(path.child(f.value)?)?.into()),
        line: index.line(path),
        column: Some(index.column(path)),
        ..DataSource::default()
    })
}

/// The method that the options name first, in small letters.
///
// port: src/extractors/plugins/javascript/generated-clients.ts#methodOf@4a7c56dda24d
fn method_of(options: Node) -> Option<String> {
    let f = fields();
    let pair = options.named_children().find(|node| node.is(kinds().pair) && node.text_of(f.key) == Some("method"))?;
    let method = strip_quotes(pair.child_of(f.value, kinds().string)?.text());
    is_http_verb(&method.to_ascii_uppercase()).then(|| method.to_ascii_lowercase())
}

/// The path as it is written, without the calls that put values into it.
///
// port: src/extractors/plugins/javascript/generated-clients.ts#literalPath@880d3d0de76b
fn literal_path(mut value: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    while value.is(k.call_expression) {
        let replaced = value.child_of(f.function, k.member_expression)?;
        if replaced.text_of(f.property) != Some("replace") {
            return None;
        }
        value = replaced.child(f.object)?;
    }
    let path = strip_quotes(value.is_one_of(&[k.string, k.template_string]).then(|| value.text())?);
    path.starts_with('/').then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// The operations of a file as `method path@line:column`.
    fn operations(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let calls = index.of(kinds().variable_declarator).filter_map(|node| generated_client_call(index, node));
            calls.map(|call| format!("{} {}@{}:{}", call.name, call.target.unwrap(), call.line, call.column.unwrap())).collect()
        })
    }

    #[test]
    fn the_method_and_the_path_of_an_operation_stand_apart() {
        let text = "async () => {\n  const localVarPath = `/clubs/{name}`\n    .replace(`{${\"name\"}}`, encodeURIComponent(name)).replace('a', 'b');\n  const url = new URL(localVarPath), localVarRequestOptions = { headers, method: 'GET', ...options };\n}";
        assert_eq!(operations(text), ["get /clubs/{name}@2:8"]);
        assert_eq!(operations("{ var localVarPath = '/cars'; if (a) { b } const localVarRequestOptions = { method: \"Post\" } }"), ["post /cars@1:6"]);
    }

    #[test]
    fn what_no_generator_writes_is_no_operation() {
        let of = |path: &str, options: &str| operations(&format!("{{ const localVarPath = {path}; const localVarRequestOptions = {options}; }}"));
        assert_eq!(of("'/cars'", "{ method: 'GET' }").len(), 1);
        for (path, options) in [
            ("'cars'", "{ method: 'GET' }"),
            ("path", "{ method: 'GET' }"),
            ("'/cars'.concat('a')", "{ method: 'GET' }"),
            ("replace('/cars')", "{ method: 'GET' }"),
            ("'/cars'", "{ method: 'TRACE' }"),
            ("'/cars'", "{ method: `GET` }"),
            ("'/cars'", "{ 'method': 'GET' }"),
            ("'/cars'", "options"),
        ] {
            assert!(of(path, options).is_empty(), "{path} {options}");
        }
        assert!(operations("const localVarPath = '/cars'; const localVarRequestOptions = { method: 'GET' };").is_empty());
        assert!(operations("{ const localVarPath = '/cars'; { const localVarRequestOptions = { method: 'GET' }; } }").is_empty());
    }

    #[test]
    fn a_file_is_generated_where_it_has_the_name() {
        assert_eq!(["localVarRequestOptions", "requestOptions"].map(|text| with_tree(text, is_generated_client)), [true, false]);
    }
}
