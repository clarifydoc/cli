use link_api::{Hooks, PackageRules};
use link_shared::written::is_dotted_name;
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Psgallery, import_key }], ..Hooks::NONE };

/// The name of a module. None for a path, which is a file.
// port: src/extractors/plugins/powershell/package-manifests.ts#psgalleryPackageManager.importKey@cfce5a96e821
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    (is_dotted_name(source) && !source.starts_with('_')).then(|| source.to_lowercase().into())
}
