//! What the PHP plugin gives the linker.

mod collection_element;
pub mod dispatch;
mod names;

use link_api::{Hooks, PackageRules};
use link_shared::written::whole_import_key;
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    // The whole namespace, which the installed autoload map gives to its package.
    // port: src/extractors/plugins/php/package-manifests.ts#composerPackageManager.importKey@7ebc3f6ab59d
    packages: &[PackageRules { ecosystem: PackageEcosystem::Composer, import_key: whole_import_key }],
    collection_element_of: Some(collection_element::collection_element),
    ..Hooks::NONE
};
