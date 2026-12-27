//! What the Go plugin gives the linker.

mod collection_element;
mod packages;
mod structural;

use link_api::{Hooks, PackageRules, StructuralMatch};
use link_shared::written::whole_import_key;
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    import_binding_names: Some(packages::import_binding_names),
    package_directory: Some(packages::package_directory),
    // port: src/extractors/plugins/go/package-manifests.ts#goPackageManager.importKey@7ebc3f6ab59d
    packages: &[PackageRules { ecosystem: PackageEcosystem::Go, import_key: whole_import_key }],
    collection_element_of: Some(collection_element::collection_element),
    structural_match: &StructuralMatch {
        type_key: Some(structural::type_key),
        type_names: Some(structural::type_names),
        package_private: Some(structural::package_private),
    },
    ..Hooks::NONE
};
