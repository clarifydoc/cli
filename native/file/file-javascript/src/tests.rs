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

/// The children by their numbers and the nodes beside one, as the runtime counts them.
#[test]
fn a_node_knows_its_neighbours() {
    for grammar in ALL {
        let tree = tree(grammar, "play(home, away);");
        let arguments = first(&tree, "arguments").expect("the arguments");
        let texts = |nodes: &[Option<Node>]| nodes.iter().map(|node| node.map(|node| node.text().to_string())).collect::<Vec<_>>();
        let some = |text: &str| Some(text.to_string());
        assert_eq!((arguments.child_count(), arguments.named_child_count()), (5, 2));
        assert_eq!(texts(&[arguments.child_at(0), arguments.child_at(1), arguments.child_at(5)]), [some("("), some("home"), None]);
        assert_eq!(texts(&[arguments.named_child_at(1), arguments.named_child_at(2), arguments.last_child()]), [some("away"), None, some(")")]);
        let home = arguments.named_child_at(0).expect("the first argument");
        let away = arguments.named_child_at(1).expect("the second argument");
        assert_eq!(texts(&[home.next_sibling(), home.next_named_sibling(), away.next_named_sibling()]), [some(","), some("away"), None]);
        assert_eq!(texts(&[away.previous_sibling(), away.previous_named_sibling(), home.previous_named_sibling()]), [some(","), some("home"), None]);
        assert_eq!(texts(&[arguments.previous_sibling(), arguments.child_at(0).and_then(Node::previous_sibling)]), [some("play"), None]);
        assert_eq!(home.behind().map(Node::text).collect::<Vec<_>>(), [",", "away", ")"]);
        assert_eq!(tree.root().next_sibling().map(Node::index), None);
        assert_eq!(tree.root().previous_sibling().map(Node::index), None);
        assert_eq!(tree.node(away.index()).text(), "away");
        let names = family().names();
        let around: Vec<_> = away.ancestors().map(|node| names.kind_name(node.kind())).collect();
        assert_eq!(around, ["arguments", "call_expression", "expression_statement", "program"]);
    }
}

/// The node before one may have a tree of its own below it.
#[test]
fn the_node_before_is_the_one_beside() {
    let tree = tree(Grammar::JavaScript, "const club = { kit: [1, { away: 2 }] }, goals = 4;");
    let goals = tree.nodes().filter(|node| node.text() == "goals = 4").last().expect("the second name");
    assert_eq!(goals.previous_named_sibling().expect("the first name").text(), "club = { kit: [1, { away: 2 }] }");
}

/// A semicolon that is not there stands where the statement ends. It is a child, and the runtime passes over it on the way to
/// the next one only.
#[test]
fn an_empty_node_is_not_the_next_one() {
    file_tree::kinds! { family(); kinds: lexical_declaration, variable_declarator; fields: name; }
    let tree = tree(Grammar::TypeScript, "let goals = 1\nlet cards = 2");
    let kinds = kinds();
    let declared: Vec<_> = tree.root().of_kinds(&[kinds.lexical_declaration]).collect();
    assert_eq!(declared.len(), 2);
    let goals = declared[0].children_of(0).find(|node| node.kind() == kinds.variable_declarator).expect("the name");
    let end = declared[0].last_child().expect("a last child");
    if end != goals {
        assert_eq!((end.start(), end.end()), (goals.end(), goals.end()));
        assert!(end.previous_sibling() == Some(goals));
    }
    assert!(goals.next_sibling().is_none());
    assert_eq!(tree.root().of_kinds(&[kinds.lexical_declaration, kinds.variable_declarator]).count(), 4);
    assert_eq!(goals.children_of(kinds.name).map(Node::text).collect::<Vec<_>>(), ["goals"]);
}

fn json(file: &File) -> Answer {
    let (_, spec) = LANGUAGES.into_iter().find(|(name, _)| *name == file.language).expect("the language");
    read_file(file, spec, &FrameworkHints::default())
}

/// A file with nothing in it that is read has every list that an analysis has, and says what it is.
#[test]
fn a_file_has_its_frame() {
    for language in ["typescript", "javascript"] {
        let file = File { text: "\n)\n", path: "club/match.ts", language, project: "club", ..File::default() };
        let Answer::Json(json) = json(&file) else { panic!("it is read") };
        let lists = r#""imports":[],"exports":[],"functions":[],"classes":[],"routes":[],"dataSources":[],"dataMutations":[],"subComponents":[],"interactiveElements":[],"templateTree":[],"events":[],"screens":[]"#;
        let head = format!(r#"{{"filePath":"club/match.ts","language":"{language}","frameworks":[],"projectId":"club",{lists},"lineCount":2,"parseErrors":{{"#);
        assert!(json.starts_with(&head), "{json}");
        assert!(json.ends_with(r#""ratio":0.333}}"#), "{json}");
    }
}

/// A component file is one of its framework, whether it loads it or not, and that once.
#[test]
fn a_component_file_is_one_of_its_framework() {
    let hints = FrameworkHints::read("svelte\tsvelte\n").expect("they are read");
    let of = |path| match read_file(&File { text: "<p></p>\n", path, language: "typescript", ..File::default() }, LANGUAGES[0].1, &hints) {
        Answer::Json(json) => json[json.find("\"frameworks\"").unwrap()..json.find(",\"projectId\"").unwrap()].to_string(),
        other => panic!("{other:?}"),
    };
    assert_eq!(of("club/Match.vue"), r#""frameworks":["vue"]"#);
    assert_eq!(of("club/Match.svelte"), r#""frameworks":["svelte"]"#);
    assert_eq!(of("club/match.ts"), r#""frameworks":[]"#);
}

/// The first line of a file says where it runs.
#[test]
fn a_directive_is_a_source() {
    let file = File { text: "'use client';\n", path: "club/match.js", language: "javascript", ..File::default() };
    let Answer::Json(json) = json(&file) else { panic!("it is read") };
    assert!(
        json.contains(r#""dataSources":[{"kind":"prop","name":"use client","target":"React Server Component: client boundary","calls":[],"line":1}]"#),
        "{json}"
    );
}

/// Every step is asked, whatever words of the frameworks stand in the text.
#[test]
fn all_words_are_looked_for() {
    let text = "import { cup } from \"./cup\";\nexport const kit = { path: 1 };\n// @Controller @UseGuards @Roles extends useGlobalGuards APP_GUARD\n// useGlobalInterceptors APP_INTERCEPTOR httpRouter createRoute( Object.entries(\n";
    for path in ["convex/kit.ts", "club/kit.test.ts"] {
        let file = File { text, path, language: "typescript", ..File::default() };
        assert!(matches!(json(&file), Answer::Json(_)), "{path}");
    }
}

#[test]
fn a_page_of_astro_is_read_as_its_code_and_its_markup() {
    let text = "---\nimport Kit from './Kit.astro';\n---\n<Kit src={crest(club)} /><a href=\"/clubs\">Clubs</a>";
    let file = File { text, path: "club/match.astro", language: "typescript", ..File::default() };
    let Answer::Json(json) = json(&file) else { panic!("it is read") };
    for part in ["\"frameworks\":[\"astro\"]", "\"name\":\"crest\"", "\"importSource\":\"./Kit.astro\"", "\"name\":\"GET /clubs\"", "\"caption\":\"Clubs\""] {
        assert!(json.contains(part), "{part} in {json}");
    }
}

mod of_one_file {
    use file_core::File;

    use super::tree;
    use crate::index::Index;
    use crate::Grammar;

    file_tree::kinds! { crate::family(); kinds: arrow_function, call_expression, class_declaration, statement_block, string; fields: body; }

    const TEXT: &str = "const kit = \"é⚽\"; kick(kit);\nplay(() => { kick(\"🏟\"); });\n";

    #[test]
    fn the_nodes_of_a_kind_stand_in_the_order_of_the_text() {
        let (tree, file, kinds) = (tree(Grammar::TypeScript, TEXT), File::default(), kinds());
        let index = Index::new(&file, &tree, "typescript", false);
        let texts = |kind| index.of(kind).map(|node| node.text()).collect::<Vec<_>>();
        assert_eq!(texts(kinds.call_expression), ["kick(kit)", "play(() => { kick(\"🏟\"); })", "kick(\"🏟\")"]);
        assert_eq!((index.of(kinds.string).len(), index.has(kinds.class_declaration), index.has(u16::MAX)), (2, false, false));
        let all: Vec<_> = index.of_kinds(&[kinds.string, kinds.call_expression, kinds.string]).iter().map(|node| node.kind() == kinds.string).collect();
        assert_eq!(all, [true, false, false, false, true]);
        let body = index.of(kinds.arrow_function).next().and_then(|function| function.child(kinds.body)).expect("a body");
        assert_eq!(index.below(body, kinds.call_expression).map(|node| node.text()).collect::<Vec<_>>(), ["kick(\"🏟\")"]);
        assert_eq!(index.below(body, kinds.statement_block).count(), 1);
    }

    /// A place is a byte, a position a unit of UTF-16.
    #[test]
    fn a_node_has_its_line_and_its_columns() {
        let (tree, file, kinds) = (tree(Grammar::TypeScript, TEXT), File::default(), kinds());
        let index = Index::new(&file, &tree, "typescript", false);
        let place = |node| (index.line(node), index.column(node), index.end_line(node), index.end_column(node));
        let calls: Vec<_> = index.of(kinds.call_expression).map(place).collect();
        assert_eq!(calls, [(1, 18, 1, 27), (2, 0, 2, 27), (2, 13, 2, 23)]);
        let units = |at: usize| TEXT[..at].encode_utf16().count() as u32;
        for at in (0..=TEXT.len()).filter(|at| TEXT.is_char_boundary(*at)) {
            assert_eq!(index.position(at), units(at), "{at}");
            assert_eq!(index.line_of(at) as usize, TEXT[..at].matches('\n').count() + 1, "{at}");
        }
        assert_eq!((index.line_start(0), index.line_start(1), index.line_start(2), index.line_start(9)), (None, Some(0), TEXT.find("play"), None));
    }

    #[test]
    fn a_table_is_made_once() {
        let (tree, file) = (tree(Grammar::JavaScript, "class Club {}"), File::default());
        let index = Index::new(&file, &tree, "javascript", false);
        assert!(std::ptr::eq(index.local_classes(), index.local_classes()));
    }
}
