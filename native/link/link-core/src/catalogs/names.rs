//! Files and definitions by a part of a name. Each table is made from `shared_catalog_inputs`.

use crate::tables::{FilesByText, NamedIn};
use crate::{Cx, Res};
use link_api::{NumberTable, Text};
use model::FileId;

/// `buildExtensionMethods`: the functions that extend a type, by file and symbol.
pub(crate) fn extension_methods(_cx: Cx) -> Res<NumberTable<(FileId, Text), ()>> {
    outside!(11452)
}

/// `buildQualifiedDefs`: the files of a name with its class. The names of a language without case are in lower case.
pub(crate) fn qualified_defs(_cx: Cx) -> Res<FilesByText> {
    outside!(27742)
}

/// `buildDirTailIndex`
pub(crate) fn dir_tails(_cx: Cx) -> Res<FilesByText> {
    outside!(6755)
}

/// `buildClassNameIndex`
pub(crate) fn class_names(_cx: Cx) -> Res<FilesByText> {
    outside!(8227)
}

/// `buildNamespaceSuffixIndex`
pub(crate) fn namespace_suffixes(_cx: Cx) -> Res<NumberTable<Text, Vec<NamedIn>>> {
    outside!(10233)
}

/// `buildDottedClassSuffixIndex`
pub(crate) fn dotted_class_suffixes(_cx: Cx) -> Res<NumberTable<Text, Vec<NamedIn>>> {
    outside!(8243)
}
