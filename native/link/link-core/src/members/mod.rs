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
pub(crate) use hints::{owner_of, package_written_alias};

use crate::tables::TypeRef;
use crate::{Cx, Point};
use link_api::{Cached, Text};
use model::Language;

/// What the questions of this part have found out.
#[derive(Default)]
pub struct Cache {
    /// By the text of a declared type and the language it is written in: the name to resolve. The members of a run write few
    /// types, many times each, and reading one asks several patterns.
    scoped_names: Cached<(Text, Language), Option<Text>>,
}

impl Cx<'_, '_> {
    /// The type that the table has for the member of the class. `key` is its name as the language compares names (`name_key`).
    pub(crate) fn member_type_at(self, class: TypeRef, key: Text) -> Option<Point> {
        let point = self.tables.member_types.of(class.file, class.name)?.get(key)?;
        Some(*self.tables.points.of(*point))
    }
}
