use crate::tests::{at, class, classes, fields, function, import, imports, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;
use link_api::Text;

fn below(name: &str, line: u32, bases: &[&str], more: &str) -> String {
    let written: Vec<String> = bases.iter().map(|base| format!("\"{base}\"")).collect();
    class(name, [line, line + 1], &[], &fields(&[&list("implements", &written), more]))
}

/// The names of a set, by their letters.
fn sorted<'m>(cx: Cx<'_, 'm>, names: &[Text]) -> Vec<String> {
    let mut names: Vec<String> = names.iter().map(|name| cx.run.texts.get(*name).to_string()).collect();
    names.sort();
    names
}

#[test]
fn a_family_is_what_an_object_of_the_class_may_also_be() {
    let rows = [
        below("League::Club", 1, &["Team"], ""),
        below("Youth", 3, &["league.Club", "Timed"], ""),
        below("Team", 5, &["Group"], ""),
        below("Rival", 7, &["Team"], ""),
    ];
    with_run(Given { files: &[("a.py", &classes(&rows))], ..Given::default() }, |cx| {
        let family = |name: &str| sorted(cx, &cx.class_family(cx.name(name)));
        assert_eq!(family("League::Club"), ["Club", "Group", "Team", "Timed", "Youth"], "no class beside it");
        assert_eq!(family("app.Rival"), ["Group", "Rival", "Team"]);
        assert_eq!(family("Cup"), ["Cup"]);
        assert_eq!(sorted(cx, &cx.ancestor_names(cx.name("League::Club"))), ["Club", "Group", "Team"], "none below");
    });
}

#[test]
fn every_name_that_a_class_writes_above_itself_counts() {
    let mixes = r#""mixins":[{"name":"Scored","kind":"include"}],"includerExtends":["Drill"],"openMembers":true,"assignedMembers":["goals"]"#;
    let club = fields(&[
        &imports(&[import("desk", r#""aliases":{"Rows":"Row"}"#), import("late", r#""aliases":{"Rows":"RowMixin"}"#)]),
        &classes(&[below("Club", 1, &["Trained(views.Desk, Base)", "Repo[Player]", "Rows", "Ns :: Café"], mixes)]),
    ]);
    let seed = |to: &str| format!(r#"{{"kind":"seed","to":{{{to}}},"fn":"kit.KitTraining","line":1}}"#);
    let bound = fields(&[
        &list("moduleValueFlow", &[seed(r#""name":"Sheet""#), seed(r#""name":"Sheet","member":"run""#), seed(r#""name":"Page""#)]),
        &list(
            "exports",
            &[r#"{"name":"Kit","kind":"class","line":1,"sourceName":"KitTraining"}"#, r#"{"name":"Cup","kind":"class","line":2,"sourceName":"Cup"}"#],
        ),
    ]);
    with_run(Given { files: &[("a.py", &club), ("b.py", &bound)], ..Given::default() }, |cx| {
        let names = cx.supertype_names();
        let up = names.up.get(&cx.name("Club")).unwrap();
        assert_eq!(sorted(cx, up), ["Base", "Café", "Desk", "Drill", "Repo", "RowMixin", "Scored", "Trained"], "the last import holds");
        assert!(up.iter().all(|name| sorted(cx, names.down.get(name).unwrap()) == ["Club"]));
        assert!(names.open.contains_key(&cx.name("Club")));
        assert_eq!(sorted(cx, names.given.get(&cx.name("Club")).unwrap()), ["goals"]);
        let rebound = ["Kit", "Page", "Sheet", "Cup"].map(|name| names.rebound.get(&cx.name(name)).map(|to| sorted(cx, to)));
        let kit = || Some(vec!["KitTraining".to_string()]);
        assert_eq!(rebound, [kit(), kit(), kit(), None]);
    });
}

#[test]
fn a_name_that_a_base_shares_with_a_class_of_the_file_is_not_that_class() {
    // Python reads `library.Base` through the import, so it is not the `Base` beside `Junior`.
    let library = classes(&[class("Base", [1, 9], &[function("play", [2, 2], "")], "")]);
    let club = |base: &str| {
        let rows = [below("Base", 1, &[], ""), below("Junior", 3, &[base], ""), below("Youth", 5, &["Junior"], ""), below("Other", 7, &["Base"], "")];
        let taken = import("library.py", r#""specifiers":["library"],"isNamespace":true"#);
        fields(&[&imports(&[taken]), &classes(&rows)])
    };
    let of = |base: &str, class: &str| {
        let stated = fields(&[BY_PATH, r#""nestedClassesAreMembers":{}"#]);
        let given =
            Given { language: "python", hooks: &PATH_HOOKS, stated: &stated, files: &[("club.py", &club(base)), ("library.py", &library)], ..Given::default() };
        with_run(given, |cx| {
            let class = at(cx, "club.py", class);
            cx.only_namesake_base(class.file, class.name, cx.name("Base")).unwrap()
        })
    };
    assert_eq!([of("Base", "Junior"), of("Base", "Youth")], [false, false], "it is the file's own");
    assert_eq!([of("library.Base", "Junior"), of("library.Base", "Youth")], [true, true]);
    assert_eq!([of("library.Base", "Base"), of("library.Base", "Other")], [false, false]);
}
