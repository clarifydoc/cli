//! Classes that are attributes of the class around them.

use super::*;
use crate::tests::fields;

const NESTS: &str = r#""nestedClassesAreMembers":{},"has":{"importedFile":true}"#;

/// `Club` nests a `Kit` that nests a `Badge`, `Rival` extends it, and a `Kit` stands at the top of no file.
const CLUB: [&str; 4] = [
    r#"{"name":"Club","line":1,"endLine":19}"#,
    r#"{"name":"Kit","line":2,"endLine":9}"#,
    r#"{"name":"Badge","line":3,"endLine":4}"#,
    r#"{"name":"Rival","line":21,"endLine":29,"extends":"Club"}"#,
];

fn with_club<T>(more: &[&str], ask: impl FnOnce(Cx) -> T) -> T {
    let rows = [&CLUB[..], more].concat();
    with(NESTS, &[("club.x", &classes(&rows))], ask)
}

fn member(cx: Cx, class: &str, name: &str, above_own: bool) -> Option<String> {
    cx.nested_class_member(at(cx, "club.x", class), cx.name(name), above_own).unwrap().map(|class| shown(cx.run, class))
}

#[test]
fn a_class_has_the_classes_that_it_or_its_nearest_base_nests() {
    with_club(&[], |cx| {
        assert_eq!([member(cx, "Club", "Kit", false), member(cx, "Rival", "Kit", false)].map(Option::unwrap), ["club.x Kit"; 2]);
        assert_eq!([member(cx, "Club", "Kit", true), member(cx, "Club", "Badge", false), member(cx, "Club", "Club", false)], [None, None, None]);
        assert_eq!(member(cx, "Rival", "Kit", true).unwrap(), "club.x Kit");
        assert_eq!(member(cx, "Nobody", "Kit", false), None);
    });
    with(r#""has":{}"#, &[("club.x", &classes(&CLUB))], |cx| assert_eq!(member(cx, "Club", "Kit", false), None, "no language of it"));
    // A subclass that nests its own has that one.
    with_club(&[r#"{"name":"Kit","line":22,"endLine":23}"#], |cx| {
        assert_eq!([member(cx, "Rival", "Kit", false), member(cx, "Rival", "Kit", true)].map(Option::unwrap), ["club.x Kit@L22", "club.x Kit@L2"]);
    });
}

#[test]
fn what_a_nearer_class_declares_under_the_name_hides_a_nested_class() {
    let heir = |more: &str| {
        let heir = format!(r#"{{"name":"Heir","line":31,"endLine":49,"extends":"Club"{more}}}"#);
        with_club(&[&heir], |cx| member(cx, "Heir", "Kit", false))
    };
    assert_eq!(heir("").unwrap(), "club.x Kit");
    assert_eq!(heir(r#","methods":[{"name":"Kit","line":32,"endLine":33}]"#), None);
    assert_eq!(heir(r#","properties":[{"name":"Kit","type":"Shirt"}]"#), None);
    assert_eq!(heir(r#","boundMembers":[{"name":"Kit"}]"#), None, "it is bound to something that is no class");
    // A class that a method holds is a local of the method, and two of one name decide nothing.
    let method = r#","methods":[{"name":"play","line":32,"endLine":40}]"#;
    let local = |rows: &[&str]| {
        let heir = format!(r#"{{"name":"Heir","line":31,"endLine":49{method}}}"#);
        with_club(&[&[heir.as_str()], rows].concat(), |cx| member(cx, "Heir", "Kit", false))
    };
    assert_eq!(local(&[r#"{"name":"Kit","line":33,"endLine":34}"#]), None);
    assert_eq!(local(&[r#"{"name":"Kit","line":42,"endLine":43}"#]).unwrap(), "club.x Kit@L42");
    assert_eq!(local(&[r#"{"name":"Kit","line":42,"endLine":43}"#, r#"{"name":"Kit","line":44,"endLine":45}"#]), None);
}

#[test]
fn an_owner_that_its_file_declares_twice_has_no_nested_class() {
    with_club(&[r#"{"name":"Club","line":31,"endLine":39}"#], |cx| {
        assert_eq!(member(cx, "Club", "Kit", false), None);
        assert_eq!(member(cx, "Club@L1", "Kit", false).unwrap(), "club.x Kit", "the key says which");
    });
}

#[test]
fn several_bases_are_looked_through_in_their_order() {
    let rows = [
        r#"{"name":"Home","line":1,"endLine":9}"#,
        r#"{"name":"Away","line":11,"endLine":19}"#,
        r#"{"name":"Kit","line":12,"endLine":13}"#,
        r#"{"name":"Derby","line":21,"endLine":29,"extends":"Home","implements":["Away"]}"#,
        r#"{"name":"Odd","line":31,"endLine":39,"extends":"Away","implements":["Odd"]}"#,
    ];
    let of = |stated: &str, name: &str| with(stated, &[("club.x", &classes(&rows))], |cx| member(cx, name, "Kit", false));
    let several = [NESTS, r#","multipleInheritance":true"#].concat();
    assert_eq!([of(&several, "Derby").unwrap(), of(&several, "Odd").unwrap()], ["club.x Kit"; 2], "without an order the first bases are read");
    assert_eq!(of(NESTS, "Derby"), None);
}

#[test]
fn a_name_that_a_class_body_binds_is_that_class() {
    let of = |path: &str, more: &[&str]| {
        let heir = format!(r#"{{"name":"Heir","line":31,"endLine":49,"boundMembers":[{{"name":"Kit","of":"{path}"}}],"properties":[{{"name":"Kit"}}]}}"#);
        with_club(&[&[heir.as_str()], more].concat(), |cx| {
            cx.nested_class_member(at(cx, "club.x", "Heir"), cx.name("Kit"), false).map(|class| class.map(|class| shown(cx.run, class)))
        })
    };
    assert_eq!(of("Club.Kit", &[]).unwrap().unwrap(), "club.x Kit");
    assert_eq!(of("Rim", &[r#"{"name":"Rim","line":33,"endLine":34}"#]).unwrap().unwrap(), "club.x Rim", "one beside it");
    let heir = r#"{"name":"Heir","line":31,"endLine":49,"boundMembers":[{"name":"Kit","of":"Rim"}],"properties":[{"name":"Kit"}]}"#;
    let club = fields(&[&classes(&[&CLUB[..], &[heir]].concat()), &importing(&["rim"])]);
    with(NESTS, &[("club.x", &club), ("rim.x", &class("Rim"))], |cx| {
        assert_eq!(member(cx, "Heir", "Kit", false).unwrap(), "rim.x Rim", "one that the file means at its top");
    });
    assert_eq!(of("Badge", &[]).unwrap(), None, "only another class nests it");
    assert_eq!(of("Nobody.Kit", &[]).unwrap(), None);
}

fn by_path(cx: Cx, written: &str, within: Option<&str>) -> String {
    told(cx.run, cx.class_by_path(written, cx.file_of("club.x"), within.map(|name| cx.name(name))).unwrap())
}

#[test]
fn a_path_names_the_class_that_its_owners_nest() {
    with_club(&[r#"{"name":"Scarf","line":31,"endLine":32}"#], |cx| {
        assert_eq!([by_path(cx, "Club.Kit", None), by_path(cx, "Rival.Kit[Cup]", None), by_path(cx, "Club.Kit", Some("Scarf"))], ["club.x Kit"; 3]);
        assert_eq!([by_path(cx, "Club.Kit.Badge", None), by_path(cx, " Rival.Kit.Badge<T> ", None)], ["club.x Badge"; 2]);
        assert_eq!([by_path(cx, "Kit", None), by_path(cx, "Scarf.Kit", None)], ["nothing"; 2], "only another class nests it");
        assert_eq!([by_path(cx, "Club", None), by_path(cx, "Shirt", None)], ["unsaid"; 2], "nobody nests a class of the name");
    });
    with("", &[("club.x", &classes(&CLUB))], |cx| assert_eq!(by_path(cx, "Club.Kit", None), "unsaid", "a language that reads names otherwise"));
}

#[test]
fn a_bare_name_in_a_header_is_first_a_class_beside_it_above() {
    let rows = [
        r#"{"name":"Club","line":1,"endLine":19}"#,
        r#"{"name":"Kit","line":2,"endLine":3}"#,
        r#"{"name":"Shirt","line":5,"endLine":6}"#,
        r#"{"name":"Kit","line":8,"endLine":9}"#,
        r#"{"name":"Kit","line":21,"endLine":22}"#,
        r#"{"name":"Scarf","line":31,"endLine":32}"#,
    ];
    with(NESTS, &[("club.x", &classes(&rows))], |cx| {
        assert_eq!(by_path(cx, "Kit", Some("Shirt")), "club.x Kit@L2", "the one above it, not the one below");
        assert_eq!([by_path(cx, "Kit", Some("Scarf")), by_path(cx, "Kit", None)], ["club.x Kit@L21"; 2]);
    });
}

#[test]
fn a_header_inside_a_function_is_read_by_another_rule() {
    let file = |line: u32| {
        format!(
            r#""functions":[{{"name":"play","line":30,"endLine":40}}],{}"#,
            classes(&[&CLUB[..], &[&format!(r#"{{"name":"Local","line":{line},"endLine":{line}}}"#)]].concat())
        )
    };
    let of = |line: u32, written: &str| with(NESTS, &[("club.x", &file(line))], |cx| by_path(cx, written, Some("Local")));
    assert_eq!([of(35, "Kit"), of(50, "Kit"), of(35, "Club.Kit")], ["unsaid", "nothing", "club.x Kit"]);
}

#[test]
fn classes_that_lead_back_to_each_other_have_no_class_there() {
    let rows = [
        r#"{"name":"Home","line":1,"endLine":9,"extends":"Away.Kit"}"#,
        r#"{"name":"Away","line":11,"endLine":19,"extends":"Home.Kit"}"#,
        r#"{"name":"Third","line":21,"endLine":29}"#,
        r#"{"name":"Kit","line":22,"endLine":23}"#,
    ];
    with(NESTS, &[("club.x", &classes(&rows))], |cx| {
        assert_eq!([by_path(cx, "Home.Kit", Some("Away")), by_path(cx, "Away.Kit", Some("Home"))], ["nothing"; 2]);
        assert_eq!(by_path(cx, "Third.Kit", None), "club.x Kit");
    });
}

#[test]
fn an_import_leads_to_the_owner_of_a_nested_class() {
    let club = classes(&CLUB);
    let of = |imports: &str, more: &str, written: &str| {
        let user = format!(r#""imports":[{imports}]{more}"#);
        with(NESTS, &[("user.x", &user), ("club.x", &club)], |cx| told(cx.run, cx.class_by_path(written, cx.file_of("user.x"), None).unwrap()))
    };
    let named = r#"{"source":"club","specifiers":["Club"]}"#;
    let renamed = r#"{"source":"club","specifiers":["Squad"],"aliases":{"Squad":"Club"}}"#;
    let module = r#"{"source":"club","specifiers":["club"],"isNamespace":true}"#;
    assert_eq!([of(named, "", "Club.Kit"), of(renamed, "", "Squad.Kit"), of(module, "", "club.Club.Kit")], ["club.x Kit"; 3]);
    assert_eq!(of("", "", "Club.Kit"), "nothing", "no import gives the owner");
    assert_eq!(of("", r#","moduleNames":[{"name":"Kit"}]"#, "Kit"), "nothing", "the look-up of the name still leads to it");
    // The file itself declares a class of the last name: a base behind a module is never that one.
    let own = r#","classes":[{"name":"Kit","line":1,"endLine":2},{"name":"Rival","line":4,"endLine":5}]"#;
    assert_eq!([of(module, own, "club.Rival"), of(module, own, "club.Kit")], ["club.x Rival", "club.x Kit"]);
    assert_eq!(of(named, own, "Club.Kit"), "club.x Kit", "through a class");
    assert_eq!(of(r#"{"source":"std","specifiers":["std"],"isNamespace":true}"#, own, "std.Kit"), "nothing", "a library's");
    assert_eq!(of("", own, "std.Rival"), "unsaid", "no import binds the head");
    assert_eq!(of(r#"{"source":"std","specifiers":["std"],"isNamespace":true,"isType":true}"#, own, "std.Rival"), "unsaid");
    let assigned = [own, r#","moduleNames":[{"name":"club"}]"#].concat();
    assert_eq!(of(module, &assigned, "club.Rival"), "unsaid", "the module itself assigns the head");
}

#[test]
fn a_module_assigns_a_name_at_its_top_in_an_index_block_or_with_a_type() {
    let import = r#""imports":[{"source":"club","specifiers":["Kit"]}]"#;
    let local = r#""imports":[{"source":"club","specifiers":["Kit"],"scope":{"line":1,"endLine":2}}]"#;
    let block = r#""blockNames":["Kit"]"#;
    let assigns = |fields: &[&str]| with("", &[("a.x", &fields.join(","))], |cx| cx.module_assigns(cx.file_of("a.x"), cx.name("Kit")));
    let setup = |name: &str| format!(r#""functions":[{{"name":"{name}","localTypes":[{{"name":"Kit","type":"Shirt"}}]}}]"#);
    assert_eq!([assigns(&[r#""moduleNames":[{"name":"Kit"}]"#, import]), assigns(&[block]), assigns(&[&setup("<setup>")])], [true; 3]);
    assert_eq!([assigns(&[block, import]), assigns(&[&setup("play")]), assigns(&[import])], [false; 3], "what the import falls back to");
    assert!(assigns(&[block, local]), "an import of a function is none of the module");
}
