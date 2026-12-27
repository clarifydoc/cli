//! The catalogs: a name, or a part of one, and what the project declares under it.

pub(crate) mod aliases;
pub(crate) mod classes;
pub(crate) mod injection;
pub(crate) mod line_twins;
pub(crate) mod names;

pub use line_twins::LineTwins;

use crate::{Cx, Res};
use link_api::{NumberTable, PerFile, Run, Text};
use model::{FileId, Language};

/// One more row behind a name.
// port: src/core/type-aliases.ts#appendTo@1240c6efe8b3
fn append<V>(rows: &mut NumberTable<Text, Vec<V>>, name: Text, value: V) {
    match rows.get_mut(name) {
        Some(values) => values.push(value),
        None => rows.set(name, vec![value]),
    }
}

/// What the questions of this part have found out.
pub struct Cache {
    tests: PerFile<bool>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache { tests: PerFile::new(run.files().len()) }
    }
}

impl Cx<'_, '_> {
    /// Whether the file is a test, by its path, by the patterns of its language and by the test directories of the run
    /// (`isTestFile`). Everybody asks here, so that a file is judged once.
    pub(crate) fn is_test_file(self, file: FileId) -> Res<bool> {
        let run = self.run;
        Ok(*self.caches.catalogs.tests.of(file, || link_shared::is_test_file(run.path(file), run.language_of(file), run)))
    }

    /// The name of the type that a written one gives its receiver, with the path of its owners where `owner_path` says so
    /// (`receiverTypeName`).
    pub(crate) fn receiver_type_name(self, written: Option<&str>, language: Language, owner_path: bool) -> Res<Option<Text>> {
        let named = written.and_then(|written| link_shared::receiver_type_name(written, language, owner_path, self.run));
        Ok(named.map(|name| self.run.texts.keep(&name)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    #[test]
    fn a_file_and_a_written_type_are_judged_in_their_language() {
        let files = [("test/club.java", ""), ("club.java", "")];
        with_run(Given { language: "java", stated: r#""ownerPathTypes":true,"ownerPathNamespaces":true"#, files: &files, ..Given::default() }, |cx| {
            assert_eq!(["test/club.java", "club.java", "club.java"].map(|path| cx.is_test_file(cx.file_of(path)).unwrap()), [true, false, false]);
            let named = |written, owner_path| cx.receiver_type_name(written, Language::Java, owner_path).unwrap().map(|name| cx.run.texts.get(name));
            assert_eq!([named(Some("Right.Builder<Car>"), false), named(Some("Right.Builder"), true)], [Some("Builder"), Some("Right.Builder")]);
            assert_eq!([named(None, false), named(Some(""), false), named(Some("Car[]"), false)], [None; 3]);
        });
    }
}
