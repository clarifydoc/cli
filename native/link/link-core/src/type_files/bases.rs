//! The class that a written base, or a type with a number of type arguments, means.

use crate::context::Told;
use crate::tables::TypeRef;
use crate::{Cx, Res};
use link_api::Text;
use model::FileId;

impl Cx<'_, '_> {
    /// The class with the written number of type arguments, where the class of the file has namesakes with others
    /// (`arityTwin`). `line` is in the file `source`, which writes it.
    pub(crate) fn arity_twin(self, _source: FileId, _line: Option<u32>, _written: Option<&str>, _file: FileId, _class: Text) -> Res<Option<TypeRef>> {
        outside!(8415)
    }

    /// The base that the header of the class `name` of the file writes, of those that are called so in the file of `base`
    /// (`baseAsWritten`).
    pub(crate) fn base_as_written(self, _file: FileId, _name: Text, _written: Option<&str>, _base: TypeRef) -> Res<TypeRef> {
        outside!(8443)
    }

    /// The class that a path means which the file writes, in the header of its class `within` where that is given
    /// (`classByPath`). [`Told::Unsaid`]: the path says nothing, the name decides.
    pub(crate) fn class_by_path(self, _written: &str, _file: FileId, _within: Option<Text>) -> Res<Told<TypeRef>> {
        outside!(21098)
    }

    /// The base as the class of the file writes it, for a part that names none the one another part states (`statedBase`).
    /// [`Told::Nothing`] is a declared class without a base, [`Told::Unsaid`] no word on it.
    pub(crate) fn stated_base(self, _name: Text, _file: FileId) -> Res<Told<Text>> {
        outside!(27711)
    }
}
