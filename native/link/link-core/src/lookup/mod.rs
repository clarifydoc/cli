//! Which file or which class a name means: the look-ups that the tables and the main loop share.

pub(crate) mod constants;
pub(crate) mod evidence;
pub(crate) mod pick;
mod restricted;

use link_api::Run;

/// What the questions of this part have found out. All of it is a function of the facts alone.
pub struct Cache {
    pub(crate) constants: constants::Known,
    directories: pick::Directories,
    restricted: restricted::Known,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache { constants: constants::Known::new(files), directories: pick::Directories::default(), restricted: restricted::Known::new(files) }
    }
}
