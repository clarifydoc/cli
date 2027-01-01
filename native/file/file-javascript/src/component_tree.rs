//! The components that JSX shows, one in another.

use file_tree::Node;

use crate::index::Index;
use crate::jsx::{attributes, is_event_prop, jsx_kinds, tag_name};
use crate::node_utils::is_capital;
use crate::records::TemplateNode;
use crate::sub_components::jsx_props;
use crate::syntax::{fields, kinds, Steps};
use crate::template_tree::{interactive_html, nested, DEEPEST_NODES};

/// What a node stands in.
#[derive(Clone, Copy, Default)]
struct Around {
    /// Up to which node.
    end: usize,
    /// The nearest component or control around it.
    parent: Option<usize>,
    /// How many components and controls hold what is put into that one, one in another.
    above: usize,
    /// It is shown once for each item of a list.
    is_repeated: bool,
}

/// Components, and the controls of HTML that take an event. What only wraps them is not told, and what stands in an attribute
/// is not shown.
// port: src/extractors/plugins/javascript/component-tree.ts#extractJsxComponentTree@99a395d37e62
// port: src/extractors/plugins/javascript/component-tree.ts#read@9762fe8cf309
// port: src/extractors/plugins/javascript/component-tree.ts#contentChildren@f64df740fff9
pub fn extract_jsx_component_tree<'t>(index: &Index<'t>) -> Vec<TemplateNode<'t>> {
    let (k, jsx) = (kinds(), jsx_kinds());
    if !index.has(jsx.jsx_element) && !index.has(jsx.jsx_self_closing_element) {
        return Vec::new();
    }
    let mut nodes: Vec<(TemplateNode, Option<usize>)> = Vec::new();
    let mut around: Vec<Around> = Vec::new();
    let mut passed = 0;
    for node in index.of_kinds(&[k.call_expression, jsx.jsx_element, jsx.jsx_opening_element, jsx.jsx_self_closing_element]) {
        if node.index() < passed {
            continue;
        }
        while around.last().is_some_and(|around| around.end <= node.index()) {
            around.pop();
        }
        let mut inside = Around { end: node.end_index(), ..around.last().copied().unwrap_or_default() };
        if node.is(k.call_expression) {
            inside.is_repeated |= is_loop(node);
        } else if node.is(jsx.jsx_opening_element) {
            if node.parent().is_some_and(|parent| parent.is(jsx.jsx_element)) {
                passed = node.end_index();
            }
        } else {
            let tag = if node.is(jsx.jsx_element) { node.children().find(|child| child.is(jsx.jsx_opening_element)) } else { Some(node) };
            if let Some(shown) = tag.and_then(|tag| shown(index, tag, inside.is_repeated)) {
                nodes.push((shown, inside.parent));
                if inside.above < DEEPEST_NODES {
                    inside.parent = Some(nodes.len() - 1);
                    inside.above += 1;
                }
            }
            if node.is(jsx.jsx_self_closing_element) {
                passed = node.end_index();
            }
        }
        around.push(inside);
    }
    nested(nodes)
}

/// What a tag shows, where it is a component or takes an event.
// port: src/extractors/plugins/javascript/component-tree.ts#elementInfo@7af902ba4031
// port: src/extractors/plugins/javascript/component-tree.ts#makeNode@ff2cab0b2778
// port: src/extractors/plugins/javascript/component-tree.ts#hasEventHandler@4930287cade1
fn shown<'t>(index: &Index<'t>, tag: Node<'t>, repeated: bool) -> Option<TemplateNode<'t>> {
    let name = tag_name(tag)?;
    let node = TemplateNode { name: name.into(), props: jsx_props(tag), line: index.line(tag), repeated, ..Default::default() };
    if is_capital(name) {
        return Some(node);
    }
    let lower = name.to_lowercase();
    let element = Some(interactive_html(&lower)?);
    attributes(tag).any(|(name, _)| is_event_prop(name)).then(|| TemplateNode { name: lower.into(), element, ..node })
}

/// `clubs.map(..)`: what stands in the call is shown for each.
// port: src/extractors/plugins/javascript/component-tree.ts#isLoopCall@c814538ffd00
// port: src/extractors/plugins/javascript/component-tree.ts#LOOP_METHODS@e412bb0318b0
fn is_loop(call: Node) -> bool {
    let method = call.child_of(fields().function, kinds().member_expression).and_then(|callee| callee.text_of(fields().property));
    matches!(method, Some("map" | "flatMap"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn said(nodes: &[TemplateNode]) -> String {
        let say = |node: &TemplateNode| {
            let sign = if node.repeated { "*" } else { "" };
            format!("{}{sign}@{}[{}]({})", node.name, node.line, node.props.join(","), said(&node.children))
        };
        nodes.iter().map(say).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn components_stand_in_one_another() {
        let text = "const page = <Page title='x'><div>{clubs.map((c) => <Card head={<Head/>}>\
                    <button onClick={sell} {...c}/><a/></Card>)}</div>\n<Foot/></Page>;\nconst b = <i><B/></i>";
        with_tree(text, |index| {
            let tree = extract_jsx_component_tree(index);
            assert_eq!(said(&tree), "Page@1[title](Card*@1[head](button*@1[onClick,...spread]()) Foot@2[]()) B@3[]()");
        });
    }

    #[test]
    fn the_last_that_may_hold_others_holds_all_that_is_deeper() {
        let text = format!("const page = {}{};", "<Club>".repeat(300), "</Club>".repeat(300));
        with_tree(&text, |index| {
            let (mut nodes, mut depth) = (&extract_jsx_component_tree(index), 0);
            while !nodes[0].children.is_empty() {
                (nodes, depth) = (&nodes[0].children, depth + 1);
            }
            assert_eq!((depth, nodes.len()), (DEEPEST_NODES, 300 - DEEPEST_NODES));
        });
    }
}
