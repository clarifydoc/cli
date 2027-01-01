//! Attributes of the page that hold an address and that the code reads: `el.getAttribute('data-update-url')`, and
//! `el.dataset.updateUrl`, which is the same one.
//!
//! Each has the verb that its function asks with, where the function names just one: a call that is named like a verb
//! (`POST(url, …)`, `apiPatch(url, …)`), a `method: 'PUT'`, or what stands for a missing one
//! (`el.getAttribute('data-method') || 'POST'`). An element of the page with the attribute makes that request.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::index::Index;
use crate::records::{AttributeRead, Text};
use crate::syntax::{kinds, Steps};

/// `updateUrl` is `data-update-url`.
///
// port: src/extractors/plugins/javascript/attribute-reads.ts#kebab@99b4e987eb8e
fn kebab(camel: &str) -> String {
    let mut name = String::from("data-");
    for c in camel.chars() {
        if c.is_ascii_uppercase() {
            name.push('-');
        }
        name.push(c.to_ascii_lowercase());
    }
    name
}

/// The innermost function around a byte.
///
// port: src/extractors/plugins/javascript/attribute-reads.ts#innermostFunctionAt@f4b07976b172
// port: src/extractors/plugins/javascript/attribute-reads.ts#FUNCTION_TYPES@8562cf62dbf4
fn innermost_function_at<'t>(root: Node<'t>, at: usize) -> Option<Node<'t>> {
    let k = kinds();
    let functions = [k.function_declaration, k.function_expression, k.arrow_function, k.method_definition, k.generator_function_declaration];
    let holding = std::iter::successors(Some(root), |node| node.children().find(|child| child.start() <= at && at < child.end()));
    holding.filter(|node| node.is_one_of(&functions)).last()
}

/// The verb of a function that names one and no other.
///
// port: src/extractors/plugins/javascript/attribute-reads.ts#VERB_RE@f7ca0a8160c3
fn verb_in(function: Node) -> Option<String> {
    let verbs = js_regex!(
        r#"(?<![\w.])(?:api|fetch|request|http)?(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)(?:Json|JSON)?\s*\(|\bmethod\s*:\s*['"](get|post|put|patch|delete|GET|POST|PUT|PATCH|DELETE)['"]|\|\|\s*['"](GET|POST|PUT|PATCH|DELETE)['"]"#,
        "g"
    );
    let mut verbs = verbs.match_all(function.text()).filter_map(|found| found.first_of(1..=3)).map(str::to_ascii_uppercase);
    let verb = verbs.next()?;
    verbs.all(|other| other == verb).then_some(verb)
}

// port: src/extractors/plugins/javascript/attribute-reads.ts#extractAttributeReads@c6f61888db6c
// port: src/extractors/plugins/javascript/attribute-reads.ts#READ_RE@8cb9f8923e19
pub fn extract_attribute_reads<'t>(index: &Index<'t>) -> Vec<AttributeRead<'t>> {
    if !js_regex!(r#"getAttribute\(\s*['"]data-[\w-]*url['"]|\.dataset(?:\.\w*Url\b|\[)"#).test(index.text) {
        return Vec::new();
    }
    let reads = js_regex!(r#"\.getAttribute\(\s*(['"])(data-[\w-]*url)\1\s*\)|\.dataset\.(\w*Url)\b|\.dataset\[\s*(['"])(\w*Url)\4\s*\]"#, "g");
    let mut verb_of: LookupMap<usize, Option<String>> = LookupMap::new();
    let mut out = Vec::new();
    for read in reads.match_all(index.text) {
        let Some(attribute) = read.get(2).map(str::to_ascii_lowercase).or_else(|| read.get(3).or_else(|| read.get(5)).map(kebab)) else { continue };
        let function = innermost_function_at(index.tree.root(), read.start());
        let method = function.and_then(|function| verb_of.entry(function.index()).or_insert_with(|| verb_in(function)).clone());
        out.push(AttributeRead { attribute: attribute.into(), method: method.map(Text::from), line: index.line_of(read.start()) });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_read_attribute_has_the_verb_of_its_function() {
        let text = "function save(el) { apiPatch(el.getAttribute('data-update-url'), club); }\n\
            const send = (el) => { const m = el.getAttribute('data-method') || 'POST'; return el.dataset.sendURL + el.dataset.sendUrl; };\n\
            const both = (el) => { GET(el.dataset['homeClubUrl']); return { method: 'put' }; };\nroot.dataset.topUrl; root.dataset.name;";
        with_tree(text, |index| {
            let reads = extract_attribute_reads(index);
            let told: Vec<_> = reads.iter().map(|read| (&*read.attribute, read.method.as_deref(), read.line)).collect();
            assert_eq!(
                told,
                [("data-update-url", Some("PATCH"), 1), ("data-send-url", Some("POST"), 2), ("data-home-club-url", None, 3), ("data-top-url", None, 4)]
            );
        });
        with_tree("el.getAttribute('data-name')", |index| assert!(extract_attribute_reads(index).is_empty()));
    }
}
