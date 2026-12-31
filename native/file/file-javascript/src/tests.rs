use file_core::{read as read_file, Answer, File, FrameworkHints};
use file_tree::{Names, Node, Tree};

use crate::{family, read, Grammar, LANGUAGES};

const ALL: [Grammar; 3] = [Grammar::Tsx, Grammar::TypeScript, Grammar::JavaScript];

fn tree(grammar: Grammar, text: &str) -> Tree<'_> {
    read(grammar, text).expect("there is a tree")
}

/// The first node of a kind, by the one number it has.
fn first<'t>(tree: &'t Tree<'t>, kind: &str) -> Option<Node<'t>> {
    let kind = family().names().kind(kind);
    tree.nodes().find(|node| Some(node.kind()) == kind)
}

#[test]
fn the_ending_of_the_file_and_the_language_of_the_text_choose_the_grammar() {
    let of = |language, path| Grammar::of(language, path);
    assert_eq!(of("typescript", "club/match.ts"), Grammar::TypeScript);
    assert_eq!(of("typescript", "club/match.tsx"), Grammar::Tsx);
    assert_eq!(of("typescript", "club/match.jsx"), Grammar::Tsx);
    assert_eq!(of("typescript", "club/Match.vue"), Grammar::TypeScript);
    assert_eq!(of("typescript", ""), Grammar::TypeScript);
    assert_eq!(of("javascript", "club/match.jsx"), Grammar::JavaScript);
    assert_eq!(of("javascript", "club/Match.vue"), Grammar::JavaScript);
}

/// A number stands for one name in every grammar: what is read of a tree does not ask which grammar made it.
#[test]
fn the_three_grammars_have_one_numbering() {
    let text = "if (kit[name]) { away = { kit: `${name}!`, run: () => 4 }; } else for (const club of clubs) rename(club.kit, name);";
    let shape = |grammar| tree(grammar, text).nodes().map(|node| (node.kind(), node.field(), node.start(), node.end())).collect::<Vec<_>>();
    let tsx = shape(Grammar::Tsx);
    assert_eq!(shape(Grammar::TypeScript), tsx);
    assert_eq!(shape(Grammar::JavaScript), tsx);
}

/// What only one grammar has stands behind the numbers of the first.
#[test]
fn a_name_of_one_grammar_has_a_number_too() {
    let names = family().names();
    let club = tree(Grammar::TypeScript, "const club = <Club>found;");
    let cast = first(&club, "type_assertion").expect("TypeScript has it");
    assert_eq!((cast.text(), names.kind_name(cast.kind())), ("<Club>found", "type_assertion"));
    let garage = tree(Grammar::JavaScript, "class Garage { #cars = 4; }");
    let field = first(&garage, "field_definition").expect("JavaScript has it");
    assert_eq!(field.text(), "#cars = 4");
    let tag = tree(Grammar::JavaScript, "const club = <league.Club />;");
    let name = first(&tag, "jsx_self_closing_element").and_then(|tag| tag.child(names.field("name")?)).expect("the tag has a name");
    assert_eq!(name.text(), "league.Club");
    assert!(names.kinds().any(|(kind, name, is_named)| (kind, name, is_named) == (field.kind(), "field_definition", true)));
    assert_eq!((names.kind("goal"), names.field("goal"), names.kind_name(9_999), names.field_name(9_999)), (None, None, "", ""));
    let member = names.field("member").expect("only JavaScript has it");
    assert_eq!(names.field_name(member), "member");
}

#[test]
fn kinds_are_asked_of_all_three_at_once() {
    file_tree::kinds! { family(); kinds: jsx_element, type_assertion, using_declaration; fields: body, member; }
    let kinds = kinds();
    let names = Names::of(family());
    assert_eq!(names.kind("jsx_element"), Some(kinds.jsx_element));
    assert_eq!(names.kind("using_declaration"), Some(kinds.using_declaration));
    assert_eq!(names.kind("type_assertion"), Some(kinds.type_assertion));
    assert_eq!((names.field("body"), names.field("member")), (Some(kinds.body), Some(kinds.member)));
}

/// `<Club>` opens an element in one grammar and says a type in the other.
#[test]
fn jsx_is_read_by_the_grammars_that_have_it() {
    let text = "const page = <Club>é ⚽ {name}</Club>;";
    for grammar in [Grammar::Tsx, Grammar::JavaScript] {
        let tree = tree(grammar, text);
        assert!(!tree.has_error());
        assert_eq!(first(&tree, "jsx_element").expect("an element").text(), "<Club>é ⚽ {name}</Club>");
    }
    assert!(tree(Grammar::TypeScript, text).has_error());
}

/// A text with an error is read as UTF-16; its positions are bytes of the text all the same.
#[test]
fn positions_are_bytes_of_the_text() {
    for grammar in ALL {
        for text in ["const kit = \"é⚽🏟\", away = `🏟${kit}é`;\nrun(away);\n", "const kit = \"é⚽🏟\", away = `🏟${kit}é`;\n)] }\nrun(away);\n"]
        {
            let tree = tree(grammar, text);
            assert_eq!(tree.has_error(), text.contains(")] }"));
            assert_eq!(first(&tree, "template_string").expect("a template").text(), "`🏟${kit}é`");
            let call = first(&tree, "call_expression").expect("a call");
            assert_eq!((call.text(), call.row()), ("run(away)", text.lines().count() - 1));
        }
    }
}

/// A line end stands for the semicolon that is not there: it has no length and is no error.
#[test]
fn a_statement_may_end_without_its_semicolon() {
    for grammar in ALL {
        let tree = tree(grammar, "let goals = 1\nlet cards = 2\ngoals\n++cards");
        assert!(!tree.has_error());
        assert_eq!(tree.root().children().count(), 4);
    }
}

#[test]
fn every_text_has_a_tree() {
    let deep = "[".repeat(20_000);
    for grammar in ALL {
        for text in ["", "\u{feff}goal();", "\0", "}}}}", "`${`${`", deep.as_str()] {
            assert_eq!(tree(grammar, text).root().parent().map(Node::index), None);
        }
    }
}

/// The module has no facts to give, so a file goes to TypeScript.
#[test]
fn a_file_is_left_to_typescript() {
    for (name, spec) in LANGUAGES {
        let file = File { text: "goal();", path: "club/match.ts", language: name, ..File::default() };
        assert!(matches!(read_file(&file, spec, &FrameworkHints::default()), Answer::Failed(_)), "{name}");
    }
}
