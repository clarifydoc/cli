//! Modules that a test replaces.

use js_regex::js_regex;

use crate::index::Index;
use crate::records::Text;
use crate::shared::node_helpers::{given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// The modules that `vi.mock("./club")` and its like replace as a whole, each once. One that keeps the functions of the
/// module beside its own replaces only a part.
///
// port: src/extractors/plugins/javascript/test-mocks.ts#extractMockedModules@78a043155b8b
pub fn extract_mocked_modules<'t>(index: &Index<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut modules: Vec<Text> = Vec::new();
    if !js_regex!(r"\.\s*(?:mock|doMock)\s*\(").test(index.text) {
        return modules;
    }
    for call in index.of(k.call_expression) {
        let mocks = |callee: &str| js_regex!(r"^(?:vi|jest)\s*\.\s*(?:mock|doMock)$").test(callee);
        if !call.child_of(f.function, k.member_expression).is_some_and(|callee| mocks(callee.text())) {
            continue;
        }
        let mut arguments = given(call).filter(|node| !node.is(k.comment));
        let Some(module) = arguments.next().filter(|module| module.is(k.string) || module.is(k.template_string) && !module.text().contains("${")) else {
            continue;
        };
        let keeps = |double: &str| js_regex!(r"\bimportOriginal\b|\bimportActual\b|\brequireActual\b").test(double);
        let name = strip_quotes(module.text());
        if !name.is_empty() && !arguments.next().is_some_and(|double| keeps(double.text())) && !modules.iter().any(|known| known == name) {
            modules.push(name.into());
        }
    }
    modules
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_test_names_what_it_replaces() {
        let text = "vi.mock('./club'); jest.mock(/* the garage */ `../garage`, () => ({ park: jest.fn() }));
            jest . doMock(\"./club\"); jest.mock('');
            vi.mock('./coach', async (importOriginal) => ({ ...(await importOriginal()) })); vi.mock('./car', () => vi.importActual('./car'));
            vi.mock(path); vi.mock(`./${club}`); vi.unmock('./league'); mock('./league'); club.mock('./league');";
        with_tree(text, |index| assert_eq!(extract_mocked_modules(index), ["./club", "../garage"]));
        with_tree("vi.fn('./club')", |index| assert!(extract_mocked_modules(index).is_empty()));
    }
}
