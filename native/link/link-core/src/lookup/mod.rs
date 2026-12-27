//! Which file or which class a name means: the look-ups that the tables and the main loop share.

#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) mod constants;
#[cfg_attr(not(test), expect(dead_code, reason = "asked by the builders that are not ported"))]
pub(crate) mod evidence;
#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) mod pick;

use link_api::Run;

/// What the questions of this part have found out.
pub struct Cache {}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache {}
    }
}
