//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use crate::calls::TypePart;
use crate::TypeRef;
use link_api::{Cached, NumberMap, Run, Text};
use model::{FileId, Language};
use std::cell::OnceCell;

/// A type by the family of its file's ending, and its name.
pub(super) type OfFamily = (Option<Text>, Text);

/// A method that is declared for a type it does not stand in (`ExtensionDef`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Extension {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
    /// The type of its receiver by the bare name, and as it is written.
    pub receiver: Text,
    pub written: Option<Text>,
    pub language: Language,
}

/// One for a collection of the element (`CollectionExtensionDef`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct CollectionExtension {
    pub extension: Extension,
    pub element: Text,
    pub collection: Text,
}

pub(crate) struct Cache {
    /// `extensionMethodFor`: the extensions by their method.
    pub(super) extensions: OnceCell<NumberMap<Text, Vec<Extension>>>,
    /// `buildSubclassIndex` (`ctx.subclasses`): the classes by the one that they extend.
    pub(super) subclasses: OnceCell<NumberMap<TypeRef, Vec<TypeRef>>>,
    /// `collectionExtensionFor`: those of collections, by their method.
    pub(super) collection_extensions: OnceCell<NumberMap<Text, Vec<CollectionExtension>>>,
    /// `fieldNamedHolds`: the names that a field has together with one of its types.
    pub(super) field_types_by_name: OnceCell<NumberMap<(Text, Text), ()>>,
    /// `libraryFieldType`, by the class and the field.
    pub(super) library_field_types: Cached<(TypeRef, Text), Option<Text>>,
    /// `libraryTypeParts`, by the family of the endings and the name.
    pub(super) library_type_parts: OnceCell<NumberMap<OfFamily, Vec<TypePart>>>,
}

impl Cache {
    pub(crate) fn new(_run: &Run) -> Self {
        Cache {
            extensions: OnceCell::default(),
            subclasses: OnceCell::default(),
            collection_extensions: OnceCell::default(),
            field_types_by_name: OnceCell::default(),
            library_field_types: Cached::default(),
            library_type_parts: OnceCell::default(),
        }
    }
}
