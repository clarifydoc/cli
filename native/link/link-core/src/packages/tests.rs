//! What the tests of this part share.

use crate::tests::{fields, list};
use crate::Cx;
use link_api::Text;

/// An import that lists these names; `more` is the fields it has beside them.
pub(super) fn import(source: &str, names: &[&str], more: &str) -> String {
    let names: Vec<String> = names.iter().map(|name| format!(r#""{name}""#)).collect();
    crate::tests::import(source, &fields(&[&list("specifiers", &names), more]))
}

/// What a file of a package holds.
pub(super) fn packaged(package: &str, holds: &[&str]) -> String {
    let package = format!(r#""packageName":"{package}""#);
    fields(&[&[package.as_str()], holds].concat())
}

pub(super) fn texts<'r>(cx: Cx<'r, '_>, names: &[Text]) -> Vec<&'r str> {
    let mut texts: Vec<&str> = names.iter().map(|name| cx.run.texts.get(*name)).collect();
    texts.sort_unstable();
    texts
}

/// The types that the file writes, as it writes them.
pub(super) fn type_references(file: &str, written: &[&str]) -> String {
    let row = |raw: &&str| format!(r#"{{"rawType":"{raw}","usageKind":"parameter","sourceFile":"{file}"}}"#);
    list("typeReferences", &written.iter().map(row).collect::<Vec<_>>())
}
