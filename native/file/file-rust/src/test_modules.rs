//! The modules that only tests are built with: what they serve is there for a test alone.

use file_core::Line;
use file_program::{Forms, RouteFact};
use js_regex::js_regex;
use model::{trim, Writer};

use crate::syntax::closing;

/// The modules of tests in a file.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct TestModules<'t> {
    /// The lines of each that stands in the file, from 1.
    pub spans: Vec<(u32, u32)>,
    /// The name of each that is a file of its own, and the path where one is written.
    pub declared: Vec<(&'t str, Option<&'t str>)>,
}

impl<'t> TestModules<'t> {
    /// Of the lines without comments.
    ///
    // port: src/extractors/plugins/rust/test-modules.ts#rustTestModules@c409f348af95
    // port: src/extractors/plugins/rust/test-modules.ts#ATTR@3dedff3e2e2f
    // port: src/extractors/plugins/rust/test-modules.ts#MOD@4d9a871f73d4
    pub fn of(forms: &'t Forms<'t>) -> Self {
        let mut all = TestModules::default();
        if !js_regex!(r"cfg\(\s*(?:all\(\s*)?test\b").test(forms.kept_text) {
            return all;
        }
        let attribute = |line: &Line<'t>| js_regex!(r"^\s*#\[(.*)\]\s*$").first_group(line.text).map(trim);
        let mut row = 0;
        while row < forms.count() {
            let attributes: Vec<&str> = forms.kept[row..].iter().map_while(attribute).collect();
            row += attributes.len();
            let is_for_tests = attributes.iter().any(|attribute| is_for_tests(attribute));
            let line = forms.kept.get(row).filter(|_| is_for_tests).map(|line| line.text).unwrap_or_default();
            if let Some(found) = js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*([{;])").exec(line, 0) {
                if found.get(2) == Some(";") {
                    let path = attributes.iter().find_map(|attribute| js_regex!(r#"^path\s*=\s*"([^"]+)"$"#).first_group(*attribute));
                    all.declared.push((found.get(1).unwrap_or_default(), path));
                } else {
                    let open = forms.start_of(row) + line.find('{').unwrap_or_default();
                    all.spans.extend(closing(forms.kept_text, open).map(|close| (row as u32 + 1, forms.row_of(close) as u32 + 1)));
                }
            }
            row += usize::from(attributes.is_empty());
        }
        all
    }

    /// Whether a line stands in one of them.
    pub fn hold(&self, line: u32) -> bool {
        self.spans.iter().any(|(from, to)| (*from..=*to).contains(&line))
    }

    /// The fact that tells the project of those that are files of their own.
    ///
    // port: src/extractors/plugins/rust/test-modules.ts#RUST_TEST_MODS_FACT@ee4bc9afeaab
    pub fn fact(&self) -> Option<RouteFact<'t>> {
        let write = |out: &mut Writer, (name, path): &(&str, Option<&str>)| {
            out.object(|out| {
                out.key("name").text(name);
                if let Some(path) = path {
                    out.key("path").text(path);
                }
            });
        };
        let data = || Writer::text_of(|out| out.object(|out| out.key("declared").list(&self.declared, write)));
        (!self.declared.is_empty()).then(|| RouteFact { kind: "rust:test-mods", line: 1, data: data(), ..RouteFact::default() })
    }
}

/// `cfg(test)`, `cfg(all(test, …))`, as an attribute says it.
///
// port: src/extractors/plugins/rust/test-modules.ts#CFG_TEST@567d0d498982
pub fn is_for_tests(attribute: &str) -> bool {
    js_regex!(r"^cfg\(\s*(?:all\(\s*)?test\b").test(attribute)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_module_of_tests_has_its_lines_or_a_file() {
        let text = "#[cfg(test)]\nmod tests {\n    #[cfg(all(test, unix))]\n    #[path = \"away_test.rs\"]\n    pub(crate) mod away;\n}\n#[cfg(test)]\nfn play() {}\n#[cfg(testing)]\nmod home {}\n#[cfg(test)] // all\nmod league;\n";
        with_forms(text, |forms| {
            let modules = TestModules::of(forms);
            assert_eq!(modules, TestModules { spans: vec![(2, 6)], declared: vec![("away", Some("away_test.rs")), ("league", None)] });
            assert_eq!((modules.hold(1), modules.hold(6), modules.hold(7)), (false, true, false));
            assert_eq!(modules.fact().unwrap().data, r#"{"declared":[{"name":"away","path":"away_test.rs"},{"name":"league"}]}"#);
        });
        with_forms("mod tests {}\n", |forms| assert_eq!(TestModules::of(forms).fact(), None));
    }
}
