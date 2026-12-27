use link_api::{ImportCx, ImportedFile};
use model::{FileId, PackageEcosystem};
use std::borrow::Cow;

/// What an import or an export names: `package:league/models/club.dart` the file below `lib/` of the package `league`, which
/// is a download where no `pubspec.yaml` of the repository has the name, and `dart:` a library of the SDK. Any other path
/// goes from the importing file; one with another scheme before it or from the root is left to the general rules.
// port: src/extractors/plugins/dart/package-manifests.ts#dartImportedFile@15df2c70cd03
pub(crate) fn imported_file(importing: FileId, source: &str, cx: ImportCx) -> ImportedFile {
    if source.starts_with("dart:") {
        return ImportedFile::Outside;
    }
    if let Some((package, path)) = package_path(source) {
        let Some(root) = cx.first_package_root(PackageEcosystem::Pub, package) else { return ImportedFile::Outside };
        let lib = if root.is_empty() { "lib/" } else { "/lib/" };
        return analyzed(&[root, lib, path].concat(), cx);
    }
    if has_scheme(source) || source.starts_with('/') {
        return ImportedFile::Unknown;
    }
    let mut parts: Vec<&str> = cx.path(importing).split('/').collect();
    parts.pop();
    for part in source.split('/') {
        match part {
            ".." if parts.pop().is_none() => return ImportedFile::Outside,
            ".." | "." | "" => {}
            _ => parts.push(part),
        }
    }
    analyzed(&parts.join("/"), cx)
}

fn analyzed(path: &str, cx: ImportCx) -> ImportedFile {
    cx.file(path).map_or(ImportedFile::NotAnalyzed, ImportedFile::At)
}

/// The package and the path of `package:league/club.dart`. A path has no line break, as `.` of a pattern matches none.
fn package_path(source: &str) -> Option<(&str, &str)> {
    let (package, path) = source.strip_prefix("package:")?.split_once('/')?;
    let is_name = !package.is_empty() && package.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    (is_name && !path.is_empty() && !path.contains(model::LINE_ENDS)).then_some((package, path))
}

/// Whether a text begins as a URI with a scheme does (`https:`, `asset:`).
fn has_scheme(source: &str) -> bool {
    let Some((scheme, _)) = source.split_once(':') else { return false };
    let is_part = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'.' | b'-');
    scheme.starts_with(|first: char| first.is_ascii_alphabetic()) && scheme.bytes().all(is_part)
}

/// The package of an import by the key that its name compares under: none of the SDK and none of a path.
// port: src/extractors/plugins/dart/package-manifests.ts#pubPackageManager.importKey@511202fe50f0
pub(crate) fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let path = source.strip_prefix("package:")?;
    let end = path.bytes().position(|byte| !byte.is_ascii_alphanumeric() && byte != b'_').unwrap_or(path.len());
    (end > 0).then(|| path[..end].to_ascii_lowercase().into())
}
