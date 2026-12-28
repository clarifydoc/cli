use crate::tests::{calls, class, classes, fields, function, functions, list, with_run, Given, PATH_HOOKS};
use crate::{Link, Res, Site};
use link_api::Hooks;
use model::{Confidence, SymbolLinkRelation, SymbolLinkStrategy};

static HOOKS: Hooks = Hooks { resolve_import: Some(|_, source, _, cx| cx.file(source)), ..PATH_HOOKS };

const ADDS: &str = r#""has":{"importedFile":true,"resolveImport":true},"constructorNames":["init"]"#;
/// Parts extend the types of a library too, and the labels of a call bind.
const EXTENDS: &str = r#""has":{"importedFile":true,"resolveImport":true},"partsExtendLibraryTypes":true,"bindingLabels":true"#;
/// The type of `kit.go`, by its name.
const OF_KIT: &str = r#""imports":[{"source":"kit.go","specifiers":["Kit"]}]"#;
const PART: &str = r#""extension":true"#;

/// What `play` builds with a call on line 5 of its file, and where the link of it stands.
struct Built<'a> {
    stated: &'a str,
    name: &'a str,
    call: &'a str,
    /// What the file of the caller holds beside `play`.
    beside: &'a str,
    files: &'a [(&'a str, String)],
    link: (&'a str, &'a str, u32),
    strategy: SymbolLinkStrategy,
    reference: bool,
}

const BUILT: Built = Built {
    stated: ADDS,
    name: "Kit",
    call: r#""argCount":1"#,
    beside: "",
    files: &[],
    link: ("part.go", "Kit", 11),
    strategy: SymbolLinkStrategy::Direct,
    reference: false,
};

/// Where a link ends: the file, the name and the line, and how sure it is.
type End = Option<(String, String, u32, Confidence)>;

/// The link with its file and its name.
type Moved = (String, String, Link);

impl Built<'_> {
    fn asked(&self) -> Res<Option<Moved>> {
        let play = fields(&[&functions(&[function("play", [1, 9], &calls(self.name, 5, self.call))]), self.beside]);
        let files: Vec<(&str, &str)> = [("play.go", play.as_str())].into_iter().chain(self.files.iter().map(|(path, holds)| (*path, holds.as_str()))).collect();
        with_run(Given { hooks: &HOOKS, stated: self.stated, files: &files, ..Given::default() }, |cx| {
            let site = Site { reference: self.reference, ..cx.site("play.go", "play", 5) };
            let (file, name, line) = self.link;
            let link = cx.call_link(site, (cx.file_of(file), cx.name(name), line), Confidence::Extracted, self.strategy);
            let link = cx.off_type_part(site, link)?;
            Ok(link.map(|link| (cx.run.path(link.target_file).to_owned(), cx.run.texts.get(link.target_symbol).to_owned(), link)))
        })
    }

    fn link(&self) -> Option<Moved> {
        self.asked().unwrap()
    }

    fn end(&self) -> End {
        self.link().map(|(file, name, link)| (file, name, link.target_line, link.confidence.unwrap()))
    }

    /// The file and the line alone.
    fn place(&self) -> Option<(String, u32)> {
        self.end().map(|(file, _, line, _)| (file, line))
    }
}

fn guess(file: &str, name: &str, line: u32, confidence: Confidence) -> End {
    Some((file.to_owned(), name.to_owned(), line, confidence))
}

fn at(file: &str, name: &str, line: u32) -> End {
    guess(file, name, line, Confidence::Extracted)
}

fn place(file: &str, line: u32) -> Option<(String, u32)> {
    Some((file.to_owned(), line))
}

fn init(line: u32, labels: &[&str]) -> String {
    let params: Vec<String> = labels.iter().map(|label| format!(r#"{{"name":"{label}"}}"#)).collect();
    function("init", [line, line], &list("params", &params))
}

fn kit(line: u32, methods: &[String]) -> String {
    classes(&[class("Kit", [line, line + 8], methods, "")])
}

fn part(line: u32, methods: &[String]) -> String {
    classes(&[class("Kit", [line, line + 8], methods, PART)])
}

#[test]
fn a_link_leaves_a_part_for_the_declaration_that_it_adds_to() {
    let files = [("part.go", fields(&[&part(11, &[]), OF_KIT])), ("kit.go", kit(1, &[]))];
    let built = Built { files: &files, ..BUILT };
    let (file, _, link) = built.link().unwrap();
    assert_eq!((file.as_str(), link.target_line, link.confidence), ("kit.go", 1, Some(Confidence::Extracted)), "the file of the part names it");
    assert_eq!((link.strategy, link.relation), (SymbolLinkStrategy::Constructor, SymbolLinkRelation::Instantiates));
    let (_, _, moved) = Built { reference: true, ..built }.link().unwrap();
    assert_eq!((moved.target_line, moved.strategy), (1, SymbolLinkStrategy::Direct), "a reference builds nothing");
    let whole = Built { link: ("kit.go", "Kit", 1), ..built };
    assert_eq!(whole.end(), at("kit.go", "Kit", 1), "it rests on no part");
    assert_eq!(Built { reference: true, ..whole }.end(), at("kit.go", "Kit", 1));
}

#[test]
fn a_part_stands_for_a_declaration_that_nobody_read() {
    let files = [("part.go", part(11, &[])), ("kit.go", kit(1, &[]))];
    assert_eq!(Built { files: &files, ..BUILT }.end(), at("part.go", "Kit", 11), "no file says that it is the one of `kit.go`");
    let alone = [("part.go", part(11, &[]))];
    let library = Built { stated: EXTENDS, files: &alone, ..BUILT };
    assert_eq!(library.end(), None, "a library builds it");
    assert_eq!(Built { reference: true, ..library }.end(), at("part.go", "Kit", 11));
}

#[test]
fn a_caller_that_imports_the_type_says_whose_part_it_is() {
    let files = [("part.go", part(11, &[])), ("kit.go", kit(1, &[]))];
    let imported = Built { beside: OF_KIT, files: &files, ..BUILT };
    assert_eq!(imported.place(), place("kit.go", 1));
    assert_eq!(Built { name: "new Kit<Club>", ..imported }.end().map(|end| end.2), Some(1));
    assert_eq!(Built { name: "Badge", ..imported }.end(), at("part.go", "Kit", 11), "it names another type");
}

#[test]
fn what_a_type_holds_is_not_the_type_of_its_name() {
    let holder = classes(&[class("Bag", [31, 39], &[], "")]);
    let files = [("part.go", fields(&[&part(11, &[]), OF_KIT])), ("kit.go", kit(1, &[])), ("bag.go", holder)];
    let line = |name: &str| Built { name, files: &files, ..BUILT }.end().unwrap().2;
    assert_eq!([line("Bag::Kit"), line("Bag.Kit"), line("home::Kit")], [11, 11, 1]);
}

#[test]
fn a_constructor_that_a_part_defines_is_what_runs() {
    let of = |methods: &[String], call: &str, on: u32| {
        let files = [("part.go", fields(&[&part(11, methods), OF_KIT])), ("kit.go", kit(1, &[]))];
        Built { call, files: &files, link: ("part.go", "Kit", on), ..BUILT }.end().map(|(file, name, line, _)| (file, name, line)).unwrap()
    };
    let one = "\"argCount\":1";
    let part = |name: &str, line| ("part.go".to_owned(), name.to_owned(), line);
    let class = ("kit.go".to_owned(), "Kit".to_owned(), 1);
    assert_eq!(of(&[init(12, &[]), init(13, &["number"])], one, 11), part("Kit.init", 13));
    assert_eq!(of(&[init(12, &[]), init(11, &["number"])], one, 11), part("Kit", 11), "it starts the part: the choice of an overload settles it");
    assert_eq!(of(&[init(12, &[])], one, 11), class, "it takes no argument");
    let states_none = function("init", [12, 12], r#""variadic":false"#);
    assert_eq!(of(&[states_none], one, 11), class, "nor does one that says it takes no more than it names");
    assert_eq!(of(&[init(13, &["number"])], "", 11), class, "nobody knows how many the call gives");
    assert_eq!(of(&[init(13, &["number"])], r#""argCount":1,"construction":"literal""#, 11), class, "a literal runs none");
}

/// A call whose arguments all have labels.
fn labeled(labels: &[&str]) -> String {
    let labels: Vec<String> = labels.iter().map(|label| format!(r#""{label}""#)).collect();
    format!(r#""argCount":{},"argLabels":[{}]"#, labels.len(), labels.join(","))
}

#[test]
fn the_labels_of_a_call_say_which_constructor_runs() {
    let files = [("part.go", part(11, &[init(12, &["number"])])), ("kit.go", kit(1, &[init(2, &["name"])]))];
    let of = |label: &str| Built { stated: EXTENDS, call: &labeled(&[label]), files: &files, ..BUILT }.end();
    assert_eq!(of("number"), guess("part.go", "Kit.init", 12, Confidence::Inferred));
    assert_eq!(of("name"), guess("kit.go", "Kit.init", 2, Confidence::Inferred), "the type itself comes first");
}

#[test]
fn a_type_that_no_constructor_fits_is_built_by_its_first() {
    let kit = |methods: &[String]| [("part.go", part(11, &[init(12, &["number"])])), ("kit.go", self::kit(1, methods))];
    let of = |methods: &[String], call: &str| Built { stated: EXTENDS, call, files: &kit(methods), ..BUILT }.end();
    let two = labeled(&["name", "size"]);
    let own = [init(2, &["name"]), init(3, &["name", "size", "badge"])];
    assert_eq!(of(&own, &two), guess("kit.go", "Kit.init", 2, Confidence::Inferred));
    assert_eq!(of(&[], &two), guess("kit.go", "Kit", 1, Confidence::Inferred), "nobody writes one there");
    assert_eq!(of(&own, ""), guess("kit.go", "Kit", 1, Confidence::Inferred), "nobody knows what the call gives");
}

#[test]
fn a_library_builds_what_no_part_of_its_type_does() {
    let of = |method: String, count: &str| {
        let files = [("part.go", part(11, &[method]))];
        Built { stated: EXTENDS, call: count, files: &files, ..BUILT }.asked()
    };
    let none = r#""argCount":0"#;
    assert_eq!(of(init(12, &["number"]), none), Ok(None), "it takes one argument");
    let private = function("init", [12, 12], r#""visibility":"private""#);
    assert_eq!(of(private, none), Ok(None), "another file does not see it");
    let built = of(init(12, &[]), none).unwrap().map(|(file, name, link)| (file, name, link.target_line));
    assert_eq!(built, Some(("part.go".to_owned(), "Kit.init".to_owned(), 12)), "the part has one for it");
}

#[test]
fn a_type_takes_the_call_that_no_written_constructor_does() {
    let files = [("kit.go", kit(1, &[])), ("part.go", part(11, &[init(12, &["number"])]))];
    let call = labeled(&["raw", "size"]);
    let built = Built { stated: EXTENDS, call: &call, files: &files, link: ("kit.go", "Kit", 1), strategy: SymbolLinkStrategy::Constructor, ..BUILT };
    assert_eq!(built.end(), at("kit.go", "Kit", 1));
    let written = [("kit.go", kit(1, &[init(2, &["name"]), init(3, &["badge"])])), files[1].clone()];
    let written = Built { files: &written, link: ("kit.go", "Kit.init", 3), ..built };
    assert_eq!(written.end(), guess("kit.go", "Kit.init", 2, Confidence::Inferred), "the first, until an overload is chosen");
    let stays = |built: Built, why: &str| assert_eq!(built.end(), at(built.link.0, built.link.1, built.link.2), "{why}");
    stays(Built { strategy: SymbolLinkStrategy::Direct, ..written }, "it builds nothing");
    stays(Built { call: "", ..written }, "nobody knows what the call gives");
    stays(Built { stated: ADDS, ..written }, "no label binds");
    stays(Built { link: ("kit.go", "Kit.init", 7), ..written }, "no constructor of the type is there");
    stays(Built { files: &written.files[..1], ..written }, "one file has the type");
    stays(Built { link: ("part.go", "Kit.init", 12), files: &[files[1].clone(), ("other.go", part(21, &[]))], ..built }, "nobody declares it");
}

#[test]
fn of_two_declarations_the_one_that_holds_the_methods_is_seen() {
    let bodies = |methods: &[String]| [("part.go", part(11, &[])), ("kit.go", kit(1, &[])), ("more.go", kit(21, methods))];
    let line = |methods: &[String]| Built { stated: EXTENDS, reference: true, files: &bodies(methods), ..BUILT }.end().map(|end| end.2);
    assert_eq!((line(&[init(22, &[])]), line(&[])), (Some(21), Some(11)));
}
