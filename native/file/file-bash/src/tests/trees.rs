use file_tree::{Node, Reader, Tree};

use crate::GRAMMAR;

fn reader() -> Reader {
    Reader::new(GRAMMAR).expect("the runtime knows the grammar's version")
}

/// The named nodes of a tree, each as its kind and its text.
fn named<'t>(reader: &'t Reader, tree: &'t Tree) -> Vec<(&'t str, &'t str)> {
    tree.nodes().filter(|node| node.is_named()).map(|node| (reader.kind_name(node.kind()), node.text())).collect()
}

fn first<'t>(tree: &'t Tree, kind: u16) -> Node<'t> {
    tree.nodes().find(|node| node.kind() == kind).expect("there is one")
}

#[test]
fn a_script_is_a_tree() {
    let mut reader = reader();
    let tree = reader.read("kickoff() {\n  echo \"$club\"\n}\n").unwrap();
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
    assert_eq!(named(&reader, &tree), expected);
    assert!(!tree.has_error());
}

#[test]
fn a_node_knows_what_is_around_it() {
    let mut reader = reader();
    let (function, command) = (reader.kind("function_definition").unwrap(), reader.kind("command").unwrap());
    let (body, name, argument) = (reader.field("body").unwrap(), reader.field("name").unwrap(), reader.field("argument").unwrap());
    let tree = reader.read("# club\nkickoff() {\n  pass far \\\n    left\n}\nwhistle\n").unwrap();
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
    let mut reader = reader();
    let word = reader.kind("word").unwrap();
    let words = |reader: &mut Reader, text: &str| {
        let tree = reader.read(text).unwrap();
        let words = tree.nodes().filter(|node| node.kind() == word).map(|node| node.text().to_string()).collect::<Vec<_>>();
        (tree.has_error(), words)
    };
    let clubs = ["echo", "k\u{f6}ln", "\u{26bd}", "\u{1f3df}", "goal"].map(str::to_string).to_vec();
    assert_eq!(words(&mut reader, "echo k\u{f6}ln \u{26bd} \u{1f3df} goal\n"), (false, clubs.clone()));
    assert_eq!(words(&mut reader, "echo k\u{f6}ln \u{26bd} \u{1f3df} goal\n)\n"), (true, clubs));
}

#[test]
fn a_walk_begins_at_a_line_and_passes_a_node() {
    let mut reader = reader();
    let (function, name) = (reader.kind("function_definition").unwrap(), reader.kind("command_name").unwrap());
    let tree = reader.read("warm_up\nkickoff() {\n  pass\n}\nwhistle\n").unwrap();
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
    let reader = reader();
    let of = |name: &str, named: bool| reader.kinds().filter(|kind| (kind.1, kind.2) == (name, named)).map(|kind| kind.0).collect::<Vec<_>>();
    assert!(of("command", true).contains(&reader.kind("command").unwrap()));
    assert!(!of("&&", false).is_empty() && of("&&", true).is_empty());
}

/// Read as UTF-8, this text has the expansion in an error of its own and no comma.
#[test]
fn a_text_with_an_error_has_the_tree_of_the_other_side() {
    let mut reader = reader();
    let tree = reader.read("((${#\tkit}c=\n").unwrap();
    let kinds: Vec<_> = tree.nodes().filter(|node| node.is_named()).map(|node| reader.kind_name(node.kind())).collect();
    assert_eq!(kinds, ["program", "ERROR", "expansion", "variable_name", "variable_name"]);
    let missing: Vec<_> = tree.nodes().filter(|node| node.is_missing()).map(|node| reader.kind_name(node.kind())).collect();
    assert_eq!(missing, [","]);
}

#[test]
fn what_the_text_lacks_is_missing() {
    let mut reader = reader();
    let tree = reader.read("if whistle; then\n  kickoff\n").unwrap();
    assert!(tree.has_error());
    let missing: Vec<_> = tree.nodes().filter(|node| node.is_missing()).map(|node| (reader.kind_name(node.kind()), node.text(), node.start())).collect();
    assert_eq!(missing, [("fi", "", 27)]);
}

#[test]
fn a_text_can_be_empty() {
    let mut reader = reader();
    let tree = reader.read("").unwrap();
    assert_eq!((tree.nodes().count(), tree.root().children().count()), (1, 0));
}
