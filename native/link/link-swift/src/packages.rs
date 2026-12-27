use link_shared::written::is_name;
use std::borrow::Cow;

/// The module that an import names, which is the first part of an included path of Objective-C: `league` for `League` and for
/// `League/Kit.h`. The package managers share it.
// port: src/extractors/plugins/swift/package-manifests.ts#moduleKey@d2a2cb915bab
pub(crate) fn module_key(source: &str) -> Option<Cow<'_, str>> {
    let first = source.split('/').next().unwrap_or(source);
    let module = [".h", ".hpp", ".m", ".mm"].iter().find_map(|ending| first.strip_suffix(ending)).unwrap_or(first);
    is_name(module).then(|| module.to_lowercase().into())
}
