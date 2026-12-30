use file_tree::{Names, Node, Tree};

use crate::GRAMMAR;

fn read(text: &str) -> Tree<'_> {
    file_tree::read(GRAMMAR, text).unwrap()
}

/// The named nodes of a tree, each as its kind and its text.
fn named<'t>(names: &'t Names, tree: &'t Tree) -> Vec<(&'t str, &'t str)> {
    tree.nodes().filter(|node| node.is_named()).map(|node| (names.kind_name(node.kind()), node.text())).collect()
}

fn first<'t>(tree: &'t Tree, kind: u16) -> Node<'t> {
    tree.nodes().find(|node| node.kind() == kind).expect("there is one")
}

#[test]
fn a_script_is_a_tree() {
    let tree = read("kickoff() {\n  echo \"$club\"\n}\n");
    let expected = [
        ("program", "kickoff() {\n  echo \"$club\"\n}\n"),
        ("function_definition", "kickoff() {\n  echo \"$club\"\n}"),
        ("word", "kickoff"),
        ("compound_statement", "{\n  echo \"$club\"\n}"),
        ("command", "echo \"$club\""),
        ("command_name", "echo"),
        ("word", "echo"),
        ("string", "\"$club\""),
        ("simple_expansion", "$club"),
        ("variable_name", "club"),
    ];
    assert_eq!(named(&Names::of(GRAMMAR), &tree), expected);
    assert!(!tree.has_error());
}

#[test]
fn a_node_knows_what_is_around_it() {
    let names = Names::of(GRAMMAR);
    let (function, command) = (names.kind("function_definition").unwrap(), names.kind("command").unwrap());
    let (body, name, argument) = (names.field("body").unwrap(), names.field("name").unwrap(), names.field("argument").unwrap());
    let tree = read("# club\nkickoff() {\n  pass far \\\n    left\n}\nwhistle\n");
    let kickoff = first(&tree, function);
    assert_eq!((kickoff.row(), kickoff.end_row()), (1, 4));
    assert_eq!(kickoff.child(name).unwrap().text(), "kickoff");
    let pass = first(&tree, command);
    assert_eq!((pass.row(), pass.end_row()), (2, 3));
    assert!(pass.parent() == kickoff.child(body));
    assert_eq!(pass.children().filter(|child| child.field() == argument).map(Node::text).collect::<Vec<_>>(), ["far", "left"]);
    assert_eq!(kickoff.and_below().filter(|node| node.kind() == command).map(Node::text).collect::<Vec<_>>(), ["pass far \\\n    left"]);
    assert_eq!(tree.root().named_children().map(Node::text).last(), Some("whistle"));
    assert!(tree.root().parent().is_none());
}

#[test]
fn a_position_is_a_byte_of_the_text_in_either_encoding() {
    let names = Names::of(GRAMMAR);
    let word = names.kind("word").unwrap();
    let words = |text: &str| {
        let tree = read(text);
        let words = tree.nodes().filter(|node| node.kind() == word).map(|node| node.text().to_string()).collect::<Vec<_>>();
        (tree.has_error(), words)
    };
    let clubs = ["echo", "k\u{f6}ln", "\u{26bd}", "\u{1f3df}", "goal"].map(str::to_string).to_vec();
    assert_eq!(words("echo k\u{f6}ln \u{26bd} \u{1f3df} goal\n"), (false, clubs.clone()));
    assert_eq!(words("echo k\u{f6}ln \u{26bd} \u{1f3df} goal\n)\n"), (true, clubs));
}

#[test]
fn a_walk_begins_at_a_line_and_passes_a_node() {
    let names = Names::of(GRAMMAR);
    let (function, name) = (names.kind("function_definition").unwrap(), names.kind("command_name").unwrap());
    let tree = read("warm_up\nkickoff() {\n  pass\n}\nwhistle\n");
    let names_from = |row, passes: bool| {
        let mut walk = tree.nodes_from(row);
        let mut names = Vec::new();
        while let Some(node) = walk.next() {
            if node.kind() == name {
                names.push(node.text());
            } else if passes && node.kind() == function {
                walk.pass(node);
            }
        }
        names
    };
    assert_eq!(names_from(0, false), ["warm_up", "pass", "whistle"]);
    assert_eq!(names_from(1, false), ["pass", "whistle"]);
    assert_eq!(names_from(1, true), ["whistle"]);
    assert!(names_from(9, false).is_empty());
    let kickoff = first(&tree, function);
    let below: Vec<usize> = kickoff.and_below().map(Node::index).collect();
    assert_eq!(below, (kickoff.index()..kickoff.end_index()).collect::<Vec<_>>());
}

#[test]
fn the_kinds_of_a_grammar_are_those_of_its_nodes() {
    let names = Names::of(GRAMMAR);
    let of = |name: &str, named: bool| names.kinds().filter(|kind| (kind.1, kind.2) == (name, named)).map(|kind| kind.0).collect::<Vec<_>>();
    assert!(of("command", true).contains(&names.kind("command").unwrap()));
    assert!(!of("&&", false).is_empty() && of("&&", true).is_empty());
}

/// Read as UTF-8, this text has the expansion in an error of its own and no comma.
#[test]
fn a_text_with_an_error_has_the_tree_of_the_other_side() {
    let names = Names::of(GRAMMAR);
    let tree = read("((${#\tkit}c=\n");
    let kinds: Vec<_> = tree.nodes().filter(|node| node.is_named()).map(|node| names.kind_name(node.kind())).collect();
    assert_eq!(kinds, ["program", "ERROR", "expansion", "variable_name", "variable_name"]);
    let missing: Vec<_> = tree.nodes().filter(|node| node.is_missing()).map(|node| names.kind_name(node.kind())).collect();
    assert_eq!(missing, [","]);
}

#[test]
fn what_the_text_lacks_is_missing() {
    let names = Names::of(GRAMMAR);
    let tree = read("if whistle; then\n  kickoff\n");
    assert!(tree.has_error());
    let missing: Vec<_> = tree.nodes().filter(|node| node.is_missing()).map(|node| (names.kind_name(node.kind()), node.text(), node.start())).collect();
    assert_eq!(missing, [("fi", "", 27)]);
}

#[test]
fn a_text_can_be_empty() {
    let tree = read("");
    assert_eq!((tree.nodes().count(), tree.root().children().count()), (1, 0));
}

mod renamed {
    file_tree::kinds! { crate::GRAMMAR; kinds: kick = "word", command; fields: name; }
}

mod unknown {
    file_tree::kinds! { crate::GRAMMAR; kinds: command, penalty; fields: ; }
}

#[test]
fn a_kind_can_have_a_name_of_its_own_here() {
    let (names, kinds) = (Names::of(GRAMMAR), renamed::kinds());
    assert_eq!((Some(kinds.kick), Some(kinds.command), Some(kinds.name)), (names.kind("word"), names.kind("command"), names.field("name")));
}

#[test]
#[should_panic(expected = "the grammar has no penalty")]
fn a_kind_that_the_grammar_has_not_stops() {
    let kinds = unknown::kinds();
    unreachable!("{} {}", kinds.command, kinds.penalty);
}
