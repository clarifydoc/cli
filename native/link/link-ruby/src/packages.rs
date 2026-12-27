use std::borrow::Cow;

/// The first part of a path: `league` for `league/kit`. None for a file beside the importing one.
// port: src/extractors/plugins/ruby/package-manifests.ts#rubygemsPackageManager.importKey@a80893fc4b5d
pub(crate) fn import_key(source: &str) -> Option<Cow<'_, str>> {
    (!source.starts_with('.')).then(|| source.split('/').next().unwrap_or(source).to_lowercase().into())
}
