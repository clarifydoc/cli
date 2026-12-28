use super::*;
use crate::context::Told;
use crate::tests::{imports, BY_PATH, PATH_HOOKS};

/// The class `Shirt` of `kit.ts`, whose `fold` the name alone finds.
fn shirt(more: &str) -> String {
    class("Shirt", [11, 19], &[function("fold", [12, 13], "")], more)
}

/// Whose `fold` the call `Kit.fold()` means, where `kit.ts` declares these classes beside `Shirt` and has these fields, and
/// `cloth.ts` those: `found` stands for the one that the name found.
fn meant(kit: &[&str], more: &str, cloth: &str) -> Res<String> {
    let own = holding(&[], &[kit, &[&shirt("")]].concat(), more);
    of_files(&own, cloth)
}

fn of_files(kit: &str, cloth: &str) -> Res<String> {
    let files = [("a.ts", ""), ("kit.ts", kit), ("cloth.ts", cloth)];
    with_run(Given { language: "typescript", hooks: &PATH_HOOKS, stated: BY_PATH, files: &files, ..Given::default() }, |cx| {
        let file = cx.file_of("kit.ts");
        let found = *cx.symbol_in(file, cx.name("Shirt.fold"))?.expect("the file declares it");
        Ok(match cx.member_meant(file, cx.name("Kit"), cx.name("fold"), found)? {
            Told::Is(hit) => format!("{} {}:{}", cx.run.path(hit.file), cx.run.texts.get(hit.symbol), hit.line),
            Told::Nothing => "nobody's".to_owned(),
            Told::Unsaid => "found".to_owned(),
        })
    })
}

fn is(said: &str) -> Res<String> {
    Ok(said.to_owned())
}

fn kit(methods: &[String], more: &str) -> String {
    class("Kit", [1, 9], methods, more)
}

fn fold(line: u32) -> String {
    function("fold", [line, line], "")
}

const EXTENDS: &str = r#""extends":"Cloth""#;

/// What imports `Cloth` of `cloth.ts`.
fn cloth() -> String {
    imports(&[r#"{"source":"cloth.ts","specifiers":["Cloth"]}"#.to_owned()])
}

#[test]
fn a_member_that_the_family_lacks_is_nobodys() {
    assert_eq!(meant(&[&kit(&[], "")], "", ""), is("nobody's"));
    assert_eq!(meant(&[&kit(&[], EXTENDS)], "", ""), is("nobody's"), "the base of a library can have it, which this one is not");
    let assigned = r#""moduleNames":[{"name":"Kit","line":3}]"#;
    assert_eq!(meant(&[&kit(&[], "")], assigned, ""), is("found"), "the name is bound to another value");
}

#[test]
fn a_member_that_the_family_has_is_the_one() {
    let base = holding(&[], &[&class("Cloth", [1, 9], &[fold(4)], "")], "");
    assert_eq!(meant(&[&kit(&[], EXTENDS)], &cloth(), &base), is("cloth.ts Cloth.fold:4"));
    let itself = function("fold", [4, 4], r#""isStatic":true"#);
    assert_eq!(meant(&[&kit(&[itself], "")], "", ""), is("kit.ts Kit.fold:4"), "what the class has itself, not its instances");
}

#[test]
fn of_two_bases_one_that_overrides_the_other_comes_first() {
    let base = holding(&[], &[&class("Cloth", [1, 9], &[fold(4)], "")], "");
    let own = |shirt_is: &str| holding(&[], &[&kit(&[], r#""extends":"Cloth","implements":["Shirt"]"#), &shirt(shirt_is)], &cloth());
    assert_eq!(of_files(&own(EXTENDS), &base), is("found"), "`Shirt` is a `Cloth` too");
    assert_eq!(of_files(&own(""), &base), is("cloth.ts Cloth.fold:4"));
    assert_eq!(meant(&[&kit(&[], r#""implements":["Shirt"]"#)], "", ""), is("found"), "it descends from the class of the member");
}

#[test]
fn a_value_that_the_family_holds_under_the_name_can_be_that_member() {
    let field = r#""properties":[{"name":"fold"}]"#;
    let assigned = |member: &str| format!(r#""assignedMembers":["{member}"]"#);
    for holds in [field, &assigned("fold"), &assigned("*")] {
        assert_eq!(meant(&[&kit(&[], holds)], "", ""), is("found"), "{holds}");
    }
    assert_eq!(meant(&[&kit(&[], &assigned("wash"))], "", ""), is("nobody's"));
    let beside = |member: &str| holding(&[], &[&class("Badge", [1, 9], &[], &assigned(member))], "");
    let both = r#""implements":["Badge"]"#;
    assert_eq!([meant(&[&kit(&[], both)], "", &beside("fold")), meant(&[&kit(&[], both)], "", &beside("wash"))], [is("found"), is("nobody's")]);
}

#[test]
fn a_base_that_may_be_the_class_of_the_member_leaves_it_open() {
    assert_eq!(meant(&[&kit(&[], r#""openMembers":true"#)], "", ""), is("found"), "it answers more than it declares");
    let sheet = |class: &str| format!(r#""exports":[{{"name":"Sheet","kind":"variable","line":40,"sourceName":"{class}"}}]"#);
    let of_sheet = kit(&[], r#""extends":"Sheet""#);
    assert_eq!([meant(&[&of_sheet], &sheet("Shirt"), ""), meant(&[&of_sheet], &sheet("Glove"), "")], [is("found"), is("nobody's")]);
}

#[test]
fn a_class_that_a_function_makes_can_be_the_base_of_the_one_that_is_written() {
    let washed = |lines: [u32; 2]| {
        let own = [kit(&[], r#""extends":"washed(Cloth)""#), shirt("")];
        of_files(&holding(&[&function("washed", lines, "")], &own.each_ref().map(String::as_str), ""), "")
    };
    assert_eq!([washed([10, 20]), washed([30, 40])], [is("found"), is("nobody's")]);
}

#[test]
fn members_of_no_class_of_their_own_stay() {
    let shirt = shirt(r#""kind":"interface""#);
    assert_eq!(of_files(&holding(&[], &[&kit(&[], ""), &shirt], ""), ""), is("found"), "an interface can have it given to it");
}
