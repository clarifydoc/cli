use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Luarocks, import_key }], ..Hooks::NONE };

/// The first part of a module: `league` for `league.kit` and for `league/kit`.
// port: src/extractors/plugins/lua/package-manifests.ts#luarocksPackageManager.importKey@63a0ec9c2dd2
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    Some(source.split(['.', '/']).next().unwrap_or(source).to_lowercase().into())
}
