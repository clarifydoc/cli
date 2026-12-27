use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Zig, import_key }], ..Hooks::NONE };

/// The module that the build file wires from a dependency: none for a file, and none for the modules of the compiler.
// port: src/extractors/plugins/zig/package-manifests.ts#zigPackageManager.importKey@2e38c7d8827e
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let is_own = source.ends_with(".zig") || matches!(source, "std" | "builtin" | "root");
    (!is_own).then(|| source.to_lowercase().into())
}
