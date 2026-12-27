//! The typed members of a class, and the types they name through the classes around them.

mod add;
mod class_path;
pub(crate) mod computed;
mod hints;
mod index;
mod lookup;
pub(crate) mod owner_path;
pub(crate) mod qualified;
pub(crate) mod types;

pub(crate) use class_path::Classes;
pub(crate) use computed::SELF_HEADS;
pub(crate) use hints::{owner_of, package_written_alias};

use link_api::{Cached, Run, Text};
use model::Language;

/// What the questions of this part have found out.
pub struct Cache {
    /// By the text of a declared type and the language it is written in: the name to resolve. The members of a run write few
    /// types, many times each, and reading one asks several patterns.
    scoped_names: Cached<(Text, Language), Option<Text>>,
}

impl Cache {
    pub(crate) fn new(_: &Run) -> Self {
        Cache { scoped_names: Cached::default() }
    }
}
