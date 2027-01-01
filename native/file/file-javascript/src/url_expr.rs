//! An expression as the text of an address, with `${…}` for what is not literal.

use file_tree::Node;

use crate::index::Index;
use crate::records::Text;
use crate::shared::node_helpers::{strip_quotes, unwrap_expression};
use crate::syntax::{fields, kinds, Steps};

/// A step of the reading. A sum of many parts is as deep as it is long, so the steps wait in a list.
enum Step<'t> {
    Read(Node<'t>),
    Text(&'t str),
    Hole(&'t str),
    /// Makes one text of the last ones.
    Join(usize),
    /// The same of the two sides of a `+`.
    Add,
    /// What was read stands in parentheses or under a type: a string in it is none of the sum around it.
    Wrapped,
}

/// What an expression gives: its text, and whether a string stands in the sum itself.
type Part = (Option<String>, bool);

/// An expression as an address:
///
/// ```text
/// environment.apiUrl + 'league/'          ${environment.apiUrl}league/
/// `${this.baseUrl}${this.clubs}/`         ${this.baseUrl}${this.clubs}/
/// import.meta.env.VITE_API ?? '/api'      /api
/// ```
///
/// A hole keeps its text, so that a field or an imported constant can still be put there. Nothing for what has not the shape of
/// a text: a call, an object, a product.
///
// port: src/extractors/plugins/javascript/url-expr.ts#renderUrlExpr@6a3344bb6438
// port: src/extractors/plugins/javascript/url-expr.ts#hasLiteral@e0b43fb5f502
pub fn render_url_expr<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut steps = vec![Step::Read(node?)];
    let mut parts: Vec<Part> = Vec::new();
    while let Some(step) = steps.pop() {
        let part = match step {
            Step::Text(text) => (Some(text.to_string()), false),
            Step::Hole(text) => (Some(format!("${{{text}}}")), false),
            Step::Join(count) => (parts.split_off(parts.len() - count).into_iter().map(|(text, _)| text).collect(), true),
            Step::Add => {
                let (right, left) = (parts.pop().unwrap_or_default(), parts.pop().unwrap_or_default());
                add(left, right)
            }
            Step::Wrapped => (parts.pop().unwrap_or_default().0, false),
            Step::Read(written) => match unwrap_expression(index, Some(written)) {
                Some(node) if node != written => {
                    steps.extend([Step::Wrapped, Step::Read(node)]);
                    continue;
                }
                Some(node) if node.is(k.string) => (Some(strip_quotes(node.text()).to_string()), true),
                Some(node) if node.is(k.template_string) => {
                    let pieces: Vec<Step> = node.children().filter_map(template_piece).collect();
                    steps.push(Step::Join(pieces.len()));
                    steps.extend(pieces.into_iter().rev());
                    continue;
                }
                Some(node) if node.is_one_of(&[k.identifier, k.member_expression]) => (Some(format!("${{{}}}", model::without_space(node.text()))), false),
                Some(node) if node.is(k.binary_expression) => match (node.text_of(f.operator), node.child(f.left), node.child(f.right)) {
                    // The default of a setting is what the source says.
                    (Some("??" | "||"), _, Some(right)) => (right.is(k.string).then(|| strip_quotes(right.text()).to_string()), right.is(k.string)),
                    (Some("+"), Some(left), Some(right)) => {
                        steps.extend([Step::Add, Step::Read(right), Step::Read(left)]);
                        continue;
                    }
                    _ => Part::default(),
                },
                _ => Part::default(),
            },
        };
        parts.push(part);
    }
    parts.pop()?.0.map(Text::Owned)
}

/// What a child of a template adds.
fn template_piece(child: Node<'_>) -> Option<Step<'_>> {
    let k = kinds();
    if !child.is(k.template_substitution) {
        return child.is_named().then(|| Step::Text(child.text()));
    }
    Some(match child.named_child(0) {
        // A template in a hole is read in its place, so that the holes around it stay readable.
        Some(inner) if inner.is_one_of(&[k.template_string, k.string]) => Step::Read(inner),
        inner => Step::Hole(inner.map_or("", Node::text)),
    })
}

/// `a + b` is an address only where some part of it is literal.
fn add((left, in_left): Part, (right, in_right): Part) -> Part {
    let has_literal = in_left || in_right;
    let (Some(mut left), Some(right)) = (left, right) else { return (None, has_literal) };
    let ends_in_hole = left.strip_suffix('}').is_some_and(|before| before.rsplit('}').next().is_some_and(|last| last.contains("${")));
    let begins_with_hole = right.strip_prefix("${").is_some_and(|behind| behind.contains('}'));
    if ends_in_hole && begins_with_hole && !has_literal {
        return (None, false);
    }
    left.push_str(&right);
    (Some(left), has_literal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    fn address(expression: &str) -> Option<String> {
        with_tree(&format!("kick({expression})"), |index| {
            let list = first(index, kinds().arguments);
            render_url_expr(index, list.named_child(0)).map(Text::into_owned)
        })
    }

    #[test]
    fn an_address_keeps_its_holes() {
        for (expression, expected) in [
            ("'/clubs/'", Some("/clubs/")),
            ("environment . apiUrl + 'league/'", Some("${environment.apiUrl}league/")),
            ("`${this.base}/clubs/${ club.id }?a=\\n`", Some("${this.base}/clubs/${club.id}?a=\\n")),
            ("`/api/${`clubs/${id}`}/${'kit'}`", Some("/api/clubs/${id}/kit")),
            ("settings.base ?? '/api'", Some("/api")),
            ("settings.base || base", None),
            ("((base as string)! + ('/clubs'))", Some("${base}/clubs")),
            ("base + club", None),
            ("base + club + '/kit'", None),
            ("'/' + base + club", Some("/${base}${club}")),
            ("base + (club + '/')", None),
            ("'/' + (base + (club + '/'))", None),
            ("base + ('/' + club)", Some("${base}/${club}")),
            ("base + ('' + club)", None),
            ("base - 1", None),
            ("find()", None),
            ("`${}`", Some("${}")),
        ] {
            assert_eq!(address(expression).as_deref(), expected, "{expression}");
        }
    }

    #[test]
    fn a_long_sum_and_a_deep_one_are_read() {
        let long = format!("'/'{}", " + club".repeat(20_000));
        assert_eq!(address(&long).map(|text| text.len()), Some(1 + 7 * 20_000));
        let deep = format!("{}club{}", "'/' + (".repeat(5_000), ")".repeat(5_000));
        assert_eq!(address(&deep).map(|text| text.len()), Some(5_000 + 7));
    }
}
