//! The functions that `go test` runs, and the methods of a suite that its runner does.

use file_program::{Call, Class, Function, Test};
use js_regex::{column, js_regex, JsRegex};
use lookup::LookupSet;

use crate::names::uses;
use crate::text::Text;

/// The parameter that a test is run with.
///
// port: src/extractors/plugins/go/test-cases.ts#TESTING_PARAM@1f246f9f0a30
// port: src/extractors/plugins/go/test-cases.ts#MAIN_PARAM@a7704b8b9216
fn testing_type(list: &str) -> Option<&str> {
    if js_regex!(r"^\(\s*(?:\w+\s+)?\*testing\.M\s*\)").test(list) {
        return Some("M");
    }
    js_regex!(r"^\(\s*(?:\w+\s+)?\*testing\.([TBF])\s*\)").first_group(list)
}

/// Says of a function whether it is a test. `TestMain` runs around the tests of its folder.
///
// port: src/extractors/plugins/go/test-cases.ts#markGoTests@c203366e9d14
// port: src/extractors/plugins/go/test-cases.ts#PARAM_TYPE@35b103647191
// port: src/extractors/plugins/go/test-cases.ts#EXAMPLE_OUTPUT@231380fe1bb3
pub fn mark<'t>(function: &mut Function<'t>, text: &Text<'t>) {
    add_subtests(function, text);
    let Some(prefix) = js_regex!(r"^(Test|Benchmark|Fuzz|Example)(?![a-z])").first_group(&*function.name) else { return };
    let Some(head) = js_regex!(r"^func\s+([A-Za-z_]\w*)\s*(\(.*)$").exec(text.raw(function.line as usize - 1), 0) else { return };
    if head.get(1) != Some(&*function.name) {
        return;
    }
    let list = head.get(2).unwrap_or_default();
    let of = testing_type(list);
    if function.name == "TestMain" && of == Some("M") {
        function.test = Some(Test { title: function.name.clone(), kind: "hook", scope: Some("folder"), ..Test::default() });
        return;
    }
    let runs = match prefix {
        "Test" => of == Some("T"),
        "Benchmark" => of == Some("B"),
        "Fuzz" => of == Some("F"),
        _ => {
            js_regex!(r"^\(\s*\)").test(list)
                && function.body_rows(text.count()).any(|row| js_regex!(r"^\s*\/\/\s*(?:Unordered output|Output):", "i").test(text.raw(row)))
        }
    };
    if runs {
        function.test = Some(Test { title: function.name.clone(), kind: "case", ..Test::default() });
    }
}

/// `t.Run("name", testNewKit)` calls the function that it is handed. A name that is one of the function's own says none.
///
// port: src/extractors/plugins/go/test-cases.ts#addSubtestCalls@6c32f06bc62b
fn add_subtests<'t>(function: &mut Function<'t>, text: &Text<'t>) {
    let head = text.raw((function.line as usize).wrapping_sub(1));
    if !head.contains("*testing.") || function.end_line < function.line {
        return;
    }
    let Some(handle) = js_regex!(r"([A-Za-z_]\w*)\s+\*testing\.[TB]\b").first_group(head) else { return };
    let mut known: LookupSet<String> = LookupSet::new();
    let mut added = Vec::new();
    for row in function.line as usize - 1..(function.end_line as usize).min(text.count()) {
        let line = text.raw(row);
        let mut from = 0;
        for at in uses(line, handle) {
            let behind = at + handle.len();
            if at < from || !line[behind..].starts_with(".Run(") {
                continue;
            }
            let Some(run) = built!(JsRegex::new(r#"\.Run\(\s*(?:"(?:[^"\\]|\\.)*"|[^,()]+)\s*,\s*([A-Za-z_]\w*)\s*\)"#, "y")).exec(line, behind) else {
                continue;
            };
            from = run.end();
            let name = run.get(1).unwrap_or_default();
            if known.is_empty() {
                known = function.calls.iter().map(|call| call.name.to_string()).collect();
            }
            if known.contains(name) || function.params.iter().any(|param| param.name == name) || declares(text, function, name) {
                continue;
            }
            known.insert(name.to_string());
            let place = at + line[at..run.end()].rfind(name).unwrap_or_default();
            added.push(Call::new(name, row as u32 + 1, column(line, place) as u32));
        }
    }
    function.calls.extend(added);
}

/// Whether a function declares a name in its body.
fn declares(text: &Text, function: &Function, name: &str) -> bool {
    let body = text.forms.rows(text.forms.text, function.line as usize - 1, function.end_line as usize);
    let of_name = [r"\b", name, r"\s*(?:,\s*\w+\s*)*:=|\bvar\s+", name, r"\b"].concat();
    body.contains(name) && js_regex::dynamic(&of_name, "").expect("a name is a pattern").test(body)
}

/// What the runner of a suite calls around its tests.
///
// port: src/extractors/plugins/go/test-cases.ts#SUITE_HOOKS@2242795d7d78
const HOOKS: [&str; 10] =
    ["SetupSuite", "SetupTest", "SetupSubTest", "TearDownSuite", "TearDownTest", "TearDownSubTest", "BeforeTest", "AfterTest", "HandleStats", "WithStats"];

/// Says of the methods of each suite which are tests: a type that holds testify's `Suite`, or another suite of the file.
///
// port: src/extractors/plugins/go/test-cases.ts#markGoSuiteTests@244abda2ac08
// port: src/extractors/plugins/go/test-cases.ts#TESTIFY_IMPORT@32996d7b73e4
pub fn mark_suites(classes: &mut [Class], text: &Text) {
    let is_imported = |line: &str| js_regex!(r#""github\.com\/stretchr\/testify\/suite""#).test(line);
    if classes.iter().all(|class| class.embeds.is_empty()) || !(0..text.count()).any(|row| is_imported(text.raw(row))) {
        return;
    }
    let mut suites: LookupSet<String> = LookupSet::new();
    let mut grew = true;
    while std::mem::take(&mut grew) {
        for class in &*classes {
            if class.embeds.iter().any(|of| of == "Suite" || suites.contains(&**of)) {
                grew |= suites.insert(class.name.to_string());
            }
        }
    }
    for class in classes.iter_mut().filter(|class| suites.contains(&*class.name)) {
        for method in &mut class.methods {
            let kind = if HOOKS.contains(&&*method.name) {
                "hook"
            } else if method.params.is_empty() && js_regex!(r"^Test(?![a-z])").test(&*method.name) {
                "case"
            } else {
                continue;
            };
            method.test = Some(Test { title: method.name.clone(), path: vec![class.name.clone()], kind, scope: None });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_function_is_a_test() {
        let kind = |source: &str| {
            let name = source.split(['(', ' ']).nth(1).unwrap().to_string();
            with_text(source, |text| {
                let mut function = Function::new(name, 1, text.count() as u32);
                mark(&mut function, text);
                function.test.map(|test| (test.title.into_owned(), test.kind, test.scope))
            })
        };
        assert_eq!(kind("func TestMain(m *testing.M) {"), Some(("TestMain".into(), "hook", Some("folder"))));
        for case in
            ["func TestClub(t *testing.T) {", "func BenchmarkClub(b *testing.B) {", "func Fuzz_x(*testing.F) {", "func ExampleClub() {\n\t// output: 1\n}"]
        {
            assert_eq!(kind(case).unwrap().1, "case", "{case}");
        }
        for none in [
            "func Testing(t *testing.T) {",
            "func TestClub(b *testing.B) {",
            "func TestClub(t *testing.T, a int) {",
            "func ExampleClub() {\n}",
            "func Kick(t *testing.T) {",
        ] {
            assert_eq!(kind(none), None, "{none}");
        }
    }

    #[test]
    fn a_subtest_is_called() {
        let calls = |source: &str| {
            with_text(source, |text| {
                let mut function = Function::new("TestClub", 1, text.count() as u32);
                function.calls.push(Call::new("known", 1, 0));
                mark(&mut function, text);
                function.calls.iter().skip(1).map(|call| (call.name.to_string(), call.line, call.column)).collect::<Vec<_>>()
            })
        };
        let source = "func TestClub(t *testing.T) {\n\tt.Run(\"é\", testKit); t.Run(name, testBall)\n\tt.Run(\"a\", testKit)\n\ts.t.Run(\"a\", b)\n\tt.Run(\"b\", known)\n\tc := 1; t.Run(\"c\", c)\n}";
        assert_eq!(calls(source), [("testKit".into(), 2, 12), ("testBall".into(), 2, 34)]);
        assert_eq!(calls("func kick(t testing.TB) {\n t.Run(\"a\", b)\n}"), []);
    }

    #[test]
    fn a_suite_has_tests() {
        let kinds = |import: &str| {
            with_text(import, |text| {
                let method = |name: &'static str| Function::new(name, 3, 3);
                let of = |name: &'static str, embeds: &'static str| Class {
                    name: name.into(),
                    embeds: vec![embeds.into()],
                    methods: vec![method("SetupTest"), method("TestA"), method("Testa")],
                    ..Class::default()
                };
                let mut classes = vec![of("League", "Club"), of("Club", "Suite"), of("Car", "Garage")];
                mark_suites(&mut classes, text);
                let kind = |test: &Option<Test>| test.as_ref().map(|test| (test.path[0].to_string(), test.kind));
                classes.iter().flat_map(|class| class.methods.iter().map(|method| kind(&method.test)).collect::<Vec<_>>()).collect::<Vec<_>>()
            })
        };
        let of = |name: &str| [Some((name.to_string(), "hook")), Some((name.to_string(), "case")), None];
        assert_eq!(kinds("import \"github.com/stretchr/testify/suite\""), [of("League"), of("Club"), [None, None, None]].concat());
        assert!(kinds("import \"suite\"").iter().all(Option::is_none));
    }
}
