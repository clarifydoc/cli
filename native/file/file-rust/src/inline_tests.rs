//! The tests that stand beside the code that they test: what an attribute marks, and what helps it in the same module.

use file_core::{has, Line};
use file_program::{Forms, Function, Test};
use js_regex::js_regex;

/// A module that only tests are built with. Its lines count from 1.
struct Module<'t> {
    name: &'t str,
    line: u32,
    end_line: u32,
}

/// Whether an attribute makes a function a test.
///
// port: src/extractors/plugins/rust/inline-tests.ts#TEST_ATTRIBUTE@6d87f9dd6757
pub fn is_test_attribute(attribute: &str) -> bool {
    js_regex!(r"^(?:(?:[\w]+::)*test|rstest|test_case|test_log::test|quickcheck|proptest)\b").test(attribute)
}

/// `#[cfg(test)]`, `#[cfg(all(test, …))]`.
///
// port: src/extractors/plugins/rust/inline-tests.ts#CFG_TEST@cf6dd23e646c
fn is_for_tests(line: &Line) -> bool {
    line.has(has::PAREN) && js_regex!(r"^\s*#\[cfg\((?:all\()?\s*test\b[^\]]*\]\s*$").test(line.text)
}

// port: src/extractors/plugins/rust/inline-tests.ts#testModules@c29cec6f22a6
// port: src/extractors/plugins/rust/inline-tests.ts#MOD@36cbfe150962
fn modules<'t>(forms: &'t Forms<'t>) -> Vec<Module<'t>> {
    let mut all = Vec::new();
    for row in (0..forms.count()).filter(|row| is_for_tests(&forms.raw[*row])) {
        // Other attributes and comments can stand between it and the module.
        let is_passed = |line: &&Line| js_regex!(r"^\s*(?:#\[.*\]\s*)?(?:\/\/.*)?$").test(line.text);
        let at = row + 1 + forms.raw[row + 1..].iter().take_while(is_passed).count();
        let Some(line) = forms.raw.get(at) else { continue };
        if let Some(name) = js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*\{").first_group(line.text) {
            all.push(Module { name, line: at as u32 + 1, end_line: forms.block_end(at) as u32 });
        }
    }
    all
}

/// Marks the tests of a file, and all other functions of a module of tests as what helps them.
///
// port: src/extractors/plugins/rust/inline-tests.ts#markRustTests@7e6a31a18b23
pub fn mark<'t>(forms: &'t Forms<'t>, functions: &mut [Function<'t>]) {
    let modules = modules(forms);
    for function in functions {
        let is_inside = |module: &&Module| module.line < function.line && function.end_line <= module.end_line;
        let path: Vec<_> = modules.iter().filter(is_inside).map(|module| module.name.into()).collect();
        let is_case = function.decorators.iter().any(|attribute| is_test_attribute(attribute));
        if is_case || !path.is_empty() {
            function.test = Some(Test { title: function.name.clone(), path, kind: if is_case { "case" } else { "helper" }, scope: None });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_test_says_so_or_stands_in_a_module_of_tests() {
        let text = "fn play() {}\n#[cfg(test)]\n#[allow(unused)] // all\n\npub(crate) mod tests {\n    #[tokio::test(flavor = \"x\")]\n    fn plays() {}\n    fn club() {}\n}\n";
        with_forms(text, |forms| {
            let mut functions = [(1, "play"), (7, "plays"), (8, "club")].map(|(line, name)| Function::new(name, line, line));
            functions[1].decorators = vec!["tokio::test(flavor = \"x\")".into()];
            mark(forms, &mut functions);
            let told = functions.map(|function| function.test.map(|test| (test.kind, test.path.join("."))));
            assert_eq!(told, [None, Some(("case", "tests".into())), Some(("helper", "tests".into()))]);
        });
        assert!(is_test_attribute("test") && is_test_attribute("rstest(a)") && !is_test_attribute("tests") && !is_test_attribute("cfg(test)"));
    }
}
