use crate::first_part;
use link_api::{Hooks, PackageRules};
use link_shared::written::is_name;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Nimble, import_key }], ..Hooks::NONE };

/// The first part of a path, behind the `pkg/` that only says it is a package. None for a file beside the importing one, for the
/// standard library and for what is no name.
// port: src/extractors/plugins/nim/package-manifests.ts#nimblePackageManager.importKey@45b6c4138056
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let is_file = source.starts_with("./") || source.starts_with("../");
    if is_file || matches!(first_part(source, '/'), "std" | "system") {
        return None;
    }
    let first = first_part(source.strip_prefix("pkg/").unwrap_or(source), '/');
    is_name(first).then(|| first.to_lowercase().into())
}
