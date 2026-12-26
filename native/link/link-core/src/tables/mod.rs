//! The indexes that are made before the first question. They hold numbers and borrow nothing.

mod class_index;
mod class_nesting;
mod keys;
mod owner_index;
mod symbol_index;
mod twin_classes;
mod twin_keyed;

pub use class_index::{build_class_at, files_by_class_name, shared_catalog_inputs, ClassFiles};
pub(crate) use class_nesting::{classes_around, classes_in_order, classes_open_at};
pub(crate) use keys::{bare_class_name, class_level_key};
#[cfg(test)]
pub(crate) use symbol_index::testing;
pub use symbol_index::{build_symbol_index, CutAnswers, SymbolDef, SymbolIndex};
pub(crate) use symbol_index::{Held, Overload, Rest};
pub use twin_classes::Twins;
pub(crate) use twin_classes::{twins_known_by_owner, TwinAsked};
pub use twin_keyed::TwinKeyed;

use crate::{declared_leaf_names, family_holds_maps, DeclaredLeaves, MapFamilies};
use link_api::{NotAnswered, Run};
use model::{ClassInfo, Id};

/// A field for each table of the TypeScript, under its name. The file paths, the package roots and the language of a file
/// are answered by `FilePathMap` and `Run`.
#[derive(Default)]
pub struct Tables {
    /// By the number of the file.
    pub twins: Box<[Twins]>,
    pub symbols: SymbolIndex,
    pub class_at: TwinKeyed<Id<ClassInfo>>,
    pub class_files: ClassFiles,
    pub declared_leaves: DeclaredLeaves,
    pub map_families: MapFamilies,
}

impl Tables {
    pub fn build(run: &Run, cut: &CutAnswers) -> Result<Self, NotAnswered> {
        let twins = Twins::of_files(run);
        let symbols = build_symbol_index(run, &twins, cut)?;
        let class_at = build_class_at(run, &twins);
        let class_files = files_by_class_name(shared_catalog_inputs(run, &symbols).0);
        let declared_leaves = declared_leaf_names(run, &symbols);
        Ok(Tables { twins, symbols, class_at, class_files, declared_leaves, map_families: family_holds_maps(run) })
    }
}
