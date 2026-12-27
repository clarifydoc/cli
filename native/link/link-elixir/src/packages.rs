use std::borrow::Cow;

/// The first part of a module comes near the name of its package: `league` for `League.Kit`.
// port: src/extractors/plugins/elixir/package-manifests.ts#hexPackageManager.importKey@0ff1649554ce
pub(crate) fn import_key(source: &str) -> Option<Cow<'_, str>> {
    Some(source.split('.').next()?.to_lowercase().into())
}
