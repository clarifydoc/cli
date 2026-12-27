use crate::first_part;
use link_api::{Hooks, PackageRules};
use link_shared::written::is_word;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Shards, import_key }], ..Hooks::NONE };

/// The first part of a path: `league` for `league/kit`. None for a file beside the importing one.
// port: src/extractors/plugins/crystal/package-manifests.ts#shardsPackageManager.importKey@b4378c2081fb
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let is_package = source.starts_with(|first: char| is_word(first) || first == '-');
    is_package.then(|| first_part(source, '/').to_lowercase().into())
}
