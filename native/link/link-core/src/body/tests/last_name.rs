use super::other_file::{said, step, step_at};
use super::*;
use crate::tests::{importing, typed as field, with_shared, BY_PATH, PATH_HOOKS};
use link_api::{Hooks, ImportedDirectory, Lexical};

const SHARED: &str = r#""languageOfExtension":{".go":"go",".kt":"kotlin"},"familyOfExtension":{"go":"go","kt":"jvm"},"builtinMembers":["push"]"#;

static HOOKS: Hooks = Hooks {
    package_directory: Some(|_, _, _, _| ImportedDirectory::Outside),
    sees_restricted_member: Some(|_, _, _, _| false),
    type_named_by_receiver: Some(|name| name.strip_suffix("_kit").map(|_| "Kit".to_owned())),
    lexical_constants: &Lexical { path_of: Some(|class, _, run| run.texts.get(run.class_name(class)).to_owned()), nesting: Some(|_, _, _| Vec::new()) },
    ..PATH_HOOKS
};

/// `play` of `league/club.go` calls `bus.wash` on line 5, which only `Kit` of `league/kit.go` has, on line 22.
struct Asked<'a> {
    stated: &'a str,
    loaded: &'a str,
    name: &'a str,
    call: &'a str,
    /// What `play` has beside the call, and what its file has beside `play`.
    play: &'a str,
    club: &'a str,
    /// The file of the definition and what it holds.
    at: &'a str,
    kit: &'a str,
    /// One more file.
    more: (&'a str, &'a str),
    language: &'a str,
}

const NEAR: Asked = Asked {
    stated: "",
    loaded: "",
    name: "bus.wash",
    call: "",
    play: "",
    club: "",
    at: "league/kit.go",
    kit: r#""classes":[{"name":"Kit","line":20,"endLine":29,"methods":[{"name":"wash","line":22,"endLine":23}]}]"#,
    more: ("league/rest.go", ""),
    language: "go",
};

impl Asked<'_> {
    fn says(&self) -> Res<String> {
        let play = function("play", [1, 9], &fields(&[&calls(self.name, 5, self.call), self.play]));
        let club = fields(&[&list("functions", &[play]), self.club]);
        let files = [("league/club.go", club.as_str()), (self.at, self.kit), self.more];
        let stated = fields(&[self.stated]);
        with_shared(
            SHARED,
            Given { language: self.language, hooks: &HOOKS, stated: &stated, loaded: self.loaded, files: &files, ..Given::default() },
            |_, _| (),
            |cx| {
                let said = step(cx, |cx, site, asked, found| cx.by_the_last_name(site, asked, found), |_, _| ())?;
                Ok(said.replace("league/kit.go ", "").replace(" UniqueGlobal Ambiguous", ""))
            },
        )
    }

    fn is_on(&self, why: &str) {
        assert_eq!(self.says(), said("on"), "{why}");
    }
}

fn kit(methods: &[String], more: &str) -> String {
    list("classes", &[class("Kit", [20, 29], methods, more)])
}

fn wash(more: &str) -> [String; 1] {
    [function("wash", [22, 23], more)]
}

#[test]
fn the_only_definition_of_the_name_that_is_near_is_meant() {
    assert_eq!(NEAR.says(), said("Kit.wash:22"));
    assert_eq!(Asked { name: "bus?.wash", ..NEAR }.says(), said("Kit.wash:22"));
    Asked { call: r#""kind":"cross-file","target":"x""#, ..NEAR }.is_on("an import explains it");
    Asked { name: "wash", ..NEAR }.is_on("a name alone has no receiver");
    Asked { name: "bus.dry", ..NEAR }.is_on("nothing has the name");
}

#[test]
fn a_macro_of_the_name_is_called() {
    let of = |own: &str, kit: &str| Asked { name: "WASH", stated: BY_PATH, club: &fields(&[&importing(&["league/kit.go"]), own]), kit, ..NEAR }.says();
    let macros = r#""macros":[{"name":"WASH","params":[],"line":3,"endLine":3}]"#;
    assert_eq!([of(macros, ""), of("", macros), of("", "")], [said("league/club.go WASH:3 Direct Extracted"), said("on"), said("on")]);
    let shares = fields(&[BY_PATH, r#""importsShareScope":true"#]);
    let included = Asked { name: "WASH", stated: &shares, club: &importing(&["league/kit.go"]), kit: macros, ..NEAR };
    assert_eq!(included.says(), said("WASH:3 ImportFile Inferred"));
}

#[test]
fn a_receiver_that_is_no_plain_name_has_a_type_that_nobody_states() {
    for name in ["this.wash", "self.wash", "Self.wash", "buses[0].wash", "bus().wash", "?.wash", "\u{fc}ber.wash"] {
        Asked { name, ..NEAR }.is_on(name);
    }
    assert_eq!(Asked { name: "$bus.wash", ..NEAR }.says(), said("Kit.wash:22"));
}

#[test]
fn a_member_that_values_of_the_language_have_is_theirs() {
    let kit = kit(&[function("push", [22, 23], ""), function("pop", [24, 25], "")], "");
    let of = |name: &'static str, stated: &str| Asked { name, stated, kit: &kit, ..NEAR }.says();
    assert_eq!([of("bus.push", ""), of("bus.pop", ""), of("bus.pop", r#""untypedReceiverMembers":["pop"]"#)], [said("on"), said("Kit.pop:24"), said("on")]);
}

#[test]
fn one_definition_that_the_caller_can_reach_is_the_only_one() {
    let twice = ("league/rest.go", r#""classes":[{"name":"Shirt","line":20,"endLine":29,"methods":[{"name":"wash","line":22,"endLine":23}]}]"#);
    Asked { more: twice, ..NEAR }.is_on("two classes have it");
    Asked { kit: &kit(&wash(r#""visibility":"private""#), ""), ..NEAR }.is_on("it is the class's own");
    Asked { kit: &kit(&wash(""), r#""fileLocal":true"#), ..NEAR }.is_on("its file alone sees the class");
    let kept = kit(&wash(r#""restrictedTo":"crate""#), "");
    assert_eq!(Asked { kit: &kept, ..NEAR }.says(), said("Kit.wash:22"), "the language does not say who sees it");
    Asked { kit: &kept, stated: r#""has":{"seesRestrictedMember":true}"#, ..NEAR }.is_on("the caller does not see it");
    Asked { kit: &kit(&wash(r#""overrides":true"#), ""), ..NEAR }.is_on("a base answers for it");
    let named = Asked { kit: &kit(&wash(r#""overrides":true"#), ""), name: "kit.wash", ..NEAR };
    assert_eq!(named.says(), said("Kit.wash:22"), "the receiver speaks of the class");
    let part = kit(&[], "");
    let own = Asked { kit: &kit(&wash(r#""visibility":"private""#), ""), club: &part, ..NEAR };
    assert_eq!(own.says(), said("Kit.wash:22"), "the caller's file has a part of the class");
}

#[test]
fn a_class_that_a_function_declares_is_no_base_outside_of_it() {
    let sup = Asked { name: "super.wash", ..NEAR };
    assert_eq!(sup.says(), said("Kit.wash:22"));
    let held = fields(&[&list("functions", &[function("pack", [19, 30], "")]), &kit(&wash(""), "")]);
    Asked { kit: &held, ..sup }.is_on("`pack` declares the class");
    assert_eq!(Asked { kit: &held, ..NEAR }.says(), said("Kit.wash:22"), "no base is asked for");
}

#[test]
fn what_is_out_of_sight_is_a_guess_only_where_the_file_imports_nothing() {
    let far = Asked { at: "cup/bus.go", ..NEAR };
    let blind = said("cup/bus.go Kit.wash:22 UniqueGlobalBlind Ambiguous");
    assert_eq!(far.says(), blind);
    assert_eq!(Asked { stated: BY_PATH, club: &importing(&["cup/bus.go"]), ..far }.says(), said("cup/bus.go Kit.wash:22"));
    Asked { stated: BY_PATH, club: &importing(&["league/rest.go"]), ..far }.is_on("it imports another file");
    let same_stem = Asked { stated: BY_PATH, club: &importing(&["cup/bus.h"]), more: ("cup/bus.h", ""), ..far };
    assert_eq!(same_stem.says(), said("cup/bus.go Kit.wash:22"), "the file beside it of the same name");
    Asked { name: "bus.kit().wash", ..far }.is_on("what a call gives has a type that nothing says");
    assert_eq!(Asked { name: "bus.kit().wash", ..NEAR }.says(), said("Kit.wash:22"));
}

/// `play` with a parameter `bus` of the type.
fn typed(written: &str) -> String {
    format!(r#""params":[{{"name":"bus","type":"{written}"}}]"#)
}

#[test]
fn a_declared_type_that_is_another_one_speaks_against_it() {
    let shirt = |more: &str| list("classes", &[class("Shirt", [2, 9], &[], more)]);
    let of = |written: &str, shirt: &str| Asked { play: &typed(written), more: ("league/rest.go", shirt), ..NEAR }.says();
    let is = said("Kit.wash:22");
    assert_eq!(of("Kit", ""), is);
    assert_eq!(of("Shirt", ""), said("on"), "a class of nobody");
    assert_eq!(of("Shirt", &shirt("")), said("on"), "a class of the project");
    assert_eq!(of("Shirt", &shirt(r#""extends":"Kit""#)), is, "one that has the member from its base");
    let call = r#""receiverType":"Shirt""#;
    let beside = list("classes", &[class("Kit", [20, 29], &wash(""), ""), class("Shirt", [2, 9], &[], "")]);
    assert_eq!(Asked { call, kit: &beside, ..NEAR }.says(), is, "its file declares the type");
    Asked { call, ..NEAR }.is_on("the call states the type");
    assert_eq!(Asked { call: r#""receiverType":"Kit""#, play: &typed("Shirt"), ..NEAR }.says(), is, "the call's own word is the first");
}

#[test]
fn an_extension_is_called_on_a_type_that_does_not_declare_it() {
    let kit = kit(&wash(r#""params":[{"name":"shirt","isReceiver":true}]"#), "");
    assert_eq!(Asked { play: &typed("Shirt"), kit: &kit, ..NEAR }.says(), said("Kit.wash:22"));
}

#[test]
fn a_capitalized_head_is_a_class() {
    let of = |name: &'static str, stated: &str, rest: &str| Asked { name, stated, more: ("league/rest.go", rest), ..NEAR }.says();
    let shirt = list("classes", &[class("Shirt", [2, 9], &[], "")]);
    let is = said("Kit.wash:22");
    assert_eq!([of("Shirt.wash", "", ""), of("Shirt.wash", "", &shirt), of("Kit.wash", "", "")], [said("on"), said("on"), is.clone()]);
    assert_eq!(of("Shirt.one.wash", "", &shirt), is, "what the class gives is another type");
    assert_eq!(of("Kit.wash", r#""classNamesByEvidence":{"separator":"."}"#, ""), said("on"), "a rule before this one refused it");
    let bound = Asked { name: "Shirt.wash", play: r#""params":[{"name":"Shirt"}]"#, ..NEAR };
    assert_eq!(bound.says(), is, "a value that is called so");
    let lexical = r#""has":{"lexicalConstants":true}"#;
    let within = list("classes", &[class("Shirt::Sleeve", [2, 9], &[], "")]);
    assert_eq!([of("Shirt.one.wash", lexical, ""), of("Shirt.one.wash", lexical, &within)], [said("on"), is.clone()], "a constant of nobody is a library's");
    assert_eq!(of("bus.wash", r#""modulesAsReceivers":true"#, ""), said("on"), "a module that is none of the project");
}

#[test]
fn what_is_added_to_a_type_of_a_library_serves_what_is_read_off_a_value_of_one() {
    let kit = |more: &str| list("classes", &[class("Kit", [20, 29], &wash(r#""params":[{"name":"soap","type":"Soap"}]"#), more)]);
    let of = |name: &'static str, count: u32, more: &str| {
        let call = format!(r#""argCount":{count}"#);
        Asked { name, call: &call, kit: &kit(more), play: r#""params":[{"name":"bus","type":"Coach"}]"#, ..NEAR }.says()
    };
    let extension = r#""extension":true"#;
    assert_eq!(of("bus.kit.wash", 1, extension), said("Kit.wash:22"));
    assert_eq!(of("bus.kit.wash", 2, extension), said("on"), "two arguments for one parameter");
    assert_eq!([of("bus.kit.wash", 1, ""), of("bus.wash", 1, extension)], [said("on"), said("on")], "a class of the project, a bus itself");
}

#[test]
fn a_class_behind_a_path_of_nobody_is_not_that_of_the_project() {
    let packed = fields(&[&kit(&wash(""), ""), r#""packageName":"league""#]);
    let of = |name: &'static str, play: &str, stated: &str| Asked { name, play, stated, kit: &packed, ..NEAR }.says();
    let is = said("Kit.wash:22");
    assert_eq!(of("rival.cup.Kit.wash", "", ""), said("on"));
    assert_eq!(of("league.Kit.wash", "", ""), is, "the package of its file");
    assert_eq!(of("rival.cup.Kit.wash", r#""params":[{"name":"rival"}]"#, ""), is, "a value is no package");
    let names = r#""importsNamePackages":true"#;
    assert_eq!(of("rival.cup.Shirt.wash", "", names), said("on"), "no file of the project is of that package");
    assert_eq!(of("rival.cup.Shirt.wash", r#""params":[{"name":"rival"}]"#, names), is);
    for name in ["cup.Shirt.wash", "rival.cup.shirt.wash", "rival.cup.SHIRT.wash", "rival.Cup.Shirt.wash"] {
        assert_eq!(of(name, "", names), is, "{name}");
    }
    assert_eq!(of("rival.cup.Shirt.wash", "", ""), is, "the language's imports name no packages");
}

#[test]
fn a_receiver_that_shows_nothing_of_the_class_is_not_enough() {
    let is = said("Kit.wash:22");
    Asked { call: r#""receiverIsElement":true"#, ..NEAR }.is_on("an element has the type that is declared");
    Asked { play: r#""untypedLocals":["bus"]"#, ..NEAR }.is_on("a block gives it a value of no type");
    let sight = r#""untypedReceiverNeedsClassInSight":true"#;
    Asked { stated: sight, ..NEAR }.is_on("nothing here speaks of the class");
    let named = |name: &'static str, club: &str| Asked { stated: sight, name, club, ..NEAR }.says();
    assert_eq!([named("kit.wash", ""), named("bus.wash", &kit(&[], ""))], [is.clone(), is.clone()]);
    assert_eq!(named("Bus.kit.wash", ""), is, "a chain is no name of a value");
    Asked { kit: &kit(&wash(""), r#""markers":["private"]"#), ..NEAR }.is_on("a class of its own file");
}

#[test]
fn a_function_is_reached_through_its_module() {
    let wash = list("functions", &[function("wash", [22, 23], "")]);
    let of = |name: &'static str, club: &str| Asked { name, stated: BY_PATH, club, kit: &wash, ..NEAR }.says();
    let bound = r#""imports":[{"source":"league/kit.go","specifiers":["bus"]}]"#;
    let is = said("wash:22");
    assert_eq!([of("bus.wash", ""), of("bus.wash", bound), of("bus?.wash", bound)], [said("on"), is.clone(), is]);
}

#[test]
fn a_value_that_a_foreign_package_made_is_none_of_the_project() {
    let of = |name: &'static str, play: &str, club: &str| {
        Asked { name, stated: r#""importsNameDirectories":true,"directoryScope":true,"has":{"packageDirectory":true}"#, play, club, ..NEAR }.says()
    };
    let imports = r#""imports":[{"source":"rival.example/bus","specifiers":["bus"]}]"#;
    let is = said("Kit.wash:22");
    assert_eq!([of("bus.wash", "", ""), of("bus.wash", "", imports)], [is.clone(), said("on")]);
    assert_eq!(of("team.Bus().wash", "", ""), said("on"), "a call that nothing of the project answers");
    let made = |from: &str| format!(r#""localTypes":[{{"name":"car","type":"","from":"{from}"}}]"#);
    assert_eq!(of("car.wash", &made("bus.New"), imports), said("on"));
    assert_eq!(of("car.wash", &made("club.New().Bus"), ""), said("on"));
    assert_eq!(of("car.wash", &made("bus"), imports), is, "a name alone is no call of a package");
}

#[test]
fn the_name_of_a_receiver_may_name_its_type() {
    let untyped = r#""untypedLocals":["bus","away_kit"]"#;
    let named = r#""has":{"importedFile":true,"typeNamedByReceiver":true}"#;
    let is = said("Kit.wash:22");
    let of = |name: &'static str| Asked { name, play: untyped, stated: named, ..NEAR }.says();
    assert_eq!([of("bus.wash"), of("away_kit.wash")], [said("on"), is.clone()]);
    let far = |name: &'static str| Asked { name, at: "cup/bus.go", club: &importing(&["league/rest.go"]), stated: named, ..NEAR }.says();
    assert_eq!([far("bus.wash"), far("away_kit.wash")], [said("on"), said("cup/bus.go Kit.wash:22")]);
}

#[test]
fn a_nearer_binding_states_the_type_before_what_the_caller_declares() {
    let is = said("Kit.wash:22");
    let of = |more: &str| Asked { call: &fields(&[r#""receiverUntyped":true"#, more]), play: &typed("Shirt"), ..NEAR }.says();
    assert_eq!([of(r#""receiverType":"Kit""#), of(r#""receiverType":"Shirt""#)], [is.clone(), said("on")]);
    let empty = Asked { call: r#""receiverUntyped":true,"receiverType":"""#, ..NEAR };
    assert_eq!(empty.says(), is, "a type without a name says nothing");
}

/// Another file with `Coach`, who has a `bus` or a `kit` of the type, and with `Shirt`.
fn coach(name: &str, of: &str) -> String {
    list("classes", &[class("Coach", [2, 9], &[], &list("properties", &[field(name, of)])), class("Shirt", [12, 19], &[], "")])
}

#[test]
fn a_type_that_the_chain_of_the_receiver_leads_to_speaks_first() {
    let of = |written: &str| Asked { name: "bus.kit.wash", play: &typed("Coach"), more: ("league/rest.go", &coach("kit", written)), ..NEAR }.says();
    assert_eq!([of("Kit"), of("Rival"), of("Shirt")], [said("Kit.wash:22"), said("on"), said("on")]);
}

#[test]
fn a_name_that_is_cut_off_is_a_field_of_what_stood_before_it() {
    let is = said("Kit.wash:22");
    let cut = r#""receiverCut":true"#;
    let of = |stated: &str, name: &str, held: &str| {
        Asked { stated, name: "bus.wash", call: cut, play: &typed("Shirt"), more: ("league/rest.go", &coach(name, held)), ..NEAR }.says()
    };
    assert_eq!([of("", "bus", "Kit"), of("", "car", "Kit"), of("", "bus", "Shirt")], [is.clone(), said("on"), said("on")]);
    assert_eq!(of(r#""callPathsFromHead":true"#, "car", "Shirt"), is, "the head is no name of the caller");
    let wash = list("functions", &[function("wash", [22, 23], "")]);
    let bound = r#""imports":[{"source":"league/kit.go","specifiers":["bus"]}]"#;
    let function = Asked { stated: BY_PATH, call: cut, club: bound, kit: &wash, play: &typed("Shirt"), ..NEAR };
    assert_eq!(function.says(), said("wash:22"), "no field holds a function");
}

#[test]
fn a_receiver_of_a_librarys_type_has_no_member_of_the_project() {
    let loaded = r#""builtinTypes":["String"]"#;
    let of = |call: &str, held: &str| Asked { loaded, call, play: &typed("String"), more: ("league/rest.go", &coach("bus", held)), ..NEAR }.says();
    let cut = r#""receiverCut":true"#;
    assert_eq!([of("", "Kit"), of(cut, "Shirt"), of(cut, "Kit")], [said("on"), said("on"), said("Kit.wash:22")]);
    let path = |written: &str| {
        let play = format!(r#""params":[{{"name":"bus","type":"Kit","typeAsWritten":"{written}"}}]"#);
        let kit = kit(&wash(""), r#""namespace":"league""#);
        Asked { language: "cpp", play: &play, kit: &kit, ..NEAR }.says()
    };
    assert_eq!([path("const league::Kit&"), path("const rival::cup::Kit&")], [said("Kit.wash:22"), said("on")], "the path says whose type it is");
}

#[test]
fn a_binding_of_the_module_states_a_type() {
    let of = |stated: &str, setup: &str, play: &str| {
        let play = function("play", [1, 9], &fields(&[&calls("bus.wash", 5, ""), play]));
        let setup = function("<setup>", [1, 1], &list("localTypes", &[field("bus", setup)]));
        let club = fields(&[&list("functions", &[play, setup]), &importing(&["league/kit.go"])]);
        let cup = list("classes", &[class("Cup", [2, 9], &[], "")]);
        let stated = fields(&[BY_PATH, r#""typesOnlyThroughImports":true"#, stated]);
        let files = [("league/club.go", club.as_str()), (NEAR.at, NEAR.kit), ("cup/cup.go", cup.as_str())];
        with_shared(
            SHARED,
            Given { hooks: &HOOKS, stated: &stated, files: &files, ..Given::default() },
            |_, _| (),
            |cx| step(cx, |cx, site, asked, found| cx.by_the_last_name(site, asked, found), |_, _| ()),
        )
    };
    let is = said("league/kit.go Kit.wash:22 UniqueGlobal Ambiguous");
    let in_scope = r#""moduleLocalsInScope":true"#;
    assert_eq!([of(in_scope, "Cup", ""), of(in_scope, "Kit", ""), of("", "Cup", "")], [said("on"), is.clone(), is.clone()]);
    assert_eq!(of(in_scope, "Cup", r#""boundNames":["bus"]"#), is, "the caller binds the name itself");
}

#[test]
fn a_class_in_another_one_stands_under_the_name_of_that_one() {
    let nested = list("classes", &[class("Cup.Kit", [20, 29], &wash(""), "")]);
    assert_eq!(Asked { kit: &nested, ..NEAR }.says(), said("Cup.Kit.wash:22"), "no class of the file is called `Cup`");
}

#[test]
fn a_name_that_is_read_and_a_call_outside_of_every_function_have_no_caller_to_ask() {
    let of = |name: &str, symbol: &str, reference: bool| {
        let play = function("play", [1, 9], &fields(&[&calls(name, 5, ""), &typed("Shirt")]));
        let club = fields(&[&list("functions", &[play]), r#""macros":[{"name":"WASH","params":[],"line":3,"endLine":3}]"#]);
        let stated = r#""importsNameDirectories":true,"directoryScope":true,"has":{"packageDirectory":true}"#;
        let files = [("league/club.go", club.as_str()), (NEAR.at, NEAR.kit)];
        with_shared(
            SHARED,
            Given { hooks: &HOOKS, stated, files: &files, ..Given::default() },
            |_, _| (),
            |cx| {
                let site = Site { symbol: cx.name(symbol), reference, ..cx.site("league/club.go", "play", 5) };
                step_at(cx, site, |cx, site, asked, found| cx.by_the_last_name(site, asked, found), |_, _| ())
            },
        )
    };
    let macro_of_file = said("league/club.go WASH:3 Direct Extracted");
    assert_eq!([of("WASH", "play", false), of("WASH", "play", true)], [macro_of_file, said("on")], "a macro is called, not read");
    let is = said("league/kit.go Kit.wash:22 UniqueGlobal Ambiguous");
    assert_eq!([of("bus.wash", "play", false), of("bus.wash", "bus", false)], [said("on"), is]);
}
