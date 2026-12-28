use super::other_file::{playing, said, step};
use super::*;
use crate::tests::{import, renaming, BY_PATH, PATH_HOOKS};
use link_api::{Hooks, ImportedDirectory};

type Change = fn(Cx, &mut Found);
const AS_IT_IS: Change = |_, _| {};

fn through(given: Given, change: Change) -> Res<String> {
    with_run(given, |cx| step(cx, |cx, site, asked, found| cx.through_the_import(site, asked, found), change))
}

/// `cup/kit` is the directory `kit` of the project, and every other path one of a library.
const PACKAGES: Hooks = Hooks {
    package_directory: Some(|_, source, _, _| match source.strip_prefix("cup/") {
        Some(dir) => ImportedDirectory::At(dir.to_string()),
        None => ImportedDirectory::Outside,
    }),
    ..Hooks::NONE
};

/// What `name` is in `club/a.go`, which imports the package `source` as `kit`, where that holds these files.
fn of_package(name: &str, source: &str, files: &[(&str, &str)]) -> Res<String> {
    let play = playing(name, "", &[import(source, r#""specifiers":["kit"]"#)]);
    let files: Vec<(&str, &str)> = [("club/a.go", play.as_str())].into_iter().chain(files.iter().copied()).collect();
    let stated = r#""importsNameDirectories":true,"directoryScope":true,"packageEcosystems":["npm"],"has":{"packageDirectory":true}"#;
    through(Given { hooks: &PACKAGES, stated, files: &files, ..Given::default() }, AS_IT_IS)
}

fn declares(names: &[&str], classes: &[String]) -> String {
    let functions: Vec<_> = (1..).zip(names).map(|(line, name)| function(name, [line, line], "")).collect();
    fields(&[&list("functions", &functions), &list("classes", classes)])
}

#[test]
fn a_package_has_one_declaration_of_a_name() {
    let (one, two) = (declares(&["open"], &[]), declares(&["shut"], &[class("Kit", [10, 19], &[function("wear", [11, 12], "")], "")]));
    let files = [("kit/one.go", one.as_str()), ("kit/two.go", two.as_str())];
    assert_eq!(of_package("kit.open", "cup/kit", &files), said("kit/one.go open:1 ImportDir Inferred"));
    assert_eq!(of_package("kit.wear", "cup/kit", &files), said("kit/two.go Kit.wear:11 ImportDir Inferred"));
    assert_eq!(
        [of_package("kit.lost", "cup/kit", &files), of_package("kit.open", "fmt", &files), of_package("other.open", "cup/kit", &files)],
        [said("on"), said("on"), said("on")]
    );
    assert_eq!(of_package("kit.open().wear", "cup/kit", &files), said("kit/two.go Kit.wear:11 ImportDir Inferred"), "a method can be of the result");
    assert_eq!(of_package("kit.shut().open", "cup/kit", &files), said("on"), "no function is");
}

#[test]
fn a_function_of_the_package_goes_before_the_methods_of_its_name() {
    let method = |name: &str| declares(&[], &[class(name, [10, 19], &[function("open", [11, 12], "")], "")]);
    let (function, method, other) = (declares(&["open"], &[]), method("Kit"), method("Shirt"));
    let files = [("kit/one.go", function.as_str()), ("kit/two.go", method.as_str())];
    assert_eq!(of_package("kit.open", "cup/kit", &files), said("kit/one.go open:1 ImportDir Inferred"));
    assert_eq!(of_package("kit.Kit.open", "cup/kit", &files), said("on"), "a longer path does not say that it is the function");
    assert_eq!(of_package("kit.open", "cup/kit", &[("kit/one.go", &other), ("kit/two.go", &method)]), said("on"), "two methods");
}

#[test]
fn a_type_is_declared_in_one_file_and_gets_methods_in_others() {
    let kit = |line: u32, more: &str| declares(&[], &[class("Kit", [line, line + 5], &[], more)]);
    let (declared, only_methods) = (kit(1, ""), kit(11, r#""memberSpanOnly":true"#));
    assert_eq!(of_package("kit.Kit", "cup/kit", &[("kit/one.go", &only_methods), ("kit/two.go", &declared)]), said("kit/two.go Kit:1 ImportDir Inferred"));
    assert_eq!(of_package("kit.Kit", "cup/kit", &[("kit/one.go", &declared), ("kit/two.go", &declared)]), said("on"));
    let function = declares(&["Kit"], &[]);
    let three = [("kit/one.go", only_methods.as_str()), ("kit/two.go", &declared), ("kit/three.go", &function)];
    assert_eq!(of_package("kit.Kit", "cup/kit", &three), said("on"));
    assert_eq!(of_package("kit.Kit", "cup/kit", &[three[0], three[2]]), said("on"), "one of them is no class");
}

/// What `name` is in `a.ts`, which has these imports, where `kit.ts` holds that.
fn of_file(stated: &str, (name, call): (&str, &str), rows: &[String], kit: &str, change: Change) -> Res<String> {
    let play = playing(name, call, rows);
    let stated = fields(&[BY_PATH, stated]);
    let pitch = declares(&["sweep"], &[]);
    through(Given::of(&PATH_HOOKS, &stated, &[("a.ts", &play), ("kit.ts", kit), ("pitch.ts", &pitch)]), change)
}

fn members() -> String {
    let kit = class("Kit", [10, 19], &[function("wear", [11, 12], "")], r#""extends":"Cloth""#);
    declares(&["wash", "wear2"], &[kit, class("Shirt", [20, 29], &[function("fold", [21, 22], "")], "")])
}

const NAMES_KIT: &str = r#""specifiers":["kit"]"#;

#[test]
fn an_import_of_one_file_leads_to_what_that_defines() {
    let of = |name: &str, more: &str| of_file("", (name, ""), &[import("kit.ts", more)], &members(), AS_IT_IS);
    assert_eq!(of("kit.wash", NAMES_KIT), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(of("kit.wear", NAMES_KIT), said("kit.ts Kit.wear:11 ImportFile Inferred"));
    assert_eq!([of("wash", NAMES_KIT), of("other.wash", NAMES_KIT), of("kit.lost", NAMES_KIT)], [said("on"), said("on"), said("on")]);
    assert_eq!(of("kit.wash", r#""specifiers":["kit"],"isType":true"#), said("on"), "a type is no value");
    assert_eq!(of_file("", ("kit.wash", ""), &[import("a.ts", NAMES_KIT)], &members(), AS_IT_IS), said("on"), "the file itself");
}

#[test]
fn a_local_hides_what_its_function_imports_under_the_name() {
    let of = |more: &str| {
        let row = import("kit.ts", &fields(&[NAMES_KIT, more]));
        of_file("", ("kit.wash", r#""receiverRebound":true"#), &[row], &members(), AS_IT_IS)
    };
    assert_eq!(of(""), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(of(r#""scope":{"line":1,"endLine":20}"#), said("on"));
}

#[test]
fn a_member_found_by_its_leaf_is_of_the_class_that_the_import_names() {
    let of = |name: &str, call: &str, more: &str| of_file("", (name, call), &[import("kit.ts", more)], &members(), AS_IT_IS);
    let kit = r#""specifiers":["Kit"]"#;
    assert_eq!(of("Kit.wear", "", kit), said("kit.ts Kit.wear:11 ImportFile Inferred"));
    assert_eq!([of("Kit.fold", "", kit), of("Gear.fold", "", r#""specifiers":["Gear"],"aliases":{"Gear":"Kit"}"#)], [said("on"), said("on")]);
    assert_eq!(of("Kit.fold", r#""receiverRebound":true"#, kit), said("kit.ts Shirt.fold:21 ImportFile Inferred"));
    assert_eq!(of("Kit.fold", "", r#""specifiers":["Kit"],"isNamespace":true"#), said("kit.ts Shirt.fold:21 ImportFile Inferred"), "it names the module");
}

#[test]
fn what_another_rule_found_lacking_is_not_found_again() {
    let of = |change: Change| of_file("", ("kit.wear", ""), &[import("kit.ts", NAMES_KIT)], &members(), change);
    let lacking: Change = |cx, found| {
        let kit = cx.file_of("kit.ts");
        found.lacked = cx.symbol_in(kit, cx.name("wear")).unwrap().copied();
    };
    assert_eq!(of(lacking), said("kit.ts Kit.wear:11 ImportFile Inferred"), "that was in another file");
    assert_eq!(
        of(|cx, found| {
            found.file = cx.file_of("kit.ts");
            found.lacked = cx.symbol_in(found.file, cx.name("wear")).unwrap().copied();
        }),
        said("on")
    );
}

#[test]
fn a_leaf_that_two_classes_declare_is_of_the_one_that_is_written() {
    let shirt = |name: &str, line: u32| class(name, [line, line + 5], &[function("fold", [line + 1, line + 2], "")], "");
    let two = declares(&[], &[shirt("Kit", 1), shirt("Shirt", 11)]);
    let of = |name: &str| of_file("", (name, r#""receiverRebound":true"#), &[import("kit.ts", NAMES_KIT)], &two, AS_IT_IS);
    assert_eq!([of("kit.fold"), of("kit.Shirt.fold")], [said("on"), said("kit.ts Shirt.fold:12 ImportFile Inferred")]);
    assert_eq!(of("kit.Shirt.of().fold"), said("kit.ts Shirt.fold:12 ImportFile Inferred"));
}

#[test]
fn a_header_gives_the_members_of_a_class_only_where_that_is_written() {
    let header = |call: &str, name: &str| {
        let kit = declares(&[], &[class("Kit", [10, 19], &[function("wear", [11, 12], ""), function("Kit", [13, 14], "")], "")]);
        of_file("", (name, call), &[import("kit.ts", r#""includeStem":"kit""#)], &kit, AS_IT_IS)
    };
    let on = |receiver: &str| format!(r#""receiverType":"{receiver}""#);
    assert_eq!(header("", "kit.wear"), said("kit.ts Kit.wear:11 ImportFile Inferred"), "a local that is called like the header");
    assert_eq!([header(&on("kit"), "kit.wear"), header(&on("::kit::away"), "kit.wear")], [said("on"), said("on")]);
    assert_eq!(header(&on("league"), "kit.wear"), said("kit.ts Kit.wear:11 ImportFile Inferred"));
    let rebound = |receiver: &str| format!(r#""receiverRebound":true,{}"#, on(receiver));
    assert_eq!(header(&rebound("kit"), "kit.Kit.wear"), said("kit.ts Kit.wear:11 ImportFile Inferred"));
}

#[test]
fn a_name_that_the_module_passes_on_is_the_definition_it_leads_to() {
    let gives = r#""exports":[{"name":"sweep","kind":"re-export","line":60,"source":"pitch.ts"}]"#;
    let rows = [import("kit.ts", r#""specifiers":["kit"],"isNamespace":true"#)];
    assert_eq!(of_file("", ("kit.sweep", ""), &rows, gives, AS_IT_IS), said("pitch.ts sweep:1 ImportFile Inferred"));
}

const USES: &str = r#""mixins":[{"name":"Timed","kind":"include","injectedOnly":true}]"#;

#[test]
fn a_module_that_the_imported_one_uses_can_define_the_member_for_it() {
    let given = |name: &str, line: u32| function(name, [line, line], r#""injected":true,"isExported":true"#);
    let kit = declares(&["wash"], &[class("kit", [10, 19], &[], USES), class("Timed", [20, 29], &[given("start", 21)], "")]);
    // The class of the module declares the member for its users and has none itself under that name.
    let of = |name: &str| of_file("", (name, r#""receiverRebound":true"#), &[import("kit.ts", NAMES_KIT)], &kit, AS_IT_IS);
    assert_eq!([of("kit.start"), of("kit.stop")], [said("kit.ts Timed.start:21 ImportFile Inferred"), said("on")]);
}

#[test]
fn an_alias_that_a_used_module_makes_binds_the_head() {
    let timed = class("Timed", [20, 29], &[], r#""injectedAliases":{"K":"kit.ts"}"#);
    let of = |name: &str| {
        let play = function("play", [4, 9], &calls(name, 5, ""));
        let club = fields(&[&list("functions", &[play]), &list("classes", &[class("Club", [1, 10], &[], USES), timed.clone()])]);
        through(Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &club), ("kit.ts", &members())]), AS_IT_IS)
    };
    assert_eq!([of("K.wash"), of("L.wash")], [said("kit.ts wash:1 ImportFile Inferred"), said("on")]);
}

#[test]
fn an_import_that_leads_to_no_file_can_name_a_directory() {
    let files = |second: &str| {
        let play = playing("kit.open", "", &[import("league.kits", NAMES_KIT)]);
        let (one, own) = (declares(&["open"], &[]), fields(&[&play, ""]));
        with_tables(
            Given::of(&PATH_HOOKS, BY_PATH, &[("a.ts", &own), ("kits/one.ts", &one), ("kits/two.ts", second)]),
            |run, tables| {
                tables.dir_tail_index.set(run.texts.keep("kits"), ["a.ts", "kits/one.ts", "kits/two.ts"].map(|path| run.file(path).unwrap()).to_vec())
            },
            |cx| step(cx, |cx, site, asked, found| cx.through_the_import(site, asked, found), AS_IT_IS),
        )
    };
    assert_eq!(files(""), said("kits/one.ts open:1 ImportDir Inferred"));
    assert_eq!(files(&declares(&["open"], &[])), said("on"), "two of its files define it");
}

#[test]
fn a_name_that_the_function_renames_is_what_another_import_binds() {
    let rows = [import("kit.ts", NAMES_KIT), renaming("pitch.ts", "kit")];
    assert_eq!(of_file("", ("kit.wash", ""), &rows, &members(), AS_IT_IS), said("kit.ts wash:1 ImportFile Inferred"));
    assert_eq!(of_file("", ("kit.sweep", ""), &rows[1..], &members(), AS_IT_IS), said("pitch.ts sweep:1 ImportFile Inferred"), "it is alone");
}
