//! The suites of testify that a test file runs.

use file_core::Record;
use js_regex::{dynamic, js_regex};
use model::Ordered;
use model::Writer;

use crate::text::Text;

/// A suite and the only function that runs it.
#[derive(Debug, PartialEq)]
pub struct Suite<'c> {
    pub of: &'c str,
    pub runner: &'c str,
}

impl Record for Suite<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("type").text(self.of);
        out.key("runner").text(self.runner);
    }
}

/// The name that the file has for the package of suites.
fn package<'t>(text: &Text<'t>) -> Option<&'t str> {
    if !text.forms.text.contains("github.com/stretchr/testify/suite") {
        return None;
    }
    let import = js_regex!(r#"^\s*(?:import\s+)?(?:([A-Za-z_]\w*)\s+)?"github\.com\/stretchr\/testify\/suite""#);
    let found = (0..text.count()).find_map(|row| import.exec(text.raw(row), 0))?;
    Some(found.get(1).unwrap_or("suite")).filter(|name| *name != "_")
}

/// Whether the file can have suites: only then its code is asked for.
pub fn may_run(text: &Text) -> bool {
    package(text).is_some()
}

/// `suite.Run(t, new(GarageSuite))` in a function `TestGarage(t *testing.T)`. A suite that two functions run is none: a
/// filter could not say which one to run.
///
// port: src/extractors/plugins/go/test-suites.ts#goTestSuites@ab2df256bc15
pub fn suites<'c>(text: &Text, code: &'c [String]) -> Vec<Suite<'c>> {
    let Some(package) = package(text) else { return Vec::new() };
    let pattern = [r"(?<![\w.])", package, r"\.Run\(\s*[A-Za-z_]\w*\s*,\s*(?:new\(\s*([A-Za-z_]\w*)\s*\)|&\s*([A-Za-z_]\w*)\s*\{)"].concat();
    let run = dynamic(&pattern, "").expect("a name is a pattern");
    let mut found: Ordered<&'c str, Vec<&'c str>> = Ordered::default();
    let mut runner = None;
    for line in code {
        if line.starts_with("func") {
            if let Some(name) = js_regex!(r"^func\s+(Test\w*)\s*\(\s*\w+\s+\*testing\.T\s*\)").first_group(&**line) {
                runner = Some(name);
            } else if js_regex!(r"^func\b").test(&**line) {
                runner = None;
            }
        }
        let of = run.exec(&**line, 0).and_then(|found| found.first_of(1..=2));
        if let (Some(of), Some(runner)) = (of, runner) {
            let runners = found.get_or_set(of, Vec::new);
            if !runners.contains(&runner) {
                runners.push(runner);
            }
        }
    }
    found.into_rows().into_iter().filter(|(_, runners)| runners.len() == 1).map(|(of, runners)| Suite { of, runner: runners[0] }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::addressed_types::code_lines;
    use crate::testkit::with_text;

    #[test]
    fn a_suite_with_one_runner_is_told() {
        let told = |import: &str| {
            let source = "\nfunc TestClub(t *testing.T) {\n\tSUITE.Run(t, new(ClubSuite))\n\tSUITE.Run(t, &KitSuite{})\n}\nfunc TestTwo(k *testing.T) { SUITE.Run(k, new(KitSuite)); x.SUITE.Run(k, new(BaySuite)) }\nfunc help() {\n\tSUITE.Run(t, new(CarSuite))\n}";
            with_text(&(import.to_string() + source).replace("SUITE", "s"), |text| {
                suites(text, &code_lines(text)).iter().map(|suite| format!("{} {}", suite.of, suite.runner)).collect::<Vec<_>>()
            })
        };
        assert_eq!(told("import s \"github.com/stretchr/testify/suite\""), ["ClubSuite TestClub"]);
        assert_eq!(told("\t_ \"github.com/stretchr/testify/suite\""), [""; 0]);
        assert_eq!(told("import \"testing\""), [""; 0]);
    }
}
