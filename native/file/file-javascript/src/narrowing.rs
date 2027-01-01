//! The class that an `instanceof` around a call states for a name.

use file_tree::Node;

use crate::block_scope::is_boundary;
use crate::di::names_receiver_type;
use crate::index::Index;
use crate::shared::node_helpers::unwrap_parenthesized;
use crate::syntax::{fields, kinds, Steps};

/// Whether the text of the file has the word at all.
pub fn has_instance_tests(index: &Index) -> bool {
    index.text.contains("instanceof")
}

/// Statements after which the next one of the block is never reached.
///
// port: src/extractors/plugins/javascript/narrowing.ts#TERMINATORS@b06d8985b1e9
fn is_terminator(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.return_statement, k.throw_statement, k.continue_statement, k.break_statement])
}

fn has_operator(node: Node, operator: &str) -> bool {
    node.text_of(fields().operator) == Some(operator)
}

/// The conditions that a condition joins with an operator, from left to right.
fn joined<'t>(condition: Option<Node<'t>>, operator: &'static str) -> impl Iterator<Item = Node<'t>> {
    let mut open: Vec<Node> = condition.into_iter().collect();
    std::iter::from_fn(move || loop {
        let Some(part) = unwrap_parenthesized(open.pop()?) else { continue };
        if !part.is(kinds().binary_expression) || !has_operator(part, operator) {
            return Some(part);
        }
        open.extend([fields().right, fields().left].into_iter().filter_map(|side| part.child(side)));
    })
}

/// The class that a true condition states for a name: `name instanceof Club`, alone or beside others with `&&`.
///
// port: src/extractors/plugins/javascript/narrowing.ts#positive@98a120234435
fn stated_by<'t>(condition: Option<Node<'t>>, name: &str) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    joined(condition, "&&").find_map(|test| {
        if !test.is(k.binary_expression) || !has_operator(test, "instanceof") {
            return None;
        }
        unwrap_parenthesized(test.child(f.left)?).filter(|left| left.is(k.identifier) && left.text() == name)?;
        test.child_of(f.right, k.identifier).map(Node::text).filter(|class| names_receiver_type(class))
    })
}

/// The class that a false condition leaves for a name: `!(name instanceof Club)`, alone or beside others with `||`.
///
// port: src/extractors/plugins/javascript/narrowing.ts#negative@f57efc94f09f
fn left_by<'t>(condition: Option<Node<'t>>, name: &str) -> Option<&'t str> {
    let denied = |test: Node| test.is(kinds().unary_expression) && has_operator(test, "!");
    joined(condition, "||").filter(|test| denied(*test)).find_map(|test| stated_by(test.child(fields().argument), name))
}

/// Whether something between two offsets gives the name another value.
///
// port: src/extractors/plugins/javascript/narrowing.ts#reassigned@d30805c04142
fn is_reassigned(scope: Node, name: &str, from: usize, to: usize) -> bool {
    let (k, f) = (kinds(), fields());
    let mut walk = scope.and_below();
    while let Some(node) = walk.next() {
        if node.end() <= from || node.start() >= to {
            walk.pass(node);
            continue;
        }
        let target = if node.is_one_of(&[k.assignment_expression, k.augmented_assignment_expression]) {
            node.text_of(f.left)
        } else {
            node.text_of(f.argument).filter(|_| node.is(k.update_expression))
        };
        if target == Some(name) {
            return true;
        }
    }
    false
}

/// Whether a statement leaves the block, itself or by the last one of its own block.
///
// port: src/extractors/plugins/javascript/narrowing.ts#terminates@1f962ef39d68
fn leaves(statement: Node) -> bool {
    is_terminator(statement) || (statement.is(kinds().statement_block) && statement.named_children().last().is_some_and(is_terminator))
}

/// The class of a receiver by the test around its call: the branch of an `if` or of `? :`, the right side of `&&`, and what
/// follows `if (!(club instanceof Club)) return;`. The nearest one counts. None holds across the border of a function, or
/// after the name got another value.
///
// port: src/extractors/plugins/javascript/narrowing.ts#instanceofNarrowedType@9dab217d4de7
// port: src/extractors/plugins/javascript/narrowing.ts#SCOPE_BOUNDARIES@0a4c74bc4976
pub fn narrowed_type<'t>(index: &Index<'t>, call: Node<'t>, name: &str) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    if !index.has_instance_tests() {
        return None;
    }
    let at = call.start();
    let mut child = call;
    for around in call.around() {
        if is_boundary(around) {
            return None;
        }
        let is = |field| around.child(field) == Some(child);
        let (mut found, mut from) = (None, around.start());
        if around.is_one_of(&[k.if_statement, k.ternary_expression]) {
            from = child.start();
            if is(f.consequence) {
                found = stated_by(around.child(f.condition), name);
            } else if is(f.alternative) {
                found = left_by(around.child(f.condition), name);
            }
        } else if around.is(k.binary_expression) && has_operator(around, "&&") && is(f.right) {
            from = child.start();
            found = stated_by(around.child(f.left), name);
        } else if around.is(k.statement_block) {
            from = at;
            let before = around.named_children().take_while(|statement| *statement != child);
            for test in before.filter(|statement| statement.is(k.if_statement) && statement.child(f.alternative).is_none()) {
                if test.child(f.consequence).is_some_and(leaves) {
                    let left = left_by(test.child(f.condition), name);
                    found = left.filter(|_| !is_reassigned(around, name, test.end(), at)).or(found);
                }
            }
        }
        if found.is_some() && !is_reassigned(around, name, from, at) {
            return found;
        }
        child = around;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn narrowed(text: &str) -> Vec<Option<&str>> {
        with_tree(text, |index| {
            let calls = index.tree.nodes().filter(|node| node.is(kinds().call_expression) && node.text().starts_with("it."));
            calls.map(|call| narrowed_type(index, call, "it").map(|class| &text[text.find(class).unwrap()..][..class.len()])).collect()
        })
    }

    #[test]
    fn a_test_narrows_the_name_in_its_branch() {
        assert_eq!(narrowed("if (it instanceof Club) it.sign(); else it.play();"), [Some("Club"), None]);
        assert_eq!(narrowed("if (!(it instanceof Club) || late) { it.play() } else { it.sign() }"), [None, Some("Club")]);
        assert_eq!(
            narrowed("it instanceof Club && (late, it.sign()) || it.play(); ((it) instanceof Club) ? it.sign() : 0"),
            [Some("Club"), None, Some("Club")]
        );
        assert_eq!(narrowed("if (it instanceof string && it instanceof Club) it.sign()"), [Some("Club")]);
    }

    #[test]
    fn it_holds_after_an_early_exit_and_until_the_name_changes() {
        assert_eq!(narrowed("{ if (!(it instanceof Club)) { return } it.sign(); it = other; it.play() }"), [Some("Club"), None]);
        assert_eq!(narrowed("{ if (!(it instanceof Club)) { late() } it.sign() }"), [None]);
        assert_eq!(narrowed("if (it instanceof Club) { wait(() => it.sign()); it++; it.play() }"), [None, None]);
    }
}
