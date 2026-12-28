use super::{at, read as read_hit};
use crate::tables::TypeRef;
use crate::tests::{call, class, classes, fields, function, import, imports, list, method, with_run, Given};
use crate::Cx;
use model::{ClassInfo, Id};

fn derived(name: &str, from: &str) -> String {
    class(name, [1, 9], &[], &format!(r#""extends":"{from}""#))
}

/// The classes with the first line of each, in the order of their names.
fn read(cx: Cx, found: &[Id<ClassInfo>]) -> Vec<String> {
    let class = |id: &Id<ClassInfo>| id.of(cx.run.model());
    let mut found: Vec<String> = found.iter().map(|id| format!("{}:{}", cx.run.texts.get(cx.run.class_name(class(id))), class(id).line)).collect();
    found.sort_unstable();
    found
}

#[test]
fn a_class_belongs_to_the_function_that_holds_the_narrowest_one_at_the_line() {
    let rows = [class("League", [1, 40], &[method("open", 2)], ""), class("Kit", [11, 19], &[], ""), class("Rest", [31, 39], &[], "")];
    let file = fields(&[&list("functions", &[function("pack", [10, 20], "")]), &classes(&rows)]);
    with_run(Given { files: &[("a.go", &file), ("b.go", "")], ..Given::default() }, |cx| {
        let (here, there) = (cx.file_of("a.go"), cx.file_of("b.go"));
        let of = |line, from| cx.function_own_class_at((here, line), from);
        assert_eq!([of(12, (here, 9)), of(12, (here, 21)), of(12, (there, 12))], [true; 3]);
        assert_eq!([of(12, (here, 10)), of(12, (here, 20))], [false; 2], "the call stands in the function");
        assert_eq!([of(32, (here, 50)), of(5, (here, 50)), of(45, (here, 50))], [false; 3], "no function holds a class there");
        assert!(!cx.function_own_class_at((there, 1), (here, 1)));
    });
}

#[test]
fn of_two_classes_as_narrow_as_each_other_the_first_is_meant() {
    let file = fields(&[&list("functions", &[function("pack", [2, 8], "")]), &classes(&[class("Kit", [3, 7], &[], ""), class("Bag", [4, 8], &[], "")])]);
    let swapped = fields(&[&list("functions", &[function("pack", [3, 8], "")]), &classes(&[class("Kit", [1, 6], &[], ""), class("Bag", [4, 8], &[], "")])]);
    with_run(Given { files: &[("a.go", &file), ("b.go", &swapped)], ..Given::default() }, |cx| {
        let (a, b) = (cx.file_of("a.go"), cx.file_of("b.go"));
        assert!(cx.function_own_class_at((a, 5), (a, 20)));
        assert!(cx.function_own_class_at((b, 5), (b, 20)), "`Bag` is narrower");
    });
}

#[test]
fn an_import_in_the_body_binds_the_name_before_the_class_does() {
    let of = |names: &[&str], line: u32| {
        let names: Vec<String> = names.iter().map(|name| format!("\"{name}\"")).collect();
        let import = import("kit", &fields(&[&list("specifiers", &names), &format!(r#""line":{line}"#)]));
        let play = function("play", [5, 20], &list("calls", &[call("swap", 10, "")]));
        let file = fields(&[&imports(&[import]), &list("functions", &[play])]);
        with_run(Given { files: &[("a.go", &file)], ..Given::default() }, |cx| cx.imported_in_body(cx.site("a.go", "play", 10)))
    };
    assert_eq!([of(&["swap"], 5), of(&["swap"], 10)], [Ok(true), Ok(true)]);
    assert_eq!([of(&["swap"], 11), of(&["swap"], 4), of(&["wash"], 6), of(&["swap", "wash"], 6), of(&[], 6)], [Ok(false); 5]);
}

#[test]
fn the_classes_above_are_all_that_the_project_declares() {
    let above = |files: &[(&str, &str)], name: &str| {
        with_run(Given { files, ..Given::default() }, |cx| {
            let found = cx.classes_above(cx.name(name)).unwrap();
            (read(cx, &found.classes), found.closed)
        })
    };
    let heir = classes(&[derived("Derby", "Match")]);
    let base = classes(&[class("Match", [3, 9], &[], "")]);
    let part = classes(&[class("Match", [5, 9], &[], r#""extension":true"#)]);
    let both = |names: &[&str]| names.iter().map(|name| name.to_string()).collect::<Vec<_>>();
    assert_eq!(above(&[("a.go", &heir), ("b.go", &base)], "Derby"), (both(&["Derby:1", "Match:3"]), true));
    assert_eq!(above(&[("a.go", &heir), ("b.go", &base), ("c.go", &part)], "Derby"), (both(&["Derby:1", "Match:3", "Match:5"]), true));
    assert_eq!(above(&[("a.go", &heir), ("c.go", &part)], "Derby"), (both(&["Derby:1", "Match:5"]), false), "a part states no bases");
    assert_eq!(above(&[("a.go", &heir)], "Derby"), (both(&["Derby:1"]), false), "the base is a library's");
    assert_eq!(above(&[("a.go", &heir)], "Nobody"), (vec![], false));
    let alias = r#""typeAliases":[{"name":"Match","type":"Fixture","line":1}]"#;
    let aliased = above(&[("a.go", &heir), ("b.go", &base), ("c.go", alias)], "Derby");
    assert_eq!(aliased, (both(&["Derby:1", "Match:3"]), false), "the base may be the alias");
}

#[test]
fn a_base_leads_to_what_stands_above_it() {
    let files = [("a.go", &*classes(&[derived("Derby", "Match")])), ("b.go", &*classes(&[derived("Match", "league::Fixture<Club>")]))];
    with_run(Given { files: &files, ..Given::default() }, |cx| {
        let leads = |base, name| cx.leads_to_class(base, name).unwrap();
        assert_eq!([leads("cup::Derby<Club>", "Derby"), leads("Derby", "Match"), leads("cup::Derby", "Fixture")], [true; 3]);
        assert_eq!([leads("Fixture", "Match"), leads("Derby", "Garage"), leads("Match", "Derby")], [false; 3]);
    });
}

#[test]
fn a_base_that_a_template_decides_hides_no_function() {
    let kit = |more: &str| class("Kit", [1, 9], &[], more);
    let base = |name: &str, more: &str| class(name, [11, 19], &[], more);
    let reaches = |heir: &str, owner: &str| {
        let files = [("a.go", &*classes(&[heir.to_string()])), ("b.go", &*classes(&[base("Bag", ""), derived("Shirt", "Bag"), base("Wash", "")]))];
        with_run(Given { files: &files, ..Given::default() }, |cx| {
            let file = if owner == "Kit" { "a.go" } else { "b.go" };
            cx.reaches_bare_members_of(cx.name("Kit"), cx.class_of(at(cx, file, owner)).unwrap()).unwrap()
        })
    };
    let bases = r#""implements":["Bag<T>","Shirt"]"#;
    let one = kit(&fields(&[bases, r#""dependentBases":["Bag<T>"]"#]));
    assert!(reaches(&one, "Kit"), "its own members");
    assert!(reaches(&one, "Bag"), "`Shirt` leads to it too");
    assert!(!reaches(&one, "Wash"), "none leads there");
    assert!(!reaches(&kit(r#""extends":"Bag<T>","dependentBases":["Bag<T>"]"#), "Bag"));
    assert!(reaches(&kit(bases), "Wash"), "no base depends on a parameter");
}

#[test]
fn the_holders_of_a_name_are_the_classes_with_a_method_of_it() {
    let rows = [class("Kit", [1, 9], &[method("wash", 2), method("wash", 3), method("dry", 4)], ""), class("Bag", [11, 19], &[method("wash", 12)], "")];
    with_run(Given { files: &[("a.go", &classes(&rows))], ..Given::default() }, |cx| {
        let of = |name| read(cx, &cx.holders_of(cx.file_of("a.go"), cx.name(name)).classes);
        assert_eq!([of("wash"), of("dry"), of("fold")], [vec!["Bag:11".to_string(), "Kit:1".to_string()], vec!["Kit:1".to_string()], vec![]]);
    });
}

/// Whether what `Kit` finds for `wash` in the file hides the functions of the name.
fn hides(stated: &str, rows: &[String], name: &str) -> bool {
    with_run(Given { stated, files: &[("a.go", &classes(rows))], ..Given::default() }, |cx| {
        let from = at(cx, "a.go", "Kit");
        let hit = cx.instance_member(from, cx.name(name), None).unwrap();
        cx.hides_functions(from, hit, cx.name(name)).unwrap()
    })
}

#[test]
fn a_member_that_the_class_finds_hides_the_functions_of_its_name() {
    let kit = |method: String, more: &str| class("Kit", [1, 9], &[method], more);
    let bag = |method: String| class("Bag", [11, 19], &[method], "");
    let wash = |line, more: &str| function("wash", [line, line], more);
    assert!(hides("", &[kit(wash(2, ""), "")], "wash"));
    assert!(!hides("", &[kit(wash(2, ""), "")], "dry"), "nothing has the name");
    assert!(!hides("", &[kit(wash(2, r#""friend":true"#), "")], "wash"), "the class only befriends it");
    assert!(hides("", &[kit(method("dry", 2), r#""extends":"Bag""#), bag(wash(12, ""))], "wash"));
    let dependent = r#""extends":"Bag","dependentBases":["Bag"]"#;
    assert!(!hides("", &[kit(method("dry", 2), dependent), bag(wash(12, ""))], "wash"), "a bare name does not look in there");
    let shares = r#""importsShareScope":true"#;
    assert!(hides(shares, &[kit(wash(2, ""), "")], "wash"), "the class itself is no namesake");
    assert!(hides(shares, &[kit(method("dry", 2), r#""extends":"Bag""#), bag(wash(12, ""))], "wash"), "both are in one file");
}

#[test]
fn a_constructor_hides_no_function_where_it_bears_the_name_of_the_class() {
    let bears = r#""constructorsBearClassName":true"#;
    let kit = |name: &str, more: &str| [class("Kit", [1, 9], &[method(name, 2)], more), class("Bag", [11, 19], &[], "")];
    assert_eq!([hides(bears, &kit("Kit", ""), "Kit"), hides("", &kit("Kit", ""), "Kit")], [false, true]);
    assert!(!hides(bears, &kit("Bag", r#""extends":"league::Bag<Club>""#), "Bag"), "the constructor of the base");
    assert!(!hides(bears, &kit("Bag", r#""implements":["Bag"]"#), "Bag"));
    assert!(hides(bears, &kit("wash", r#""extends":"Bag""#), "wash"));
}

#[test]
fn what_no_class_has_hides_only_where_its_owner_is_no_function() {
    let file = fields(&[&list("functions", &[function("play", [1, 9], ""), function("play.wash", [2, 3], "")]), &classes(&[class("Kit", [11, 19], &[], "")])]);
    with_run(Given { files: &[("a.go", &file)], ..Given::default() }, |cx| {
        let from = at(cx, "a.go", "Kit");
        let of = |symbol, name| {
            let hit = crate::classes::Hit { file: from.file, symbol: cx.name(symbol), line: 2 };
            cx.hides_functions(from, Some(hit), cx.name(name)).unwrap()
        };
        assert!(!of("play.wash", "wash"), "the body of `play` holds it");
        assert_eq!([of("wash", "wash"), of("league.wash", "wash"), of("play.washAll", "wash"), of("play.wash$", "wash")], [true; 4]);
        assert!(!of("play.wash.wash", "wash"), "the first whole name counts");
        assert!(!cx.hides_functions(from, None, cx.name("wash")).unwrap());
    });
}

#[test]
fn a_class_around_hides_the_functions_with_a_member_that_takes_no_object() {
    let shift = |more: &str| [function("shift", [2, 3], more)];
    let around = |outer: &[String], from: &str, more: &[String]| {
        let rows = [&[class("Car", [1, 9], outer, ""), class("Car::Inner", [4, 5], &[], ""), class("Car::Inner::Gear", [5, 5], &[], "")], more].concat();
        with_run(Given { language: "cpp", files: &[("a.cpp", &classes(&rows))], ..Given::default() }, |cx| {
            let found = cx.static_member_around(TypeRef { name: cx.name(from), file: cx.file_of("a.cpp") }, cx.name("shift")).unwrap()?;
            Some((read_hit(cx, found.hit), cx.run.texts.get(found.owner).to_string()))
        })
    };
    let found = Some(("a.cpp Car.shift 2".to_string(), "Car".to_string()));
    let any = r#""objectBinding":"any""#;
    assert_eq!(around(&shift(any), "Car::Inner", &[]), found);
    assert_eq!(around(&shift(any), "Car::Inner::Gear", &[]), found, "the class between has none of the name");
    assert_eq!(around(&shift(r#""pairedWith":{"file":"a.h","line":3,"objectBinding":"any"}"#), "Car::Inner", &[]), found);
    assert_eq!([around(&shift(""), "Car::Inner", &[]), around(&shift(any), "Car", &[]), around(&[], "Car::Inner", &[])], [None, None, None]);
    assert_eq!(around(&shift(&fields(&[any, r#""friend":true"#])), "Car::Inner", &[]), None, "the class only befriends it");
    assert_eq!(around(&shift(any), "::Inner", &[]), None, "nothing stands around it");
}

#[test]
fn a_base_answers_where_no_overload_of_the_class_takes_as_many_arguments() {
    let params = |count: usize| list("params", &["a", "b"].map(|name| crate::tests::param(name, ""))[..count]);
    let load = |line, count| function("load", [line, line], &params(count));
    let of = |own: &[String], base: &[String], more: &str, args: &str| {
        let van = class("Van", [1, 9], own, &fields(&[r#""implements":["Lorry"]"#, more]));
        let caller = function("play", [21, 29], &list("calls", &[call("load", 22, args)]));
        let whole = r#""frontEnd":{"parser":"tree-sitter","grammar":"cpp"}"#;
        let file = fields(&[whole, &classes(&[van, class("Lorry", [11, 19], base, "")]), &list("functions", &[caller])]);
        with_run(Given { language: "cpp", files: &[("a.cpp", &file)], ..Given::default() }, |cx| {
            let hit = cx.inherited_overload(cx.site("a.cpp", "play", 22), cx.name("Van"), cx.name("load")).unwrap();
            hit.map(|hit| read_hit(cx, hit))
        })
    };
    let one = r#""argCount":1"#;
    assert_eq!(of(&[load(2, 2)], &[load(12, 1)], "", one).as_deref(), Some("a.cpp Lorry.load 12"));
    assert_eq!(of(&[load(2, 1)], &[load(12, 1)], "", one), None, "its own may take it");
    assert_eq!(of(&[load(2, 2)], &[load(12, 2)], "", one), None, "none takes it");
    assert_eq!(of(&[load(2, 2)], &[load(12, 1)], "", ""), None, "the call was not counted");
    assert_eq!(of(&[load(2, 2)], &[load(12, 1)], r#""dependentBases":["Lorry"]"#, one), None, "a bare name does not look in there");
}
