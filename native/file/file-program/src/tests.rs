//! Whole files in a language made for these tests: `play name(params) {` is a function, `squad Name {` a type, and the last
//! line can hold the tree of the file, as `// tree {…}`.

use std::borrow::Cow;
use std::ops::Range;
use std::sync::LazyLock;

use file_core::docs::{DocComments, C_STYLE_DOCS};
use file_core::{Answer, Facts, File, FrameworkHints, Spec};
use js_regex::{built, JsRegex};
use model::Writer;

use crate::{
    adopt_made, read, Blocks, Call, CallLine, Class, Declared, Draft, Forms, FoundCall, Function, Head, Import, Labels, Language, Lexicon, Param, Program,
    Quoted, Receiver, Texts,
};

pub(crate) struct Pitch;

pub(crate) struct Reading<'t> {
    texts: Texts<'t>,
    forms: &'t Forms<'t>,
}

static CHAINS: LazyLock<[JsRegex; 3]> = LazyLock::new(|| {
    [1, 2, 3].map(|steps| JsRegex::new(&format!(r"(?<![\w.])(\w+){}\s*\(", r"\s*\((?:[^()]|\([^()]*\))*\)\.(\w+)".repeat(steps)), "g").expect("a pattern"))
});

/// `@[home]`, alone on its line but for a comment.
fn attribute(line: &str) -> Option<&str> {
    built!(JsRegex::new(r"^\s*@\[(.*)\]\s*(?:\/\/[^\]]*)?$", "")).exec(line, 0)?.get(1)
}

impl Language for Pitch {
    const GRAMMAR: &'static str = "pitch";
    const LEXICON: Lexicon = Lexicon {
        line_comment: "//",
        block_comment: ("/*", "*/"),
        nests: false,
        strings: &[Quoted { quote: b'"', escapes: true, multiline: false }],
        raw_string: None,
    };
    const DOCS: &'static DocComments = &C_STYLE_DOCS;
    const PREDECLARED: &'static [&'static str] = &["append"];
    const VALUE_PATHS: bool = false;
    const IMPORTS_BIND_NAMES: bool = false;
    const CONDITIONALS: bool = false;
    const WRAPPERS: &'static [&'static str] = &["Kit"];
    const FOLLOWS_IMPORTS: bool = true;
    const TYPED_LITERALS: bool = true;
    const BLOCKS: Blocks = Blocks { statements: &[], quotes: b"\"", character_literals: false, multiline_strings: false, labels: Labels::Words };
    const ATTRIBUTE: Option<fn(&str) -> Option<&str>> = Some(attribute);
    type Reading<'t> = Reading<'t>;

    /// What stands between two `~` is not read.
    fn source(text: &str) -> Cow<'_, str> {
        match text.split_once('~').and_then(|(before, rest)| Some((before, rest.split_once('~')?))) {
            Some((before, (hidden, behind))) => format!("{before} {} {behind}", crate::blanked_text(hidden)).into(),
            None => text.into(),
        }
    }

    fn parse(text: &str) -> Option<String> {
        text.split_once("// tree ").map(|(_, tree)| tree.to_string())
    }

    fn call_code(line: &mut [u8]) {
        crate::cover_word(line, "play", b' ');
    }

    fn chains() -> [&'static JsRegex; 3] {
        CHAINS.each_ref()
    }

    fn chain_head(written: &str) -> Cow<'_, str> {
        written.strip_prefix("the_").unwrap_or(written).into()
    }

    /// `league::Club::kick(` is a call of a type, `league::kick(` one of a module, and `::kick(` alone is no call.
    fn own_calls<'t>(line: CallLine<'t, '_>, add: &mut dyn FnMut(Range<usize>, FoundCall<'t>)) {
        for found in built!(JsRegex::new(r"\b((?:\w+::)*)(\w+)::(\w+)\(", "g")).match_all(line.code) {
            let part = |group| found.span(group).map_or("", |span| &line.text[span]);
            let (owner, leaf) = (part(2), part(3));
            let call = if owner.starts_with(|c: char| c.is_ascii_uppercase()) {
                let receiver = Receiver { of: Some([part(1), owner].concat().into()), ..Receiver::default() };
                FoundCall { name: [owner, ".", leaf].concat().into(), leaf: leaf.into(), receiver: Some(receiver.into()), ..FoundCall::default() }
            } else {
                FoundCall { name: [owner, "::", leaf].concat().into(), leaf: leaf.into(), keeps_noise: true, ..FoundCall::default() }
            };
            add(found.range(), call);
        }
    }

    fn claims_leaf(code: &str, at: usize) -> bool {
        code[..at].ends_with("::")
    }

    fn reference(name: &str) -> std::rc::Rc<JsRegex> {
        js_regex::dynamic(&format!(r"&{name}\b"), "").expect("the pattern is one")
    }
}

impl<'t> Reading<'t> {
    fn line(&self, row: usize) -> &'t str {
        self.forms.raw[row].text
    }
}

impl<'t> Program<'t> for Reading<'t> {
    fn new(texts: Texts<'t>, _: &File<'t>) -> Self {
        Reading { texts, forms: texts.forms }
    }

    fn declared(&self, row: usize) -> Option<Declared<'t>> {
        let (before, behind) = self.line(row).split_once("play ")?;
        let name = behind.split_once('(')?.0;
        before.trim().is_empty().then_some(Declared { name, at: before.len() + "play ".len() })
    }

    fn body_column(&self, row: usize, from: usize) -> Option<usize> {
        self.line(row)[from..].find('{').map(|at| from + at + 1)
    }

    fn head(&self, row: usize, _: &str, at: Option<usize>) -> Head<'t> {
        let params = at.and_then(|at| self.line(row)[at..].split_once('(')?.1.split_once(')')).map_or("", |(params, _)| params);
        let param = |text: &'t str| {
            let (name, of) = text.trim().split_once(' ').map_or((text.trim(), None), |(name, of)| (name, Some(of.into())));
            Param { name: name.trim_start_matches('&').into(), of, ..Param::default() }
        };
        Head { params: params.split(',').filter(|text| !text.is_empty()).map(param).collect(), return_type: None, ..Head::default() }
    }

    fn is_exported(&self, _: usize, name: &str) -> bool {
        name.starts_with(|c: char| c.is_ascii_uppercase())
    }

    fn classes(&self, _: &mut Vec<Function<'t>>, _: bool) -> Vec<Class<'t>> {
        let class = |row: usize| {
            let name = self.line(row).strip_prefix("squad ")?.split(' ').next()?;
            Some(Class { name: name.into(), is_exported: true, line: row as u32 + 1, end_line: self.forms.block_end(row) as u32, ..Class::default() })
        };
        (0..self.forms.count()).filter_map(class).collect()
    }

    fn imports(&self) -> Vec<Import<'t>> {
        let import = |row: usize| {
            let (source, names) = self.line(row).strip_prefix("bring ").map(|text| text.split_once(": ").unwrap_or((text, "")))?;
            let specifiers = names.split(' ').filter(|name| !name.is_empty()).map(Cow::from).collect();
            Some(Import { source: source.into(), specifiers, line: row as u32 + 1, ..Import::default() })
        };
        (0..self.forms.count()).filter_map(import).collect()
    }

    fn routes(&self, draft: &mut Draft<'t>, _: &mut Facts) {
        draft.functions.iter_mut().for_each(|function| function.returns_text = Some("routed".into()));
    }

    fn data_sources(&self, _: &Draft<'t>, _: &mut Facts) -> Vec<u32> {
        (1..).zip(&self.forms.raw).filter(|(_, line)| line.text.contains("select")).map(|(line, _)| line).collect()
    }

    /// The calls are settled by now.
    fn settle(&self, draft: &mut Draft<'t>, imports: &[Import<'t>], _: &mut Facts) {
        let targets = draft.members().flat_map(|function| function.calls.iter()).filter(|call| call.facts().target.is_some()).count();
        if !imports.is_empty() && targets > 0 {
            draft.functions.iter_mut().for_each(|function| function.is_async = true);
        }
    }

    fn flags(&self, out: &mut Writer) {
        out.key("flagged").boolean(true);
        if self.texts.is_changed() {
            out.key("read").text(self.texts.text);
            out.key("written").text(self.texts.written.text);
        }
    }
}

fn answer(path: &str, text: &str, renamed: &[(&str, &str)]) -> Result<String, Answer> {
    let file = File { text, path, language: "pitch", project: "root", renamed, ..File::default() };
    read::<Pitch>(&file, &Spec::NONE, &FrameworkHints::read("league/cup\tcup").unwrap())
}

fn analysis(text: &str) -> String {
    answer("club.pitch", text, &[]).unwrap()
}

/// The part of an analysis from a key to the next one of these.
fn part<'j>(json: &'j str, from: &str, to: &str) -> &'j str {
    let json = &json[json.find(&format!("\"{from}\":")).unwrap()..];
    &json[..json.find(&format!(",\"{to}\":")).unwrap()]
}

/// The functions of an analysis: their names and lines, and the names and lines of their calls.
fn told(json: &str) -> Vec<String> {
    let mut told: Vec<String> = Vec::new();
    for record in json.split(r#"{"name":""#).skip(1) {
        let (name, rest) = record.split_once('"').unwrap();
        if rest.starts_with(r#","params""#) {
            told.push(name.to_string());
        } else if rest.starts_with(r#","kind":"internal""#) {
            let line = rest.split_once(r#""line":"#).unwrap().1.split(',').next().unwrap();
            *told.last_mut().unwrap() += &format!(" {name}:{line}");
        }
    }
    told
}

const LINES: &str = "// @generated\nbring league/cup\n\n// Says who won.\nplay Win(club Club, &goal) {\n  club.close(); append(goal)\n}\nsquad Club {\n  play pass(ball Ball) { ball.close(); goal.close(); kick() }\n}\nstart()\n";

#[test]
fn a_file_without_a_tree_is_read_of_its_lines() {
    let json = analysis(LINES);
    assert_eq!(told(&json), ["<setup> start:11", "Win club.close:6", "pass ball.close:9 kick:9"]);
    assert!(json.contains(r#""frontEnd":{"parser":"tree-sitter","grammar":"pitch","fallback":"generated"},"flagged":true,"#), "{json}");
    assert_eq!(part(&json, "exports", "functions"), r#""exports":[{"name":"Win","kind":"function","line":5},{"name":"Club","kind":"class","line":8}]"#);
    assert_eq!(json.matches(r#""doc":"Says who won.""#).count(), 1);
}

#[test]
fn what_a_file_loads_is_said_by_the_name_the_project_has_for_it() {
    let loads = |renamed: &[(&str, &str)]| {
        let json = answer("club.pitch", LINES, renamed).unwrap();
        (part(&json, "source", "specifiers").to_string(), json.contains(r#""rewritten":true"#), json.contains(r#""frameworks":["cup"]"#))
    };
    assert_eq!(loads(&[]), (r#""source":"league/cup""#.into(), false, true));
    assert_eq!(loads(&[("league/cup", "cups/main")]), (r#""source":"cups/main""#.into(), true, false));
}

#[test]
fn a_name_that_is_imported_is_called_in_the_file_it_comes_from() {
    let json = analysis("// @generated\nbring cup: kick Pass goal\nbring league: kick\nbring : shoot\nplay Pass(kit Kit<Club>) {\n  kick(); Pass(); shoot(); append(); kit.close()\n}\n");
    assert_eq!(told(&json), ["Pass Pass:6 shoot:6 kit.close:6"]);
    assert!(json.contains(r#""name":"kick","kind":"cross-file","target":"cup","line":6,"column":2,"confidence":"EXTRACTED""#), "{json}");
    assert!(json.contains(r#""isAsync":true"#), "{json}");
}

#[test]
fn a_method_of_the_lines_has_what_the_tree_says() {
    let call = |name: &'static str| Call::new(name, 1, 0);
    let mut functions: Vec<Function> = ["kick", "goal", "kick"].map(|name| Function::new(name, 3, 9)).into();
    functions[0].calls.push(call("first"));
    functions[2].calls.push(call("last"));
    let method = |name| Function { calls: vec![call("own")].into(), returns_text: Some("own".into()), ..Function::new(name, 3, 4) };
    let mut classes = [Class { methods: vec![method("kick"), method("pass")], ..Class::default() }];
    adopt_made(&mut classes, &mut functions);
    let told = |function: &Function| (function.name.to_string(), function.end_line, function.calls.first().map(|call| call.name.to_string()));
    assert_eq!(classes[0].methods.iter().map(told).collect::<Vec<_>>(), [("kick".into(), 9, Some("last".into())), ("pass".into(), 4, Some("own".into()))]);
    assert!(classes[0].methods.iter().all(|method| method.returns_text.is_some()));
    // The first of the two is still there.
    assert_eq!(functions.iter().map(told).collect::<Vec<_>>(), [("kick".into(), 9, Some("first".into())), ("goal".into(), 9, None)]);
}

#[test]
fn a_tree_says_what_the_functions_and_their_calls_are() {
    let tree = r#"{"f":[{"n":"Win","l":1,"el":3,"c":[{"name":"kick","leafName":"kick","line":2,"column":2}],"p":[{"name":"club.kick","leafName":"kick","line":2,"column":9},{"name":"kick","leafName":"kick","line":2,"column":4}],"v":[{"kind":"copy","from":{"name":"ball"},"to":{"name":"goal"},"line":2}]},{"n":"pass","l":5,"el":5,"c":[]}],"t":[{"name":"start","leafName":"start","line":7,"column":0}],"m":[{"kind":"seed","to":{"name":"cup"},"fn":"Win","line":7}],"e":0}"#;
    let json = analysis(&format!("play Win(ball, &goal) {{\n  other()\n}}\nsquad Club {{\n  play pass(ball) {{}}\n}}\nstart()\n// tree {tree}"));
    // The lines say another call, and it is not asked for.
    assert_eq!(told(&json), ["<setup> start:7", "Win kick:2 club.kick:2", "pass"]);
    assert!(json.contains(r#""name":"club.kick","kind":"internal","target":null,"line":2,"column":9,"passed":"argument""#), "{json}");
    assert!(json.contains(r#""frontEnd":{"parser":"tree-sitter","grammar":"pitch"},"#), "{json}");
    assert_eq!(part(&json, "moduleValueFlow", "frontEnd"), r#""moduleValueFlow":[{"kind":"seed","to":{"name":"cup"},"fn":"Win","line":7}]"#);
    // The parameter that is declared by reference is stored in for the caller too.
    assert!(json.contains(r#""to":{"name":"goal","into":true}"#), "{json}");
    // A function in the lines of a type is a method of it.
    assert!(part(&json, "classes", "routes").contains(r#""methods":[{"name":"pass""#), "{json}");
}

#[test]
fn a_file_with_an_error_in_its_tree_is_read_of_its_lines() {
    let json = analysis("play Win() {\n  kick()\n}\n// tree {\"e\":2}");
    assert_eq!(told(&json), ["Win kick:2"]);
    assert!(json.contains(r#""frontEnd":{"parser":"tree-sitter","grammar":"pitch","fallback":"syntax-errors","syntaxErrors":2}"#), "{json}");
}

#[test]
fn a_reading_that_cannot_be_understood_is_a_failure() {
    assert!(matches!(answer("club.pitch", "start()", &[]), Err(Answer::Failed(_))));
    assert!(matches!(answer("club.pitch", "// tree {\"x\":1}", &[]), Err(Answer::Failed(_))));
}

#[test]
fn a_test_has_no_routes() {
    let has_routes = |path| answer(path, LINES, &[]).unwrap().contains("routed");
    assert!(has_routes("club.pitch"));
    assert!(!has_routes("tests/club.pitch"));
}

#[test]
fn data_outside_of_functions_alone_makes_a_setup() {
    let functions = |text: &str| told(&analysis(&format!("// @generated\n{text}")));
    assert_eq!(functions("select\n"), ["<setup>"]);
    assert_eq!(functions("play Win() {\nselect\n}"), ["Win"]);
    assert!(functions("// nothing\n").is_empty());
}

#[test]
fn a_text_that_is_changed_is_read_as_changed() {
    let json = analysis("// @generated\n// Won.\nplay Win() {\n  kick(); ~shoot()~; pass()\n}\n");
    assert_eq!(told(&json), ["Win kick:4 pass:4"]);
    assert!(json.contains(r#""written":"// @generated\n// Won.\nplay Win() {\n  kick(); ~shoot()~; pass()\n}\n""#), "{json}");
    assert!(json.contains(r#""read":"// @generated\n// Won.\nplay Win() {\n  kick();          ; pass()\n}\n""#), "{json}");
    // The tree is one of the changed text, and what documents a function is as it is written.
    let tree = r#"{"f":[{"n":"Win","l":2,"el":3,"c":[]}],"t":[],"e":0}"#;
    let json = analysis(&format!("// It ~never~ loses.\nplay Win() {{\n}}\n// tree {tree}"));
    assert!(json.contains("It ~never~ loses."), "{json}");
}
