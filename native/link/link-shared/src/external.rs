//! What the language of an importing file says of its imports, and the packages that no import of the project is.

use crate::language_of_ending;
use link_api::{NotAnswered, Run};
use lookup::LookupSet;
use model::FileId;

/// The prefixes of all plugins by how they match. One that ends with a separator (`java.`, `std::`, `net/`) is the
/// beginning of a source as written; any other one is a package, which a source names alone or with `.` or `/` after it.
struct ExternalPrefixes {
    beginnings: LookupSet<String>,
    packages: LookupSet<String>,
}

/// Whether an import names a package that is known to be no part of any project.
// port: src/extractors/shared/link-scoring.ts#isExternalPackage@186a35ab2793
pub fn is_external_package(source: &str, run: &Run) -> bool {
    let prefixes = run.memo(|| {
        let mut prefixes = ExternalPrefixes { beginnings: LookupSet::new(), packages: LookupSet::new() };
        for prefix in &run.plugins().external_module_prefixes {
            let of_its_kind = if prefix.ends_with(['.', '/', '\\', ':']) { &mut prefixes.beginnings } else { &mut prefixes.packages };
            of_its_kind.insert(prefix.clone());
        }
        prefixes
    });
    let separated = source.match_indices(['.', '/', '\\', ':']);
    prefixes.packages.contains(source)
        || separated
            .into_iter()
            .any(|(at, by)| prefixes.beginnings.contains(&source[..=at]) || matches!(by, "." | "/") && prefixes.packages.contains(&source[..at]))
}

/// Whether the language of the importing file resolves its imports itself and they name paths: a dotted import is then
/// the module at the path it spells, never a file named like its last part.
// port: src/extractors/registry.ts#hasOwnImportRules@1dff702b05dc
pub fn has_own_import_rules(importing: FileId, run: &Run) -> bool {
    let Some(language) = language_of_ending(run.path(importing), run.plugins()) else { return false };
    let names_declarations = run.plugins().languages.get(&language).is_some_and(|facts| facts.imports_name_declarations);
    run.hooks(language).resolve_import.exists() && !names_declarations
}

/// Whether an import names the standard library of the importing file's language.
// port: src/extractors/registry.ts#isStandardImport@4a50d5509a96
pub fn is_standard_import(importing: FileId, source: &str, has_file: &dyn Fn(&str) -> bool, run: &Run) -> Result<bool, NotAnswered> {
    let Some(language) = language_of_ending(run.path(importing), run.plugins()) else { return Ok(false) };
    let rule = run.ask(language).standard_import()?;
    Ok(rule.is_some_and(|rule| rule(importing, source, has_file)))
}
