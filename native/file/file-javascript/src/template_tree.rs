//! The markup of a component, tag after tag: which components are in it, and in which others they stand.

use std::ops::Range;

use js_regex::{built, js_regex, JsRegex};

use crate::node_utils::is_capital;
use crate::records::{TemplateNode, Text};
use crate::shared::text_scan::LineStarts;

/// What the attributes of a tag mean in one way to write templates.
pub struct Dialect {
    /// The tag is there once for each entry of a list.
    pub is_loop: fn(&str) -> bool,
    /// An event or a value is bound to it.
    pub has_binding: fn(&str) -> bool,
    pub props: fn(&str) -> Vec<String>,
    pub listeners: Option<fn(&str) -> Vec<String>>,
    /// A loop is a block of its own, `{#each}` to `{/each}`.
    pub has_blocks: bool,
}

/// Tags that hold others and are no components.
// port: src/parsers/template-tree.ts#NON_COMPONENT_TAGS@ebb62b72794b
const NON_COMPONENT_TAGS: [&str; 68] = [
    "div",
    "span",
    "p",
    "a",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "table",
    "tr",
    "td",
    "th",
    "thead",
    "tbody",
    "form",
    "input",
    "button",
    "select",
    "option",
    "textarea",
    "label",
    "img",
    "video",
    "audio",
    "source",
    "canvas",
    "svg",
    "path",
    "section",
    "article",
    "nav",
    "header",
    "footer",
    "main",
    "aside",
    "pre",
    "code",
    "blockquote",
    "br",
    "hr",
    "strong",
    "em",
    "b",
    "i",
    "template",
    "slot",
    "component",
    "transition",
    "transition-group",
    "keep-alive",
    "teleport",
    "suspense",
    "ng-container",
    "ng-template",
    "ng-content",
    "router-outlet",
    "clippath",
    "lineargradient",
    "radialgradient",
    "textpath",
    "foreignobject",
    "animatetransform",
    "animatemotion",
];

/// Tags that nothing closes.
// port: src/parsers/template-tree.ts#VOID_ELEMENTS@41d6c10ea86c
pub const VOID_ELEMENTS: [&str; 14] = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];

/// What a tag is to its user, where it takes something from one.
// port: src/parsers/template-tree.ts#INTERACTIVE_HTML@1fc0d0016e11
pub fn interactive_html(tag: &str) -> Option<&'static str> {
    Some(match tag {
        "button" => "button",
        "input" => "input",
        "form" => "form",
        "a" => "link",
        "select" => "select",
        "textarea" => "textarea",
        _ => return None,
    })
}

/// What the frameworks have themselves, however it is written.
// port: src/parsers/template-tree.ts#FRAMEWORK_BUILTINS@47f8f3740786
const FRAMEWORK_BUILTINS: [&str; 8] = ["template", "slot", "component", "transition", "transition-group", "keep-alive", "teleport", "suspense"];

/// `ClubCard`, `club-card`, `clubCard`.
pub fn has_component_name(tag: &str) -> bool {
    is_capital(tag) || tag.contains('-') || js_regex!(r"[a-z][A-Z]").test(tag)
}

/// A name with a capital is one of a component even where HTML has it too.
// port: src/parsers/template-tree.ts#isComponentTag@6b62f591da7d
pub fn is_component_tag(tag: &str) -> bool {
    let lower = &*tag.to_lowercase();
    if FRAMEWORK_BUILTINS.contains(&lower) {
        return false;
    }
    is_capital(tag) || !NON_COMPONENT_TAGS.contains(&lower) && has_component_name(tag)
}

/// `club-card` as `ClubCard`.
// port: src/parsers/template-tree.ts#toPascalCase@95b15ce32b94
fn to_pascal_case(name: &str) -> Text<'_> {
    if !name.contains('-') {
        return name.into();
    }
    let part = |part: &str| {
        let mut signs = part.chars();
        signs.next().map(|first| first.to_uppercase().chain(signs).collect::<String>()).unwrap_or_default()
    };
    name.split('-').map(part).collect::<String>().into()
}

// port: src/parsers/template-tree.ts#resolveInteractiveElementKind@964af7f531ba
pub fn resolve_interactive_element_kind(tag: &str) -> &'static str {
    interactive_html(&tag.to_lowercase()).unwrap_or(if is_component_tag(tag) { "custom" } else { "button" })
}

/// A script of a component file.
pub struct ScriptBlock<'t> {
    pub attributes: &'t str,
    pub text: &'t str,
    /// Where that text stands in the file.
    pub at: Range<usize>,
}

// port: src/parsers/template-tree.ts#extractScriptBlocks@32c3e251f625
pub fn extract_script_blocks(source: &str) -> Vec<ScriptBlock<'_>> {
    let blocks = js_regex!(r"<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>", "gi").match_all(source);
    blocks.filter_map(|block| Some(ScriptBlock { attributes: block.get(1)?, text: block.get(2)?, at: block.span(2)? })).collect()
}

const COMMENT: &str = r"<!--[\s\S]*?-->";
const BLOCK_OPENS: &str = r"\{#each\b[^}]*\}";
const BLOCK_CLOSES: &str = r"\{\/each\}";
/// A value can hold a `>`, in quotes or in braces.
const TAG: &str = r#"<\/?[A-Za-z][A-Za-z0-9.\-_]*(?:"[^"]*"|'[^']*'|\{[^{}]*\}|[^>'"{])*?\/?>"#;

/// How many nodes hold others, one in another: the tree is written and walked by calls that go down with it. All that stands
/// deeper is held by the last of them. Each is a list and an object of the 200 that the linker reads in one another.
///
// port: src/parsers/template-tree.ts#DEEPEST_NODES@ac90bd71b481
pub const DEEPEST_NODES: usize = 90;

/// A tag that is open, or a block that is one.
struct Frame<'m> {
    /// None for a block.
    name: Option<&'m str>,
    node: Option<usize>,
    is_loop: bool,
    /// How many nodes are open here, this one included.
    nodes: usize,
}

impl<'m> Frame<'m> {
    fn inside(open: &[Frame], name: Option<&'m str>, node: Option<usize>, is_loop: bool) -> Self {
        let above = open.last().map_or(0, |frame| frame.nodes);
        let node = node.filter(|_| above < DEEPEST_NODES);
        Frame { name, node, is_loop, nodes: above + usize::from(node.is_some()) }
    }
}

/// The components of a markup, and the elements that something is bound to, each below the nearest that it stands in. `start` is
/// where the markup begins in the text whose lines are given.
///
// port: src/parsers/template-tree.ts#nearestNode@7a4b7ac70d55
// port: src/parsers/template-tree.ts#listenersField@890f8972df49
// port: src/parsers/template-tree.ts#buildHtmlTemplateTree@8d0bc4d06714
pub fn build_html_template_tree<'n>(template: &str, start: usize, lines: &LineStarts, dialect: &Dialect) -> Vec<TemplateNode<'n>> {
    let tokens = if dialect.has_blocks {
        built!(JsRegex::new(&[COMMENT, "|", BLOCK_OPENS, "|", BLOCK_CLOSES, "|", TAG].concat(), "g"))
    } else {
        built!(JsRegex::new(&[COMMENT, "|", TAG].concat(), "g"))
    };
    // Each with the one that it stands in, which is always before it.
    let mut nodes: Vec<(TemplateNode, Option<usize>)> = Vec::new();
    let mut open: Vec<Frame> = Vec::new();
    let mut loops = 0;
    for token in tokens.match_all(template) {
        let text = token.as_str();
        if text.starts_with("<!--") {
            continue;
        }
        if text.starts_with('{') {
            if text.starts_with("{#") {
                open.push(Frame::inside(&open, None, None, true));
                loops += 1;
            } else {
                close(&mut open, &mut loops, |frame| frame.name.is_none());
            }
            continue;
        }
        let Some(tag) = js_regex!(r#"^<(\/?)([A-Za-z][A-Za-z0-9.\-_]*)((?:"[^"]*"|'[^']*'|\{[^{}]*\}|[^>'"{])*?)(\/?)>$"#).exec(text, 0) else { continue };
        let (Some(name), attributes) = (tag.get(2), tag.get(3).unwrap_or_default()) else { continue };
        let lower = &*name.to_lowercase();
        if tag.get(1) == Some("/") {
            close(&mut open, &mut loops, |frame| frame.name.is_some_and(|open| open.eq_ignore_ascii_case(name)));
            continue;
        }
        let is_loop = (dialect.is_loop)(attributes);
        let is_component = is_component_tag(name);
        let control = interactive_html(lower).filter(|_| is_component || (dialect.has_binding)(attributes));
        let node = (is_component || control.is_some()).then(|| {
            let listeners = dialect.listeners.filter(|_| is_component).map(|listeners| listeners(attributes)).unwrap_or_default();
            let node = TemplateNode {
                name: if is_component { to_pascal_case(name).into_owned() } else { lower.to_string() }.into(),
                props: texts((dialect.props)(attributes)),
                listeners: texts(listeners),
                line: lines.line(start + token.start()),
                repeated: is_loop || loops > 0,
                children: Vec::new(),
                element: control.filter(|_| !is_component),
            };
            nodes.push((node, open.iter().rev().find_map(|frame| frame.node)));
            nodes.len() - 1
        });
        if tag.get(4) != Some("/") && !VOID_ELEMENTS.contains(&lower) {
            open.push(Frame::inside(&open, Some(name), node, is_loop));
            loops += usize::from(is_loop);
        }
    }
    nested(nodes)
}

fn texts<'n>(names: Vec<String>) -> Vec<Text<'n>> {
    names.into_iter().map(Text::Owned).collect()
}

/// Closes the nearest one that is asked for, and all that is still open in it.
fn close(open: &mut Vec<Frame>, loops: &mut usize, is_it: impl Fn(&Frame) -> bool) {
    if let Some(at) = open.iter().rposition(is_it) {
        *loops -= open.drain(at..).filter(|frame| frame.is_loop).count();
    }
}

/// Each node in its parent, which stands before it. From the last to the first, so that a node has all of its own when it is
/// given to the one above.
pub fn nested<'n>(mut nodes: Vec<(TemplateNode<'n>, Option<usize>)>) -> Vec<TemplateNode<'n>> {
    let mut roots = Vec::new();
    while let Some((mut node, above)) = nodes.pop() {
        node.children.reverse();
        match above {
            Some(above) => nodes[above].0.children.push(node),
            None => roots.push(node),
        }
    }
    roots.reverse();
    roots
}

/// The components of a tree, each where it is first: elements of HTML are none.
// port: src/parsers/template-tree.ts#flattenTemplateComponents@47c1d21522c0
pub fn flatten_template_components<'n, 't>(nodes: &'n [TemplateNode<'t>]) -> Vec<&'n TemplateNode<'t>> {
    let mut seen = lookup::LookupSet::default();
    let mut out = Vec::new();
    let mut open: Vec<&TemplateNode> = nodes.iter().rev().collect();
    while let Some(node) = open.pop() {
        if node.element.is_none() && seen.insert(&*node.name) {
            out.push(node);
        }
        open.extend(node.children.iter().rev());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: Dialect = Dialect {
        is_loop: |attributes| attributes.contains("each"),
        has_binding: |attributes| attributes.contains("on"),
        props: |_| Vec::new(),
        listeners: None,
        has_blocks: true,
    };

    fn shape(template: &str) -> String {
        fn write(nodes: &[TemplateNode], out: &mut String) {
            for node in nodes {
                out.push_str(&format!("{}{}:{}", node.name, if node.repeated { "*" } else { "" }, node.line));
                if !node.children.is_empty() {
                    out.push('(');
                    write(&node.children, out);
                    out.push(')');
                }
                out.push(' ');
            }
        }
        let mut out = String::new();
        write(&build_html_template_tree(template, 0, &LineStarts::of(template), &PLAIN), &mut out);
        out.trim_end().to_string()
    }

    #[test]
    fn a_component_stands_in_the_nearest_one() {
        assert_eq!(shape("<Club><div><Kit/>\n<button on>x</button></div></Club><Away>"), "Club:1(Kit:1 button:2 ) Away:2");
        assert_eq!(shape("<Club><Kit></CLUB><Goal/>"), "Club:1(Kit:1 ) Goal:1");
        assert_eq!(shape("<Club a={() => 1} b=\"x>y\"><!-- <Kit/> --></Club></p>"), "Club:1");
    }

    #[test]
    fn what_is_in_a_loop_is_there_again_and_again() {
        assert_eq!(shape("{#each clubs as club}<Kit/>{#each a as b}<Goal>{/each}<Away/>{/each}<Home/>{/each}"), "Kit*:1 Goal*:1 Away*:1 Home:1");
        assert_eq!(shape("<div each><Kit/><p each></div><Home/>"), "Kit*:1 Home:1");
    }

    #[test]
    fn a_name_says_whether_a_tag_is_a_component() {
        let are = ["Club", "Header", "club-card", "clubCard", "Ui.card"].map(is_component_tag);
        assert_eq!(are, [true; 5]);
        let none = ["header", "Transition", "ng-content", "linearGradient", "club", "keep-alive"].map(is_component_tag);
        assert_eq!(none, [false; 6]);
        assert_eq!([to_pascal_case("club-card"), to_pascal_case("kit"), to_pascal_case("a--b")], ["ClubCard", "kit", "AB"]);
        assert_eq!(["A", "club-card", "div"].map(resolve_interactive_element_kind), ["link", "custom", "button"]);
    }

    #[test]
    fn each_component_is_listed_once() {
        let template = "<Club><Kit/><button on/></Club><Kit/><Goal/>";
        let tree = build_html_template_tree(template, 0, &LineStarts::of(template), &PLAIN);
        assert_eq!(flatten_template_components(&tree).iter().map(|node| &*node.name).collect::<Vec<_>>(), ["Club", "Kit", "Goal"]);
    }

    #[test]
    fn what_stands_too_deep_is_held_by_the_last_that_holds_others() {
        let depth = |count: usize| {
            let template = "<Club>".repeat(count);
            let mut tree = build_html_template_tree(&template, 0, &LineStarts::of(&template), &PLAIN);
            assert_eq!(flatten_template_components(&tree).len(), 1);
            let (mut depth, mut nodes) = (0, 0);
            while let Some(node) = tree.pop() {
                nodes += 1 + tree.len();
                (tree, depth) = (node.children, depth + 1);
            }
            (depth, nodes)
        };
        assert_eq!(depth(90), (90, 90));
        assert_eq!(depth(91), (91, 91));
        assert_eq!(depth(20_000), (91, 20_000));
    }
}
