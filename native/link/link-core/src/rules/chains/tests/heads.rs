//! What the head of a receiver is.

use super::*;

#[test]
fn a_name_is_what_the_caller_says_it_is() {
    let play = function("play", [20, 29], &fields(&[&locals(&[typed("club", "Club")]), &list("params", &[typed("kit", "Kit")])]));
    let rows = [holds("Club", [1, 4], &[typed("kit", "Kit")]), holds("Kit", [5, 8], &[])];
    let file = fields(&[&classes(&rows), &functions(&[play])]);
    let of = |chain: &str| point_of(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), "play", chain);
    assert_eq!([of("club"), of("kit"), of("club.kit"), of("fans")], [ok("a.ts Club"), ok("a.ts Kit"), ok("a.ts Kit"), ok("none")]);
    assert_eq!([of("club.fans"), of("club.fans.kit")], [ok("none"), ok("none")]);
    assert_eq!([of("new Kit()"), of("new Fans()"), of("Kit()")], [ok("a.ts Kit"), ok("none"), ok("a.ts Kit")]);
}

#[test]
fn the_longest_path_that_a_local_states_comes_first() {
    let stated = locals(&[typed("cup.home", "Club"), typed("cup.home.kit", "Kit"), typed("cup", "Cup")]);
    let play = function("play", [20, 29], &stated);
    let rows = [holds("Club", [1, 2], &[typed("kit", "Cup")]), holds("Kit", [3, 4], &[]), holds("Cup", [5, 6], &[typed("home", "Kit")])];
    let file = fields(&[&classes(&rows), &functions(&[play])]);
    let of = |chain: &str| point_of(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), "play", chain);
    assert_eq!([of("cup"), of("cup.home"), of("cup.home.kit")], [ok("a.ts Cup"), ok("a.ts Club"), ok("a.ts Kit")]);
}

#[test]
fn a_member_of_the_caller_is_read_off_its_class() {
    let squad = class("Squad", [1, 9], &[function("play", [2, 3], "")], &list("properties", &[typed("kit", "Kit")]));
    let file = fields(&[&classes(&[squad, holds("Kit", [10, 12], &[])]), &functions(&[function("rest", [20, 21], "")])]);
    let of = |symbol: &str, chain: &str| point_of(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), symbol, chain);
    assert_eq!([of("Squad.play", "this.kit"), of("Squad.play", "this.fans")], [ok("a.ts Kit"), ok("none")]);
    assert_eq!([of("rest", "this.kit"), of("rest", "this.fans")], [ok("a.ts Kit"), ok("none")], "a caller in no class has any member of the file");
}

#[test]
fn a_member_that_the_function_states_needs_no_class() {
    let play = function("play", [20, 29], &locals(&[typed("this.kit", "Kit")]));
    let file = fields(&[&classes(&[holds("Kit", [10, 12], &[])]), &functions(&[play])]);
    let of = |chain: &str| point_of(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), "play", chain);
    assert_eq!([of("this.kit"), of("this.fans")], [ok("a.ts Kit"), ok("none")]);
}

#[test]
fn a_component_has_the_members_that_a_file_installs() {
    let install = |rows: &[&str]| {
        let members: Vec<String> = rows.iter().map(|name| format!(r#"{{"name":"{name}","binding":"kit","line":1}}"#)).collect();
        fields(&[
            &list("globalMembers", &members),
            &functions(&[function("<setup>", [1, 9], &locals(&[typed("kit", "Kit")]))]),
            &classes(&[holds("Kit", [1, 2], &[])]),
        ])
    };
    let page = functions(&[function("play", [1, 2], "")]);
    let of = |rows: &[&str], installer: &str| {
        let shared = r#""familyOfExtension":{"ts":"web","go":"go"}"#;
        let files = [("a.ts", page.as_str()), (installer, &install(rows))];
        with_shared(
            shared,
            Given::of(&Hooks::NONE, "", &files),
            |_, _| (),
            |cx| Ok(told(cx, cx.chain_point(place(cx, "a.ts", "play"), &steps(cx, "this.$kit"), 0, false, None, None)?)),
        )
    };
    assert_eq!(of(&["$kit", "$fans"], "main.ts"), ok("main.ts Kit"));
    assert_eq!([of(&["$fans"], "main.ts"), of(&["$kit", "$kit"], "main.ts"), of(&["$kit"], "main.go")], [ok("none"), ok("none"), ok("none")]);
}

#[test]
fn a_call_without_receiver_gives_what_its_function_does() {
    let make = |more: &str| function("makeKit", [30, 31], more);
    let play = function("play", [20, 29], &calls("makeKit", 21, ""));
    let file =
        |makes: String| fields(&[&classes(&[holds("Kit", [1, 2], &[]), holds("Club", [3, 4], &[typed("kit", "Kit")])]), &functions(&[play.clone(), makes])]);
    let of = |makes: String, chain: &str| point_of(Given::of(&Hooks::NONE, "", &[("a.ts", &file(makes))]), "play", chain);
    assert_eq!([of(make(r#""returnType":"Kit""#), "makeKit()"), of(make(""), "makeKit()")], [ok("a.ts Kit"), ok("none")]);
    assert_eq!(of(make(r#""returnType":"Club""#), "makeKit().kit"), ok("a.ts Kit"));
}

#[test]
fn a_variable_of_a_namespace_has_its_whole_name() {
    let binding = |name: &str| list("moduleBindings", &[format!(r#"{{"name":"{name}","type":"Kit","line":1}}"#)]);
    let play = functions(&[function("play", [20, 29], "")]);
    let of = |name: &str, chain: &str| {
        let file = fields(&[&classes(&[holds("Kit", [1, 2], &[])]), &binding(name), &play]);
        point_of(Given { language: "ruby", files: &[("a.rb", &file)], ..Given::default() }, "play", chain)
    };
    assert_eq!([of("League::TABLE", "League::TABLE"), of("TABLE", "League::TABLE")], [ok("a.rb Kit"), ok("none")]);
}

#[test]
fn a_receiver_ends_at_a_class_with_a_step_on_it() {
    let rows = [holds("Club", [1, 4], &[typed("kit", "Kit")]), holds("Kit", [5, 8], &[])];
    let file = fields(&[&classes(&rows), &functions(&[function("play", [20, 29], "")])]);
    let of = |chain: &str| point_of(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), "play", chain);
    assert_eq!([of("Club.kit"), of("Club"), of("Fans.kit")], [ok("a.ts Kit"), ok("none"), ok("none")]);
}

#[test]
fn what_a_receiver_is_called_and_whether_it_is_of_the_project() {
    let play = function("play", [20, 29], &fields(&[&locals(&[typed("club", "Club")]), &calls("club.kit.wash", 21, "")]));
    let file = fields(&[&classes(&[holds("Club", [1, 4], &[typed("kit", "Kit")]), holds("Kit", [5, 8], &[])]), &functions(&[play])]);
    with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
        let site = cx.site("a.ts", "play", 21);
        let of = |name: &str| cx.chain_receiver_type(crate::Site { name: cx.name(name), ..site }).unwrap().map(|(name, known)| (cx.run.texts.get(name), known));
        assert_eq!([of("club.kit.wash"), of("club.wash"), of("club.fans.sing")], [Some(("Kit", true)), None, None]);
    });
}

#[test]
fn a_cut_head_is_the_receiver_where_it_has_the_callers_class() {
    let play = |of: &str, more: &str| function("play", [2, 5], &fields(&[&list("params", &[typed("kit", of)]), &calls("kit.wash", 3, more)]));
    let asked = |symbol: &str, method: String, head: &str| {
        let file = fields(&[&classes(&[class("Kit", [1, 9], std::slice::from_ref(&method), "")]), &functions(&[method])]);
        with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
            let caller = cx.file_of("a.ts");
            let row = &cx.run.analysis(caller).functions.of(cx.run.model())[0].calls.of(cx.run.model())[0];
            cx.cut_head_is_receiver(crate::Site::new(caller, cx.name(symbol), row, false), steps(cx, head)[0])
        })
    };
    let cut = r#""receiverCut":true"#;
    assert_eq!(asked("Kit.play", play("Kit", cut), "kit"), Ok(true));
    assert_eq!(asked("Kit.play", play("Kit", ""), "kit"), Ok(false), "the call has its whole receiver");
    assert_eq!([asked("Kit.play", play("Kit", cut), "kit()"), asked("Kit.play", play("Kit", cut), "fan")], [Ok(false), Ok(false)]);
    assert_eq!([asked("Kit.play", play("Club", cut), "kit"), asked("play", play("Kit", cut), "kit")], [Ok(false), Ok(false)]);
}

#[test]
fn a_class_is_reached_by_the_path_of_its_package() {
    let make = |of: &str| function("make", [2, 2], &format!(r#""returnType":"{of}""#));
    let of = |chain: &str| {
        let own = functions(&[function("play", [1, 9], "")]);
        let club = class("Club", [1, 9], &[make("Kit")], "");
        let league = fields(&[r#""packageName":"cup.league""#, &classes(&[club, holds("Kit", [10, 12], &[])])]);
        point_of(Given { language: "java", files: &[("A.java", &own), ("Club.java", &league)], ..Given::default() }, "play", chain)
    };
    assert_eq!([of("cup.league.Club.make()"), of("league.Club.make()"), of("cup.league.Fans.make()")], [ok("Club.java Kit"), ok("none"), ok("none")]);
    assert_eq!(of("cup.league.Club"), ok("none"), "a path without a call is linked by its class");
}

#[test]
fn a_call_on_a_class_reads_the_class_itself() {
    let find = |more: &str| function("find", [2, 3], &fields(&[r#""returnType":"self""#, more]));
    let of = |more: &str| {
        let file = fields(&[&classes(&[class("Club", [1, 9], &[find(more)], "")]), &functions(&[function("play", [20, 29], "")])]);
        point_of(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), "play", "Club.find()")
    };
    assert_eq!([of(r#""classLevel":true"#), of("")], [ok("a.ts Club itself"), ok("a.ts Club")]);
}
