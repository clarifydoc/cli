//! What the tests of this part share.

use crate::tests::list;
use crate::Cx;
use link_api::Text;
use model::FileId;

/// An import that lists these names; `more` is the fields it has beside them.
pub(super) fn import(source: &str, names: &[&str], more: &str) -> String {
    let names: Vec<String> = names.iter().map(|name| format!(r#""{name}""#)).collect();
    crate::tests::object(&[&format!(r#""source":"{source}""#), &list("specifiers", &names), more])
}

pub(super) fn imports(rows: &[String]) -> String {
    list("imports", rows)
}

pub(super) fn paths<'m>(cx: Cx<'_, 'm>, files: &[FileId]) -> Vec<&'m str> {
    files.iter().map(|file| cx.run.path(*file)).collect()
}

/// The files with what each holds, as [`Given`](crate::tests::Given) takes them.
pub(super) fn borrowed<'a, const N: usize>(files: &'a [(&'a str, String); N]) -> [(&'a str, &'a str); N] {
    files.each_ref().map(|(path, holds)| (*path, holds.as_str()))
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
