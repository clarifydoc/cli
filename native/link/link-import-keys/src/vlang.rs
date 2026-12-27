use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Vpm, import_key }], ..Hooks::NONE };

/// The whole path of a module: `league.kit.pads` is below the package `league.kit`.
// port: src/extractors/plugins/vlang/package-manifests.ts#vpmPackageManager.importKey@64b3a2db0cd5
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    Some(source.to_lowercase().into())
}
