use crate::tests::{call, fields, function, list, with_run, Given};
use crate::Site;
use model::Confidence;

const COBOL: &str = r#""family":"cobol","caseInsensitiveNames":true,"entryQualifierJoin":"/""#;

fn program(name: &str, line: u32) -> String {
    function(name, [line, line + 5], r#""isExported":true"#)
}

/// What the entry call of `MAIN` in the first file starts: `<path> <symbol>:<line>`, with `?` where a data item named it.
fn started(stated: &str, entry: &str, holds: &str, others: &[(&str, &str)]) -> Option<String> {
    let main = function("MAIN", [1, 9], &fields(&[r#""isExported":true"#, &list("calls", &[entry.to_string()])]));
    let main = fields(&[&list("functions", &[main]), holds]);
    let files = [&[("main.cbl", main.as_str())], others].concat();
    with_run(Given { language: "cobol", hooks: &crate::tests::PATH_HOOKS, stated, files: &files, ..Given::default() }, |cx| {
        let (file, model) = (cx.file_of("main.cbl"), cx.run.model());
        let call = &cx.run.analysis(file).functions.of(model)[0].calls.of(model)[0];
        let link = cx.resolve_call_to_definition_body(Site::new(file, cx.name("MAIN"), call, false)).unwrap()?;
        assert!(link.entry);
        let sure = if link.confidence == Some(Confidence::Inferred) { "?" } else { "" };
        Some(format!("{} {}:{}{sure}", cx.run.path(link.target_file), cx.run.texts.get(link.target_symbol), link.target_line))
    })
}

fn found(target: &str) -> Option<String> {
    Some(target.to_string())
}

#[test]
fn an_entry_call_starts_the_one_program_of_the_name() {
    let literal = call("match-day", 3, r#""entry":"literal""#);
    let programs = |rows: &[String]| list("functions", rows);
    let day = programs(&[program("MATCH-DAY", 4)]);
    let of = |other: &str| started(COBOL, &literal, "", &[("day.cbl", other)]);
    assert_eq!(of(&day), found("day.cbl MATCH-DAY:4"));
    assert_eq!(of(&programs(&[function("MATCH-DAY", [4, 9], r#""isExported":false"#)])), None, "a paragraph");
    assert_eq!(of(&programs(&[program("KIT.MATCH-DAY", 4), program("<MATCH-DAY", 6)])), None);
    assert_eq!(started(COBOL, &literal, "", &[("day.cbl", &day), ("cup.cbl", &day)]), None, "two have the name");
    assert_eq!(started(r#""caseInsensitiveNames":true"#, &literal, "", &[("day.cbl", &day)]), None, "the language has no family");
    assert_eq!(started(r#""family":"cobol""#, &literal, "", &[("day.cbl", &day)]), None, "case tells the names apart");
}

#[test]
fn a_data_item_names_the_program_by_its_one_value() {
    let through = call("WS-PROGRAM", 3, r#""entry":"data-name""#);
    let day = list("functions", &[program("MATCH-DAY", 4)]);
    let value = |name: &str| format!(r#""moduleValues":{{"WS-PROGRAM":"{name}"}}"#);
    let of = |holds: &str| started(COBOL, &through, holds, &[("day.cbl", &day)]);
    assert_eq!(of(&value("MATCH-DAY")), found("day.cbl MATCH-DAY:4?"));
    assert_eq!(of(""), None);
    assert_eq!(of(&fields(&[&value("MATCH-DAY"), r#""ambiguousModuleValues":["WS-PROGRAM"]"#])), None);

    let copies = [COBOL, crate::tests::BY_PATH, r#""textualInclude":true"#].join(",");
    let include = crate::tests::importing(&["book.cpy"]);
    let copied = |stated: &str, own: &str, book: &str| {
        let holds = if own.is_empty() { include.clone() } else { fields(&[&include, &value(own)]) };
        started(stated, &through, &holds, &[("day.cbl", &day), ("book.cpy", &value(book))])
    };
    assert_eq!(copied(&copies, "", "MATCH-DAY"), found("day.cbl MATCH-DAY:4?"));
    assert_eq!(copied(COBOL, "", "MATCH-DAY"), None, "an import that copies no text");
    assert_eq!(copied(&copies, "MATCH-DAY", "MATCH-DAY"), found("day.cbl MATCH-DAY:4?"));
    assert_eq!(copied(&copies, "REST-DAY", "MATCH-DAY"), None, "two values");
}

#[test]
fn a_qualified_program_is_named_by_all_its_parts() {
    let part = |entry: &str| format!(r#""entry":"literal","entryQualifiers":[{{"name":"CUP","entry":"{entry}"}}]"#);
    let day = list("functions", &[program("CUP/MATCH-DAY", 4), program("LEAGUE/MATCH-DAY", 14)]);
    let of = |entry: &str, holds: &str| started(COBOL, &call("MATCH-DAY", 3, &part(entry)), holds, &[("day.cbl", &day)]);
    assert_eq!(of("literal", ""), found("day.cbl CUP/MATCH-DAY:4"));
    assert_eq!(of("data-name", r#""moduleValues":{"CUP":"LEAGUE"}"#), found("day.cbl LEAGUE/MATCH-DAY:14?"));
    assert_eq!(of("data-name", ""), None);
}
