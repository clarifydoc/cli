//! The fields that a request says its answer has.

use file_tree::Node;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::response_reads::{block_of, declarator_of, BodyStyle};
use crate::syntax::{fields, kinds, Steps};

mod type_kinds {
    file_tree::kinds! {
        crate::family();
        kinds: index_signature, interface_body, object_type, property_signature;
        fields: ;
    }
}

/// Types whose members need not be there.
///
// port: src/extractors/plugins/javascript/expected-response.ts#PARTIAL@8c3f2ec6b359
const PARTIAL: [&str; 2] = ["Partial", "DeepPartial"];
/// Types that have the members of what they are given.
///
// port: src/extractors/plugins/javascript/expected-response.ts#UNWRAP@919e1e7145e6
const UNWRAPPED: [&str; 5] = ["Readonly", "Required", "NonNullable", "Awaited", "Promise"];

/// How many types are followed one into the other.
const DEPTH: usize = 5;

/// The type that is written behind the name of a declaration.
///
// port: src/extractors/plugins/javascript/expected-response.ts#annotatedType@cada8fd98549
fn annotated_type(declarator: Node<'_>) -> Option<Node<'_>> {
    let annotation = kinds().type_annotation;
    let written = declarator.child(fields().type_name).or_else(|| declarator.named_children().find(|child| child.is(annotation)))?;
    if written.is(annotation) {
        written.named_child(0)
    } else {
        Some(written)
    }
}

/// The first type that a call, or a type, is given.
///
// port: src/extractors/plugins/javascript/expected-response.ts#typeArgOf@56b79b6d3f06
fn type_argument_of(node: Node<'_>) -> Option<Node<'_>> {
    let list = kinds().type_arguments;
    node.child(fields().type_arguments).or_else(|| node.named_children().find(|child| child.is(list)))?.named_child(0)
}

/// The members that a type has to have. One that takes any key has none.
///
// port: src/extractors/plugins/javascript/expected-response.ts#requiredOfBody@b44e2a5a95ae
// port: src/extractors/plugins/javascript/expected-response.ts#isOptionalProp@8044ddd3b779
fn required_of_body(body: Node<'_>) -> Vec<&str> {
    let k = type_kinds::kinds();
    if body.named_children().any(|member| member.is(k.index_signature)) {
        return Vec::new();
    }
    let members = body.named_children().filter(|member| member.is(k.property_signature));
    let required = members.filter(|member| !member.children().any(|sign| sign.is_word("?")));
    required.filter_map(|member| member.text_of(fields().name)).filter(|name| is_name(name)).collect()
}

/// The same of a type that is written somewhere, by its name in this file.
///
// port: src/extractors/plugins/javascript/expected-response.ts#requiredOfType@9b04135f435c
fn required_of_type<'t>(index: &Index<'t>, written: Node<'t>) -> Vec<&'t str> {
    let (k, f, own) = (kinds(), fields(), type_kinds::kinds());
    let mut written = Some(written);
    for _ in 0..DEPTH {
        let Some(node) = written else { break };
        if node.is_one_of(&[own.object_type, own.interface_body]) {
            return required_of_body(node);
        }
        if node.is(k.generic_type) {
            let name = node.text_of(f.name).or_else(|| node.named_child(0).map(Node::text)).unwrap_or_default();
            written = type_argument_of(node).filter(|_| UNWRAPPED.contains(&name) && !PARTIAL.contains(&name));
        } else if node.is_one_of(&[k.type_identifier, k.nested_type_identifier]) {
            let name = if node.is(k.nested_type_identifier) { node.text().rsplit('.').next().unwrap_or_default() } else { node.text() };
            let declarations = index.of_kinds(&[k.interface_declaration, k.type_alias_declaration]);
            let Some(declared) = declarations.into_iter().find(|declared| declared.text_of(f.name) == Some(name)) else { break };
            if declared.is(k.interface_declaration) {
                return declared.child(f.body).map(required_of_body).unwrap_or_default();
            }
            written = declared.child(f.value);
        } else {
            break;
        }
    }
    Vec::new()
}

/// The type of what the body of an answer is bound to: `const club: Club = await res.json()`, or the answer itself.
///
// port: src/extractors/plugins/javascript/expected-response.ts#jsonResultType@c0df964ff0cb
fn json_result_type<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let declarator = declarator_of(call)?;
    let name = declarator.child_of(f.name, k.identifier)?.text();
    let is_body = |declared: &Node<'t>| {
        let value = declared.child(f.value).and_then(|value| value.under(&[k.await_expression, k.parenthesized_expression]));
        let callee = value.filter(|value| value.is(k.call_expression)).and_then(|call| call.child_of(f.function, k.member_expression));
        callee.is_some_and(|callee| callee.text_of(f.object) == Some(name) && callee.text_of(f.property) == Some("json"))
    };
    let behind = index.below(block_of(declarator)?, k.variable_declarator).filter(|declared| declared.start() >= declarator.end());
    behind.filter(is_body).find_map(annotated_type).or_else(|| annotated_type(declarator))
}

/// The type that a call says its answer has: the one it is given, or that of what the body is bound to.
///
// port: src/extractors/plugins/javascript/expected-response.ts#expectedTypeOf@6545d88ddbc2
fn expected_type_of<'t>(index: &Index<'t>, call: Node<'t>, style: BodyStyle) -> Option<Node<'t>> {
    type_argument_of(call).or_else(|| match style {
        BodyStyle::Json => json_result_type(index, call),
        BodyStyle::Direct => declarator_of(call).and_then(annotated_type),
        BodyStyle::Data => None,
    })
}

/// The fields that an answer has to have by the type that a call states for it, in the order of their names.
///
// port: src/extractors/plugins/javascript/expected-response.ts#expectedResponseFieldsOf@31089d565a2a
pub fn expected_response_fields_of<'t>(index: &Index<'t>, call: Node<'t>, style: BodyStyle) -> Vec<Text<'t>> {
    let mut fields = expected_type_of(index, call, style).map(|written| required_of_type(index, written)).unwrap_or_default();
    fields.sort_unstable();
    fields.dedup();
    fields.into_iter().map(Text::Borrowed).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str, style: BodyStyle) -> String {
        with_tree(text, |index| {
            let call = index.of(kinds().call_expression).next().expect("there is a call");
            expected_response_fields_of(index, call, style).join(" ")
        })
    }

    #[test]
    fn a_call_says_what_its_answer_has() {
        use BodyStyle::*;
        let club = "interface Club { name: string; badge?: string; 'home ground': string; goals: number }\n";
        for (text, style, expected) in [
            ("axios.get<Club>(url)", Data, "goals name"),
            ("const res = await axios.get(url); const club: Club = res.data", Data, ""),
            ("const res = await fetch(url); const club: Club = await res.json()", Json, "goals name"),
            ("const club: Promise<Readonly<Club>> = fetch(url)", Json, "goals name"),
            ("const club: League.Club = await load(url)", Direct, "goals name"),
            ("load<Partial<Club>>(url)", Direct, ""),
            ("load<Club[]>(url)", Direct, ""),
            ("load<{ cup: string, away?: 1 }>(url)", Direct, "cup"),
            ("load<Home>(url); type Home = Away; type Away = { cup: 1 }", Direct, "cup"),
            ("load<Home>(url); type Home = Home", Direct, ""),
            ("load<Home>(url); type Home = { cup: 1; [key: string]: number }", Direct, ""),
        ] {
            assert_eq!(read(&format!("{club}{text}"), style), expected, "{text}");
        }
    }
}
