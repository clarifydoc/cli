//! What the text of an argument is read as, and the labels that a call writes.

use super::*;
use crate::tests::{class, classes, method};
use link_api::{CallHooks, Hooks};

const COUNTED: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(|written| written.into()),
        library_member_result: Some(|_, member, handed| Some(format!("List<{}>", handed.filter(|_| member == "traverse")?).into())),
        ..CallHooks::NONE
    },
    ..Hooks::NONE
};

/// What each argument is read as. `more` are fields of the calls, `facts` of the language and `held` of the file.
fn read(arguments: &[&str], more: &str, facts: &str, held: &str) -> Vec<String> {
    let calls: Vec<String> = arguments.iter().map(|argument| fields(&[&passing(&[argument]), more])).collect();
    let own = params(&[typed("club", "Club"), typed("away", "Visitor"), typed("goals", "int")]);
    let functions = functions(&[play("pass", &calls, &own), takes("pass", 101, &["int"]), takes("pass", 102, &["string"])]);
    let loaded = format!(r#""calls":{{{}}}"#, fields(&[r#""has":{"overloadTypeKey":true,"libraryMemberResult":true}"#, facts]));
    let holds = fields(&[&functions, held]);
    kinds_of(Given { hooks: &COUNTED, ..stating(&loaded, &[(CLUB, &holds)]) }, "pass")
}

fn club(methods: &[String]) -> String {
    classes(&[class("Club", [201, 209], methods, "")])
}

#[test]
fn a_name_that_only_the_file_states_is_a_string_constant() {
    let stated = fields(&[&club(&[]), r#""stringConstants":{"ANTHEM":"Forza"}"#]);
    assert_eq!(read(&["@ANTHEM", "@CREST", "@goals"], "", "", &stated), ["string", "?", "int"]);
    // What is bound anew before the call says nothing.
    assert_eq!(read(&["@goals", ".club.coach()", "int"], r#""reboundArgs":[0]"#, "", &stated), ["?", "?", "?"]);
}

#[test]
fn a_type_that_the_project_does_not_declare_is_marked_where_the_language_asks_for_it() {
    let arguments = ["+Club", "+Visitor", "@club", "@away", "@goals", "+object"];
    assert_eq!(read(&arguments, "", "", &club(&[])), ["Club", "?", "Club", "Visitor", "int", "?"]);
    assert_eq!(read(&arguments, "", r#""undeclaredTypesUnknown":true"#, &club(&[])), ["Club", "~Visitor", "Club", "~Visitor", "int", "object"]);
}

#[test]
fn a_member_that_is_handed_a_closure_is_of_a_library_unless_a_class_of_the_project_declares_it() {
    let read = |own: String| read(&[".fans.traverse(=>club.coach())"], "", "", &club(&[function("coach", [202, 202], r#""returnType":"Coach""#), own]));
    assert_eq!(read(method("sign", 203)), ["List<Coach>"]);
    assert_eq!(read(method("traverse", 203)), ["?"]);
    // One of an instance that is built in place is no method that others call.
    assert_eq!(read(function("traverse", [203, 203], r#""localTo":{"line":203,"endLine":203,"column":1,"endColumn":9}"#)), ["List<Coach>"]);
}

#[test]
fn a_copy_is_meant_only_where_a_value_of_the_class_is_passed() {
    let constructor = |line, of: &str| function("constructor", [line, line], &params(&[typed("from", of)]));
    let held = [constructor(202, "string"), constructor(203, "Kit")];
    let copied = list("declaredMembers", &[constructor(204, "Club")]);
    let caller = play("Club", &[passing(&["Club"]), passing(&["string"]), passing(&["?"]), r#""argCount":1"#.to_owned()], "");
    let holds = fields(&[&functions(&[caller]), &classes(&[class("Club", [201, 209], &held, &copied), class("Kit", [211, 212], &[], "")])]);
    let loaded = r#""calls":{"has":{"overloadTypeKey":true}}"#;
    assert_eq!(chosen(stating(loaded, &[(CLUB, &holds)]), "Club.constructor"), ["204", "202", "202|203", "202|203"]);
}

#[test]
fn the_labels_of_another_language_are_those_of_the_exported_name_where_none_is_of_the_definition() {
    let labelled = |labels: &str| fields(&[&passing(&["?"]), &format!(r#""argLabels":[{labels}]"#)]);
    let calls = [labelled(r#""coach""#), labelled(r#""trainer""#), labelled("")];
    let caller = |language: &str| fields(&[language, &functions(&[play("sign", &calls, "")])]);
    let defined = functions(&[function("sign", [21, 21], &params(&[typed("coach", "int")])), function("sign", [22, 22], &params(&[typed("club", "int")]))]);
    let asked = |language: &str, stated: &str| {
        let caller = caller(language);
        picking(Given { stated, ..stating("", &[("src/fan.go", &caller), (CLUB, &defined)]) }, |picking| {
            let list = picking.group(picking.cx.file_of(CLUB), picking.cx.name("sign")).expect("a group of the name");
            let read = |call| {
                let link = link_of(picking, 0, call);
                let symbol = picking.cx.name("sign");
                picking.change(link, |link| (link.target_file, link.target_symbol) = (picking.cx.file_of(CLUB), symbol));
                let site = picking.sites_of_link(link).unwrap()[0].clone();
                let fit = picking.labels_of(&site, &list, link).unwrap();
                (fit.labels.map(|labels| labels.len()), fit.exported)
            };
            [0, 1, 2].map(read)
        })
    };
    let binds = r#""bindingLabels":true"#;
    assert_eq!(asked("", binds), [(Some(1), false), (Some(1), false), (Some(0), false)]);
    assert_eq!(asked(r#""language":"java""#, binds), [(Some(1), false), (Some(1), true), (Some(0), true)]);
    // Without labels that bind they are read as they stand.
    assert_eq!(asked(r#""language":"java""#, ""), [(Some(1), false), (Some(1), false), (Some(0), false)]);
}
