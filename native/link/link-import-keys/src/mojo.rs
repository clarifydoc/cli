use link_api::{Hooks, PackageRules};
use link_shared::written::first_part;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Conda, import_key }], ..Hooks::NONE };

/// The first part of a module: `league` for `league.kit`. None for a relative import.
// port: src/extractors/plugins/mojo/package-manifests.ts#condaPackageManager.importKey@18cb463e61e8
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    (!source.starts_with('.')).then(|| first_part(source, '.').to_lowercase().into())
}
