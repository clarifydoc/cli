//! An expression as the parts of a text.

use file_tree::Node;
use js_regex::{js_regex, units};
use lookup::LookupMap;

use crate::index::Index;
use crate::records::Text;
use crate::shared::node_helpers::strip_quotes;
use crate::shared::value_resolver::{Scope, ValueExpr};
use crate::syntax::{fields, kinds, Steps};

/// How many groups deep the parts of a value are read. A value is folded less deep than this: what lies deeper is a hole there.
const MOST_GROUPS: usize = 32;

/// The parts of the text that an expression gives:
///
/// ```text
/// API + "/clubs"                         a name and a text
/// `/clubs/${id}`                         a text and a name
/// [club, season].join("/")               two names, a text between them
/// import.meta.env.VITE_API ?? "/api"     the text or, where it is empty, a variable of the environment
/// ```
///
/// What is only known when it runs is kept as its source. Without `logical` that is also a choice by `??` or `||`.
///
// port: src/extractors/plugins/javascript/value-capture.ts#astToValueExpr@345d5b38b563
pub fn ast_to_value_expr<'t>(_: &Index<'t>, node: Option<Node<'t>>, logical: bool) -> ValueExpr<'t> {
    parts_of(node, logical, 0)
}

/// It calls itself for the parts of a group, at most [`MOST_GROUPS`] deep.
fn parts_of<'t>(node: Option<Node<'t>>, logical: bool, depth: usize) -> ValueExpr<'t> {
    let (k, f) = (kinds(), fields());
    let is_text = |node: Node| node.is_one_of(&[k.string, k.template_string]);
    let part = |node: Option<Node<'t>>| parts_of(node, logical, depth + 1);
    let mut open = node;
    while let Some(node) = open.filter(|_| depth <= MOST_GROUPS) {
        if node.is_one_of(&[k.parenthesized_expression, k.non_null_expression, k.as_expression, k.satisfies_expression]) {
            open = node.named_child(0);
        } else if node.is(k.string) {
            return ValueExpr::Literal(strip_quotes(node.text()).into());
        } else if node.is(k.template_string) {
            let pieces = node.children().filter(|piece| !piece.is_word("`"));
            let piece = |piece: Node<'t>| if piece.is(k.template_substitution) { part(piece.named_child(0)) } else { ValueExpr::Literal(piece.text().into()) };
            return ValueExpr::Template(pieces.map(piece).collect());
        } else if node.is(k.binary_expression) {
            return match node.text_of(f.operator) {
                Some("+") => ValueExpr::Concat(vec![part(node.child(f.left)), part(node.child(f.right))]),
                // What stands behind the sign is what holds without the variable of the environment.
                Some("??" | "||") if logical => ValueExpr::Coalesce(vec![part(node.child(f.right)), part(node.child(f.left))]),
                _ => ValueExpr::Opaque(node.text().into()),
            };
        } else if node.is(k.ternary_expression) {
            let arms = [f.consequence, f.alternative].map(|arm| without_parentheses(node.child(arm)));
            if let Some(slash) = leading_slash(node, arms) {
                return ValueExpr::Literal(slash);
            }
            // `${params.length ? `?${params.join("&")}` : ""}`: the request goes to one path either way.
            let empty = arms.iter().position(|arm| arm.is_some_and(|arm| is_text(arm) && units(arm.text()) == 2));
            let other = empty.and_then(|empty| arms[1 - empty]).filter(|other| is_text(*other) && js_regex!(r"^.[?&#]").test(other.text()));
            if other.is_none() {
                return ValueExpr::Opaque(node.text().into());
            }
            open = other;
        } else if node.is(k.identifier) {
            return ValueExpr::Name(node.text().into());
        } else if let Some((items, separator)) = joined_array(node) {
            let mut parts = Vec::with_capacity(items.len() * 2);
            for item in items {
                if !parts.is_empty() {
                    parts.push(ValueExpr::Literal(separator.into()));
                }
                parts.push(part(Some(item)));
            }
            return ValueExpr::Concat(parts);
        } else {
            return variable_of_environment(node).map_or_else(|| ValueExpr::Opaque(node.text().into()), |name| ValueExpr::Environment(name.into()));
        }
    }
    ValueExpr::Opaque("".into())
}

/// The variable that `import.meta.env.X` and `process.env["X"]` read. Of any other member of the environment the whole text.
///
// port: src/extractors/plugins/javascript/value-capture.ts#envRead@46e967b8299b
fn variable_of_environment<'t>(node: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let is_member = node.is(k.member_expression);
    if !(is_member || node.is(k.subscript_expression)) || !["import.meta.env", "process.env"].iter().any(|start| node.text().starts_with(start)) {
        return None;
    }
    let name = if is_member { node.child_of(f.property, k.property_identifier) } else { node.child_of(f.index, k.string) };
    Some(name.map_or(node.text(), |name| strip_quotes(name.text())))
}

/// The elements of a list that is joined, and the text between them, also where each goes through one function:
/// `[club, season].map(encodeURIComponent).join("/")`.
///
// port: src/extractors/plugins/javascript/value-capture.ts#joinedArray@5e926bb646f2
fn joined_array<'t>(call: Node<'t>) -> Option<(Vec<Node<'t>>, &'t str)> {
    let (k, f) = (kinds(), fields());
    // The object of a method with this name, and the one argument of the call.
    let method = |call: Node<'t>, name: &str| {
        let member = Some(call).filter(|call| call.is(k.call_expression))?.child_of(f.function, k.member_expression)?;
        let mut given = member.text_of(f.property).filter(|property| *property == name).and(call.child(f.arguments))?.named_children();
        given.next().filter(|_| given.next().is_none()).map(|argument| (member.child(f.object), argument))
    };
    let (mut list, separator) = method(call, "join").filter(|(_, separator)| separator.is(k.string))?;
    while let Some(mapped) = list.filter(|list| list.is(k.call_expression)) {
        list = method(mapped, "map").filter(|(_, each)| each.is_one_of(&[k.identifier, k.member_expression]))?.0;
    }
    let list = list.filter(|list| list.is(k.array) && !list.named_children().any(|item| item.is(k.spread_element)))?;
    let items: Vec<_> = list.named_children().filter(|item| !item.is(k.comment)).take(9).collect();
    (1..=8).contains(&items.len()).then(|| (items, strip_quotes(separator.text())))
}

// port: src/extractors/plugins/javascript/value-capture.ts#unparenthesized@1a14012aa321
fn without_parentheses(node: Option<Node<'_>>) -> Option<Node<'_>> {
    node?.under(&[kinds().parenthesized_expression])
}

/// `path.startsWith("/") ? "" : "/"`, also the other way round with a `!`: a slash where the path begins with none. It is written
/// `{path?/}`, and filled where the function is called: only the argument says how it begins.
///
// port: src/extractors/plugins/javascript/value-capture.ts#leadingSlashFold@d4333ab5bc71
// port: src/extractors/plugins/javascript/value-capture.ts#isEmptyString@5b02c81ef311
fn leading_slash<'t>(choice: Node<'t>, arms: [Option<Node<'t>>; 2]) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut condition = without_parentheses(choice.child(f.condition))?;
    let is_negated = condition.is(k.unary_expression) && condition.text_of(f.operator) == Some("!");
    if is_negated {
        condition = without_parentheses(condition.child(f.argument))?;
    }
    let called = Some(condition).filter(|condition| condition.is(k.call_expression))?.child_of(f.function, k.member_expression)?;
    let mut given = condition.child(f.arguments)?.named_children();
    let is_slash = given.next().is_some_and(|text| text.is(k.string) && strip_quotes(text.text()) == "/") && given.next().is_none();
    let subject = called.child_of(f.object, k.identifier).filter(|_| is_slash && called.text_of(f.property) == Some("startsWith"))?;
    let [mut with, mut without] = arms.map(|arm| arm.filter(|arm| arm.is_one_of(&[k.string, k.template_string])).map(|arm| strip_quotes(arm.text())));
    if is_negated {
        std::mem::swap(&mut with, &mut without);
    }
    (with == Some("") && without == Some("/")).then(|| format!("{{{}?/}}", subject.text()).into())
}

/// What the names below a node are given where they are declared. Of two declarations of a name the later one holds, and one
/// that stands around another.
///
// port: src/extractors/plugins/javascript/value-capture.ts#buildScope@eacee076bf91
pub fn build_scope<'t>(index: &Index<'t>, root: Node<'t>, logical: bool) -> Scope<'t> {
    let mut scope = Scope::default();
    let mut holders: LookupMap<&str, usize> = LookupMap::new();
    for declarator in index.below(root, kinds().variable_declarator).rev() {
        let (Some(name), Some(value)) = (declarator.child_of(fields().name, kinds().identifier), declarator.child(fields().value)) else { continue };
        if holders.get(name.text()).is_none_or(|holder| *holder < declarator.end_index()) {
            holders.insert(name.text(), declarator.index());
            scope.insert(name.text().into(), Some(ast_to_value_expr(index, Some(value), logical)));
        }
    }
    scope
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::value_resolver::{fold_value, FoldOptions};
    use crate::testkit::{first, with_tree};

    /// The first value that the text declares, folded with nothing known.
    fn folded(value: &str) -> String {
        with_tree(&format!("const club = {value};"), |index| {
            let value = first(index, kinds().variable_declarator).child(fields().value);
            let folded = fold_value(&ast_to_value_expr(index, value, true), &Scope::default(), FoldOptions::default());
            folded.text.unwrap_or_default().to_string()
        })
    }

    #[test]
    fn an_expression_is_the_parts_of_a_text() {
        assert_eq!(folded(r#"API + "/clubs""#), "{}/clubs");
        assert_eq!(folded("`/clubs/${id}/players`"), "/clubs/{}/players");
        assert_eq!(folded(r#"(("/clubs" as string)!) satisfies string"#), "/clubs");
        assert_eq!(folded(r#"import.meta.env.VITE_API + "/clubs""#), "{env:VITE_API}/clubs");
        assert_eq!(folded(r#"process.env["CLUB_API"]"#), "{env:CLUB_API}");
        assert_eq!(folded("process.env[name]"), "{env:process.env[name]}");
        assert_eq!(folded("club.name"), "{}");
        assert_eq!(folded("home - away"), "{}");
    }

    #[test]
    fn a_list_that_is_joined_has_a_text_between_its_elements() {
        assert_eq!(folded(r#"["clubs", id].join("/")"#), "clubs/{}");
        assert_eq!(folded(r#"["clubs", id].map(encodeURIComponent).map(String).join('-')"#), "clubs-{}");
        for unknown in [
            r#"["clubs", ...rest].join("/")"#,
            r#"["clubs"].map((part) => part).join("/")"#,
            r#"["clubs"].join(sign)"#,
            r#"[].join("/")"#,
            r#"[1, 2, 3, 4, 5, 6, 7, 8, 9].join("/")"#,
        ] {
            assert_eq!(folded(unknown), "{}", "{unknown}");
        }
    }

    #[test]
    fn a_choice_is_one_path_where_only_the_query_or_a_slash_differs() {
        assert_eq!(folded(r#"`/clubs${all.length ? `?${all.join("&")}` : ""}`"#), "/clubs?{}");
        assert_eq!(folded(r#"open ? "" : ("?page=1")"#), "?page=1");
        assert_eq!(folded(r#"open ? "/open" : """#), "{}");
        assert_eq!(folded(r#"path.startsWith("/") ? "" : "/""#), "{path?/}");
        assert_eq!(folded(r#"!(path.startsWith("/")) ? "/" : ``"#), "{path?/}");
        assert_eq!(folded(r#"path.startsWith("/") ? "/" : """#), "{}");
        assert_eq!(folded(r#"path.startsWith("?") ? "" : "/""#), "{}");
    }

    #[test]
    fn a_choice_by_what_is_there_has_two_parts() {
        let kinds_of = |text: &str, logical| {
            with_tree(text, |index| match ast_to_value_expr(index, Some(first(index, kinds().binary_expression)), logical) {
                ValueExpr::Coalesce(parts) => parts.len(),
                _ => 0,
            })
        };
        assert_eq!((kinds_of("home ?? away", true), kinds_of("home || away", true), kinds_of("home && away", true)), (2, 2, 0));
        assert_eq!(kinds_of("home ?? away", false), 0);
    }

    #[test]
    fn the_last_declaration_holds_and_one_around_another() {
        let text = r#"
            const club = () => { const club = "inside"; };
            function home() { const kit = "red"; }
            function away() { const kit = "blue"; const none; }
        "#;
        with_tree(text, |index| {
            let scope = build_scope(index, index.tree.root(), false);
            assert_eq!(scope.get("club"), Some(&Some(ValueExpr::Opaque(r#"() => { const club = "inside"; }"#.into()))));
            assert_eq!(scope.get("kit"), Some(&Some(ValueExpr::Literal("blue".into()))));
            assert_eq!(scope.get("none"), None);
        });
    }

    #[test]
    fn a_long_sum_ends() {
        let sum = vec!["a"; 5_000].join(" + ");
        assert!(folded(&sum).starts_with("{}"));
    }
}
