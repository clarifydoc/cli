use super::*;

/// What `save`, called in `play` inside `with` these subjects, is: `club` is declared as a `Club` that has it, `rival` as a
/// `Rival` that has none, and nobody knows what `lost` is.
fn within(subjects: &str, more: &str, change: impl FnOnce(Site) -> Site) -> (Answer, Option<String>) {
    let call = calls("save", 5, &fields(&[&format!(r#""withSubjects":[{subjects}]"#), more]));
    let params = r#""params":[{"name":"club","type":"Club"},{"name":"rival","type":"Rival"}]"#;
    let play = function("play", [4, 9], &fields(&[params, &call]));
    let types = [class("Club", [11, 19], &[function("save", [12, 13], "")], ""), class("Rival", [21, 29], &[], "")];
    let own = holding(&[&play, &function("save", [31, 32], "")], &types.each_ref().map(String::as_str), "");
    with_run(Given { files: &[(CLUB, &own)], ..Given::default() }, |cx| {
        let link = cx.resolve_call_to_definition_body(change(cx.site(CLUB, "play", 5)));
        let name = link.as_ref().ok().and_then(|link| Some(cx.run.texts.get(link.as_ref()?.call_name).to_owned()));
        (told(cx, link), name)
    })
}

#[test]
fn a_bare_name_is_a_member_of_the_subject_around_it() {
    let of = |subjects: &str, more: &str| within(subjects, more, |site| site);
    let save = Some("save".to_owned());
    assert_eq!(of(r#""club""#, ""), (found("Club.save", 12), save.clone()));
    assert_eq!(of(r#""lost","rival","club""#, ""), (found("Club.save", 12), save.clone()), "the first that has it");
    assert_eq!(of(r#""rival""#, ""), (found("save", 31), save.clone()), "it has none, so the name is a bare one");
    assert_eq!(of(r#""lost""#, ""), (found("save", 31), save), "nobody knows what it is");
    assert_eq!(within(r#""club""#, "", |site| Site { reference: true, ..site }).0, found("save", 31), "a name that is read");
}

#[test]
fn a_name_after_a_dot_is_a_member_of_the_subject_alone() {
    let of = |subjects: &str| within(subjects, r#""withMember":true,"receiverCut":true"#, |site| site).0;
    assert_eq!([of(r#""club""#), of(r#""rival""#)], [found("Club.save", 12), Ok(None)]);
}

#[test]
fn what_is_kept_beside_the_link_has_the_name_that_the_call_writes() {
    let call = calls("save", 5, r#""withSubjects":["club"]"#);
    let play = holding(&[&function("play", [4, 9], &fields(&[r#""params":[{"name":"club","type":"Club"}]"#, &call]))], &[], "");
    let declared = holding(&[], &[&class("Club", [1, 9], &[function("save", [2, 3], "")], r#""kind":"interface""#)], "");
    let runs = holding(&[], &[&class("HomeClub", [1, 9], &[function("save", [4, 5], "")], r#""implements":["Club"]"#)], "");
    with_run(Given { files: &[("play.go", &play), (CLUB, &declared), (MATCH, &runs)], ..Given::default() }, |cx| {
        assert_eq!(told(cx, asked(cx, "play", 5)), found("HomeClub.save", 4));
        let beside = cx.caches.calls.extra.borrow();
        let names: Vec<_> = beside.iter().map(|made| (cx.run.texts.get(made.link.target_symbol), cx.run.texts.get(made.link.call_name))).collect();
        assert_eq!(names, [("Club.save", "save")]);
    });
}
