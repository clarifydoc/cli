use std::borrow::Cow;

/// The first part of an included path comes near the name of its package: `league` for `league/kit.h`. A header of the
/// standard library has a key too, which no package has.
// port: src/extractors/plugins/cpp/package-manifests.ts#includeKey@118d34cec4f8
pub(crate) fn include_key(source: &str) -> Option<Cow<'_, str>> {
    let first = source.split('/').next().unwrap_or(source).to_lowercase();
    let stem = [".h", ".hpp", ".hxx", ".hh"].iter().find_map(|ending| first.strip_suffix(ending));
    Some(stem.map_or_else(|| first.as_str().into(), str::to_owned).into())
}
