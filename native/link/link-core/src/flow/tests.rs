//! Each test states the facts of a value in the files of a club, and asks what a call of it may be.

use super::callable::FieldCall;
use super::library::written_names;
use super::*;
use crate::tables::{CallSite, FileSet, InvokeVerdict, PackageProject};
use crate::tests::{
    borrowed, call, class, fields, function, import, imports, list, with_facts, with_run, with_shared, with_tables, Given, BY_PATH, NO_FACTS, PATH_HOOKS,
};
use crate::{Building, Caches, Cx, Res};
use link_api::NumberTable;
use model::PackageEcosystem;
use std::fmt::Write;

fn cell(name: &str, member: &str) -> String {
    match member {
        "" => format!(r#"{{"name":"{name}"}}"#),
        _ => format!(r#"{{"name":"{name}","member":"{member}"}}"#),
    }
}

fn seed(name: &str, member: &str) -> String {
    format!(r#"{{"kind":"seed","to":{},"fn":"score","line":1}}"#, cell(name, member))
}

/// A call `written` on line 5 that runs the cell.
fn invoke(written: &str, name: &str, member: &str, more: &str) -> String {
    format!(r#"{{"kind":"invoke","cell":{},"call":"{written}","line":5{more}}}"#, cell(name, member))
}

const SPAN: &str = r#","declared":{"line":7,"endLine":8,"column":1,"endColumn":2}"#;

/// A function with these facts.
fn flows(name: &str, facts: &[String], more: &str) -> String {
    function(name, [1, 20], &fields(&[&list("valueFlow", facts), more]))
}

/// Each call that a fact speaks of, and what it says: `file symbol call=…`.
fn sites(cx: Cx) -> Vec<String> {
    let found = invokes::sites_by(cx, |symbol, _| symbol).unwrap();
    let (run, model) = (cx.run, cx.run.model());
    let mut of_sites = FileSet::default();
    found.sites.rows().iter().for_each(|(site, _)| of_sites.set(site.file, ()));
    assert_eq!(found.files.rows(), of_sites.rows(), "the files of the calls");
    let row = |(CallSite { file, symbol, line, call }, verdict): &(CallSite, InvokeVerdict)| {
        assert_eq!(*line, 5);
        let mut row = format!("{} {} {}=", run.path(*file), run.texts.get(*symbol), run.texts.get(*call));
        match verdict {
            InvokeVerdict::Suppress => row += "suppress",
            InvokeVerdict::SameFile => row += "file",
            InvokeVerdict::Field { field, of } => write!(row, "{} of {} in {}", run.texts.get(*field), run.texts.get(of.name), run.path(of.file)).unwrap(),
            InvokeVerdict::Spans(spans) => spans.iter().for_each(|span| write!(row, "{},", span.of(model).line).unwrap()),
        }
        row
    };
    found.sites.rows().iter().map(row).collect()
}

fn sites_of(stated: &str, files: &[(&str, &str)]) -> Vec<String> {
    with_run(Given::of(&PATH_HOOKS, stated, files), sites)
}

#[test]
fn a_plain_name_that_is_written_or_handed_in_goes_nowhere_else() {
    let functions = [
        flows("local", &[seed("kick", ""), invoke("kick", "kick", "", "")], ""),
        flows("param", &[invoke("kick", "kick", "", "")], r#""params":[{"name":"kick"}]"#),
        // A member of the name says nothing of the name itself.
        flows("other", &[seed("kick", "home"), invoke("kick", "kick", "", "")], ""),
        flows("bound", &[invoke("kick", "kick", "", SPAN)], ""),
        flows("module", &[invoke("chant", "chant", "", SPAN)], ""),
        flows("result", &[r#"{"kind":"result","call":"debounce","line":1,"to":{"name":"kick"}}"#.into(), invoke("kick", "kick", "", "")], ""),
        flows("unresolved", &[invoke("kick", "kick", "", r#","unresolved":true"#)], ""),
        flows("package", &[invoke("kick", "kick", "", r#","unresolved":true"#).replace(r#""name""#, r#""package":true,"name""#)], ""),
    ];
    let holds = fields(&[&list("functions", &functions), &list("moduleValueFlow", &[seed("chant", "")])]);
    let expected = [
        "local kick=suppress",
        "param kick=suppress",
        "other kick=file",
        "bound kick=7,",
        "module chant=suppress",
        "result kick=file",
        "unresolved kick=suppress",
    ];
    assert_eq!(sites_of("", &[("a.ts", &holds)]), expected.map(|row| format!("a.ts {row}")));
}

#[test]
fn a_nearer_declaration_wins_over_the_cell_of_the_module() {
    let nearer = r#","nearer":true"#;
    let functions =
        [flows("stated", &[invoke("chant", "chant", "", &format!("{nearer}{SPAN}"))], ""), flows("open", &[invoke("chant", "chant", "", nearer)], "")];
    let holds = fields(&[&list("functions", &functions), &list("moduleValueFlow", &[seed("chant", "")])]);
    assert_eq!(sites_of("", &[("a.ts", &holds)]), ["a.ts stated chant=7,", "a.ts open chant=suppress"]);
}

#[test]
fn a_file_knows_the_cells_of_its_module_by_who_writes_them() {
    let calls = flows("run", &[invoke("one", "one", "", ""), invoke("two", "two", "", ""), invoke("three", "three", "", "")], "");
    let of_module = seed("one", "").replace(r#""name""#, r#""module":true,"name""#);
    let setup = flows("<setup>", &[seed("two", "")], "");
    let holds = fields(&[&list("functions", &[calls, flows("set", &[of_module, seed("three", "")], ""), setup])]);
    assert_eq!(sites_of("", &[("a.ts", &holds)]), ["a.ts run one=suppress", "a.ts run two=suppress", "a.ts run three=file"]);
}

#[test]
fn functions_come_before_methods_and_those_before_the_code_outside() {
    let kick = || [invoke("kick", "kick", "", "")];
    let methods = [flows("run", &kick(), "")];
    let module = list("moduleValueFlow", &kick());
    let holds = |functions: &[String]| fields(&[&module, &list("classes", &[class("Club", [1, 9], &methods, "")]), &list("functions", functions)]);
    let (with, without) = (holds(&[flows("<setup>", &[], ""), flows("run", &kick(), "")]), holds(&[flows("run", &kick(), "")]));
    let expected =
        ["a.ts <setup> kick=file", "a.ts run kick=file", "a.ts Club.run kick=file", "b.ts run kick=file", "b.ts Club.run kick=file", "b.ts <setup> kick=file"];
    assert_eq!(sites_of("", &[("a.ts", &with), ("b.ts", &without)]), expected);
}

#[test]
fn a_member_goes_nowhere_else_once_something_writes_it() {
    let functions = [
        flows("set", &[seed("club", "chant")], ""),
        flows("run", &[invoke("x.chant", "x", "chant", ""), invoke("x.boo", "x", "boo", "")], ""),
        flows("path", &[invoke("kit.Club.chant", "kit.Club", "chant", ""), invoke("away.Club.chant", "away.Club", "chant", "")], ""),
        flows("typed", &[invoke("fan.Club.chant", "fan.Club", "chant", ""), invoke("cup.Club.chant", "cup.Club", "chant", "")], ""),
    ];
    let imports = [
        r#"{"source":"kit","specifiers":["kit"]}"#,
        r#"{"source":"fan","specifiers":["fan"],"isType":true}"#,
        r#"{"source":"cup","specifiers":["trophy"],"aliases":{"cup":"trophy"}}"#,
    ];
    let holds = fields(&[&list("functions", &functions), &list("imports", &imports)]);
    let expected = ["run x.chant=suppress", "path away.Club.chant=suppress", "typed fan.Club.chant=suppress"];
    assert_eq!(sites_of("", &[("a.ts", &holds)]), expected.map(|row| format!("a.ts {row}")));
}

#[test]
fn an_object_of_the_module_holds_what_its_own_file_writes() {
    let held = r#","held":"module""#;
    let run =
        flows("run", &[invoke("keys.one", "keys", "one", held), invoke("keys.two.x", "keys", "two.x", held), invoke("keys.six", "keys", "six", held)], "");
    let a = fields(&[&list("functions", &[run]), &list("moduleValueFlow", &[seed("keys", "two.y")])]);
    let b = list("moduleValueFlow", &[seed("keys", "one"), seed("other", "six")]);
    assert_eq!(sites_of("", &[("a.ts", &a), ("b.ts", &b)]), ["a.ts run keys.two.x=suppress"], "another file's object of the name is not this one");
}

#[test]
fn a_field_that_classes_write_in_themselves_leaves_the_fields_of_others() {
    let field = r#""properties":[{"name":"onGoal","callable":true}]"#;
    let sets = |of: &str| flows("set", &[seed(of, "onGoal")], "");
    let run = flows("run", &[invoke("x.onGoal", "x", "onGoal", ""), invoke("self.onGoal", "self", "onGoal", "")], "");
    let closure = |of: &str| flows("late", &[seed("this", "onGoal")], &format!(r#""enclosingClass":"{of}""#));
    let found = |writer: &str, closure: String, owner: Option<&str>| {
        let classes =
            [class("Club", [1, 9], &[sets(writer)], field), class("Fan", [10, 19], std::slice::from_ref(&run), field), class("Away", [20, 29], &[], "")];
        let holds = fields(&[&list("classes", &classes), &list("functions", &[closure])]);
        with_run(Given::of(&PATH_HOOKS, "", &[("a.ts", &holds)]), |cx| {
            let file = cx.file_of("a.ts");
            for receiver in ["x", "this"] {
                let asked = FieldCall { file, symbol: cx.name("Fan.run"), receiver: cx.name(receiver), member: cx.name("onGoal") };
                let owner = owner.map(|owner| TypeRef { name: cx.name(owner), file });
                cx.caches.flow.callable_owners.get_or_try(asked, || Res::Ok(owner)).unwrap();
            }
            sites(cx).into_iter().map(|row| row.trim_start_matches("a.ts Fan.run ").to_string()).collect::<Vec<_>>()
        })
    };
    let of_fan = ["x.onGoal=onGoal of Fan in a.ts", "self.onGoal=onGoal of Fan in a.ts"];
    let nowhere = ["x.onGoal=suppress", "self.onGoal=suppress"];
    assert_eq!(found("self", closure("Club"), Some("Fan")), of_fan);
    assert_eq!(found("self", closure("Fan"), Some("Fan")), nowhere, "the class of the receiver writes it too");
    assert_eq!(found("self", closure("Away"), Some("Fan")), nowhere, "a class that does not declare the field writes it");
    assert_eq!(found("club", closure("Club"), Some("Fan")), nowhere, "the class of a writer is not known");
    assert_eq!(found("self", closure("Club"), None), nowhere);
}

#[test]
fn a_call_through_a_field_that_can_be_called_runs_what_is_held_there() {
    let field = r#""properties":[{"name":"onGoal","callable":true},{"name":"name"}]"#;
    let calls = [
        call("x.onGoal", 5, ""),
        call("x.onGoal.call", 5, ""),
        call("x.onGoal", 5, r#""boundLocally":true"#).replace("x.", "bound."),
        call("read.onGoal", 5, r#""read":true"#),
        call("x.name", 5, ""),
        call("x.away.onGoal", 5, ""),
        call("x().onGoal", 5, ""),
        call("onGoal", 5, ""),
        call("fan.onGoal", 5, ""),
        call("stated.onGoal", 5, ""),
    ];
    let own = invoke("stated.onGoal", "stated", "onGoal", "").replace(r#""name""#, r#""package":true,"name""#);
    let run = flows("run", &[own, seed("a", "onGoal"), seed("a", "name")], &list("calls", &calls));
    let holds = fields(&[&list("classes", &[class("Club", [1, 9], &[], field)]), &list("functions", &[run])]);
    with_run(Given::of(&PATH_HOOKS, "", &[("a.ts", &holds)]), |cx| {
        let file = cx.file_of("a.ts");
        for (receiver, is_field) in [("x", true), ("bound", true), ("read", true), ("fan", false), ("stated", true)] {
            let asked = FieldCall { file, symbol: cx.name("run"), receiver: cx.name(receiver), member: cx.name("onGoal") };
            let owner = is_field.then(|| TypeRef { name: cx.name("Club"), file });
            cx.caches.flow.callable_owners.get_or_try(asked, || Res::Ok(owner)).unwrap();
        }
        assert_eq!(sites(cx), ["a.ts run x.onGoal=suppress", "a.ts run x.onGoal.call=suppress"], "one that a fact names is left to that");
        let fields: Vec<_> = ["onGoal", "name"].map(|name| cx.callable_fields().contains(cx.name(name))).into();
        assert_eq!(fields, [true, false]);
    });
}

#[test]
fn two_facts_of_a_call_are_one() {
    use InvokeVerdict::{Field, SameFile, Spans, Suppress};
    let one = |facts: &[String]| sites_of("", &[("a.ts", &list("functions", &[flows("run", facts, "")]))]);
    let (plain, bound) = (invoke("kick", "kick", "", ""), invoke("kick", "kick", "", SPAN));
    assert_eq!(one(&[bound.clone(), bound.clone().replace(r#":7"#, r#":3"#)]), ["a.ts run kick=7,3,"]);
    assert_eq!(one(&[plain.clone(), bound.clone()]), ["a.ts run kick=file"]);
    assert_eq!(one(&[bound, invoke("kick", "kick", "", r#","unresolved":true"#)]), ["a.ts run kick=suppress"]);
    with_run(Given::of(&PATH_HOOKS, "", &[("a.ts", ""), ("b.ts", "")]), |cx| {
        let of = |path: &str, field: &str| Field { field: cx.name(field), of: TypeRef { name: cx.name("Club"), file: cx.file_of(path) } };
        let merged = |a: &InvokeVerdict, b: &InvokeVerdict| invokes::merged(a.clone(), b.clone());
        let goal = of("a.ts", "onGoal");
        assert_eq!(merged(&goal, &goal), goal);
        for other in [of("b.ts", "onGoal"), of("a.ts", "onFoul"), SameFile, Spans(vec![]), Suppress] {
            assert_eq!([merged(&goal, &other), merged(&other, &goal)], [Suppress, Suppress], "{other:?}");
        }
        assert_eq!([merged(&SameFile, &Spans(vec![])), merged(&Spans(vec![]), &SameFile)], [SameFile, SameFile]);
    });
}

#[test]
fn a_fact_on_a_type_that_the_file_cannot_judge_counts_where_that_is_a_function() {
    let typed = |of: &str| format!(r#","ifFnType":"{of}""#);
    let copy = |to: &str, of: &str| format!(r#"{{"kind":"copy","from":{{"name":"a"}},"to":{{"name":"{to}"}},"line":1,"ifFnType":"{of}"}}"#);
    let facts = [
        invoke("one", "one", "", &typed("Chant")),
        invoke("two", "two", "", &typed("Club")),
        invoke("three", "three", "", ""),
        invoke("four", "four", "", ""),
        copy("three", "Chant"),
        copy("four", "Club"),
    ];
    let holds = fields(&[&list("functions", &[flows("run", &facts, "")]), r#""functionTypeAliases":["Chant"]"#]);
    assert_eq!(sites_of("", &[("a.ts", &holds)]), ["one=file", "three=suppress", "four=file"].map(|row| format!("a.ts run {row}")));
}

/// Whether each name is a function type to the first file.
fn judged<const N: usize>(given: Given, names: [&str; N]) -> [bool; N] {
    with_run(given, |cx| names.map(|name| cx.is_function_type(cx.run.files()[0].file_path, cx.name(name)).unwrap()))
}

const ALIAS: &str = r#""functionTypeAliases":["Chant"]"#;

#[test]
fn a_written_type_names_a_function_type_by_its_last_name() {
    let names = ["Chant", " Chant<Club>? ", "kit.Chant", "Chant[]", "", "chant", "Chant<Club>[]", "Chant??"];
    assert_eq!(judged(Given::of(&PATH_HOOKS, "", &[("a.ts", ALIAS)]), names), [true, true, true, false, false, false, true, false]);
}

#[test]
fn the_nearest_declaration_says_whether_a_name_is_a_function_type() {
    let club = list("classes", &[class("Chant", [1, 2], &[], "")]);
    let imports = r#""imports":[{"source":"b.ts"}]"#;
    let projects = r#"[{"id":"home"},{"id":"away"},{"id":"cup"}]"#;
    let is = |files: &[(&str, &str)]| judged(Given { sub_projects: projects, ..Given::of(&PATH_HOOKS, BY_PATH, files) }, ["Chant"])[0];
    let both = fields(&[ALIAS, &club]);
    assert!(!is(&[("a.ts", &both)]), "a class of the name in the same place");
    assert!(!is(&[("a.ts", &club), ("b.ts", ALIAS)]), "its own class");
    assert!(is(&[("a.ts", imports), ("b.ts", ALIAS), ("c.ts", &club)]), "an imported file before the sub-project");
    assert!(!is(&[("a.ts", imports), ("b.ts", &club), ("c.ts", ALIAS)]));
    let in_home = r#""projectId":"home""#;
    let [near, far] = [fields(&[in_home, ALIAS]), fields(&[r#""projectId":"away""#, ALIAS])];
    assert!(is(&[("home/a.ts", in_home), ("home/b.ts", &near)]), "the sub-project");
    assert!(!is(&[("home/a.ts", in_home), ("away/b.ts", &far)]), "a sub-project that nothing leads to");
}

#[test]
fn what_the_build_of_a_sub_project_references_is_in_scope() {
    let [home, away] = ["home", "away"].map(|id| format!(r#""projectId":"{id}""#));
    let files = [("home/a.ts", home.as_str()), ("away/b.ts", &fields(&[&away, ALIAS]))];
    let referenced = |run: &Run, tables: &mut crate::Tables| {
        tables.declared_references.set(run.texts.keep("home"), NumberTable::default());
        tables.declared_references.get_mut(run.texts.keep("home")).unwrap().set(run.texts.keep("away"), ());
    };
    let projects = r#"[{"id":"home"},{"id":"away"}]"#;
    let given = Given { sub_projects: projects, ..Given::of(&PATH_HOOKS, "", &files) };
    assert!(with_tables(given, referenced, |cx| cx.is_function_type(cx.file_of("home/a.ts"), cx.name("Chant")).unwrap()));
}

#[test]
fn where_headers_declare_only_what_a_file_includes_counts() {
    let stated = format!(r#"{BY_PATH},"importsShareScope":true,"declarationExtensions":[".h"]"#);
    let [to_b, to_c] = ["b.ts", "c.ts"].map(|source| format!(r#""imports":[{{"source":"{source}"}}]"#));
    let is = |files: &[(&str, &str)]| judged(Given::of(&PATH_HOOKS, &stated, files), ["Chant"])[0];
    assert!(is(&[("a.ts", &to_b), ("b.ts", &to_c), ("c.ts", ALIAS)]));
    assert!(!is(&[("a.ts", &to_b), ("b.ts", ""), ("c.ts", ALIAS)]), "one beside it that it does not include");
    assert!(is(&[("a.ts", ALIAS)]));
}

#[test]
fn headers_share_their_names_with_every_language_of_headers_and_others_do_not() {
    let is = |header: &str| {
        let of = |more: &str| format!(r#"{{"has":{{}}{more}}}"#);
        let facts = format!(r#"{{"c":{0},"cpp":{0}}}"#, of(header));
        let files = format!(r#"[{{"filePath":"a.cpp","language":"cpp","projectId":"cup"}},{{"filePath":"b.c","language":"c","projectId":"cup",{ALIAS}}}]"#);
        with_facts(&files, [&facts, r#"{"c":{},"cpp":{}}"#], |run| {
            let mut building = Building::make(run, &mut ());
            building.caches = Caches::default();
            let types = building.cx().function_types();
            [Some(model::Language::C), None].map(|pool| types.get(&(pool, run.texts.keep("Chant"))).is_some())
        })
    };
    assert_eq!(is(""), [true, false]);
    assert_eq!(is(r#","importsShareScope":true,"declarationExtensions":[".h"]"#), [false, true]);
}

#[test]
fn a_function_type_of_the_platform_is_that_unless_the_project_has_a_class_of_the_name() {
    const STATED: &str = r#""family":"jvm","platformFunctionTypes":{"names":["Runnable","Supplier"],"implicit":["Runnable"]}"#;
    let supplier = list("classes", &[class("Supplier", [1, 2], &[], "")]);
    let package = |name: &str| format!(r#""packageName":"{name}""#);
    let is = |holds: &str, others: &[(&str, &str)]| {
        let files: Vec<_> = [("a.java", holds)].into_iter().chain(others.iter().copied()).collect();
        judged(Given { language: "java", stated: STATED, files: &files, ..Given::default() }, ["Supplier"])[0]
    };
    let imports = |rows: &str| format!(r#""imports":[{rows}]"#);
    let explicit = imports(r#"{"source":"java.util.function.Supplier","specifiers":["Supplier"]}"#);
    let whole = imports(r#"{"source":"java.util.function","isNamespace":true}"#);
    let own = |package_name: &str| fields(&[&package(package_name), &supplier]);
    assert!(is(&explicit, &[]) && is(&whole, &[]) && !is("", &[]), "by an import alone");
    assert!(!is(&fields(&[&explicit, &supplier]), &[]), "a class of the file");
    assert!(!is(&explicit, &[("b.java", &own("java.util.function"))]), "the project declares what the import names");
    assert!(!is(&whole, &[("b.java", &package("java.util.function"))]), "the project declares the package");
    let of_league = |rows: &str| fields(&[&package("league"), rows]);
    assert!(!is(&of_league(&whole), &[("b.java", &own("league"))]), "a class of its package is nearer than the whole of another");
    assert!(is(&of_league(&whole), &[("b.java", &own("cup"))]));
    assert!(is(&of_league(&explicit), &[("b.java", &own("league"))]), "and no nearer than what an import names");
    for other in [
        r#"{"source":"java.util.function.Supplier","specifiers":["Supplier"],"aliases":{"Supplier":"Kit"}}"#,
        r#"{"source":"java.util.function.Supplier","specifiers":["Supplier"],"executes":true}"#,
        r#"{"source":"java.util.function.Supplier","specifiers":["Club"]}"#,
        r#"{"source":"Supplier","specifiers":["Supplier"]}"#,
        r#"{"source":"java.util.function","isNamespace":true,"inScope":{"module":"Kit"}}"#,
    ] {
        assert!(!is(&imports(other), &[]), "{other}");
    }
    let files = [("a.java", supplier.as_str())];
    let given = Given { language: "java", stated: STATED, files: &files, ..Given::default() };
    assert_eq!(judged(given, ["Runnable", "java.util.function.Supplier", "Supplier"]), [true, true, false], "always there, or written with its package");
}

#[test]
fn a_value_flows_in_a_module_a_function_or_a_method() {
    let states = |holds: &str| {
        with_facts(&format!(r#"[{{"filePath":"a.go","language":"go"}},{{"filePath":"b.go","language":"go",{holds}}}]"#), NO_FACTS, has_value_flow_facts)
    };
    const FLOW: &str = r#"[{"kind":"result","call":"run","line":1,"to":{"name":"kit"}}]"#;
    assert!(states(&format!(r#""moduleValueFlow":{FLOW}"#)));
    assert!(states(&format!(r#""functions":[{{"name":"run","valueFlow":{FLOW}}}]"#)));
    assert!(states(&format!(r#""classes":[{{"name":"Club","methods":[{{"name":"run","valueFlow":{FLOW}}}]}}]"#)));
    assert!(!states(r#""moduleValueFlow":[],"functions":[{"name":"run","valueFlow":[]}]"#));
}

/// Fields of a class by their names and types.
fn typed(rows: &[(&str, &str)]) -> String {
    let rows: Vec<String> = rows.iter().map(|(name, of)| format!(r#"{{"name":"{name}","type":"{of}"}}"#)).collect();
    list("properties", &rows)
}

#[test]
fn a_name_in_a_function_has_the_type_of_a_local_a_parameter_or_a_field() {
    let locals = r#""localTypes":[{"name":"kit","type":"Kit"},{"name":"away","type":"Club","typePath":"league.Club"},{"name":"text","type":"Kit[]"}]"#;
    let params = r#""params":[{"name":"kit","type":"Ball"},{"name":"ball","type":"Ball"},{"name":"home","type":"Club","typePath":"cup.Club"},{"name":"open"},{"name":"text","type":"Ball"}]"#;
    let run = function("run", [1, 9], &fields(&[locals, params]));
    let own = typed(&[("ball", "Bench"), ("open", "com.example.Fan"), ("bench", "Bench<Kit>")]);
    let holds = list("classes", &[class("Club", [1, 9], &[run], &own)]);
    with_run(Given::of(&PATH_HOOKS, "", &[("a.ts", &holds)]), |cx| {
        let declared = |symbol: &str, name: &str| {
            let written = cx.receiver_declared_type(cx.file_of("a.ts"), cx.name(symbol), cx.name(name)).unwrap();
            written.unwrap_or_default().into_owned()
        };
        assert_eq!([declared("Club.run", "kit"), declared("Club.run", "away")], ["Kit", "league.Club"], "a local, by its path where it has one");
        assert_eq!([declared("Club.run", "ball"), declared("Club.run", "home")], ["Ball", "cup.Club"], "a parameter before a field");
        assert_eq!([declared("Club.run", "open"), declared("Club.run", "bench")], ["com.example.Fan", "Bench"], "a field where the parameter states no type");
        assert_eq!([declared("Club.run", "text"), declared("Club.run", "none")], ["", ""], "the type of the local names no class");
        assert_eq!([declared("Club.a.b", "bench"), declared("Fan.run", "bench"), declared(".run", "bench"), declared("run", "bench")], ["Bench", "", "", ""]);
    });
}

#[test]
fn a_written_type_has_the_path_that_is_spelled_before_the_name() {
    let path = |written, name| super::callable::dotted_path(written, name).unwrap_or_default();
    assert_eq!([path("List<com.example.Club>", "Club"), path("com.example.Club", "Club")], ["com.example.Club"; 2]);
    assert_eq!([path("com.Club.Kit", "Club"), path("com.Clubs", "Club"), path("Club", "Club"), path("1com.Club", "Club")], [""; 4]);
    assert_eq!([path("a.K$t", "K$t"), path("a.Kit", "K.t")], ["a.K$t", ""], "the name is no pattern");
    assert_eq!(path("a.Clubs|b.Club", "Club"), "b.Club");
}

#[test]
fn a_qualifier_fits_a_file_by_its_package_or_a_class_of_the_file() {
    let package = r#""packageName":"com.example.league""#;
    let holds = fields(&[package, &list("classes", &[class("Outer", [1, 9], &[], "")])]);
    with_run(Given::of(&PATH_HOOKS, "", &[("a.ts", &holds), ("b.ts", "")]), |cx| {
        let fits = |written: &str| cx.qualifier_fits(written, cx.file_of("a.ts"));
        for written in [
            "Club",
            "com.example.league.Club",
            "league.Club<Kit.Ball>",
            "com::example::league::Club",
            "com.example.league.cup.Club",
            "Outer.Club",
            " example.league.Club ",
        ] {
            assert!(fits(written), "{written}");
        }
        for written in ["cup.Club", "eague.Club", "com.example.Club", "com.example.leagues.Club", "com.Outer.Club"] {
            assert!(!fits(written), "{written}");
        }
        assert!(cx.qualifier_fits("cup.Club", cx.file_of("b.ts")), "a file that states no package");
    });
}

#[test]
fn a_base_is_the_one_class_of_its_name_that_is_no_interface() {
    let of = |kind: &str| list("classes", &[class("Club", [1, 9], &[], &format!(r#""kind":"{kind}""#))]);
    let (concrete, interface) = (of("class"), of("interface"));
    let external = r#""imports":[{"source":"turf","specifiers":["Club"]}]"#;
    let found = |from_interface: bool, near: &str, files: &[(&str, &str)]| {
        let files: Vec<_> = [("a.ts", near)].into_iter().chain(files.iter().copied()).collect();
        with_shared(
            r#""externalModulePrefixes":["turf"]"#,
            Given::of(&PATH_HOOKS, BY_PATH, &files),
            |_, _| (),
            |cx| {
                let found = cx.only_concrete(cx.name("Club"), from_interface, cx.file_of("a.ts"), false).unwrap();
                found.map_or(String::new(), |file| cx.run.path(file).to_string())
            },
        )
    };
    let both = [("b.ts", interface.as_str()), ("c.ts", &concrete)];
    assert_eq!([found(false, "", &both), found(true, "", &both), found(false, external, &both)], ["c.ts", "", ""]);
    assert_eq!(found(false, "", &[("b.ts", &concrete), ("c.ts", &concrete)]), "", "two of them");
    assert_eq!(found(false, "", &[("b.ts", &interface)]), "");
}

#[test]
fn a_reference_writes_its_type_bare_or_behind_a_qualifier() {
    let names = |written: &'static str, name: &'static str| written_names(written, name);
    assert_eq!([names("", "Club"), names("Club", "Club"), names("Kit", "Club"), names("Clubs", "Club"), names("MyClub", "Club")], [["Club"]; 5]);
    assert_eq!(names("Kit", ""), [""]);
    assert_eq!(names("Map<Club, clubs.Club>", "Club"), ["Club", "clubs.Club"]);
    assert_eq!([names("\\League\\Model\\Club[]", "Club"), names("league::Club&", "Club")], [["\\League\\Model\\Club"], ["league::Club"]]);
    assert_eq!(
        [names("{ club:Club }", "Club"), names(":Club", "Club"), names("::Club", "Club"), names("...Club", "Club")],
        [["Club"], ["Club"], ["::Club"], ["Club"]]
    );
    assert_eq!([names("Clubs|a.Club", "Club"), names("é.Club", "Club")], [["a.Club"], ["Club"]]);
}

#[test]
fn a_file_may_see_the_types_of_the_packages_around_its_own() {
    let of = |package: &str| fields(&[&format!(r#""packageName":"{package}""#), &list("classes", &[class("Club", [1, 9], &[], "")])]);
    let may = |stated: &str, own: &str, other: &str| {
        let holds = if own.is_empty() { String::new() } else { format!(r#""packageName":"{own}""#) };
        with_run(Given::of(&PATH_HOOKS, stated, &[("a.ts", &holds), ("b.ts", &of(other))]), |cx| cx.may_be_enclosing(cx.file_of("a.ts"), cx.name("Club")))
    };
    let relative = r#""importsRelativeToPackage":true"#;
    assert!(may(relative, "league.cup.sub", "league.cup"));
    let others = [("league.cup", "league.cup"), ("league.cups", "league.cup"), ("league", "league.cup"), ("", "league"), ("league.cup", "")];
    for (own, other) in others {
        assert!(!may(relative, own, other), "{own} {other}");
    }
    assert!(!may("", "league.cup.sub", "league.cup"));
}

#[test]
fn the_field_of_a_call_is_that_of_the_class_or_of_a_near_base() {
    let field = |name: &str| format!(r#""properties":[{{"name":"{name}","callable":true}},{{"name":"label"}}]"#);
    let run = [function("run", [2, 3], r#""params":[{"name":"kit","type":"Kit"},{"name":"count","type":"number"}]"#)];
    let classes = [
        class("Club", [1, 9], &run, &field("onGoal")),
        class("Kit", [10, 19], &[], &field("onWash")),
        class("Side", [20, 29], &[], &field("onFoul")),
        class("Far", [30, 39], &[], &field("onFar")),
        class("Farther", [40, 49], &[], &field("onFarther")),
    ];
    let within = function("closure", [2, 3], r#""enclosingClass":"Kit""#);
    let holds = fields(&[&list("classes", &classes), &list("functions", &[within, function("plain", [50, 51], "")])]);
    with_run(Given::of(&PATH_HOOKS, "", &[("a.ts", &holds)]), |cx| {
        let file = cx.file_of("a.ts");
        let of = |name: &str| TypeRef { name: cx.name(name), file };
        for (class, base) in [("Club", Some("Kit")), ("Kit", Some("Side")), ("Side", Some("Far")), ("Far", Some("Farther")), ("Farther", None)] {
            cx.caches.flow.parents.get_or_try(of(class), || Res::Ok(base.map(of))).unwrap();
        }
        let owner = |symbol: &str, receiver: &str, member: &str| {
            let asked = FieldCall { file, symbol: cx.name(symbol), receiver: cx.name(receiver), member: cx.name(member) };
            cx.callable_owner(asked).unwrap().map(|owner| cx.run.texts.get(owner.name))
        };
        assert_eq!([owner("Club.run", "this", "onGoal"), owner("Club.run", "kit", "onWash")], [Some("Club"), Some("Kit")]);
        assert_eq!([owner("closure", "this", "onWash"), owner("plain", "this", "onWash")], [Some("Kit"), None], "the class around a function");
        assert_eq!(["onWash", "onFoul", "onFar", "onFarther"].map(|name| owner("Club.run", "this", name)), [Some("Kit"), Some("Side"), Some("Far"), None]);
        assert_eq!([owner("Club.run", "this", "label"), owner("Club.run", "kit", "onGoal")], [None, None], "data, and a field of who extends it");
        assert_eq!(["count", "none", "kit.ball", ""].map(|receiver| owner("Club.run", receiver, "onWash")), [None; 4]);
    });
}

#[test]
fn a_file_says_how_it_knows_that_a_type_is_of_a_library() {
    let reads = r#""typeReferences":[{"typeName":"Club","rawType":"Map<Club, clubs.Club>","usageKind":"extends","sourceFile":"a.ts"},{"typeName":"Club","rawType":"Club","usageKind":"extends","sourceFile":"a.ts"},{"typeName":"Kit","rawType":"Kit","usageKind":"extends","sourceFile":"a.ts"}]"#;
    let declares = |more: &str| list("classes", &[class("Club", [1, 9], &[], more)]);
    let types_of = |stated: &str, near: &str, other: &str| {
        let near = fields(&[reads, near]);
        with_shared(
            r#""externalModulePrefixes":["turf"]"#,
            Given::of(&PATH_HOOKS, &fields(&[BY_PATH, stated]), &[("a.ts", &near), ("b.ts", other)]),
            |_, _| (),
            |cx| {
                let found = super::library::library_types(cx).unwrap();
                let names = found.iter().inspect(|row| assert_eq!(cx.run.path(row.file), "a.ts")).flat_map(|row| row.names.iter());
                names.map(|(name, reason)| format!("{} {reason:?}", cx.run.texts.get(*name))).collect::<Vec<_>>()
            },
        )
    };
    let import = |names: &str| format!(r#""imports":[{{"source":"turf","specifiers":[{names}]}}]"#);
    let (binding, reaching) = (r#""importsBindNames":{}"#, r#""typesOnlyThroughImports":true"#);
    let (club, both) = (import(r#""Club""#), import(r#""Club","clubs","Kit""#));
    assert_eq!(types_of(binding, &both, &declares("")), ["Club Imported", "clubs.Club Imported"], "each name once, and no name that only a library has");
    assert_eq!(types_of(r#""importedTypesShadow":true"#, &both, &declares("")), ["Club Imported"], "a qualifier counts where imports bind names");
    assert_eq!(types_of(binding, &club, r#""exports":[{"name":"Club","kind":"type","line":1}]"#), ["Club Imported"], "a type that is no class");
    assert_eq!(types_of(binding, &club, r#""exports":[{"name":"Club","kind":"function","line":1}]"#), [""; 0]);
    assert_eq!(types_of("", &both, &declares("")), [""; 0], "no import of the language binds a name");
    assert_eq!(types_of(binding, &fields(&[&both, &declares("")]), ""), [""; 0], "the file declares the class itself");
    assert_eq!(types_of(reaching, "", &declares("")), ["Club Unseen"], "no import leads to the class");
    assert_eq!(types_of(reaching, r#""imports":[{"source":"b.ts","specifiers":[]}]"#, &declares("")), [""; 0]);
    let packages = [r#""packageName":"league.cup""#, &fields(&[r#""packageName":"league""#, &declares("")])];
    assert_eq!(types_of(reaching, packages[0], packages[1]), ["Club Unseen"]);
    assert_eq!(types_of(&fields(&[reaching, r#""importsRelativeToPackage":true"#]), packages[0], packages[1]), [""; 0], "it may be the package around");
}

/// The base of each class, asked in the first file: `file name`.
fn bases<const N: usize>(stated: &str, files: &[(&str, &str)], names: [&str; N]) -> [Option<String>; N] {
    with_run(Given::of(&PATH_HOOKS, stated, files), |cx| {
        names.map(|name| {
            let class = TypeRef { name: cx.name(name), file: cx.run.files()[0].file_path };
            cx.parent_class_of(class).unwrap().map(|base| format!("{} {}", cx.run.path(base.file), cx.run.texts.get(base.name)))
        })
    })
}

fn extending(name: &str, lines: [u32; 2], base: &str, more: &str) -> String {
    class(name, lines, &[], &fields(&[&format!(r#""extends":"{base}""#), more]))
}

#[test]
fn the_base_of_a_class_is_the_class_that_its_header_means() {
    let own = [
        extending("Club", [1, 9], "Side<Kit>", ""),
        extending("Fan", [10, 19], "Fan", ""),
        extending("Away", [20, 29], "Side.Pitch", ""),
        extending("Home", [30, 39], "league.Pitch", ""),
        extending("Lost", [40, 49], "None", ""),
        class("Side", [50, 59], &[], ""),
        extending("Blank", [60, 69], "", ""),
    ];
    let pitch = fields(&[r#""packageName":"league""#, &list("classes", &[class("Pitch", [1, 9], &[], "")])]);
    let files = [("a.ts", list("classes", &own)), ("b.ts", pitch), ("c.ts", list("classes", &[class("Fan", [1, 9], &[], "")]))];
    let files = borrowed(&files);
    let found = bases("", &files, ["Club", "Fan", "Away", "Home", "Lost", "Side", "Blank", "Unknown"]);
    let expected = [Some("a.ts Side"), None, None, Some("b.ts Pitch"), None, None, None, None];
    assert_eq!(found, expected.map(|base| base.map(String::from)), "a class is never its own base, and a qualifier has to fit");
}

#[test]
fn a_base_with_another_number_of_type_parameters_is_the_twin_of_the_class() {
    let stated = r#""typeParameterCountNamesClass":true,"lexicalClassRanges":true"#;
    let own = [class("Outcome", [1, 3], &[], ""), extending("Outcome", [4, 9], "Outcome", r#""typeParameters":["T"]"#)];
    let found = bases(stated, &[("a.ts", &list("classes", &own))], ["Outcome", "Outcome@L1", "Outcome@L4"]);
    let twin = Some("a.ts Outcome@L1".to_string());
    assert_eq!(found, [twin.clone(), None, twin]);
    let twins = list("classes", &[class("Outcome", [1, 3], &[], r#""typeParameters":["T"]"#), class("Outcome", [4, 9], &[], "")]);
    let other = [extending("Draw", [1, 9], "Outcome<Club>", ""), extending("Win", [10, 19], "Outcome", "")];
    let found = bases(stated, &[("a.ts", &list("classes", &other)), ("b.ts", &twins)], ["Draw", "Win"]);
    assert_eq!(found, ["b.ts Outcome@L1", "b.ts Outcome@L4"].map(|base| Some(base.to_string())), "the header tells the twins of another file apart");
}

#[test]
fn a_base_behind_a_class_is_the_one_nested_there_or_none() {
    let stated = fields(&[BY_PATH, r#""nestedClassesAreMembers":{"ownHeads":[]}"#]);
    let own = [
        class("Outer", [1, 9], &[], ""),
        class("Kit", [2, 3], &[], ""),
        class("Side", [30, 39], &[], ""),
        class("Kit", [32, 33], &[], ""),
        extending("Club", [10, 19], "Outer.Kit", ""),
        extending("Fan", [20, 29], "Kit", ""),
    ];
    let found = bases(&stated, &[("a.ts", &list("classes", &own)), ("b.ts", &list("classes", &[class("Kit", [1, 9], &[], "")]))], ["Club", "Fan"]);
    assert_eq!(found, [Some("a.ts Kit@L2".to_string()), None], "no bare name reaches a nested class");
}

#[test]
fn a_base_that_no_rule_finds_is_the_one_class_that_is_no_interface() {
    let of = |kind: &str| list("classes", &[class("Side", [1, 9], &[], &format!(r#""kind":"{kind}""#))]);
    let (concrete, interface) = (of("class"), of("interface"));
    let own = [extending("Club", [1, 9], "Side", ""), extending("Fans", [10, 19], "Side", r#""kind":"interface""#)];
    let files = [("a.ts", list("classes", &own)), ("b.ts", interface), ("c.ts", concrete)];
    let files = borrowed(&files);
    assert_eq!(bases("", &files, ["Club", "Fans"]), [Some("c.ts Side".to_string()), None]);
}

#[test]
fn a_sub_project_that_an_import_names_is_in_scope() {
    let [home, away] = ["home", "away"].map(|id| format!(r#""projectId":"{id}""#));
    let is = |source: &str, holds: &str| {
        let own = fields(&[&home, &format!(r#""imports":[{{"source":"{source}"}}]"#)]);
        let files = [("home/a.ts", own.as_str()), ("away/b.ts", &fields(&[&away, holds]))];
        let packages = |run: &Run, tables: &mut crate::Tables| {
            let row = PackageProject { key: run.texts.keep("league"), project: run.texts.keep("away") };
            tables.package_projects.set(PackageEcosystem::Npm, vec![row]);
        };
        let stated = fields(&[BY_PATH, r#""packageEcosystems":["npm"]"#]);
        let given = Given { sub_projects: r#"[{"id":"home"},{"id":"away"}]"#, ..Given::of(&PATH_HOOKS, &stated, &files) };
        with_tables(given, packages, |cx| cx.is_function_type(cx.file_of("home/a.ts"), cx.name("Chant")).unwrap())
    };
    let club = list("classes", &[class("Chant", [1, 2], &[], "")]);
    assert_eq!([is("league", ALIAS), is("cup", ALIAS), is("league", &fields(&[ALIAS, &club]))], [true, false, false]);
}

/// A file where `home` and `away` each hold a `Ground`, with these classes behind them.
fn two_grounds(more: &[String], beside: &str) -> String {
    let mut own = vec![class("Ground", [2, 5], &[], ""), extending("Club", [6, 9], "Ground", "")];
    own.extend([extending("Ground", [21, 25], "Ground", ""), extending("Fan", [26, 29], "Ground<Kit>", "")]);
    own.extend_from_slice(more);
    let functions = list("functions", &[function("home", [1, 19], ""), function("away", [20, 39], "")]);
    fields(&[&functions, &list("classes", &own), beside])
}

#[test]
fn a_base_that_several_functions_declare_is_the_one_that_the_heir_sees() {
    let names = ["Club", "Fan", "Ground@L21"];
    let found = bases("", &[("a.ts", &two_grounds(&[], ""))], names);
    assert_eq!(found, [Some("a.ts Ground@L2".to_string()), Some("a.ts Ground@L21".to_string()), None], "a class never extends itself");
    let of_module = class("Ground", [50, 59], &[], "");
    let found = bases("", &[("a.ts", &two_grounds(&[of_module, extending("Side", [60, 69], "Ground", "")], ""))], ["Ground@L21", "Side"]);
    assert_eq!(found, ["a.ts Ground@L50"; 2].map(|base| Some(base.to_string())), "outside every function it is that of the module");
}

#[test]
fn two_bases_that_are_as_near_are_none_by_scope() {
    let own = [class("Ground", [2, 3], &[], ""), class("Ground", [4, 5], &[], ""), extending("Club", [6, 9], "Ground", "")];
    let functions = |end| list("functions", &[function("home", [1, end], "")]);
    let of = |end| bases("", &[("a.ts", &fields(&[&functions(end), &list("classes", &own)]))], ["Club"]);
    assert_eq!([of(19), of(1)], [[Some("a.ts Ground".to_string())], [Some("a.ts Ground".to_string())]], "the name alone says the file");
}

#[test]
fn a_base_behind_a_class_of_the_file_is_the_one_that_it_holds() {
    let outer = [class("Outer", [40, 59], &[], ""), class("Ground", [42, 45], &[], ""), extending("Side", [60, 69], "Outer.Ground", "")];
    assert_eq!(bases("", &[("a.ts", &two_grounds(&outer, ""))], ["Side"]), [Some("a.ts Ground@L42".to_string())]);
}

#[test]
fn a_base_behind_a_module_is_no_class_of_a_function() {
    let side = [extending("Side", [60, 69], "league.Ground", "")];
    let ground = list("classes", &[class("Ground", [1, 9], &[], "")]);
    let held = [class("Ground", [2, 5], &[], ""), class("Ground", [20, 29], &[], "")];
    let twins = |functions: &[String]| fields(&[&list("functions", functions), &list("classes", &held)]);
    let of = |source: &str, whole: &str, module: &str| {
        let from = if source.is_empty() { String::new() } else { imports(&[import(source, &fields(&[r#""specifiers":["league"]"#, whole]))]) };
        let own = two_grounds(&side, &from);
        let [found] = bases(BY_PATH, &[("a.ts", &own), ("b.ts", module), ("c.ts", "")], ["Side"]);
        found
    };
    const WHOLE: &str = r#""isNamespace":true"#;
    let of_module = twins(&[function("home", [1, 9], "")]);
    let none_of_module = twins(&[function("home", [1, 9], ""), function("away", [19, 39], "")]);
    let expected = [
        (of("b.ts", WHOLE, &ground), Some("b.ts Ground"), "the module that the qualifier is bound to"),
        (of("b.ts", r#""isDefault":true"#, &ground), Some("b.ts Ground"), "bound as the default"),
        (of("b.ts", WHOLE, &of_module), Some("b.ts Ground@L20"), "its class that no function holds"),
        (of("b.ts", WHOLE, &none_of_module), None, "functions hold all of them"),
        (of("kit", WHOLE, &ground), None, "a package"),
        (of("c.ts", WHOLE, &ground), None, "a module that hands it on"),
        (of("c.ts", "", &ground), None, "a name of a module"),
        (of("", "", &ground), Some("b.ts Ground"), "nothing binds the qualifier: the one other file"),
    ];
    for (found, base, why) in expected {
        assert_eq!(found.as_deref(), base, "{why}");
    }
}
