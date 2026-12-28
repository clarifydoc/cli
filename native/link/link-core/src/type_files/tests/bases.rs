//! The bases of a class and the parts of a type.

use super::*;
use crate::basics::limits::MAX_BASE_DEPTH;

#[test]
fn the_number_of_type_arguments_tells_a_twin_and_the_name_alone_says_nothing() {
    let cup = classes(&[r#"{"name":"Outcome","line":3,"endLine":4}"#, r#"{"name":"Outcome","line":5,"endLine":6,"typeParameters":["T"]}"#]);
    let files = [("cup.x", cup.as_str()), ("draw.x", "")];
    let twin = |stated: &str, written: Option<&str>| {
        with(stated, &files, |cx| {
            let found = cx.arity_twin(cx.file_of("draw.x"), Some(1), written, cx.file_of("cup.x"), cx.name("Outcome"));
            found.map(|class| shown(cx.run, class))
        })
    };
    let stated = r#""typeParameterCountNamesClass":true"#;
    assert_eq!(twin(stated, Some("Outcome<Club>")).as_deref(), Some("cup.x Outcome@L5"));
    assert_eq!(twin(stated, Some("Outcome")).as_deref(), Some("cup.x Outcome@L3"));
    assert_eq!([twin(stated, None), twin("", Some("Outcome<Club>"))], [None, None]);
}

/// A language that tells the classes of a name by the one around them.
const BY_OWNER: &str = r#""twinClassesByOwner":true,"lexicalClassRanges":true"#;

/// `Club` nests a `Kit`, and so does `Rival`.
const TWINS: [&str; 4] = [
    r#"{"name":"Club","line":1,"endLine":9}"#,
    r#"{"name":"Kit","line":2,"endLine":4}"#,
    r#"{"name":"Rival","line":11,"endLine":19}"#,
    r#"{"name":"Kit","line":12,"endLine":14}"#,
];

#[test]
fn a_header_names_the_twin_that_its_path_leads_to() {
    let heir = classes(&[r#"{"name":"Scarf","line":1,"endLine":2}"#]);
    let two = classes(&TWINS);
    with(BY_OWNER, &[("club.x", &two), ("heir.x", &heir)], |cx| {
        let kit = at(cx, "club.x", "Kit");
        let base = |name: &str, written: Option<&str>| shown(cx.run, cx.base_as_written(cx.file_of("heir.x"), cx.name(name), written, kit).unwrap());
        assert_eq!([base("Scarf", Some("Club.Kit")), base("Scarf", Some("Rival.Kit"))], ["club.x Kit@L2", "club.x Kit@L12"]);
        assert_eq!([base("Scarf", None), base("Scarf", Some("")), base("Nobody", Some("Club.Kit"))], ["club.x Kit"; 3], "nothing is written, or by none");
        let club = at(cx, "club.x", "Club");
        assert_eq!(cx.base_as_written(cx.file_of("heir.x"), cx.name("Scarf"), Some("Club"), club).unwrap(), club, "it has no twin");
    });
}

#[test]
fn a_class_that_heads_itself_keeps_its_name() {
    let two = classes(&TWINS);
    with(BY_OWNER, &[("club.x", &two)], |cx| {
        let kit = at(cx, "club.x", "Kit");
        let class = cx.class_of(kit).unwrap();
        let at = (kit.file, Some(class.of(cx.run.model()).line));
        let found = cx.class_as_written(at, Some("Rival.Kit"), kit, kit.name, Some(class)).unwrap();
        let other = cx.class_as_written(at, Some("Club.Kit"), kit, kit.name, Some(class)).unwrap();
        assert_eq!([shown(cx.run, found), shown(cx.run, other)], ["club.x Kit", "club.x Kit@L2"]);
    });
}

#[test]
fn a_class_inherits_the_names_that_its_bases_state_in_their_files() {
    let heir = classes(&[r#"{"name":"Derby","line":1,"endLine":2,"extends":"Match<Cup>"}"#]);
    let base = classes(&[r#"{"name":"Match","line":1,"endLine":2,"extends":"Fixture","implements":["Timed"]}"#]);
    let far = classes(&[r#"{"name":"Fixture","line":1,"endLine":2,"extends":"Vendor"}"#]);
    with("", &[("derby.x", &heir), ("match.x", &base), ("fixture.x", &far)], |cx| {
        let names = |file: &str, class: u32| {
            let names = cx.inherited_names(cx.file_of(file), class).unwrap();
            names.iter().map(|name| cx.run.texts.get(*name)).collect::<Vec<_>>()
        };
        let mut found = names("derby.x", 0);
        found.sort_unstable();
        assert_eq!(found, ["Fixture", "Match", "Timed", "Vendor"]);
        assert_eq!(names("fixture.x", 0), ["Vendor"]);
        assert_eq!(names("fixture.x", 7), [""; 0], "the file has no such class");
    });
}

#[test]
fn a_class_that_is_asked_about_inside_its_own_answer_has_the_names_of_so_far() {
    let heir = classes(&[r#"{"name":"Derby","line":1,"endLine":2,"extends":"Match"}"#]);
    with("", &[("derby.x", &heir)], |cx| {
        let (file, open_now) = (cx.file_of("derby.x"), &cx.caches.type_files.inherited_open);
        let start = cx.class_of(at(cx, "derby.x", "Derby")).unwrap();
        let names = || cx.inherited_names(file, 0).unwrap().iter().map(|name| cx.run.texts.get(*name)).collect::<Vec<_>>();
        {
            let _outer = crate::calls::guards::open(open_now, (start, [].into()));
            assert_eq!(names(), [""; 0]);
            let _inner = crate::calls::guards::open(open_now, (start, [cx.name("Timed")].into()));
            assert_eq!(names(), ["Timed"]);
        }
        assert_eq!(names(), ["Match"], "nothing of that was kept");
        assert!(open_now.borrow().is_empty());
    });
}

#[test]
fn a_supertype_that_is_written_through_its_package_is_that_class() {
    let club = format!(r#""packageName":"com.example.league",{}"#, classes(&[r#"{"name":"Club","line":1,"endLine":2}"#]));
    let heir = format!(r#""packageName":"com.example.cup",{}"#, classes(&[r#"{"name":"Derby","line":1,"endLine":2}"#]));
    with("", &[("league/club.x", &club), ("cup/derby.x", &heir)], |cx| {
        let from = cx.file_of("cup/derby.x");
        let class = cx.class_of(at(cx, "cup/derby.x", "Derby"));
        let of = |written: &str, class| told(cx.run, cx.written_supertype(written, from, class).unwrap());
        assert_eq!([of("com.example.league.Club", class), of("com.example.league.Club<Kit>", None)], ["league/club.x Club"; 2]);
        assert_eq!([of("org.vendor.Club", class), of("Club", class)], ["nothing", "unsaid"]);
    });
}

#[test]
fn a_part_that_states_no_base_has_the_one_of_another_part() {
    let stated = |rows: &[&str], beside: &str, name: &str| {
        with("", &[("club.x", &classes(rows)), ("more.x", beside)], |cx| match cx.stated_base(cx.name(name), cx.file_of("club.x")).unwrap() {
            Told::Is(base) => cx.run.texts.get(base).to_string(),
            Told::Nothing => "nothing".to_string(),
            Told::Unsaid => "unsaid".to_string(),
        })
    };
    let part = r#"{"name":"Club","line":5,"endLine":6,"extension":true}"#;
    let whole = r#"{"name":"Club","line":1,"endLine":2,"extends":"Team"}"#;
    assert_eq!(stated(&[whole], "", "Club"), "Team");
    assert_eq!(stated(&[r#"{"name":"Club","line":1,"endLine":2}"#], "", "Club"), "nothing");
    assert_eq!(stated(&[whole], "", "Kit"), "unsaid", "no such class");
    assert_eq!(stated(&[whole, part], "", "Club"), "Team", "the part beside it");
    assert_eq!(stated(&[part], &classes(&[whole]), "Club"), "Team", "the part of another file");
    assert_eq!(stated(&[part], "", "Club"), "unsaid", "no part states one");
    let home = r#"{"name":"Club","line":5,"endLine":6,"extension":true,"namespace":"home"}"#;
    let away = r#"{"name":"Club","line":1,"endLine":2,"extends":"Team","namespace":"away"}"#;
    assert_eq!(stated(&[home], &classes(&[away]), "Club"), "unsaid", "another namespace has another class");
}

#[test]
fn a_base_is_the_class_that_the_import_of_its_name_means() {
    let heir = |imports: &str| format!(r#""imports":[{imports}],{}"#, classes(&[r#"{"name":"Van","line":3,"endLine":4}"#]));
    let engine = classes(&[r#"{"name":"Engine","line":1,"endLine":2}"#]);
    let base = |imports: &str, written: &str, or_else: bool| {
        with(r#""has":{"importedFile":true}"#, &[("van.x", &heir(imports)), ("engine.x", &engine)], |cx| {
            let elsewhere = |_: Text| Ok(Some(cx.file_of("engine.x")));
            let or_else = or_else.then_some(&elsewhere as &dyn Fn(Text) -> crate::Res<Option<FileId>>);
            cx.locate_base(cx.name("Van"), cx.file_of("van.x"), Some(written), cx.name(written), or_else).unwrap().map(|class| shown(cx.run, class))
        })
    };
    assert_eq!(base("", "Engine", false).as_deref(), Some("engine.x Engine"));
    assert_eq!(base(r#"{"source":"engine","specifiers":["Motor"],"aliases":{"Motor":"Engine"}}"#, "Motor", false).as_deref(), Some("engine.x Engine"));
    assert_eq!(base("", "Wheel", false), None);
    assert_eq!(base("", "Wheel", true).as_deref(), Some("engine.x Wheel"), "who asks knows where");
    let renamed = r#"{"source":"engine","specifiers":["Motor"],"aliases":{"Motor":"Wheel"}}"#;
    assert_eq!(base(renamed, "Motor", true), None, "an import that binds the name has the last word");
}

fn chain(stated: &str, files: &[(&str, &str)], name: &str) -> Vec<String> {
    with(stated, files, |cx| cx.base_chain(at(cx, files[0].0, name)).unwrap().into_iter().map(|class| shown(cx.run, class)).collect())
}

#[test]
fn the_line_of_bases_ends_at_the_project_at_a_circle_and_at_its_longest() {
    let row = |name: &str, line: u32, base: &str| format!(r#"{{"name":"{name}","line":{line},"endLine":{line},"extends":"{base}"}}"#);
    let near = classes(&[&row("Derby", 1, "Match<Cup>")]);
    let far = classes(&[&row("Match", 1, "Fixture"), &row("Fixture", 2, "Vendor")]);
    assert_eq!(chain("", &[("derby.x", &near), ("match.x", &far)], "Derby"), ["derby.x Derby", "match.x Match", "match.x Fixture"]);
    let circle = classes(&[&row("Home", 1, "Away"), &row("Away", 2, "Home")]);
    assert_eq!(chain("", &[("a.x", &circle)], "Home"), ["a.x Home", "a.x Away"]);
    let long: Vec<String> = (0..12).map(|at| row(&format!("Lap{at}"), at + 1, &format!("Lap{}", at + 1))).collect();
    let long = classes(&long.iter().map(String::as_str).collect::<Vec<_>>());
    assert_eq!(chain("", &[("a.x", &long)], "Lap0").len(), MAX_BASE_DEPTH);
    assert_eq!(chain("", &[("a.x", &classes(&[&row("Club", 1, "")]))], "Club"), ["a.x Club"], "an empty base is none");
    assert_eq!(chain("", &[("a.x", "")], "Club"), ["a.x Club"], "a class that nobody declares has no base");
}

#[test]
fn a_base_that_a_class_nests_continues_the_line() {
    let rows = [
        r#"{"name":"Club","line":1,"endLine":9}"#,
        r#"{"name":"Kit","line":2,"endLine":4,"extends":"Shirt"}"#,
        r#"{"name":"Shirt","line":20,"endLine":21}"#,
        r#"{"name":"Scarf","line":30,"endLine":31,"extends":"Club.Kit"}"#,
        r#"{"name":"Hat","line":40,"endLine":41,"extends":"Kit"}"#,
    ];
    let nests = r#""nestedClassesAreMembers":{}"#;
    let one = classes(&rows);
    assert_eq!(chain(nests, &[("a.x", &one)], "Scarf"), ["a.x Scarf", "a.x Kit", "a.x Shirt"]);
    assert_eq!(chain(nests, &[("a.x", &one)], "Hat"), ["a.x Hat"], "only the nested one has the name");
}

fn order(stated: &str, rows: &[&str], name: &str) -> Option<Vec<String>> {
    with(stated, &[("a.x", &classes(rows))], |cx| {
        let order = cx.method_resolution_order(at(cx, "a.x", name), &mut Vec::new()).unwrap();
        order.map(|order| order.into_iter().map(|class| cx.run.texts.get(class.name).to_string()).collect())
    })
}

#[test]
fn a_class_with_several_bases_is_looked_up_in_one_order() {
    let rows = [
        r#"{"name":"Car","line":1,"endLine":1}"#,
        r#"{"name":"Van","line":2,"endLine":2,"extends":"Car"}"#,
        r#"{"name":"Truck","line":3,"endLine":3,"extends":"Car","implements":["Vendor"]}"#,
        r#"{"name":"Camper","line":4,"endLine":4,"extends":"Van","implements":["Truck"]}"#,
        r#"{"name":"Odd","line":5,"endLine":5,"extends":"Car","implements":["Van"]}"#,
        r#"{"name":"Child","line":6,"endLine":6,"extends":"Odd"}"#,
        r#"{"name":"Loop","line":7,"endLine":7,"extends":"Loop"}"#,
    ];
    assert_eq!(order("", &rows, "Camper").unwrap(), ["Camper", "Van", "Truck", "Car"]);
    assert_eq!(order(r#""rightmostBaseFirst":true"#, &rows, "Camper").unwrap(), ["Camper", "Truck", "Van", "Car"]);
    assert_eq!([order("", &rows, "Odd"), order("", &rows, "Child"), order("", &rows, "Loop")], [None, None, None], "no order holds");
    assert_eq!(order("", &rows, "Vendor").unwrap(), ["Vendor"], "nothing is known of it");
    assert_eq!(order(r#""rightmostBaseFirst":true"#, &rows, "Odd").unwrap(), ["Odd", "Van", "Car"]);
}

#[test]
fn a_nested_base_is_one_of_several() {
    let rows = [
        r#"{"name":"Club","line":1,"endLine":9}"#,
        r#"{"name":"Kit","line":2,"endLine":4}"#,
        r#"{"name":"Scarf","line":30,"endLine":31,"extends":"Club.Kit","implements":["Kit","Club"]}"#,
    ];
    assert_eq!(order(r#""nestedClassesAreMembers":{}"#, &rows, "Scarf").unwrap(), ["Scarf", "Kit", "Club"], "the bare name reaches no nested class");
}

#[test]
fn the_companions_of_a_class_stand_in_the_same_class() {
    let rows = [
        r#"{"name":"Club","line":1,"endLine":2}"#,
        r#"{"name":"Club","line":4,"endLine":9}"#,
        r#"{"name":"League","line":10,"endLine":30}"#,
        r#"{"name":"Club","line":11,"endLine":12}"#,
        r#"{"name":"Club","line":40,"endLine":41,"synthetic":true}"#,
        r#"{"name":"Kit","line":50,"endLine":51}"#,
    ];
    with("", &[("a.x", &classes(&rows))], |cx| {
        let of = |name: &str| lines(cx, &cx.companion_classes(cx.file_of("a.x"), cx.name(name)).unwrap());
        assert_eq!([of("Club@L1"), of("Club@L4")], [[1, 4]; 2]);
        assert_eq!([of("Club@L11"), of("Kit")], [[11], [50]]);
        assert_eq!(of("Nobody"), [0; 0]);
        let here = |name: &str| lines(cx, &cx.type_parts_here(cx.file_of("a.x"), cx.name(name)).unwrap());
        assert_eq!([here("Club@L1"), here("Club@L4"), here("Kit")], [[1], [4], [50]], "two declarations are two types");
    });
    let part = [r#"{"name":"Club","line":1,"endLine":2}"#, r#"{"name":"Club","line":4,"endLine":9,"extension":true}"#];
    with("", &[("a.x", &classes(&part))], |cx| {
        assert_eq!(lines(cx, &cx.type_parts_here(cx.file_of("a.x"), cx.name("Club")).unwrap()), [1, 4]);
    });
}

fn parts(stated: &str, files: &[(&str, &str)]) -> Vec<String> {
    with(stated, files, |cx| {
        let class = cx.class_of(at(cx, files[0].0, "Club")).unwrap();
        let parts = cx.type_parts_of(class, cx.file_of(files[0].0)).unwrap();
        let file = |class: &Id<ClassInfo>| cx.run.files().iter().find(|file| file.classes.ids().any(|other| other == *class)).unwrap().file_path;
        parts.iter().map(|class| format!("{}:{}", cx.run.path(file(class)), class.of(cx.run.model()).line)).collect()
    })
}

#[test]
fn a_type_has_its_parts_in_the_files_of_its_sub_project() {
    let whole = classes(&[r#"{"name":"Club","line":1,"endLine":2}"#]);
    let part = classes(&[r#"{"name":"Club","line":5,"endLine":6,"extension":true}"#]);
    assert_eq!(parts("", &[("a.x", &whole), ("b.x", &part)]), ["a.x:1", "b.x:5"]);
    assert_eq!(parts("", &[("b.x", &part), ("a.x", &whole)]), ["b.x:5", "a.x:1"]);
    assert_eq!(parts("", &[("b.x", &part), ("a.x", &whole), ("c.x", &whole)]), ["b.x:5"], "nothing says whose part it is");
    let other = format!(r#""projectId":"cup",{part}"#);
    assert_eq!(parts("", &[("a.x", &whole), ("b.x", &other)]), ["a.x:1"]);
    let private = classes(&[r#"{"name":"Club","line":5,"endLine":6,"extension":true,"markers":["private"]}"#]);
    assert_eq!(parts("", &[("a.x", &whole), ("b.x", &private)]), ["a.x:1"], "a file keeps it to itself");
    assert_eq!(parts("", &[("b.x", &private), ("a.x", &whole)]), ["b.x:5"]);
}

#[test]
fn where_includes_share_a_scope_a_part_adds_to_the_declaration_it_sees() {
    let whole = classes(&[r#"{"name":"Club","line":1,"endLine":2}"#]);
    let stated = r#""importsShareScope":true,"has":{"importedFile":true}"#;
    let part = |more: &str, imports: &str| {
        format!(r#""imports":[{imports}],{}"#, classes(&[&format!(r#"{{"name":"Club","line":5,"endLine":6,"addsMethods":true{more}}}"#)]))
    };
    let includes = part("", r#"{"source":"club","specifiers":[]}"#);
    assert_eq!(parts(stated, &[("pit.x", &includes), ("club.x", &whole)]), ["club.x:1", "pit.x:5"]);
    assert_eq!(parts(stated, &[("pit.x", &part("", "")), ("club.x", &whole)]), ["pit.x:5"], "it includes no declaration");
    assert_eq!(parts(stated, &[("club.x", &whole), ("pit.x", &includes)]), ["club.x:1"], "a declaration does not look for its parts");
    let own = classes(&[r#"{"name":"Club","line":1,"endLine":2}"#, r#"{"name":"Club","line":5,"endLine":6,"addsMethods":true}"#]);
    assert_eq!(parts(stated, &[("club.x", &own)]).last().unwrap(), "club.x:5");
}
