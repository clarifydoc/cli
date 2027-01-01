//! `kickoff.call(this, match)` and `kickoff.apply(this, args)` run `kickoff`. All that states a call reads it through here, so
//! that they agree on its name and on the places of its arguments.

use file_tree::Node;
use js_regex::js_regex;

use crate::index::Index;
use crate::syntax::{fields, kinds, Steps};

/// The function that a call runs through a word.
#[derive(Clone, Copy)]
pub struct VerbCallee<'t> {
    pub target: Node<'t>,
    /// `call` or `apply`.
    pub verb: &'static str,
}

/// What a method with the name `call` is handed as data. The word for the function never has such a receiver.
///
// port: src/extractors/plugins/javascript/call-verb.ts#DATA_ARGUMENT@c0bc37c16636
fn is_data(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.string, k.template_string, k.number, k.true_word, k.false_word, k.regex])
}

/// What the list of an `apply` never is: data that a method of that name is handed, or a function.
///
// port: src/extractors/plugins/javascript/call-verb.ts#NOT_A_LIST@f3c4cad73a5f
fn is_no_list(node: Node) -> bool {
    let k = kinds();
    is_data(node) || node.is_one_of(&[k.object, k.arrow_function, k.function_expression, k.null])
}

/// Names at the head of a chain that are the runtime's or the browser's: these keep their `.call` and `.apply`.
///
// port: src/extractors/plugins/javascript/call-verb.ts#LIBRARY_HEADS@1083be0309af
const LIBRARY_HEADS: [&str; 30] = [
    "Array",
    "Object",
    "Function",
    "String",
    "Number",
    "Boolean",
    "RegExp",
    "Date",
    "Error",
    "Promise",
    "Symbol",
    "Map",
    "Set",
    "WeakMap",
    "WeakSet",
    "BigInt",
    "Reflect",
    "Math",
    "JSON",
    "Intl",
    "Atomics",
    "Proxy",
    "console",
    "window",
    "document",
    "globalThis",
    "process",
    "Buffer",
    "navigator",
    "location",
];

/// Whether the call stands in a method or a function of an object literal with this name. The list of functions has it under
/// that bare name, though the bare name in it is what the module imports or declares.
///
// port: src/extractors/plugins/javascript/call-verb.ts#insideMemberNamed@a4d70acba7ec
// port: src/extractors/plugins/javascript/call-verb.ts#FUNCTION_LIKE@788655508a0d
fn is_inside_member(call: Node, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let functions =
        [k.method_definition, k.function_expression, k.arrow_function, k.function_declaration, k.generator_function, k.generator_function_declaration];
    let Some(function) = call.around().find(|node| node.is_one_of(&functions)) else { return false };
    let Some(holder) = function.parent() else { return false };
    if function.is(k.method_definition) {
        holder.is(k.object) && function.text_of(f.name) == Some(name)
    } else {
        holder.is(k.pair) && holder.text_of(f.key) == Some(name)
    }
}

/// The function that a `.call` or an `.apply` runs, and by which of the two. Nothing for any other call.
///
// port: src/extractors/plugins/javascript/call-verb.ts#verbCallee@70465998ad51
// port: src/extractors/plugins/javascript/call-verb.ts#CHAIN@b057bf1044bb
// port: src/extractors/plugins/javascript/call-verb.ts#PLUMBING@1119fdee71da
pub fn verb_callee<'t>(index: &Index<'t>, call: Node<'t>) -> Option<VerbCallee<'t>> {
    let (k, f) = (kinds(), fields());
    if !call.is(k.call_expression) {
        return None;
    }
    let callee = call.child_of(f.function, k.member_expression)?;
    let verb = match callee.text_of(f.property)? {
        "call" => "call",
        "apply" => "apply",
        _ => return None,
    };
    let target = callee.child(f.object)?;
    let chain = target.text();
    // A chain is of ASCII, so its bytes are its characters.
    let is_chain = chain != "this" && chain.len() <= 120 && js_regex!(r"^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*$").test(chain);
    if !is_chain || js_regex!(r"(?:^|\.)(?:call|apply|bind)(?:\.|$)").test(chain) {
        return None;
    }
    // A method that only has the name `call` or `apply` (`rpc.call("kickoff", match)`) is another thing: the word for the
    // function has a receiver first, and `apply` a list behind it or `this`, `null` or `undefined` alone.
    let arguments = argument_nodes(index, call);
    let first = *arguments.first()?;
    if first.is(k.spread_element) || is_data(first) {
        return None;
    }
    if verb == "apply" {
        let is_nobody = || first.is_one_of(&[k.this, k.null]) || first.text() == "undefined" || js_regex!(r"^void\s+0$").test(first.text());
        if arguments.len() > 2 || (arguments.len() == 1 && !is_nobody()) {
            return None;
        }
        // A receiver is no array and no object literal, and a list no string.
        if first.is_one_of(&[k.array, k.object]) || arguments.get(1).is_some_and(|list| is_no_list(*list)) {
            return None;
        }
    }
    let head = &chain[..chain.find(['.', '?']).unwrap_or(chain.len())];
    if LIBRARY_HEADS.contains(&head) || (target.is(k.identifier) && is_inside_member(call, chain)) {
        return None;
    }
    Some(VerbCallee { target, verb })
}

/// The arguments of a call without the comments between them.
///
// port: src/extractors/plugins/javascript/call-verb.ts#argumentNodes@9a7887831547
pub fn argument_nodes<'t>(_: &Index<'t>, call: Node<'t>) -> Vec<Node<'t>> {
    let Some(list) = call.child(fields().arguments) else { return Vec::new() };
    list.named_children().filter(|argument| !argument.is(kinds().comment)).collect()
}

/// The arguments that the called function gets: those of a `call` without the receiver, and nothing for an `apply`, whose
/// list is one value.
///
// port: src/extractors/plugins/javascript/call-verb.ts#receivedArguments@6908fd2050b1
pub fn received_arguments<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Vec<Node<'t>>> {
    let mut arguments = argument_nodes(index, call);
    match verb_callee(index, call) {
        None => {}
        Some(VerbCallee { verb: "apply", .. }) => return None,
        Some(_) => drop(arguments.remove(0)),
    }
    Some(arguments)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, with_tree};

    #[test]
    fn a_function_is_called_through_a_verb() {
        for (call, expected) in [
            ("kick.call(club, ball)", Some(("kick", true, Some(vec!["ball"])))),
            ("club.kick.apply(club, [ball, 1])", Some(("club.kick", false, None))),
            ("kick.apply(void 0, balls)", Some(("kick", false, None))),
            ("club.call(ball)", Some(("club", true, Some(vec![])))),
            ("find().call(club)", None),
            ("Array.prototype.slice.call(balls)", None),
            ("kick(ball)", None),
        ] {
            with_tree(call, |index| {
                let node = at(index, call);
                let read = verb_callee(index, node).map(|VerbCallee { target, verb }| {
                    (target.text(), verb == "call", received_arguments(index, node).map(|given| given.into_iter().map(Node::text).collect()))
                });
                assert_eq!(read, expected, "{call}");
            });
        }
    }

    #[test]
    fn the_arguments_leave_comments_out() {
        with_tree("kick(ball, /* hard */ 1, ...more)", |index| {
            let call = at(index, "kick(ball, /* hard */ 1, ...more)");
            assert_eq!(argument_nodes(index, call).into_iter().map(Node::text).collect::<Vec<_>>(), ["ball", "1", "...more"]);
        });
    }
}
