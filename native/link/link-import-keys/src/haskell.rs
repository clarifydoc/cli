use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Hackage, import_key }], ..Hooks::NONE };

/// The last part of a module comes near the name of its package: `kit` for `League.Kit`.
// port: src/extractors/plugins/haskell/package-manifests.ts#hackagePackageManager.importKey@2a40faa41db9
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    Some(source.rsplit('.').next().unwrap_or(source).to_lowercase().into())
}
