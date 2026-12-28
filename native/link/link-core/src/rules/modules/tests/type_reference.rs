use crate::tests::{call, class, classes, fields, function, import, list, param, typed, with_run, Given, BY_PATH, PATH_HOOKS};
use model::{Confidence, SymbolLinkRelation, SymbolLinkStrategy};

/// What the name `Kit` that `Club.play` of `a.go` hands on refers to, as `file symbol:line`. `play` has the fields `of_play` and the
/// class those of `of_club` and these members beside it.
struct Handed<'a> {
    of_play: &'a str,
    of_club: &'a str,
    call: &'a str,
    /// More classes of `a.go`.
    beside: &'a [String],
    kits: String,
}

/// The site only names the class.
const NAMED: &str = r#""nameOnly":true"#;

impl Default for Handed<'_> {
    fn default() -> Self {
        Handed { of_play: "", of_club: "", call: "", beside: &[], kits: class("Kit", [21, 29], &[], "") }
    }
}

impl Handed<'_> {
    fn refers_to(&self) -> Option<String> {
        let row = call("Kit", 5, &fields(&[r#""passed":"argument","kind":"cross-file","target":"b.go""#, self.call]));
        let play = function("play", [2, 9], &fields(&[&list("calls", &[row]), self.of_play]));
        let club = class("Club", [1, 10], &[play], self.of_club);
        let imports = list("imports", &[import("b.go", r#""specifiers":["Kit"]"#)]);
        let own = fields(&[&imports, &classes(&[&[club], self.beside].concat())]);
        let kits = classes(&[&self.kits]);
        let files = [("a.go", own.as_str()), ("b.go", &kits)];
        let stated = fields(&[BY_PATH, r#""passedNameIsNoClass":true"#]);
        with_run(Given { hooks: &PATH_HOOKS, stated: &stated, files: &files, ..Given::default() }, |cx| {
            let link = cx.passed_name_link(cx.site("a.go", "Club.play", 5), 0).unwrap()?;
            assert_eq!((link.strategy, link.relation), (SymbolLinkStrategy::Reference, SymbolLinkRelation::Reference));
            assert_eq!((link.source_file, link.source_line, link.target_column), (cx.file_of("a.go"), 5, None));
            assert_ne!(link.confidence, Some(Confidence::Ambiguous));
            assert_eq!(cx.resolve_passed_name(cx.site("a.go", "Club.play", 5), 0), Ok(None), "a reference hands nothing on");
            Some(format!("{} {}:{}", cx.run.path(link.target_file), cx.run.texts.get(link.target_symbol), link.target_line))
        })
    }
}

fn found() -> Option<String> {
    Some("b.go Kit:21".to_owned())
}

#[test]
fn a_site_that_only_names_the_class_refers_to_it() {
    assert_eq!(Handed { call: NAMED, ..Handed::default() }.refers_to(), found());
    assert_eq!(Handed::default().refers_to(), None, "a value whose type nothing says");
    let built = class("Kit", [21, 29], &[function("Kit", [23, 24], r#""isConstructor":true,"column":3"#)], "");
    assert_eq!(Handed { call: NAMED, kits: built, ..Handed::default() }.refers_to(), found(), "never its constructor");
}

#[test]
fn a_member_of_the_name_hides_the_class() {
    let hidden = |of_play: &str, of_club: &str, beside: &[String]| Handed { of_play, of_club, beside, call: NAMED, ..Handed::default() }.refers_to();
    let [param, field] = ["params", "properties"].map(|field| list(field, &[param("Kit", "")]));
    assert_eq!([hidden(&param, "", &[]), hidden("", &field, &[])], [None, None]);
    let base = [class("Base", [31, 39], &[], &list("properties", &[typed("Kit", "string")]))];
    assert_eq!(hidden("", r#""extends":"Base""#, &base), None, "an inherited one too");
    let part = |more: &str| [class("Club", [41, 49], &[], &fields(&[&field, more]))];
    let partial = r#""partial":true"#;
    assert_eq!(hidden("", partial, &part(partial)), None, "one of another part of the class");
}

#[test]
fn a_value_with_the_type_of_its_name_refers_to_it() {
    let of_type = |name: &str| list("properties", &[typed("Kit", name)]);
    let refers = |of_club: &str, beside: &[String]| Handed { of_club, beside, ..Handed::default() }.refers_to();
    assert_eq!(refers(&of_type("Kit"), &[]), found());
    let base = r#""extends":"Base""#;
    assert_eq!(refers(base, &[class("Base", [31, 39], &[], &of_type("Kit"))]), found(), "one that the class inherits");
    let car = [class("Car", [31, 39], &[], "")];
    assert_eq!(refers(&of_type("Car"), &car), None, "it has another type");
    let named = Handed { of_club: &of_type("Car"), beside: &car, call: NAMED, ..Handed::default() };
    assert_eq!(named.refers_to(), None, "also where the site only names it");
}

/// The type that `Club` of `a.go` has its `Kit` with, in these classes and those of `b.h`.
fn declared(of_a: &[String], of_b: &[String]) -> Option<String> {
    let imports = list("imports", &[import("b.h", r#""specifiers":["Club"]"#)]);
    let [of_a, of_b] = [fields(&[&imports, &classes(of_a)]), classes(of_b)];
    with_run(Given { hooks: &PATH_HOOKS, stated: BY_PATH, files: &[("a.go", &of_a), ("b.h", &of_b)], ..Given::default() }, |cx| {
        let club = cx.class_of(crate::tests::at(cx, "a.go", "Club")).unwrap();
        let field = cx.declared_field((cx.file_of("a.go"), club), cx.name("Kit")).unwrap()?;
        field.r#type.map(|of| cx.run.text(of).to_owned())
    })
}

#[test]
fn a_field_is_declared_by_the_class_its_header_or_an_ancestor() {
    let kit = |of: &str| list("properties", &[typed("Kit", of)]);
    let is = |of: &str| Some(of.to_owned());
    let base = |of| class("Base", [31, 39], &[], &kit(of));
    let extends = r#""extends":"Base""#;
    assert_eq!(declared(&[class("Club", [1, 9], &[], &fields(&[&kit("Own"), extends])), base("Inherited")], &[]), is("Own"));
    assert_eq!(declared(&[class("Club", [1, 9], &[], extends), base("Inherited")], &[]), is("Inherited"));
    // The class only defines what another file declares.
    let defines = |paired: &str, more: &str| {
        let method = function("play", [2, 3], paired);
        class("Club", [1, 9], &[method], &fields(&[r#""extension":true"#, more]))
    };
    let paired = r#""pairedWith":{"file":"b.h","line":4}"#;
    let header = |more: &str| class("Club", [1, 9], &[], more);
    assert_eq!(declared(&[defines(paired, "")], &[header(&kit("Declared"))]), is("Declared"));
    assert_eq!(declared(&[defines(paired, "")], &[header(extends), base("Ancestral")]), is("Ancestral"), "what the header's class inherits");
    assert_eq!(declared(&[defines("", "")], &[header(&kit("Declared"))]), is("Declared"), "without a pair the class is looked for by its name");
    assert_eq!(declared(&[defines(&paired.replace("b.h", "c.h"), "")], &[header(&kit("Declared"))]), None, "a header that is not analyzed");
    assert_eq!(declared(&[defines(paired, "")], &[header(&fields(&[&kit("Declared"), r#""extension":true"#]))]), None, "that is no declaration");
}
