//! What a file sees of the others: the files it imports and includes, and what is private to one.

#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) mod classes;
#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) mod files;

use link_api::Run;

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}
