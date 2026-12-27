use crate::first_part;
use link_api::{Hooks, PackageRules};
use link_shared::written::whole_import_key;
use model::PackageEcosystem;
use std::borrow::Cow;

/// The whole name of a system: a slash is part of it.
// port: src/extractors/plugins/lisp/package-manifests.ts#quicklispPackageManager.importKey@7ebc3f6ab59d
pub static COMMONLISP: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Quicklisp, import_key: whole_import_key }], ..Hooks::NONE };
pub static RACKET: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Racket, import_key: racket_key }], ..Hooks::NONE };

/// The collection that a path begins with: `league-kit/pads` loads one of the package `league-kit`. None for a file beside the
/// importing one.
// port: src/extractors/plugins/lisp/package-manifests.ts#racketPackageManager.importKey@a80893fc4b5d
fn racket_key(source: &str) -> Option<Cow<'_, str>> {
    (!source.starts_with('.')).then(|| first_part(source, '/').to_lowercase().into())
}
