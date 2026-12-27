use crate::classes::ancestors::Seen;
use crate::classes::{Hit, MemberSide};
use crate::tests::{borrowed, class, classes, fields, function, import, imports, list, with_run, Given};
use crate::{Cx, Res, Told, TypeRef};
use link_api::{Hooks, ImportedDirectory, NumberMap};

mod above;
mod given;
mod mixed;
mod parts;
mod sight;

/// As Go puts it: a type's methods are those of the files of its directory.
const GO: &str = r#""typesSpanFiles":true,"typePartsInDirectory":true,"directoryScope":true,"importsNameDirectories":true,"has":{"directoryMemberName":true}"#;
const GO_HOOKS: Hooks = Hooks { directory_member_name: Some(|name| !name.starts_with(char::is_uppercase)), ..Hooks::NONE };

fn go<'a>(files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { language: "go", hooks: &GO_HOOKS, stated: GO, files, ..Given::default() }
}

/// A field of a struct; an embedded one has the name of its type.
fn field(name: &str, of: &str, more: &str) -> String {
    format!(r#"{{"name":"{name}","type":"{of}"{more}}}"#)
}

fn embeds(types: &[&str]) -> String {
    list("properties", &types.iter().map(|of| field(of.trim_start_matches('*'), of, r#","markers":["embedded"]"#)).collect::<Vec<_>>())
}

fn method(name: &str, line: u32) -> String {
    function(name, [line, line], "")
}

/// The class of the file with its method.
fn at(cx: Cx, path: &str, name: &str) -> TypeRef {
    TypeRef { name: cx.name(name), file: cx.file_of(path) }
}

/// `file symbol line` of a hit.
fn read(cx: Cx, hit: Hit) -> String {
    format!("{} {} {}", cx.run.path(hit.file), cx.run.texts.get(hit.symbol), hit.line)
}

fn told(cx: Cx, found: Res<Told<Hit>>) -> Res<Told<String>> {
    Ok(match found? {
        Told::Is(hit) => Told::Is(read(cx, hit)),
        Told::Nothing => Told::Nothing,
        Told::Unsaid => Told::Unsaid,
    })
}

fn promoted(classes_of: &[String], name: &str) -> Told<String> {
    with_run(go(&[("cup/a.go", &classes(classes_of))]), |cx| told(cx, cx.promoted_method(at(cx, "cup/a.go", "Club"), cx.name(name), &mut Seen::default())))
        .unwrap()
}

#[test]
fn a_struct_has_the_methods_of_those_it_embeds() {
    let club = |types: &[&str]| class("Club", [1, 2], &[], &embeds(types));
    let squad = |types: &[&str]| class("Squad", [3, 5], &[method("Train", 4)], &embeds(types));
    let staff = |name: &str| class("Staff", [6, 9], &[method(name, 7)], "");
    let is = |text: &str| Told::Is(text.to_string());
    assert_eq!(promoted(&[club(&[]), squad(&[])], "Train"), Told::Unsaid, "nothing is embedded");
    assert_eq!(promoted(&[club(&["*Squad"]), squad(&[])], "Train"), is("cup/a.go Squad.Train 4"));
    assert_eq!(promoted(&[club(&["Squad"]), squad(&[])], "Rest"), Told::Unsaid);
    assert_eq!(promoted(&[club(&["Squad", "Staff"]), squad(&[]), staff("Train")], "Train"), Told::Nothing, "two on one level");
    assert_eq!(promoted(&[club(&["Squad"]), squad(&["Staff"]), staff("Train")], "Train"), is("cup/a.go Squad.Train 4"), "the nearest level");
    assert_eq!(promoted(&[club(&["Squad"]), squad(&["Staff", "Club"]), staff("Rest")], "Rest"), is("cup/a.go Staff.Rest 7"));
}

#[test]
fn a_field_of_the_name_hides_the_method() {
    let holds = |types: &str, name: &str| types.replace("\"properties\":[", &format!("\"properties\":[{},", field(name, "bool", "")));
    let staff = class("Staff", [6, 9], &[method("Rest", 7)], "");
    let of = |club: String, squad: String| promoted(&[class("Club", [1, 2], &[], &club), class("Squad", [3, 5], &[], &squad), staff.clone()], "Rest");
    assert_eq!(of(embeds(&["Squad"]), embeds(&["Staff"])), Told::Is("cup/a.go Staff.Rest 7".to_string()));
    assert_eq!(of(holds(&embeds(&["Squad"]), "Rest"), embeds(&["Staff"])), Told::Nothing);
    assert_eq!(of(embeds(&["Squad"]), holds(&embeds(&["Staff"]), "Rest")), Told::Nothing);
}

#[test]
fn a_name_in_small_letters_stays_in_its_directory() {
    let squad = classes(&[class("Squad", [3, 5], &[method("train", 4), method("Rest", 5)], "")]);
    let of = |path: &str, name: &str| {
        let club = classes(&[class("Club", [1, 2], &[], &embeds(&["Squad"]))]);
        with_run(go(&[("cup/a.go", &club), (path, &squad)]), |cx| {
            told(cx, cx.promoted_method(at(cx, "cup/a.go", "Club"), cx.name(name), &mut Seen::default())).unwrap()
        })
    };
    assert_eq!(of("cup/b.go", "train"), Told::Is("cup/b.go Squad.train 4".to_string()));
    assert_eq!([of("squad/b.go", "train"), of("squad/b.go", "Rest")], [Told::Unsaid, Told::Is("squad/b.go Squad.Rest 5".to_string())]);
}

#[test]
fn a_method_of_two_builds_is_no_one_answer() {
    let club = classes(&[class("Club", [1, 2], &[], &embeds(&["Squad"])), class("Squad", [3, 5], &[], "")]);
    let build = |line: u32| classes(&[class("Squad", [1, 9], &[method("Save", line)], r#""extension":true"#)]);
    let of = |files: &[(&str, &str)], class: &str| {
        with_run(go(files), |cx| told(cx, cx.promoted_method(at(cx, "cup/a.go", class), cx.name("Save"), &mut Seen::default())).unwrap())
    };
    let (linux, windows) = (build(2), build(4));
    assert_eq!(of(&[("cup/a.go", &club), ("cup/save_linux.go", &linux)], "Club"), Told::Is("cup/save_linux.go Squad.Save 2".to_string()));
    assert_eq!(of(&[("cup/a.go", &club), ("cup/save_linux.go", &linux), ("cup/save_windows.go", &windows)], "Club"), Told::Nothing);
}

#[test]
fn an_interface_has_the_methods_of_those_it_embeds() {
    let interface = |name: &str, line: u32, methods: &[String], embeds: &[&str]| {
        let embeds: Vec<String> = embeds.iter().map(|name| format!("\"{name}\"")).collect();
        class(name, [line, line + 3], methods, &fields(&[r#""kind":"interface""#, &list("embeds", &embeds)]))
    };
    let of = |rows: &[String]| {
        with_run(go(&[("cup/a.go", &classes(rows))]), |cx| {
            told(cx, cx.embedded_interface_method(at(cx, "cup/a.go", "Club"), cx.name("Play"), &Seen::default())).unwrap()
        })
    };
    let (playable, coached) = (interface("Playable", 11, &[method("Play", 12)], &[]), interface("Coached", 21, &[method("Play", 22)], &["Club"]));
    assert_eq!(of(&[interface("Club", 1, &[], &["Playable", "Gone", "<>"]), playable.clone()]), Told::Is("cup/a.go Playable.Play 12".to_string()));
    assert_eq!(of(&[interface("Club", 1, &[], &["Playable", "Coached"]), playable.clone(), coached]), Told::Nothing);
    assert_eq!(of(&[interface("Club", 1, &[], &["Coached"]), interface("Coached", 21, &[], &["Club"])]), Told::Unsaid, "they embed each other");
    assert_eq!(of(&[class("Club", [1, 4], &[], r#""embeds":["Playable"]"#), playable]), Told::Unsaid, "a class is no interface");
}

#[test]
fn an_embedded_type_is_what_its_alias_stands_for() {
    let alias = |name: &str, target: &str| list("typeAliases", &[format!(r#"{{"name":"{name}","type":"{target}","line":9}}"#)]);
    let of = |here: &str, beside: &str, written: &str| {
        let own = fields(&[&classes(&[class("Club", [1, 2], &[], &embeds(&[written]))]), here]);
        let other = fields(&[&classes(&[class("Squad", [3, 5], &[method("Train", 4)], "")]), beside]);
        with_run(go(&[("cup/a.go", &own), ("cup/b.go", &other)]), |cx| {
            told(cx, cx.promoted_method(at(cx, "cup/a.go", "Club"), cx.name("Train"), &mut Seen::default())).unwrap()
        })
    };
    let found = Told::Is("cup/b.go Squad.Train 4".to_string());
    assert_eq!([of("", &alias("Team", "Squad"), "*Team"), of(&alias("Team", "Squad"), "", "Team[Player]")], [found.clone(), found]);
    assert_eq!(of(&alias("Team", "Squad"), &alias("Team", "Fans"), "Team"), Told::Is("cup/b.go Squad.Train 4".to_string()), "that of the file itself");
    assert_eq!(of("", "", "Team"), Told::Unsaid);
}

#[test]
fn the_nearest_answer_is_what_the_asker_says() {
    let rows = [class("Club", [1, 2], &[], &embeds(&["Squad", "Staff"])), class("Squad", [3, 5], &[], ""), class("Staff", [6, 9], &[], "")];
    with_run(go(&[("cup/a.go", &classes(&rows))]), |cx| {
        let of = |seen: &mut NumberMap<TypeRef, ()>, id: fn(&&str) -> bool| {
            let name = |at: TypeRef| Ok(Told::Is(cx.run.texts.get(at.name)));
            cx.nearest_embedded(at(cx, "cup/a.go", "Club"), cx.name("Rest"), seen, &name, &id).unwrap()
        };
        let mut seen = NumberMap::default();
        assert_eq!(of(&mut seen, |_| true), Told::Is("Staff"), "of two that are the same the last one");
        assert_eq!(of(&mut seen, |_| true), Told::Unsaid, "nobody is asked twice");
        assert_eq!(of(&mut NumberMap::default(), |name| *name == "Squad"), Told::Nothing);
    });
}

fn spanning<'a>(files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { language: "csharp", stated: r#""typesSpanFiles":true"#, files, ..Given::default() }
}

/// A language whose classes have parts in several files, with these further rules.
fn beside(rules: &str, files: &[(&str, &str)], near: Option<&str>) -> Option<String> {
    let given = spanning(files);
    with_run(Given { stated: &fields(&[given.stated, rules]), ..given }, |cx| {
        let hit = cx.method_beside_class(at(cx, files[0].0, "Club"), cx.name("Play"), near.map(|near| cx.file_of(near))).unwrap();
        hit.map(|hit| read(cx, hit))
    })
}

fn part(line: u32, more: &str) -> String {
    classes(&[class("Club", [line, line + 5], &[method("Play", line + 1)], more)])
}

fn declared(more: &str) -> String {
    classes(&[class("Club", [1, 9], &[], more)])
}

#[test]
fn a_part_in_the_directory_has_the_method() {
    let (club, one, other) = (declared(""), part(2, ""), part(20, ""));
    let files = |second: &'static str| [("cup/a.cs", &*club), ("cup/b.cs", &*one), (second, &*other)];
    assert_eq!(beside("", &files("cup/c.cs")[..2], None).as_deref(), Some("cup/b.cs Club.Play 3"));
    assert_eq!(beside("", &files("cup/c.cs"), None), None, "two of them");
    assert_eq!(beside("", &files("cup/c.cs"), Some("cup/c.cs")).as_deref(), Some("cup/c.cs Club.Play 21"), "that of the caller");
    assert_eq!(beside("", &files("staff/c.cs"), None).as_deref(), Some("cup/b.cs Club.Play 3"), "that beside the class");
    let twice = [("cup/a.cs", &*club), ("cup/b.cs", &*one)];
    assert_eq!(beside(r#""caseInsensitiveNames":true"#, &twice, None).as_deref(), Some("cup/b.cs Club.Play 3"));
}

#[test]
fn a_part_of_another_type_does_not_count() {
    let of = |own: &str, other: &str, path: &str, rules: &str| beside(rules, &[("cup/a.cs", &declared(own)), (path, &part(2, other))], None).is_some();
    assert!(of("", "", "staff/b.cs", ""), "another directory of the project");
    assert!(!of("", "", "staff/b.cs", r#""typePartsInDirectory":true"#));
    assert!(!of(r#""properties":[{"name":"Play"}]"#, "", "staff/b.cs", ""), "a field has the name");
    assert!(of(r#""properties":[{"name":"Play"}]"#, "", "cup/b.cs", ""));
    assert!(!of("", r#""fileLocal":true"#, "cup/b.cs", ""));
    assert!(!of(r#""namespace":"Cup""#, r#""namespace":"Staff""#, "cup/b.cs", ""));
    assert!(of(r#""namespace":"Cup""#, r#""namespace":"Cup""#, "cup/b.cs", "") && of(r#""namespace":"Cup""#, "", "cup/b.cs", ""));
    let files = [("cup/a.cs", &*declared("")), ("cup/b.vb", &*part(2, ""))];
    crate::tests::with_shared(
        r#""familyOfExtension":{"cs":"dotnet","vb":"basic"}"#,
        spanning(&files),
        |_, _| (),
        |cx| {
            assert_eq!(cx.method_beside_class(at(cx, "cup/a.cs", "Club"), cx.name("Play"), None), Ok(None), "a file of another family");
        },
    );
}

#[test]
fn the_file_of_the_one_declaration_takes_no_other() {
    let rules = r#""memberBlocks":{"self":"self","selfType":"Self"}"#;
    let of = |other: &str, near: &str| beside(rules, &[("cup/a.cs", &declared("")), ("cup/b.cs", &part(2, other))], Some(near)).is_some();
    assert_eq!([of("", "cup/a.cs"), of("", "cup/b.cs"), of(r#""extension":true"#, "cup/a.cs")], [false, true, true]);
}

#[test]
fn a_class_whose_part_states_the_base_has_it() {
    let of = |own: &str, other: &str, path: &str| {
        let beside = classes(&[class("Club", [2, 9], &[], other)]);
        with_run(spanning(&[("cup/a.cs", &declared(own)), (path, &beside)]), |cx| {
            cx.base_of_split_type(at(cx, "cup/a.cs", "Club")).unwrap().map(|base| cx.run.texts.get(base).to_string())
        })
    };
    let team = r#""extends":"Team""#;
    assert_eq!(of("", team, "cup/b.cs").as_deref(), Some("Team"));
    assert_eq!([of("", "", "cup/b.cs"), of("", team, "staff/b.cs")], [None, None]);
    assert_eq!(of(r#""namespace":"Cup""#, r#""extends":"Team","namespace":"Staff""#, "cup/b.cs"), None);
}

#[test]
fn a_module_hands_on_what_is_for_its_users() {
    let given = |name: &str, line: u32, more: &str| function(name, [line, line], more);
    let club = classes(&[class("Club", [1, 9], &[], "")]);
    let timed = class(
        "Timed",
        [1, 9],
        &[given("start", 2, r#""injected":true,"isExported":true"#), given("stop", 3, r#""injected":true"#), given("rest", 4, r#""isExported":true"#)],
        r#""injectedUses":["Drill","Gone"]"#,
    );
    let drill = class("Drill", [10, 19], &[given("run", 11, r#""injected":true,"isExported":true"#)], r#""injectedUses":["Timed"]"#);
    let files = [("club.ex", club), ("timed.ex", classes(&[timed, drill]))];
    with_run(Given { files: &borrowed(&files), ..Given::default() }, |cx| {
        let of = |module: &str, name: &str| cx.injected_in(cx.name(module), cx.file_of("club.ex"), cx.name(name)).unwrap().map(|hit| read(cx, hit));
        assert_eq!([of("Timed", "start"), of("Timed", "run")].map(Option::unwrap), ["timed.ex Timed.start 2", "timed.ex Drill.run 11"]);
        assert_eq!([of("Timed", "stop"), of("Timed", "rest"), of("Gone", "start")], [None, None, None]);
    });
}

#[test]
fn a_property_of_a_base_runs_the_accessor_of_the_class() {
    let rows = [class("Club", [1, 9], &[method("getCount", 2)], r#""extends":"Team""#), class("Team", [10, 19], &[method("getCount", 12)], "")];
    with_run(Given { files: &[("a.pas", &classes(&rows))], ..Given::default() }, |cx| {
        let of = |found: &str, asked: &str| cx.accessor_override(cx.name(found), cx.name(asked), at(cx, "a.pas", "Club"), None).unwrap().map(|hit| hit.line);
        assert_eq!([of("Team.getCount", "Count"), of("Team.getCount", "GETCOUNT"), of("getNone", "None")], [Some(2), None, None]);
    });
}

#[test]
fn a_call_gives_nothing_through_a_property() {
    let rows = [class("Club", [1, 9], &[method("play", 2)], "")];
    let mark = |run: &link_api::Run, tables: &mut crate::Tables| {
        let name = run.texts.keep("Club.name");
        tables.symbols.declare(run.file("a.ts").unwrap(), name, crate::SymbolDef::new(name, 3, crate::SymbolDef::UNCALLABLE));
    };
    crate::tests::with_tables(Given { files: &[("a.ts", &classes(&rows))], ..Given::default() }, mark, |cx| {
        let of = |name: &str, class_side: bool| cx.called_member(at(cx, "a.ts", "Club"), cx.name(name), class_side).unwrap().map(|hit| hit.line);
        assert_eq!([of("play", false), of("name", false), of("play", true), of("rest", false)], [Some(2), None, None, None]);
        assert!(cx.find_method_in_class(cx.name("Club"), cx.file_of("a.ts"), cx.name("name"), None, MemberSide::Instance, false).unwrap().is_some());
    });
}

#[test]
fn a_package_declares_an_alias_for_the_one_that_imports_it() {
    let alias = |target: &str| list("typeAliases", &[format!(r#"{{"name":"Team","type":"{target}","line":9}}"#)]);
    let import_squad = |more: &str| imports(&[import("squad", more)]);
    const HOOKS: Hooks = Hooks { package_directory: Some(|_, source, _, _| ImportedDirectory::At(source.into())), ..Hooks::NONE };
    let of = |import: &str, aliases: [&str; 3], clauses: [&str; 3], name: &str| {
        let clause = |of: &str| if of.is_empty() { String::new() } else { format!(r#""packageClause":"{of}""#) };
        let files = ["squad/a.go", "squad/b.go", "squad/c.go"];
        let holds: Vec<String> = (0..3).map(|at| fields(&[if aliases[at].is_empty() { "" } else { aliases[at] }, &clause(clauses[at])])).collect();
        let mut given = vec![("cup/a.go", import)];
        given.extend((0..3).map(|at| (files[at], holds[at].as_str())));
        let stated = r#""directoryScope":true,"importsNameDirectories":true,"has":{"packageDirectory":true}"#;
        with_run(Given { language: "go", hooks: &HOOKS, stated, files: &given, ..Given::default() }, |cx| {
            let index = cx.tables.type_aliases.as_ref().expect("the aliases");
            let found = cx.declared_in_package(index, name, cx.file_of("cup/a.go")).unwrap();
            found.map(|found| cx.run.texts.get(found.target).to_string())
        })
    };
    let (squad, fans, named) = (alias("Squad"), alias("Fans"), import_squad(r#""specifiers":["squad"]"#));
    assert_eq!(of(&named, [&squad, "", ""], [""; 3], "squad.Team").as_deref(), Some("Squad"));
    assert_eq!(of(&named, [&squad, &fans, ""], [""; 3], "squad.Team"), None, "they differ");
    assert_eq!(of(&named, [&squad, &fans, ""], ["squad", "main", "squad"], "squad.Team").as_deref(), Some("Squad"), "the package of most files");
    assert_eq!(of(&named, [&squad, "", ""], ["squad", "main", ""], "squad.Team"), None, "no package has the most");
    assert_eq!(of(&import_squad(r#""specifiers":["squad"],"isType":true"#), [&squad, "", ""], [""; 3], "squad.Team"), None);
    for name in ["cup.Team", "Team", "squad.2nd", "squad.Team.Of", ""] {
        assert_eq!(of(&named, [&squad, "", ""], [""; 3], name), None, "{name}");
    }
}

#[test]
fn a_block_of_the_caller_s_own_unit_comes_before_that_of_the_type() {
    let from = |line: u32, of: &str| function("from", [line, line], of);
    let given = r#""traitImpl":"From<u32>""#;
    let badge = |method: &str| fields(&[r#""projectId":"league""#, &classes(&[class("Badge", [1, 9], &[method.to_string()], "")])]);
    let block = |project: &str, more: &str| fields(&[&format!(r#""projectId":"{project}""#), &classes(&[class("Badge", [2, 8], &[from(3, given)], more)])]);
    let of = |rules: &str, badge: &str, block: &str| {
        let caller = r#""projectId":"cup""#;
        let files = [("league/badge.rs", badge), ("cup/part.rs", block), ("cup/main.rs", caller)];
        with_run(Given { language: "rust", stated: rules, files: &files, ..Given::default() }, |cx| {
            let of = |file: &str| cx.own_units_part(cx.file_of(file), at(cx, "league/badge.rs", "Badge"), cx.name("from"));
            assert_eq!(of("league/badge.rs"), Ok(None), "the caller is of the unit of the type");
            of("cup/main.rs").unwrap().map(|hit| read(cx, hit))
        })
    };
    let (rules, extends) = (r#""typesSpanFiles":true,"memberBlocks":{"self":"self","selfType":"Self"}"#, r#""extension":true"#);
    assert_eq!(of(rules, &badge(&from(3, given)), &block("cup", extends)).as_deref(), Some("cup/part.rs Badge.from 3"));
    assert_eq!(of(r#""typesSpanFiles":true"#, &badge(&from(3, given)), &block("cup", extends)), None);
    assert_eq!(of(rules, &badge(&from(3, "")), &block("cup", extends)), None, "the type has it of its own");
    assert_eq!(of(rules, &badge(&method("play", 3)), &block("cup", extends)), None);
    assert_eq!(of(rules, &badge(&from(3, given)), &block("cup", "")), None, "a type of its own");
    assert_eq!(of(rules, &badge(&from(3, given)), &block("staff", extends)), None, "a block of a third unit");
}
