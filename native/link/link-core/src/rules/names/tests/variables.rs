//! What a variable is declared as.

use super::super::variables::VariableSite;
use crate::tests::{class, classes, fields, function, list, param, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;

const FILE: &str = "club.x";

/// The function `coach` of the file, whose class is `Club`.
fn site(cx: Cx, inherited: bool) -> VariableSite {
    let file = cx.file_of(FILE);
    let function = cx.run.analysis(file).functions.ids().next().unwrap();
    let class = cx.tables.class_at.get(file, cx.name("Club"));
    VariableSite { function, line: None, class: class.map(|class| (file, *class)), inherited }
}

fn local(name: &str, of: &str, more: &str) -> String {
    format!(r#"{{"name":"{name}","type":"{of}"{more}}}"#)
}

fn field(name: &str, of: &str, more: &str) -> String {
    format!(r#"{{"name":"{name}","type":{of},"visibility":null,"isStatic":false,"isReadonly":false{more}}}"#)
}

/// A file with `coach` of the parameters, the locals and more, and a `Club` of the fields.
fn asked<T>(params: &[String], locals: &[String], more: &str, own: &[String], ask: impl FnOnce(Cx) -> T) -> T {
    let coach = function("coach", [2, 8], &fields(&[&list("params", params), &list("localTypes", locals), more]));
    let held = fields(&[
        &list("functions", &[coach]),
        &classes(&[
            class("Club", [1, 9], &[], &fields(&[r#""extends":"Team""#, &list("properties", own)])),
            class("Team", [10, 19], &[], &list("properties", &[field("kit", r#""Kit""#, ""), field("boot", "null", "")])),
        ]),
    ]);
    with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: BY_PATH, files: &[(FILE, &held)], ..Given::default() }, ask)
}

fn is_class(name: &str) -> bool {
    ["Club", "Team", "Kit"].contains(&name)
}

#[test]
fn a_variable_is_a_parameter_a_local_or_a_field_in_this_order() {
    let params = [param("ball", r#""type":"Ball""#), param("team", r#""type":"Club","isReceiver":true"#), param("bare", "")];
    let locals =
        [local("ball", "Shirt", ""), local("cup", "", ""), local("cup", "Cup", ""), local("goal", "", r#","from":"score()""#), local("bare", "Boot", "")];
    let own =
        [field("ball", r#""Field""#, ""), field("team", r#""Team""#, ""), field("goal", r#""Goal""#, ""), field("open", "null", ""), field("kit", r#""""#, "")];
    asked(&params, &locals, "", &own, |cx| {
        let of = |name: &str| cx.declared_variable_type(name, site(cx, true), &is_class).unwrap();
        assert_eq!(["ball", "cup", "bare"].map(of), [Some("Ball"), Some("Cup"), Some("Boot")]);
        assert_eq!(of("team"), Some("Team"), "the receiver is no variable");
        assert_eq!(of("goal"), None, "the local hides the field");
        assert_eq!(["open", "kit", "lost"].map(of), [None; 3], "the field of the class hides that of its base");
    });
}

#[test]
fn a_field_of_a_base_is_a_variable_where_the_bases_are_asked() {
    asked(&[], &[], "", &[], |cx| {
        let of = |inherited: bool| ["kit", "boot"].map(|name| cx.declared_variable_type(name, site(cx, inherited), &is_class).unwrap());
        assert_eq!([of(true), of(false)], [[Some("Kit"), None], [None, None]]);
        let outside = VariableSite { class: None, ..site(cx, true) };
        assert_eq!(cx.declared_variable_type("kit", outside, &is_class), Ok(None));
    });
}

#[test]
fn a_local_that_builds_a_class_is_of_that_class() {
    let built = |from: &str| {
        let locals = [local("club", "", &format!(r#","from":{from:?}"#))];
        asked(&[], &locals, "", &[], |cx| cx.declared_variable_type("club", site(cx, true), &is_class).unwrap().map(str::to_owned))
    };
    let club = Some("Club".to_owned());
    assert_eq!(["Club(3)", "Club {3, (4)} \n", "Club(\")\")"].map(built), [club.clone(), club.clone(), club]);
    assert_eq!(["Club(3).coach()", "Ground(3)", "Club", "league::Club(3)", "Club(3"].map(built), [const { None }; 5]);
    // Of two initializers none decides.
    let two = [local("club", "", r#","from":"Club(3)""#), local("club", "", r#","from":"Club(4)""#)];
    asked(&[], &two, "", &[], |cx| assert_eq!(cx.declared_variable_type("club", site(cx, true), &is_class), Ok(None)));
}

#[test]
fn a_variable_is_keyed_by_its_type_and_its_stars() {
    let params = [
        param("club", r#""type":"Club","typeAsWritten":"const Club*""#),
        param("team", r#""type":"Team","typeAsWritten":"Team&""#),
        param("item", r#""type":"value_t<T>""#),
        param("mark", r#""type":"~T""#),
        param("held", r#""type":"Kit""#),
    ];
    let locals = [local("kit", "Kit", r#","pointer":true"#), local("cup", "Cup", "")];
    let own = [field("boot", r#""Boot""#, r#","pointer":true"#), field("cup", r#""Cup""#, r#","pointer":true"#)];
    asked(&params, &locals, r#""dependentTyped":["item","mark","held"]"#, &own, |cx| {
        let of = |pointers: bool| {
            move |written: &'static str| {
                cx.variable_kind(written, site(cx, true), |key| format!("<{key}>").into(), &|name| is_class(name.trim_matches(['<', '>'])), pointers)
                    .unwrap()
                    .into_owned()
            }
        };
        assert_eq!(["club", "team", "kit", "boot", "cup"].map(of(false)), ["<Club>", "<Team>", "<Kit>", "<Boot>", "<Cup>"]);
        assert_eq!(
            ["club", "team", "kit", "boot", "cup"].map(of(true)),
            ["<const Club*>", "<Team>", "<Kit*>", "<Boot*>", "<Cup>"],
            "the local hides the field"
        );
        assert_eq!(["*club", "*kit", "*cup", "*lost", "lost"].map(of(true)), ["<Club>", "<Kit>", "?", "?", "?"]);
        assert_eq!(["item", "*item", "held"].map(of(false)), ["~<value_t<T>>", "~<value_t<T>>", "<Kit>"]);
        let plain = cx.variable_kind("mark", site(cx, true), |key| key.into(), &is_class, false).unwrap();
        assert_eq!(plain, "~T", "the mark is not set twice");
    });
}

#[test]
fn a_line_sees_the_locals_of_its_block() {
    let locals = [local("ball", "Ball", r#","line":3,"endLine":4"#), local("ball", "Shirt", r#","line":5,"endLine":6,"pointer":true"#)];
    asked(&[], &locals, "", &[], |cx| {
        let of = |line: Option<u32>| cx.declared_variable_type("ball", VariableSite { line, ..site(cx, true) }, &is_class).unwrap();
        assert_eq!([of(Some(4)), of(Some(6)), of(Some(8)), of(None)], [Some("Ball"), Some("Shirt"), None, Some("Ball")]);
        let kind =
            |line: u32| cx.variable_kind("ball", VariableSite { line: Some(line), ..site(cx, true) }, |written| written.into(), &is_class, true).unwrap();
        assert_eq!([kind(4), kind(6)], ["Ball", "Shirt*"], "only the one in sight says that it is a pointer");
    });
}
