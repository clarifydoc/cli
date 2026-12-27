use link_api::{Hooks, PackageRules};
use link_shared::written::first_part;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Dub, import_key }], ..Hooks::NONE };

/// The first part of a module: `league` of `league.kit.pads`, none for the modules of the language.
// port: src/extractors/plugins/dlang/package-manifests.ts#dubPackageManager.importKey@058f4f7e26e2
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let first = first_part(source, '.');
    (!matches!(first, "std" | "core" | "etc" | "object")).then(|| first.to_lowercase().into())
}
