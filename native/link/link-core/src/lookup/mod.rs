//! Which file or which class a name means: the look-ups that the tables and the main loop share.

pub(crate) mod constants;
pub(crate) mod evidence;
pub(crate) mod pick;
mod restricted;

/// What the questions of this part have found out. All of it is a function of the facts alone.
#[derive(Default)]
pub struct Cache {
    pub(crate) constants: constants::Known,
    directories: pick::Directories,
    restricted: restricted::Known,
}
