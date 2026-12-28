use crate::tables::{CallSite, InvokeSites};
use crate::tests::{
    call, calls, class, classes, fields, function, import_within, importing, imports, list, param, renaming, with_shared, Given, BY_PATH, PATH_HOOKS,
};
use crate::{InvokeVerdict, Link, Res, Tables, TypeRef};
use link_api::Run;
use model::{Confidence, DeclarationSpan, Id, SymbolLinkStrategy};

const FROM_MATCH: &str = r#""kind":"cross-file","target":"match.go""#;

/// A call and the files around it. The call stands on `line` in `caller`, which is `play` on the lines 1 to 9.
struct Asked<'a> {
    stated: &'a str,
    name: &'a str,
    call: &'a str,
    caller: &'a str,
    line: u32,
    /// What the file holds beside `play`; with functions of its own it has the call too.
    functions: &'a [String],
    more: &'a str,
    other: &'a str,
}

const ASKED: Asked = Asked {
    stated: BY_PATH,
    name: "warm",
    call: "",
    caller: "play",
    line: 5,
    functions: &[],
    more: "",
    other: r#""functions":[{"name":"warm","line":31,"endLine":32}]"#,
};

/// Where a link ends: the name, the line, how sure it is.
type End = Option<(String, u32, Confidence)>;

fn at(name: &str, line: u32) -> Res<End> {
    Ok(Some((name.to_owned(), line, Confidence::Extracted)))
}

fn guess(name: &str, line: u32) -> Res<End> {
    Ok(Some((name.to_owned(), line, Confidence::Inferred)))
}

impl Asked<'_> {
    fn with<T>(&self, add: impl FnOnce(&Run, &mut Tables), test: impl FnOnce(crate::Cx, Res<Option<Link>>) -> T) -> T {
        let play = function("play", [1, 9], &calls(self.name, 5, self.call));
        let own = if self.caller == "play" { vec![play] } else { Vec::new() };
        let held = fields(&[&list("functions", &[&own, self.functions].concat()), self.more]);
        let files = [("club.go", held.as_str()), ("match.go", self.other)];
        let one_family = r#""languageOfExtension":{".go":"go"},"familyOfExtension":{"go":"go"}"#;
        with_shared(one_family, Given { hooks: &PATH_HOOKS, stated: self.stated, files: &files, ..Given::default() }, add, |cx| {
            test(cx, cx.resolve_call_at(cx.site("club.go", self.caller, self.line)))
        })
    }

    fn link(&self) -> Option<Link> {
        self.with(|_, _| (), |_, link| link.unwrap())
    }

    fn end(&self) -> Res<End> {
        self.with(|_, _| (), |cx, link| Ok(link?.map(|link| (cx.run.texts.get(link.target_symbol).to_owned(), link.target_line, link.confidence.unwrap()))))
    }

    /// The line where the link ends, where the facts say this of the call.
    fn line_with(&self, verdict: impl FnOnce(&Run) -> InvokeVerdict) -> Option<u32> {
        let add = |run: &Run, tables: &mut Tables| {
            let file = run.file("club.go").unwrap();
            let mut sites = InvokeSites::default();
            sites.files.set(file, ());
            let [symbol, call] = [self.caller, self.name].map(|name| run.texts.keep(name));
            sites.sites.set(CallSite { file, symbol, line: self.line, call }, verdict(run));
            tables.invoke_sites = Some(sites);
        };
        self.with(add, |_, link| link.unwrap().map(|link| link.target_line))
    }
}

fn warm(line: u32) -> String {
    function("warm", [line, line + 1], "")
}

#[test]
fn a_call_of_a_value_that_no_name_leads_to_has_no_link() {
    let functions = [warm(11)];
    let own = Asked { functions: &functions, ..ASKED };
    assert_eq!(own.end(), at("warm", 11));
    assert_eq!(own.line_with(|_| InvokeVerdict::Suppress), None);
    assert_eq!(own.line_with(|_| InvokeVerdict::SameFile), Some(11));
    let other = Asked { call: FROM_MATCH, more: &importing(&["match.go"]), ..ASKED };
    assert_eq!(other.with(|_, _| (), |_, link| link.unwrap().map(|link| link.target_line)), Some(31));
    assert_eq!(other.line_with(|_| InvokeVerdict::SameFile), None, "the function is of another file");
    let made = Asked { call: r#""via":"makeWarmup""#, ..own };
    assert_eq!(made.line_with(|_| InvokeVerdict::Suppress), Some(11), "what a factory gives is told by the factory");
}

#[test]
fn a_call_of_a_field_leads_to_that_field() {
    let run = function("run", [2, 4], &calls("this.warm", 3, ""));
    let more = classes(&[class("Club", [1, 9], &[run, function("warm", [6, 7], "")], "")]);
    let asked = Asked { name: "this.warm", caller: "Club.run", line: 3, more: &more, ..ASKED };
    let field = |name: &'static str| {
        move |run: &Run| InvokeVerdict::Field { field: run.texts.keep(name), of: TypeRef { name: run.texts.keep("Club"), file: run.file("club.go").unwrap() } }
    };
    assert_eq!((asked.line_with(field("warm")), asked.line_with(field("cool"))), (Some(6), None));
}

/// The span that the call of the file states.
fn declared_at(run: &Run) -> Id<DeclarationSpan> {
    let model = run.model();
    run.files()[0].functions.of(model)[0].calls.of(model)[0].declared_at(model).unwrap()
}

const ON_11: &str = r#""declaredAt":{"line":11,"column":0,"endLine":12,"endColumn":1}"#;
const ON_21: &str = r#""declaredAt":{"line":21,"column":0,"endLine":29,"endColumn":1}"#;

#[test]
fn a_call_of_what_is_written_in_some_places_leads_to_one_of_them() {
    let spans = |call: &str, functions: &[String]| Asked { call, functions, ..ASKED }.line_with(|run| InvokeVerdict::Spans(vec![declared_at(run)]));
    assert_eq!(spans(ON_11, &[warm(11)]), Some(11));
    let outside = Asked { functions: &[warm(11)], call: ON_21, ..ASKED };
    assert_eq!(outside.line_with(|run| InvokeVerdict::Spans(vec![declared_at(run)])), None);
}

#[test]
fn a_name_that_a_scope_binds_means_what_is_declared_there() {
    let pinned = |call: &str, functions: &[String], more: &str, name: &str| Asked { name, call, functions, more, ..ASKED }.link();
    let on = pinned(ON_11, &[warm(11)], "", "warm").unwrap();
    assert_eq!((on.target_line, on.declared), (11, true));
    let kits = classes(&[class("Kit", [21, 29], &[function("constructor", [22, 23], "")], ""), class("Kit", [41, 49], &[], "")]);
    let built = pinned(&format!(r#"{ON_21},"argCount":0"#), &[], &kits, "Kit").unwrap();
    assert_eq!((built.target_line, built.strategy), (22, SymbolLinkStrategy::Constructor), "the class that is written there, though the file has a later one");
    let bare = classes(&[class("Kit", [21, 29], &[], ""), class("Kit", [41, 49], &[], "")]);
    assert_eq!(pinned(ON_21, &[], &bare, "Kit").unwrap().target_line, 21);
    assert_eq!(Asked { call: ON_21, functions: &[warm(11)], ..ASKED }.end(), Ok(None), "it is another one of the name");
}

#[test]
fn a_name_that_is_bound_outside_the_function_is_no_function_of_the_file() {
    let own = [warm(11), function("play.warm", [2, 3], "")];
    let outside = Asked { call: r#""boundOutside":true"#, functions: &own[..1], ..ASKED };
    assert_eq!(outside.end(), Ok(None));
    let imported = format!(r#"{FROM_MATCH},"boundOutside":true"#);
    assert_eq!(Asked { call: &imported, more: &importing(&["match.go"]), ..ASKED }.link().map(|link| link.target_line), Some(31), "of another file");
}

#[test]
fn an_import_explains_no_call_of_a_name_that_the_file_binds() {
    let import = r#""imports":[{"source":"match.go","specifiers":["warm"]}]"#;
    let of = |more: &str| {
        let call = [FROM_MATCH, more].concat();
        Asked { call: &call, functions: &[warm(11)], more: import, ..ASKED }.link().map(|link| link.target_line)
    };
    assert_eq!(of(""), Some(31));
    assert_eq!(of(&format!(",{ON_11}")), Some(11));
    let only_import = |more: &str| Asked { call: &format!("{FROM_MATCH},{ON_11}{more}"), more: import, ..ASKED }.link().map(|link| link.target_line);
    assert_eq!((only_import(""), only_import(r#","member":"warm""#)), (None, Some(31)), "the import says which member is meant");
    assert_eq!(only_import(r#","via":"warm""#), Some(31), "what a factory gave is told by the import");
}

#[test]
fn a_call_with_a_second_name_means_that_where_the_first_means_nothing() {
    let of = |name: &str, more: &str, functions: &[String]| {
        let link = Asked { name, call: more, functions, ..ASKED }.link();
        link.map(|link| link.target_line)
    };
    assert_eq!(of("bus.warm", r#""fallbackName":"warm""#, &[warm(11)]), Some(11));
    assert_eq!(of("bus.warm", r#""fallbackName":"cool""#, &[warm(11)]), None);
    assert_eq!(of("cool", r#""fallbackName":"warm""#, &[warm(11)]), Some(11));
    assert_eq!(of("bus.warm", "", &[warm(11)]), None);
    let link = Asked { name: "cool", call: r#""fallbackName":"warm""#, functions: &[warm(11)], ..ASKED };
    link.with(|_, _| (), |cx, link| assert_eq!(cx.run.texts.get(link.unwrap().unwrap().call_name), "cool", "it is of the call as it is written"));
}

#[test]
fn the_end_of_a_path_is_first_a_member_of_what_stands_before_it() {
    let kit = |more: &str| classes(&[class("Kit", [21, 29], &[function("wash", [22, 23], "")], more)]);
    let of = |fallback: &str, more: &str| {
        let call = format!(r#""fallbackName":"{fallback}","fallbackReceiverType":"Kit""#);
        let link = Asked { name: "bus.kit.wash", call: &call, more, ..ASKED }.link();
        link.map(|link| (link.target_line, link.confidence.unwrap()))
    };
    assert_eq!(of("kit.wash", &kit("")), Some((22, Confidence::Inferred)));
    assert_eq!(of("kit.dry", &kit("")), None);
}

#[test]
fn a_member_of_a_trait_that_nobody_shows_is_that_of_the_type_of_the_caller() {
    let of_trait = |line: u32, of: &str| function("rank", [line, line + 1], &format!(r#""traitImpl":"{of}""#));
    let of = |wanted: &str, name: &str, methods: &[String]| {
        let run = function("run", [2, 4], &calls(name, 3, wanted));
        let more = classes(&[class("Club", [1, 19], &[&[run], methods].concat(), "")]);
        let link = Asked { name, caller: "Club.run", line: 3, more: &more, ..ASKED }.link();
        link.map(|link| (link.target_line, link.confidence.unwrap(), link.via_type.is_some() && link.form == crate::LinkForm::Made))
    };
    let wanted = r#""fallbackTrait":"Ranked""#;
    let both = [of_trait(6, "Named"), of_trait(8, "league::Ranked")];
    assert_eq!(of(wanted, "Ranked::rank", &both), Some((8, Confidence::Inferred, true)));
    assert_eq!(of(wanted, "Ranked::rank", &both[..1]), None, "it is not for that trait");
    assert_eq!(of("", "Ranked::rank", &both), None);
}

#[test]
fn a_literal_builds_the_type_and_calls_no_function_of_the_name() {
    let kit = classes(&[class("Kit", [21, 29], &[], "")]);
    let of = |more: &str| Asked { name: "Kit", call: r#""construction":"literal""#, functions: &[function("Kit", [11, 12], "")], more, ..ASKED }.link();
    let built = of(&kit).unwrap();
    assert_eq!((built.target_line, built.strategy), (21, SymbolLinkStrategy::Constructor));
    assert_eq!(of(""), None);
}

#[test]
fn a_name_of_the_global_scope_is_in_no_namespace() {
    let draw = |line, more: &str| function("draw", [line, line], more);
    let of = |functions: &[String]| Asked { name: "draw", call: r#""globalScope":true"#, functions, ..ASKED }.end();
    assert_eq!(of(&[draw(11, "")]), at("draw", 11));
    let inner = r#""namespace":"league""#;
    assert_eq!(of(&[draw(11, ""), draw(12, inner)]), at("draw", 11), "the last one is of the namespace");
    assert_eq!(of(&[draw(12, inner)]), Ok(None), "it is of a namespace");
}

#[test]
fn a_path_of_namespaces_names_no_method_and_no_global_function() {
    let of = |name: &str, functions: &[String], more: &str| Asked { name, call: r#""namespaceQualified":"league""#, functions, more, ..ASKED }.end();
    assert_eq!(of("warm", &[function("warm", [11, 12], r#""namespace":"league""#)], ""), at("warm", 11));
    assert_eq!(of("warm", &[warm(11)], ""), at("warm", 11), "the namespace has none, so the global one can be of it");
    let both = [function("warm", [21, 22], r#""namespace":"league""#), warm(11)];
    assert_eq!(of("warm", &both, ""), guess("warm", 21), "the one of the namespace is meant");
    let kit = classes(&[class("Kit", [21, 29], &[function("wash", [22, 23], "")], "")]);
    assert_eq!(of("Kit.wash", &[], &kit), Ok(None));
}

#[test]
fn a_class_that_is_called_is_what_the_value_is_cast_to() {
    let kit = classes(&[class("Kit", [21, 29], &[function("constructor", [22, 23], "")], "")]);
    let of = |stated: &str, call: &str| {
        let stated = [BY_PATH, stated].concat();
        let link = Asked { stated: &stated, name: "Kit", call, more: &kit, ..ASKED }.link().unwrap();
        (link.target_line, link.strategy)
    };
    let casts = r#","classCallConverts":true"#;
    assert_eq!(of("", r#""argCount":1"#), (22, SymbolLinkStrategy::Constructor));
    assert_eq!(of(casts, r#""argCount":1"#), (21, SymbolLinkStrategy::ClassName));
    assert_eq!(of(casts, ""), (21, SymbolLinkStrategy::Direct), "nobody says that something is cast");
}

#[test]
fn a_jump_and_one_of_several_values_are_told_of_the_link() {
    let of = |call: &str| Asked { call, functions: &[warm(11)], ..ASKED }.link().map(|link| (link.jump, link.confidence.unwrap()));
    assert_eq!(of(r#""jump":true"#), Some((true, Confidence::Extracted)));
    assert_eq!(of(r#""alternative":true"#), Some((false, Confidence::Ambiguous)));
}

#[test]
fn a_verb_of_functions_calls_the_function_or_the_method_of_its_name() {
    let kit = classes(&[class("Kit", [21, 29], &[function("call", [22, 23], ""), function("apply", [24, 25], "")], "")]);
    let of = |verb: &str, functions: &[String], more: &str| {
        let call = format!(r#""throughVerb":"{verb}""#);
        Asked { name: "Kit", call: &call, functions, more, ..ASKED }.end()
    };
    assert_eq!(of("call", &[function("Kit", [11, 12], "")], ""), at("Kit", 11), "the function that the verb runs");
    assert_eq!(of("call", &[], &kit), at("Kit.call", 22));
    assert_eq!(of("apply", &[], &kit), at("Kit.apply", 24));
    assert_eq!(of("call", &[], &classes(&[class("Kit", [21, 29], &[], "")])).unwrap().unwrap().1, 21, "it has no such method");
}

#[test]
fn a_verb_is_of_an_object_of_another_file_where_an_import_binds_it_here() {
    let kit = classes(&[class("Kit", [21, 29], &[function("call", [22, 23], "")], "")]);
    let of = |rows: &[String]| {
        Asked { name: "Kit", call: r#""throughVerb":"call""#, more: &imports(rows), other: &kit, ..ASKED }.link().map(|link| link.target_line)
    };
    let rows = [renaming("match.go", "Kit"), import_within([30, 40], "match.go", r#""specifiers":["Kit"]"#)];
    assert_eq!([of(&rows), of(&rows[..1])], [Some(21), Some(22)], "the class alone where the caller renames it");
}

#[test]
fn a_chain_before_a_verb_is_led_by_no_name_alone() {
    let kit = classes(&[class("Kit", [21, 29], &[function("washAll", [22, 23], "")], "")]);
    let of = |call: &str| Asked { name: "bus.washAll", call, more: &importing(&["match.go"]), other: &kit, ..ASKED }.link().map(|link| link.strategy);
    assert_eq!(of(""), Some(SymbolLinkStrategy::UniqueGlobal));
    assert_eq!(of(r#""throughVerb":"call""#), None);
}

#[test]
fn a_call_through_a_namespace_is_read_where_the_language_has_them() {
    let of = |name: &str, call: &str, namespace: &str| Asked { name, call, functions: &[function("rank", [11, 12], namespace)], ..ASKED }.end();
    let (typed, inner) = (r#""receiverType":"league""#, r#""namespace":"league""#);
    assert_eq!(of("league.draw", typed, inner), Ok(None), "it has no such function");
    assert_eq!(of("league.draw", typed, ""), Ok(None), "no function of the language has one");
    assert_eq!(of("league.draw", "", inner), Ok(None), "no namespace is written");
    assert_eq!(of("league.draw", r#""receiverType":"cup""#, inner), Ok(None), "it names another one");
    assert_eq!(of("league.draw.more", typed, inner), Ok(None), "no name of a function");
}

/// `makeLap(warm)` in `club` hands the function on line 11 to the parameter of `makeLap`, whose call on line 25 is in `start`.
#[test]
fn a_parameter_means_what_the_file_hands_to_it() {
    let bound = r#""declaredAt":{"line":21,"column":17,"endLine":21,"endColumn":21}"#;
    let of = |caller: &str, param_name: &str, handed: &str, more: &str| {
        let make = function("makeLap", [21, 29], &list("params", &[param(param_name, "")]));
        let own = function("start", [24, 26], &calls("warm", 25, bound));
        let hands = [call("makeLap", 32, ""), call("warm", 32, &format!(r#""passed":"argument"{more}"#))];
        let fact = format!(r#"{{"kind":"arg","call":"makeLap","line":32,"index":0,"from":{{"name":"{handed}"}}}}"#);
        let club = function("club", [31, 33], &fields(&[&list("calls", &hands), &list("valueFlow", &[fact])]));
        Asked { caller, line: 25, functions: &[own, warm(11), make, club], ..ASKED }.end()
    };
    assert_eq!(of("start", "warm", "warm", ""), guess("warm", 11));
    assert_eq!(of("start", "warm", "warm", &format!(",{ON_11}")), guess("warm", 11), "that name is bound to it too");
    assert_eq!(of("start", "warm", "warm", &format!(",{ON_21}")), Ok(None), "the name that is handed on means another function");
    assert_eq!(of("start", "warm", "cool", ""), Ok(None), "another one is handed on");
    assert_eq!(of("start", "kit", "warm", ""), Ok(None), "no function around the call has such a parameter");
}

#[test]
fn a_call_of_the_own_parameter_is_not_told_by_what_the_file_hands_on() {
    let bound = r#""declaredAt":{"line":21,"column":17,"endLine":21,"endColumn":21}"#;
    let make = |inner: &[String]| function("makeLap", [21, 29], &fields(&[&list("params", &[param("warm", "")]), &list("calls", inner)]));
    let start = function("start", [24, 26], "");
    let functions = [make(&[call("warm", 25, bound)]), warm(11), start];
    assert_eq!(Asked { caller: "makeLap", line: 25, functions: &functions, ..ASKED }.end(), Ok(None));
}

/// `play` declares a class `Kit`, and the file has a later one, whose `wash` on line 22 is what a link leads to.
#[test]
fn a_member_is_that_of_the_class_that_the_scopes_of_the_call_name() {
    let kit = |lines: [u32; 2], name: &str| class("Kit", lines, &[function(name, [lines[0] + 1; 2], "")], "");
    let of = |kits: &[String], name: &str, line: u32| {
        let more = classes(kits);
        Asked { name: "Kit.wash", more: &more, ..ASKED }.with(
            |_, _| (),
            |cx, _| {
                let site = cx.site("club.go", "play", 5);
                let link = Link::direct(site, (site.file, cx.name(name), line).into());
                cx.of_the_class_in_scope(site, link).unwrap().map(|link| link.target_line)
            },
        )
    };
    let later = kit([21, 22], "wash");
    let two = [kit([2, 3], "wash"), later.clone()];
    assert_eq!(of(&two, "Kit.wash", 22), Some(3));
    assert_eq!(of(&two, "Kit.wash", 3), Some(3), "it is in that class");
    assert_eq!(of(&[kit([2, 3], "dry"), later.clone()], "Kit.wash", 22), None, "that class has no such member");
    assert_eq!((of(&two, "wash", 22), of(&two, "Club.wash", 22)), (Some(22), Some(22)), "no member of such a class");
    assert_eq!(of(&[later], "Kit.wash", 22), Some(22), "there is one class of the name");
}

#[test]
fn a_local_of_the_name_is_the_guess_where_no_member_is_found() {
    let of = |name: &str, fallback: &str, field: &str| {
        let more = fields(&[r#""localTypes":[{"name":"kit","type":"Kit"}]"#, &calls(name, 5, &format!(r#""fallbackName":"{fallback}""#))]);
        let kit = class("Kit", [21, 29], &[function("wash", [22, 23], "")], &format!(r#""properties":[{{"name":"{field}"}}]"#));
        let link = Asked { name, caller: "run", functions: &[function("run", [1, 9], &more)], more: &classes(&[kit]), ..ASKED }.link();
        link.map(|link| link.target_line)
    };
    assert_eq!(of("bus.kit.wash", "kit.wash", "size"), Some(22));
    assert_eq!(of("bus.kit.wash", "kit.wash", "kit"), None, "the class has a field of the name, so it can be that of any value");
    assert_eq!(of("bus.kit.dry", "kit.dry", "size"), None);
    assert_eq!(of("kit.wash.now", "kit.wash", "kit"), Some(22), "the fallback is no end of the name");
}
