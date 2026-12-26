//! The indexes that are made before the first question. They hold numbers and borrow nothing.

mod class_index;
mod class_nesting;
mod keys;
mod owner_index;
mod symbol_index;
mod twin_classes;
mod twin_keyed;

pub use class_index::{build_class_at, files_by_class_name, shared_catalog_inputs, ClassFiles, SharedCatalog};
pub(crate) use class_nesting::{classes_around, classes_in_order, classes_open_at};
pub(crate) use keys::{bare_class_name, class_level_key};
#[cfg(test)]
pub(crate) use symbol_index::testing;
pub use symbol_index::{build_symbol_index, CutAnswers, SymbolDef, SymbolIndex};
pub(crate) use symbol_index::{Held, Overload, Rest, SymbolDetail};
pub use twin_classes::Twins;
pub(crate) use twin_classes::{twins_known_by_owner, TwinAsked};
pub use twin_keyed::TwinKeyed;

use crate::{DeclaredLeaves, MapFamilies};
use model::{ClassInfo, Id};

/// A field for each table of the TypeScript, under its name. The file paths, the package roots and the language of a file
/// are answered by `FilePathMap` and `Run`.
pub struct Tables {
    pub symbols: SymbolIndex,
    pub class_at: TwinKeyed<Id<ClassInfo>>,
    pub class_files: ClassFiles,
    pub declared_leaves: DeclaredLeaves,
    pub map_families: MapFamilies,
}
