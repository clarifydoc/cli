//! What the language of an importing file says of its imports, and the packages that no import of the project is.

use crate::{language_of_ending, paths::ending};
use link_api::{NotAnswered, Run};
use lookup::LookupSet;
use model::FileId;

/// The prefixes of all plugins by how they match. One that ends with a separator (`java.`, `std::`, `net/`) is the
/// beginning of a source as written; any other one is a package, which a source names alone or with `.` or `/` after it.
struct ExternalPrefixes {
    /// The length of the longest one: no longer beginning of a source, which can be a whole `data:` text, has to be looked up.
    longest: usize,
    beginnings: LookupSet<String>,
    packages: LookupSet<String>,
}

/// Whether an import names a package that is known to be no part of any project.
// port: src/extractors/shared/link-scoring.ts#isExternalPackage@186a35ab2793
pub fn is_external_package(source: &str, run: &Run) -> bool {
    let prefixes = run.memo(|| {
        let mut prefixes = ExternalPrefixes { longest: 0, beginnings: LookupSet::new(), packages: LookupSet::new() };
        for prefix in run.shared_facts().external_module_prefixes.of(run.model()) {
            let prefix = run.text(*prefix);
            let of_its_kind = if prefix.ends_with(['.', '/', '\\', ':']) { &mut prefixes.beginnings } else { &mut prefixes.packages };
            of_its_kind.insert(prefix.to_string());
            prefixes.longest = prefixes.longest.max(prefix.len());
        }
        prefixes
    });
    let separated = source.match_indices(['.', '/', '\\', ':']);
    prefixes.packages.contains(source)
        || separated
            .into_iter()
            .take_while(|(at, _)| *at <= prefixes.longest)
            .any(|(at, by)| prefixes.beginnings.contains(&source[..=at]) || matches!(by, "." | "/") && prefixes.packages.contains(&source[..at]))
}

/// Whether the language of the importing file, by the file's ending, resolves its imports itself and they name paths: a
/// dotted import is then the module at the path it spells, never a file named like its last part.
// port: src/extractors/shared/link-scoring.ts#ownModuleRules@7c35450d5339
pub fn has_own_import_rules(importing: FileId, run: &Run) -> bool {
    ending(run.path(importing)).is_some_and(|ending| run.shared().has_own_import_rules(&ending))
}

/// Whether an import names the standard library of the importing file's language.
// port: src/extractors/registry.ts#isStandardImport@4a50d5509a96
pub fn is_standard_import(importing: FileId, source: &str, has_file: &dyn Fn(&str) -> bool, run: &Run) -> Result<bool, NotAnswered> {
    let Some(language) = language_of_ending(run.path(importing), run) else { return Ok(false) };
    let rule = run.ask(language).standard_import()?;
    Ok(rule.is_some_and(|rule| rule(importing, source, has_file)))
}
