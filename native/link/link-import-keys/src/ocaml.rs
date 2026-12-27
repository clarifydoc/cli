use link_api::{Hooks, PackageRules};
use link_shared::written::is_capitalized;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Opam, import_key }], ..Hooks::NONE };

/// A module names its library: `League_kit` is of the package `league-kit`.
// port: src/extractors/plugins/ocaml/package-manifests.ts#opamPackageManager.importKey@e87ac49f9bf3
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    is_capitalized(source).then(|| source.to_lowercase().replace('_', "-").into())
}
