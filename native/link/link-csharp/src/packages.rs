use std::borrow::Cow;

/// The whole namespace: `League.Kit.Pads` is below the package `League.Kit`.
// port: src/extractors/plugins/csharp/package-manifests.ts#nugetPackageManager.importKey@826266778fdb
pub(crate) fn import_key(source: &str) -> Option<Cow<'_, str>> {
    Some(source.to_lowercase().into())
}
