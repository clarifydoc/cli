//! The typed members of a class, and the types they name through the classes around them.

#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) mod owner_path;
pub(crate) mod types;

use link_api::Run;

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}
