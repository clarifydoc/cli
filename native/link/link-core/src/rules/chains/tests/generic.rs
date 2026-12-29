//! What a generic call gives, by the type arguments that it writes or by its arguments.

use super::*;
use crate::calls::Written;
use crate::tests::{call, import, imports, BY_PATH, PATH_HOOKS};
use crate::Literals;
use link_api::ComposedType;
use link_shared::written::split_type_args;

/// `List<Club>` and `Map<Club, Kit>` are made of others, and an import names the file of its path.
const COMPOSED: Hooks = Hooks {
    composed_type_of: Some(|written| {
        let (named, rest) = written.split_once('<')?;
        let wrapper = ["List", "Map"].into_iter().find(|wrapper| *wrapper == named)?;
        Some(ComposedType { wrapper, parts: split_type_args(rest.strip_suffix('>')?) })
    }),
    ..PATH_HOOKS
};
const HAS_COMPOSED: &str = r#""has":{"importedFile":true,"composedTypeOf":true}"#;

/// The function `pick` with these type parameters, the types of its parameters, and what it gives.
fn generic(names: &str, params: &str, gives: &str) -> String {
    function("pick", [50, 51], &format!(r#""returnType":"{gives}","generic":{{"typeParams":[{names}],"params":[{params}]}}"#))
}

/// The bound result of the call, with the file that it is read in. `own` are more functions of the caller's file, `other`
/// those of a file that it imports.
fn bound_in(own: &[String], other: &[String], from: &str, type_args: &[&str], arg_types: Option<&[&str]>) -> Res<String> {
    bound_by(&PATH_HOOKS, BY_PATH, own, other, from, type_args, arg_types)
}

/// The same in a language with these hooks.
fn bound_by(hooks: &'static Hooks, stated: &str, own: &[String], other: &[String], from: &str, type_args: &[&str], arg_types: Option<&[&str]>) -> Res<String> {
    let play = function("play", [40, 49], &list("calls", &[call("squad.pick", 41, ACROSS), call("pick", 42, ACROSS)]));
    let brings = imports(&[import("b.ts", r#""specifiers":["pick","squad"]"#)]);
    let own = fields(&[&brings, &functions(&[&[play], own].concat())]);
    let other = fields(&[&classes(&[holds("Kit", [5, 8], &[])]), &functions(other)]);
    with_run(Given::of(hooks, stated, &[("a.ts", &own), ("b.ts", &other)]), |cx| {
        let type_args: Option<Vec<Text>> = (!type_args.is_empty()).then(|| type_args.iter().map(|of| cx.name(of)).collect());
        let arg_types: Option<Vec<Option<Text>>> = arg_types.map(|of| of.iter().map(|of| Some(cx.name(of)).filter(|of| *of != Text::EMPTY)).collect());
        let found = cx.generic_result(place(cx, "a.ts", "play"), cx.name(from), type_args.as_deref(), arg_types.as_deref())?;
        bound(cx, found)
    })
}

fn bound(cx: Cx, found: Option<Written>) -> Res<String> {
    Ok(found.map_or("none".into(), |found| format!("{} {}", cx.run.path(found.file), cx.run.texts.get(found.text))))
}

/// A call of what `b.ts` brings.
const ACROSS: &str = r#""kind":"cross-file","target":"b.ts""#;

#[test]
fn the_type_arguments_of_the_call_bind_the_parameters() {
    let two = generic(r#""T","U""#, "null,null", "Map<T,List<U>>");
    let of = |from: &str, args: &[&str]| bound_in(std::slice::from_ref(&two), &[], from, args, None);
    assert_eq!(of("pick()", &["Kit", "Club"]), ok("a.ts Map<Kit,List<Club>>"));
    assert_eq!([of("pick()", &["Kit"]), of("pick()", &[]), of("pick()", &["Kit", ""])], [ok("none"), ok("none"), ok("none")], "one is not bound");
    assert_eq!([of("pick", &["Kit", "Club"]), of("rest()", &["Kit", "Club"]), of("pick().first()", &["Kit", "Club"])], [ok("none"), ok("none"), ok("none")]);
    let plain = generic(r#""T""#, "null", "List<Kit>");
    assert_eq!(bound_in(&[plain], &[], "pick()", &["Club"], None), ok("none"), "the result names no type parameter");
}

#[test]
fn the_arguments_bind_what_the_type_of_the_parameter_names() {
    let of = |params: &str, args: &[&str]| bound_by(&COMPOSED, HAS_COMPOSED, &[generic(r#""T","K""#, params, "Bag<T>")], &[], "pick()", &[], Some(args));
    for (param, argument) in [("T", "Kit"), ("List<T>", "List<Kit>"), ("Map<K, T>", "Map<string, Kit>"), ("Map<List<K>, List<T>>", "Map<List<int>, List<Kit>>")]
    {
        assert_eq!(of(&format!(r#""{param}""#), &[argument]), ok("a.ts Bag<Kit>"), "{param} takes {argument}");
    }
    for (param, argument) in [("List<T>", "Kit"), ("List<T>", "Map<int,Kit>"), ("Map<K,T>", "List<Kit>"), ("Set<T>", "Set<Kit>")] {
        assert_eq!(of(&format!(r#""{param}""#), &[argument]), ok("none"), "{param} does not take {argument}");
    }
    assert_eq!(of(r#""T","T""#, &["Kit", "Kit"]), ok("a.ts Bag<Kit>"));
    assert_eq!([of(r#""T","T""#, &["Kit", "Fan"]), of(r#""Map<T,T>""#, &["Map<int,Kit>"])], [ok("none"), ok("none")], "bound in two ways");
    assert_eq!([of(r#"null,"T""#, &["Kit", ""]), of(r#""T""#, &[])], [ok("none"), ok("none")], "the argument is of no known type");
}

#[test]
fn a_language_that_takes_no_type_apart_binds_a_parameter_by_its_name_alone() {
    let of = |param: &str, argument: &str| bound_in(&[generic(r#""T""#, &format!(r#""{param}""#), "Bag<T>")], &[], "pick()", &[], Some(&[argument]));
    assert_eq!([of("T", "Kit"), of(" T ", "List<Kit>")], [ok("a.ts Bag<Kit>"), ok("a.ts Bag<List<Kit>>")]);
    for wrapped in ["List<T>", "[]T", "*T", "chan T", "map[T]T"] {
        assert_eq!(of(wrapped, &wrapped.replace('T', "Kit")), ok("none"), "{wrapped}");
    }
}

#[test]
fn a_named_collection_is_read_in_the_file_that_declares_it() {
    let of = |params: &str, gives: &str, args: &[&str]| {
        let own = functions(&[function("play", [40, 49], &calls("pick", 41, "")), generic(r#""T","K""#, params, gives)]);
        let clubs = r#""collectionTypes":[{"name":"Clubs","type":"List<Club>","line":1}]"#;
        let files = [("cup/a.go", own.as_str()), ("cup/b.go", clubs)];
        let stated = r#""typesSpanFiles":true,"importsNameDirectories":true,"directoryScope":true,"has":{"composedTypeOf":true}"#;
        with_run(Given { stated, hooks: &COMPOSED, files: &files, ..Given::default() }, |cx| {
            let arg_types: Vec<_> = args.iter().map(|of| Some(cx.name(of))).collect();
            bound(cx, cx.generic_result(place(cx, "cup/a.go", "play"), cx.name("pick()"), None, Some(&arg_types))?)
        })
    };
    assert_eq!([of(r#""List<T>""#, "Bag<T>", &["Clubs"]), of(r#""T""#, "Bag<T>", &["Clubs"])], [ok("cup/b.go Bag<Club>"), ok("cup/a.go Bag<Clubs>")]);
    assert_eq!(of(r#""List<T>""#, "Bag<T>", &[" Clubs "]), ok("cup/b.go Bag<Club>"), "with spaces around it");
    assert_eq!(of(r#""List<T>","T""#, "Bag<T>", &["Clubs", "Club"]), ok("none"), "one name, spelled by two files");
    assert_eq!(of(r#""List<T>","K""#, "Map<K,T>", &["Clubs", "Kit"]), ok("none"), "a text of two files");
}

#[test]
fn a_function_of_another_file_is_read_as_its_call_spells_it() {
    let of = |gives: &str, from: &str| bound_in(&[], &[generic(r#""T""#, r#""T""#, gives)], from, &[], Some(&["Club"]));
    assert_eq!([of("Bag<T>", "pick()"), of("Bag<T>", "squad.pick()")], [ok("b.ts Bag<Club>"), ok("a.ts Bag<Club>")]);
    assert_eq!([of("Bag<Kit>", "squad.pick()"), of("Map<Kit,T>", "squad.pick()")], [ok("b.ts Bag<Kit>"), ok("none")], "a class of its own package");
    assert_eq!(of("Map<Kit,T>", "pick()"), ok("b.ts Map<Kit,Club>"));
    assert_eq!([of("T", "squad.first()"), of("T", "club.squad.first.pick()"), of("T", "squad().pick()")], [ok("none"), ok("none"), ok("none")]);
}

/// What `table.pick(…)` gives, whose class has these methods, to a call with literals of these types.
fn picked(methods: &[String], types: &[&str], chain: &str, step: usize) -> Res<String> {
    let table = class("Table", [1, 9], methods, "");
    let play = function("play", [40, 49], &locals(&[typed("table", "Table")]));
    let file = fields(&[&classes(&[table, holds("Kit", [10, 12], &[]), holds("Club", [13, 14], &[])]), &functions(&[play])]);
    with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
        let types = types.iter().map(|of| Some(cx.name(of)).filter(|of| *of != Text::EMPTY)).collect();
        let file = cx.file_of("a.ts");
        let literals = Literals { step: Some(step), types, file, language: cx.run.language_of(file) };
        Ok(told(cx, cx.chain_point(place(cx, "a.ts", "play"), &steps(cx, chain), 0, false, None, Some(&literals))?))
    })
}

#[test]
fn the_literals_of_a_call_say_what_its_method_gives() {
    let pick = |line: u32, params: &str, generic: &str, gives: &str| {
        let more = format!(r#""params":[{params}],"returnType":"{gives}","generic":{{"typeParams":["T"],"params":[{generic}]}}"#);
        function("pick", [line, line], &more)
    };
    let of_class = typed("of", "Class<T>");
    let one = pick(2, &of_class, r#""T""#, "T");
    assert_eq!(picked(std::slice::from_ref(&one), &["Kit"], "table.pick(Kit)", 1), ok("a.ts Kit"));
    assert_eq!(picked(std::slice::from_ref(&one), &["Kit"], "table.pick(Kit)", 0), ok("none"), "the literals are of another step");
    let named = pick(3, &fields(&[&typed("name", "String"), &of_class]), r#"null,"T""#, "T");
    let both = [one.clone(), named];
    assert_eq!([picked(&both, &["Kit"], "table.pick(Kit)", 1), picked(&both, &["", "Kit"], "table.pick(a, Kit)", 1)], [ok("a.ts Kit"), ok("a.ts Kit")]);
    let twice = [one, pick(3, &typed("list", "List<T>"), r#""T""#, "Club")];
    assert_ne!(picked(&twice, &["Kit"], "table.pick(Kit)", 1), ok("a.ts Kit"), "two overloads differ");
}

#[test]
fn a_chain_goes_on_from_what_a_generic_call_gives() {
    let club = class("Club", [1, 9], &[function("kit", [2, 3], r#""returnType":"Kit""#), function("kits", [4, 5], r#""returnType":"List<Kit>""#)], "");
    let of = |gives: &str, from: &str, element: bool| {
        let play = function("play", [40, 49], &calls("pick", 41, ""));
        let file = fields(&[&classes(&[club.clone(), holds("Kit", [10, 12], &[])]), &functions(&[play, generic(r#""T""#, r#""T""#, gives)])]);
        with_run(Given::of(&ELEMENTS, COLLECTIONS, &[("a.ts", &file)]), |cx| {
            let arg_types = [Some(cx.name("Club"))];
            Ok(told(cx, cx.generic_head_chain_point(place(cx, "a.ts", "play"), cx.name(from), &arg_types, element)?))
        })
    };
    assert_eq!([of("T", "pick().kit()", false), of("T", "pick().kits()", true)], [ok("a.ts Kit"), ok("a.ts Kit")]);
    assert_eq!([of("T", "pick()", false), of("T", "club.kit", false), of("Kit", "pick().kit()", false)], [ok("none"), ok("none"), ok("none")]);
    assert_eq!([of("List<T>", "pick().@element()", false), of("List<T>", "pick().@element().kit()", false)], [ok("a.ts Club"), ok("a.ts Kit")]);
    assert_eq!([of("List<T>", "pick().@element(Club)", false), of("List<T>", "pick().@element(Kit)", false)], [ok("a.ts Club"), ok("none")]);
    assert_eq!([of("T", "pick().@element()", false), of("List<T>", "pick().@element()", true)], [ok("none"), ok("none")]);
    assert_eq!(of("T", "home.away.cup.pick().kit()", false), ok("none"), "the call is too far behind the head");
}
