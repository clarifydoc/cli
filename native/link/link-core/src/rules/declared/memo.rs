//! What the questions of these rules have found out. Each field belongs to the function that is named: it alone writes it.

use crate::calls::TypePart;
use crate::classes::Hit;
use crate::tables::InFile;
use crate::TypeRef;
use link_api::{Cached, NumberMap, NumberSet, Text};
use model::{FileId, FunctionInfo};
use std::cell::OnceCell;

/// A type by the family of its file's ending, and its name.
pub(super) type OfFamily = (Option<Text>, Text);

/// A method that is declared for a type it does not stand in (`ExtensionDef`).
pub(super) struct Extension {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
    /// The type of its receiver by the bare name, and as it is written.
    pub receiver: Text,
    pub written: Option<Text>,
}

/// One for a collection of the element (`CollectionExtensionDef`).
pub(super) struct CollectionExtension {
    pub hit: Hit,
    pub element: Text,
    pub collection: Text,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// `extensionMethodFor`: the extensions by their method.
    pub(super) extensions: OnceCell<NumberMap<Text, Vec<Extension>>>,
    /// `buildSubclassIndex` (`ctx.subclasses`): the classes by the one that they extend.
    pub(super) subclasses: OnceCell<NumberMap<TypeRef, Vec<TypeRef>>>,
    /// `collectionExtensionFor`: those of collections, by their method.
    pub(super) collection_extensions: OnceCell<NumberMap<Text, Vec<CollectionExtension>>>,
    /// `fieldNamedHolds`: the names that a field has together with one of its types.
    pub(super) field_types_by_name: OnceCell<NumberSet<(Text, Text)>>,
    /// `libraryFieldType`, by the class and the field.
    pub(super) library_field_types: Cached<(TypeRef, Text), Option<Text>>,
    /// `libraryTypeParts`, by the family of the endings and the name.
    pub(super) library_type_parts: OnceCell<NumberMap<OfFamily, Vec<TypePart>>>,
    /// `buildFunctionsByName` (`ctx.functionsByName`): the functions outside of a class by their name, in the order of the
    /// files.
    pub(super) functions_by_name: OnceCell<NumberMap<Text, Vec<InFile<FunctionInfo>>>>,
}
