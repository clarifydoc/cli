use crate::tests::{class, classes, fields, function, list, method, with_run, Given};
use crate::Site;

/// Where `super` at the line of the caller goes, as `<symbol>:<line>`.
fn target(files: &[(&str, &str)], caller: &str, line: u32) -> Option<String> {
    with_run(Given { language: "ruby", files, ..Given::default() }, |cx| {
        let file = cx.file_of(files[0].0);
        let link = cx.super_target(Site::unwritten(file, cx.name(caller), cx.name("super"), line)).unwrap()?;
        Some(format!("{} {}:{}", cx.run.path(link.target_file), cx.run.texts.get(link.target_symbol), link.target_line))
    })
}

fn found(target: &str) -> Option<String> {
    Some(target.to_string())
}

#[test]
fn super_goes_to_the_method_that_the_base_has() {
    let club = |more: &str| class("Club", [1, 9], &[method("kick", 2), method("initialize", 4), method("rest", 6)], more);
    let team = class("Team", [10, 19], &[method("kick", 12), method("init", 14)], r#""extends":"Group""#);
    let group = class("Group", [20, 29], &[method("rest", 22)], "");
    let file = classes(&[club(r#""extends":"Team""#), team, group]);
    let of = |caller: &str| target(&[("a.rb", &file)], caller, 2);
    assert_eq!(of("Club.kick"), found("a.rb Team.kick:12"));
    assert_eq!(of("Club.rest"), found("a.rb Group.rest:22"), "the base has it from its own");
    assert_eq!(of("Club.initialize"), found("a.rb Team.init:14"), "a constructor goes to one, whatever it is called");
    assert_eq!(of("Club.sing"), None);
    for caller in ["kick", ".kick", "Gone.kick"] {
        assert_eq!(of(caller), None, "{caller}");
    }
    let outside = classes(&[club(r#""extends":"Library""#)]);
    assert_eq!(target(&[("a.rb", &outside)], "Club.kick", 2), None, "the base is of a library");
}

#[test]
fn of_two_classes_of_a_name_the_one_around_the_call_has_the_base() {
    let club = |at: u32, base: &str| class("Club", [at, at + 5], &[method("kick", at + 1)], base);
    let base = |name: &str, at: u32| class(name, [at, at + 5], &[method("kick", at + 1)], "");
    let rows = [club(1, r#""extends":"Team""#), club(10, r#""extends":"Group""#), base("Team", 20), base("Group", 30)];
    let file = classes(&rows);
    assert_eq!(target(&[("a.rb", &file)], "Club.kick", 2), found("a.rb Team.kick:21"));
    assert_eq!(target(&[("a.rb", &file)], "Club.kick", 11), found("a.rb Group.kick:31"));
}

#[test]
fn super_in_a_module_goes_to_the_first_class_that_is_put_behind_it() {
    let puts = |name: &str, at: u32, kind: &str, own: &str| {
        let mixin = list("mixins", &[format!(r#"{{"name":"Premium::Club","kind":"{kind}"}}"#)]);
        class(name, [at, at + 5], &[method(own, at + 1)], &mixin)
    };
    let module = classes(&[class("Premium::Club", [1, 9], &[method("kick", 2)], "")]);
    let takers = classes(&[
        puts("Team", 1, "include", "kick"),
        puts("Group", 10, "prepend", "rest"),
        puts("Club", 20, "prepend", "kick"),
        puts("Youth", 30, "prepend", "kick"),
    ]);
    let files = [("premium.rb", module.as_str()), ("club.rb", takers.as_str())];
    assert_eq!(target(&files, "Premium::Club.kick", 2), found("club.rb Club.kick:21"));
    assert_eq!(target(&files, "Premium::Club.sing", 2), None);
    assert_eq!(target(&files[..1], "Premium::Club.kick", 2), None, "nobody takes it");
    let free = fields(&[&list("functions", &[function("kick", [1, 2], "")])]);
    assert_eq!(target(&[("a.rb", &free)], "Premium::Club.kick", 1), None, "the file has no such class");
}
