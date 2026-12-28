//! `arguments.rs` and `type_parameters.rs`

use super::*;
use crate::calls::Receiver;
use crate::tests::{call, class, function, list, param};
use model::CallInfoReceiverFromHanded;

/// A function type of these files is written as `Take<Club,Kit>`. An import names the file of its path.
static TAKES: Hooks = Hooks {
    imported_file: PATH_HOOKS.imported_file,
    function_type_parameters: Some(|written| Some(written.strip_prefix("Take<")?.strip_suffix('>')?.split(',').collect())),
    ..Hooks::NONE
};

#[test]
fn an_argument_is_what_its_nearest_declaration_says() {
    let more = fields(&[
        &list("params", &[param("cup", r#""type":"Cup""#), param("side", r#""type":"Club""#), param("bare", "")]),
        &list(
            "localTypes",
            &[named("cup", r#""type":"Kit""#), named("twice", r#""type":"Kit""#), named("twice", r#""type":"Kit""#), named("open", r#""type":"""#)],
        ),
    ]);
    let club = class(
        "Club",
        [1, 40],
        &[function("play", [10, 19], &more)],
        &list("properties", &[named("coach", r#""type":"Coach""#), named("open", r#""type":"Coach""#)]),
    );
    let user = fields(&[&list("functions", &[function("play", [50, 59], &more)]), &list("classes", &[club])]);
    let asked = |stated: &str, symbol: &str, names: &[&str]| -> Vec<String> {
        with(stated, &[("user.x", &user)], |cx| {
            let said = |name: &&str| {
                cx.argument_declared_type(place(cx, symbol), name).unwrap().map_or("none".to_owned(), |written| cx.run.texts.get(written.text).to_owned())
            };
            names.iter().map(said).collect()
        })
    };
    assert_eq!(asked("", "Club.play", &["cup", "side", "coach"]), ["Kit", "Club", "Coach"], "a local, a parameter, a field");
    assert_eq!(asked("", "Club.play", &["twice", "open", "bare", "pads"]), ["none"; 4]);
    assert_eq!(asked("", "Club.play", &["this.coach", "self.open", "this.cup"]), ["Coach", "Coach", "none"], "a member is a field alone");
    assert_eq!(asked(r#""explicitSelfMembers":true"#, "Club.play", &["side", "coach", "self.coach"]), ["Club", "none", "Coach"]);
    assert_eq!(asked("", "play", &["cup", "coach", "this.coach"]), ["Kit", "none", "none"], "a function has no fields");
}

#[test]
fn a_file_has_the_type_parameters_of_its_functions_classes_and_methods() {
    let stated = |names: &str| format!(r#""typeParameterNames":[{names}]"#);
    let club = class("Club", [1, 9], &[function("play", [2, 3], &stated(r#""M""#))], &fields(&[r#""typeParameters":["C"]"#, &stated(r#""D","C""#)]));
    let user = fields(&[r#""templateParameterNames":["T"]"#, &list("functions", &[function("draw", [11, 12], &stated(r#""F""#))]), &list("classes", &[club])]);
    with("", &[("user.x", &user), ("empty.x", "")], |cx| {
        let of = |path: &str| {
            let mut names: Vec<&str> = cx.type_parameter_names_of(cx.file_of(path)).iter().map(|name| cx.run.texts.get(*name)).collect();
            names.sort_unstable();
            names.join(" ")
        };
        assert_eq!([of("user.x"), of("empty.x")], ["C D F M T", ""]);
    });
}

#[test]
fn a_parameter_of_a_literal_is_what_the_called_function_says_it_is() {
    let asked = |has: &str, calls: &[String], arg: u32, at: u32| {
        let each = |line: u32, takes: &str| {
            let params = [param("all", r#""type":"Club""#), param("run", &format!(r#""type":"{takes}""#)), param("open", "")];
            function("each", [line, line], &list("params", &params))
        };
        let classes = [class("Club", [1, 4], &[each(2, "Take<Kit,Club,>")], ""), class("Cup", [5, 8], &[each(6, "Take<Kit,Club>")], "")];
        let user = fields(&[&list("classes", &classes), &list("functions", &[function("play", [10, 19], &list("calls", calls)), each(21, "Take<Kit,Cup,>")])]);
        let stated = format!(r#""has":{{{has}}}"#);
        crate::tests::with_run(Given { language: "java", hooks: &TAKES, stated: &stated, files: &[("user.x", &user)], ..Given::default() }, |cx| {
            let place = place(cx, "play");
            let (model, name) = (cx.run.model(), calls[0].split('"').nth(3).unwrap());
            let from = cx.site("user.x", "play", 11).call.receiver_from(model).unwrap().of(model).handed.unwrap();
            let handed = CallInfoReceiverFromHanded { arg, param: at, ..*from.of(model) };
            typed(cx, cx.handed_parameter_point(place, Receiver::none(place.consumer), cx.name(name), &handed, false))
        })
    };
    // The call that a parameter of the literal is the receiver of; it says on which line the literal is handed over.
    let on = |name: &str, line: u32, more: &str| {
        [call(name, line, more), call("it.wear", 11, r#""receiverFrom":{"from":"each","handed":{"line":12,"arg":1,"param":1}}"#)]
    };
    let has = r#""functionTypeParameters":true"#;
    let one = on("each", 12, "");
    assert_eq!(asked(has, &one, 1, 1), "user.x Cup");
    assert_eq!(
        [asked("", &one, 1, 1), asked(has, &one, 0, 0), asked(has, &one, 1, 0), asked(has, &one, 1, 2)],
        ["nothing"; 4],
        "no such rule, no function, no class, no text"
    );
    assert_eq!([asked(has, &one, 1, 3), asked(has, &one, 2, 0), asked(has, &one, 3, 0)], ["nothing"; 3]);
    assert_eq!(
        [asked(has, &on("each", 13, ""), 1, 1), asked(has, &on("warm", 12, ""), 1, 1)],
        ["nothing"; 2],
        "no call of the name there, or none that leads on"
    );
    let by = |types: [&str; 2]| {
        let calls = types.map(|class| call("it.each", 12, &format!(r#""receiverType":"{class}""#)));
        asked(has, &[&calls[..], &on("each", 13, "")].concat(), 1, 1)
    };
    assert_eq!([by(["Club", "Club"]), by(["Club", "Cup"])], ["user.x Club", "nothing"], "two calls that lead to two functions");
}
