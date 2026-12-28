use crate::tests::{class, classes, fields, function, importing, list, with_run, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;

#[test]
fn files_are_seen_together_where_one_includes_the_other_or_a_third_includes_both() {
    let files = [
        ("kit.h", importing(&["ball.h"])),
        ("ball.h", String::new()),
        ("club.h", String::new()),
        ("play.c", importing(&["kit.h", "club.h"])),
        ("alone.h", importing(&["gone/cup.h"])),
        ("app/cup.h", String::new()),
        ("rest.h", String::new()),
    ];
    let of = |stated: &str, file: &str, other: &str| {
        let given = Given { language: "c", hooks: &PATH_HOOKS, stated, files: &crate::tests::borrowed(&files), ..Given::default() };
        with_run(given, |cx| cx.seen_together(cx.file_of(file), cx.file_of(other)).unwrap())
    };
    let shares = [BY_PATH, r#""importsShareScope":true"#].join(",");
    let seen = |file, other| of(&shares, file, other);
    assert_eq!([seen("kit.h", "kit.h"), seen("kit.h", "ball.h"), seen("ball.h", "kit.h")], [true; 3]);
    assert_eq!([seen("ball.h", "club.h"), seen("club.h", "ball.h"), seen("rest.h", "club.h")], [true, true, false]);
    assert_eq!([seen("alone.h", "app/cup.h"), seen("app/cup.h", "alone.h")], [true, false], "an include that leads to no file names it");
    assert_eq!([of(BY_PATH, "kit.h", "ball.h"), of(BY_PATH, "ball.h", "club.h")], [true, false], "only an include that shares its names counts from below");
}

/// Files of a language whose includes copy the text.
fn copying<T>(files: &[(&str, String)], ask: impl FnOnce(Cx) -> T) -> T {
    let stated = [BY_PATH, r#""textualInclude":true"#].join(",");
    let files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
    with_run(Given { language: "cobol", hooks: &PATH_HOOKS, stated: &stated, files: &files, ..Given::default() }, ask)
}

fn defines(name: &str, line: u32, more: &str) -> String {
    list("functions", &[function(name, [line, line + 2], more)])
}

#[test]
fn a_copied_text_defines_a_name_and_finds_one_in_who_copies_it() {
    let copies = |names: &[&str], own: &str| fields(&[&importing(names), own]);
    let files = [
        ("day.cbl", copies(&["pitch.cpy", "ball.cpy"], &defines("CLEAR", 3, ""))),
        ("cup.cbl", copies(&["pitch.cpy"], &defines("CLEAR", 7, ""))),
        ("rest.cbl", copies(&["ball.cpy"], &defines("CLEAR", 9, ""))),
        ("pitch.cpy", copies(&["lines.cpy"], &defines("MARK", 2, ""))),
        ("lines.cpy", defines("DRAW", 4, "")),
        ("ball.cpy", fields(&[&defines("MARK", 5, "")])),
    ];
    copying(&files, |cx| {
        let included = |file: &str, name: &str| {
            let hit = cx.included_definition(cx.file_of(file), cx.name(name)).unwrap()?;
            Some(format!("{}:{}", cx.run.path(hit.file), hit.def.line))
        };
        assert_eq!(included("day.cbl", "DRAW"), Some("lines.cpy:4".to_string()), "through another text");
        assert_eq!(included("cup.cbl", "MARK"), Some("pitch.cpy:2".to_string()));
        assert_eq!([included("day.cbl", "MARK"), included("day.cbl", "CLEAR")], [None, None], "two have it, and its own does not count");
        let by = |file: &str, name: &str| {
            let found = cx.defined_by_includers(cx.file_of(file), cx.name(name)).unwrap();
            found.iter().map(|hit| super::read(cx, *hit)).collect::<Vec<_>>()
        };
        assert_eq!(by("lines.cpy", "CLEAR"), ["day.cbl CLEAR 3", "cup.cbl CLEAR 7"]);
        assert_eq!(by("lines.cpy", "MARK"), ["pitch.cpy MARK 2"]);
        assert_eq!(by("rest.cbl", "CLEAR"), [] as [&str; 0]);
    });
}

#[test]
fn a_header_stands_for_the_bodies_of_its_name() {
    let kept = r#""isExported":false"#;
    let files = [
        ("include/kit.h", String::new()),
        ("src/kit.c", defines("wash", 3, r#""isExported":true"#)),
        ("src/Kit.c", defines("wash", 5, r#""isExported":true"#)),
        ("own/kit.c", defines("wash", 7, r#""isExported":true"#)),
        ("own/kit.h", String::new()),
        ("tests/kit.c", defines("wash", 9, r#""isExported":true"#)),
        ("static/kit.c", defines("wash", 11, kept)),
        ("src/ball.c", defines("wash", 13, r#""isExported":true"#)),
        ("cup/kit.c", fields(&[r#""projectId":"cup""#, &defines("wash", 15, r#""isExported":true"#)])),
        ("adds/kit.c", classes(&[class("wash", [17, 18], &[], r#""extension":true"#)])),
        ("type/kit.c", classes(&[class("wash", [19, 20], &[], "")])),
    ];
    let files = crate::tests::borrowed(&files);
    with_run(Given { language: "c", stated: r#""declarationExtensions":[".h"]"#, files: &files, ..Given::default() }, |cx| {
        let stated = cx.run.facts_for(cx.run.language_of(cx.file_of("own/kit.h"))).unwrap();
        let ends = stated.declaration_extensions.unwrap().of(cx.run.model());
        let of = |header: &str| {
            let found = cx.definitions_beside(cx.file_of(header), ends, cx.name("wash")).unwrap();
            found.iter().map(|hit| format!("{}:{}", cx.run.path(hit.file), hit.def.line)).collect::<Vec<_>>()
        };
        assert_eq!(of("include/kit.h"), ["src/kit.c:3", "src/Kit.c:5", "type/kit.c:19"]);
        assert_eq!(of("own/kit.h"), ["src/kit.c:3", "src/Kit.c:5", "own/kit.c:7", "type/kit.c:19"], "its own");
    });
}
