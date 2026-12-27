//! Classes and modules by the full path of their constant, where a language looks constants up in the scopes around them.

use crate::context::Told;
use crate::tables::{ClassAt, TypePathDecl, TypeRef};
use crate::{Cx, Res};
use link_api::{NumberTable, Text};
use model::{FileId, Language};
use std::rc::Rc;

impl<'r> Cx<'r, '_> {
    /// Every class of such a language by its path (`buildTypePaths`). Made once.
    pub(crate) fn type_paths(self) -> Res<&'r NumberTable<Text, Vec<TypePathDecl>>> {
        outside!(22945)
    }

    /// The class that `written` means in the file by its scopes (`lexicalPathIn`). [`Told::Nothing`]: none, or several.
    /// [`Told::Unsaid`]: the rule does not hold for the text or for the language.
    pub(crate) fn lexical_path(self, _written: &str, _file: FileId, _project: Text, _class_at: &ClassAt) -> Res<Told<TypeRef>> {
        outside!(22879)
    }

    /// The path of the class and those of what it descends from or mixes in, its own first (`ancestorPathsOf`). Kept by the
    /// path alone, as the TypeScript does.
    pub(crate) fn ancestor_paths_of(self, _language: Language, _path: Text) -> Res<Rc<[Text]>> {
        outside!(18636)
    }
}

/// The declarations that state something of their class, all of them where none does (`declaringParts`).
pub(crate) fn declaring_parts(_cx: Cx, _declared: &[TypePathDecl]) -> Res<Vec<TypePathDecl>> {
    outside!(22873)
}
