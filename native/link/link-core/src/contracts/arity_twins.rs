//! Classes of one name that differ in the number of their type parameters (`src/core/arity-twins.ts`).

use crate::tables::TypeRef;
use crate::{Cx, Res};
use link_api::Text;
use model::FileId;

/// `ArityTwins`
#[derive(Default)]
pub struct ArityTwins {}

pub(crate) fn arity_twins(_cx: Cx) -> Res<ArityTwins> {
    outside!("arity-twins", 90)
}

impl ArityTwins {
    /// Whether a file of the run declares the name with two numbers of type parameters in one namespace.
    pub fn has(&self, _name: Text) -> Res<bool> {
        outside!("arity-twins", 132)
    }

    /// The class that `written` means, where the look-up by name found `name` in `file` and it has such a twin; `None` where
    /// that answer stands. `at` is the file that writes it, and the line where it is known.
    pub fn named(&self, _cx: Cx, _name: Text, _file: FileId, _written: Option<&str>, _at: Option<(FileId, Option<u32>)>) -> Res<Option<TypeRef>> {
        outside!("arity-twins", 143)
    }

    /// Whether the two files declare the name with one number of type parameters.
    pub fn together(&self, _cx: Cx, _name: Text, _file: FileId, _other: FileId) -> Res<bool> {
        outside!("arity-twins", 173)
    }
}
