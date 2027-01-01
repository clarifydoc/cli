//! What changes something that is held.

use file_tree::Node;
use js_regex::js_regex;

use crate::index::Index;
use crate::records::Mutation;
use crate::shared::mutations::truncate;
use crate::shared::node_helpers::code_text;
use crate::syntax::{fields, kinds, Steps};

/// How many characters of a value are kept.
const MOST: usize = 80;

/// Names by which something is sent off to be handled.
///
// port: src/extractors/plugins/javascript/data-mutations.ts#DISPATCH_NAMES@26169c622590
const DISPATCHES: [&str; 4] = ["dispatch", "emit", "send", "trigger"];

/// Reads what a node changes: a state that is set (`setGoals(3)`), an event that is sent off (`this.dispatch(goal)`), the value
/// of a cell (`goals.value = 3`), a member of the object itself (`this.goals = 3`).
///
// port: src/extractors/plugins/javascript/data-mutations.ts#JavaScriptMutationExtractor.visitNode@87bb5beea022
pub fn visit_node<'t>(index: &Index<'t>, node: Node<'t>, mutations: &mut Vec<Mutation<'t>>) {
    let (k, f) = (kinds(), fields());
    let row = |kind, target, value| Mutation { kind, target, value, line: index.line(node) };
    if node.is(k.call_expression) {
        let Some(callee) = node.child(f.function).filter(|callee| may_change(*callee)) else { return };
        let name = code_text(index, callee);
        let first = || {
            node.child(f.arguments).filter(|list| list.child_count() > 1).and_then(|list| list.child_at(1)).and_then(|value| truncate(Some(value.text()), MOST))
        };
        if js_regex!(r"^set[A-Z]").test(&*name) || name == "setState" {
            mutations.push(row("setState", name.clone(), first()));
        }
        if DISPATCHES.contains(&&*last_part(&name).to_lowercase()) {
            mutations.push(row("dispatch", name, first()));
        }
    } else if node.is(k.assignment_expression) {
        let Some(left) = node.child(f.left) else { return };
        let value = || node.child(f.right).and_then(|value| truncate(Some(value.text()), MOST));
        if left.is(k.member_expression) && left.text_of(f.property) == Some("value") {
            mutations.push(row("ref-mutation", left.text().into(), value()));
        }
        if left.text().starts_with("this.") {
            mutations.push(row("assignment", left.text().into(), value()));
        }
    }
}

fn last_part(name: &str) -> &str {
    name.rsplit('.').next().unwrap_or_default()
}

/// Whether it can be one of the names: the text of a long chain is not read for each of its calls.
fn may_change(callee: Node) -> bool {
    let is_dispatch = |property: &str| DISPATCHES.contains(&&*property.to_lowercase());
    !callee.is(kinds().member_expression) || callee.text().starts_with("set") || callee.text_of(fields().property).is_none_or(is_dispatch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let mut mutations = Vec::new();
            index.tree.nodes().for_each(|node| visit_node(index, node, &mut mutations));
            mutations.iter().map(|m| format!("{} {} {} {}", m.kind, m.target, m.value.as_deref().unwrap_or("-"), m.line)).collect()
        })
    }

    #[test]
    fn a_state_is_set_and_an_event_sent_off() {
        assert_eq!(read("setGoals(3);\nsetState();\nsettle(1)"), ["setState setGoals 3 1", "setState setState ) 2"]);
        assert_eq!(read("this.$emit('goal'); store.Dispatch(kick())"), ["dispatch store.Dispatch kick() 1"]);
        assert_eq!(read("setClub.send(1)"), ["setState setClub.send 1 1", "dispatch setClub.send 1 1"]);
        assert_eq!(read("league // first\n  .emit(1)"), ["dispatch league\n  .emit 1 1"]);
    }

    #[test]
    fn a_member_is_assigned() {
        assert_eq!(
            read("goals.value = 3; this.goals = 4; this.value = 5; goals = 6"),
            ["ref-mutation goals.value 3 1", "assignment this.goals 4 1", "ref-mutation this.value 5 1", "assignment this.value 5 1"]
        );
        let long = "g".repeat(81);
        assert_eq!(read(&format!("this.goals = {long}")), [format!("assignment this.goals {}... 1", &long[..80])]);
    }
}
