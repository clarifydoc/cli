use link_api::{Hooks, PackageRules};
use link_shared::written::first_part;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Julia, import_key }], ..Hooks::NONE };

/// The first part of a module: `league` for `League.Kit`. None for a module of the file itself.
// port: src/extractors/plugins/julia/package-manifests.ts#juliaPackageManager.importKey@e63b150b243c
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let is_package = source.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_');
    is_package.then(|| first_part(source, '.').to_lowercase().into())
}
