use link_api::{Hooks, PackageRules};
use model::PackageEcosystem;
use std::borrow::Cow;

pub static HOOKS: Hooks = Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Haxelib, import_key }], ..Hooks::NONE };

/// The packages of the standard library, most of them for one target.
const STANDARD: [&str; 13] = ["haxe", "sys", "js", "python", "php", "cpp", "cs", "java", "lua", "hl", "neko", "flash", "eval"];

/// The first two parts of a path: `league.kit.Pads` is of the library `league_kit`. None below the packages of the standard
/// library.
// port: src/extractors/plugins/haxe/package-manifests.ts#haxelibPackageManager.importKey@527f5777ea20
fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let mut parts = source.split('.');
    let (first, second) = (parts.next().unwrap_or(""), parts.next());
    match second {
        Some(_) if STANDARD.contains(&first) => None,
        Some(second) => Some([first, "_", second].concat().to_lowercase().into()),
        None => Some(first.to_lowercase().into()),
    }
}
