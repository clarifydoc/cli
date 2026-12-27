//! The catalogs: a name, or a part of one, and what the project declares under it.

pub(crate) mod aliases;
pub(crate) mod classes;
pub(crate) mod injection;
pub(crate) mod line_twins;
pub(crate) mod names;

pub use line_twins::LineTwins;

use crate::{Cx, Res};
use link_api::{Run, Text};
use model::{FileId, Language};

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}

#[expect(dead_code, reason = "asked by the builders that are not ported")]
impl Cx<'_, '_> {
    /// Whether the file is a test, by its path, by the patterns of its language and by the test directories of the run
    /// (`isTestFile`). Everybody asks here, so that a file is judged once.
    pub(crate) fn is_test_file(self, _file: FileId) -> Res<bool> {
        outside!("test-file-detector", 119)
    }

    /// The name of the type that a written one gives its receiver, with the path of its owners where `owner_path` says so
    /// (`receiverTypeName`).
    pub(crate) fn receiver_type_name(self, _written: Option<&str>, _language: Language, _owner_path: bool) -> Res<Option<Text>> {
        outside!("../extractors/shared/type-parser", 338)
    }
}
