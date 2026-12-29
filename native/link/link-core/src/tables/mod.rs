//! The indexes that are made before the first question. They hold numbers and borrow nothing.

mod base_twin;
mod build;
mod class_index;
pub(crate) mod class_nesting;
pub(crate) mod keys;
mod owner_functions;
mod owner_index;
mod records;
mod symbol_index;
mod twin_classes;
mod twin_keyed;
mod written_twin;

pub use build::{Building, Listen, STEPS};
pub(crate) use class_index::MOST_FILES as CLASS_FILES_CAP;
pub use class_index::{build_class_at, files_by_class_name, shared_catalog_inputs, ClassFiles};
pub(crate) use class_index::{declares_types, is_design_format, is_shared, type_decls};
pub(crate) use class_nesting::{class_holder, class_holders, classes_around, classes_in_order, classes_open_at, stands_around};
pub use keys::bare_supertype_name;
pub(crate) use keys::{bare_class_name, type_leaf, written_type_leaf, CLASS_LEVEL};
pub(crate) use owner_functions::OwnerFunctions;
pub(crate) use owner_index::{enclosing_twin, OwnerIndex};
pub use records::*;
pub(crate) use symbol_index::{build_symbol_index, function_def, last_name_of, on_companion_object, Held, Overload, Rest};
pub use symbol_index::{SymbolDef, SymbolIndex};
pub(crate) use twin_classes::written_twice;
pub use twin_classes::Twins;
pub(crate) use twin_classes::{class_key, counts_name_classes, nested_are_members, twins_known_by_owner, type_parameter_count};
pub use twin_keyed::TwinKeyed;
pub(crate) use written_twin::{add_supertype_names, names_module, TwinAsked, TwinSide};

use crate::catalogs::LineTwins;
use crate::contracts::ArityTwins;
use crate::packages::{ImportDirectory, OutsidePackages, PackageKeys};
use crate::{DeclaredLeaves, MapFamilies};
use link_api::{NumberTable, Patch, Text};
use model::{ClassInfo, FileId, Id, PackageEcosystem};

/// The class that a file means by a name, or by the key of one of several.
pub type ClassAt = TwinKeyed<Id<ClassInfo>>;

/// A field for each table of the TypeScript, under its name, in the order in which [`Building`] makes them. The file paths,
/// the package roots, the language and the sub-project of a file are answered by `FilePathMap` and `Run`. Texts and
/// sub-projects are `Text`: what is asked by one is kept by its number.
#[derive(Default)]
pub struct Tables {
    pub import_directory: ImportDirectory,
    pub package_keys: PackageKeys,
    /// `None` where the input does not say which packages the project has.
    pub outside_packages: Option<OutsidePackages>,
    /// Those that are in effect. [`link_api::Run`] answers with them.
    pub patches: Vec<Patch>,
    /// By the number of the file.
    pub twins: Box<[Twins]>,
    pub symbols: SymbolIndex,
    /// By the id of the sub-project.
    pub implicit_imports: NumberTable<Text, Box<[Text]>>,
    pub root_namespaces: NumberTable<Text, Box<[Text]>>,
    pub type_aliases: Option<AliasIndex>,
    /// For each sub-project the ones it references.
    pub declared_references: NumberTable<Text, NumberTable<Text, ()>>,
    pub arity_twins: ArityTwins,
    /// Every point that the three below name.
    pub points: Points,
    pub member_types: MemberTypes,
    pub own_nested: Vec<OwnNested>,
    pub injection_map: InjectionMap,
    pub collection_types: Option<AliasIndex>,
    pub bindings: NumberTable<Text, Vec<IndexedBinding>>,
    pub class_at: ClassAt,
    pub class_files: ClassFiles,
    /// The methods that a file adds to a type from outside it, by name.
    pub extension_methods: NumberTable<(FileId, Text), ()>,
    pub qualified_defs: FilesByText,
    pub interfaces: Interfaces,
    /// By the sub-project and the name.
    pub class_by_project: NumberTable<(Text, Text), ProjectClass>,
    pub leaf_catalog: NumberTable<Text, ByFamily<LeafEntry>>,
    pub dir_tail_index: FilesByText,
    pub class_name_index: FilesByText,
    pub namespace_suffix_index: NumberTable<Text, Vec<NamedIn>>,
    pub dotted_class_suffix_index: NumberTable<Text, Vec<NamedIn>>,
    pub package_projects: NumberTable<PackageEcosystem, Vec<PackageProject>>,
    pub class_catalog: NumberTable<Text, ByFamily<ClassEntry>>,
    /// `None` where nobody asked.
    pub library_types: Option<Vec<LibraryTypes>>,
    /// Both `None` where no file says how values flow.
    pub line_twins: Option<LineTwins>,
    pub invoke_sites: Option<InvokeSites>,
    pub declared_leaves: DeclaredLeaves,
    pub map_families: MapFamilies,
}
