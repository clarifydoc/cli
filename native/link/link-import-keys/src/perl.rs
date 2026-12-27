use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Cpan, import_key }], ..Hooks::NONE };

/// The whole module: `League::Kit::Pads` is below the distribution `League::Kit`.
// port: src/extractors/plugins/perl/package-manifests.ts#cpanPackageManager.importKey@826266778fdb
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    Some(source.to_lowercase().into())
}
