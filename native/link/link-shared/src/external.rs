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
// port: src/extractors/registry.ts#isStandardImport@a4baded402dc
pub fn is_standard_import(importing: FileId, source: &str, has_file: &dyn Fn(&str) -> bool, run: &Run) -> Result<bool, NotAnswered> {
    let Some(language) = language_of_ending(run.path(importing), run) else { return Ok(false) };
    let rule = run.ask(language).standard_import()?;
    Ok(rule.is_some_and(|rule| rule(run.path(importing), source, has_file)))
}

/// Whether an import names a package or the standard library of the importing language: what it binds is no name of the
/// project.
// port: src/core/import-index.ts#isExternalImportSource@beee2806fdc1
pub fn is_external_import_source(importing: FileId, source: &str, has_file: &dyn Fn(&str) -> bool, run: &Run) -> Result<bool, NotAnswered> {
    Ok(is_external_package(source, run) || is_standard_import(importing, source, has_file, run)?)
}

/// Whether an import names one of the packages, or a path inside of one. A package with a scope has its first two parts as
/// its name (`@league/kit`).
// port: src/extractors/shared/workspace-packages.ts#namesPackageOf@24ad6d87f27a
pub fn names_package_of(names: impl Fn(&str) -> bool, source: &str) -> bool {
    let parts = 1 + usize::from(source.starts_with('@'));
    let end = source.match_indices('/').nth(parts - 1).map_or(source.len(), |(at, _)| at);
    !source.starts_with(['.', '/']) && names(&source[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use link_api::{no_plugin_facts, RunFacts};
    use model::{FileAnalysis, Model};

    #[test]
    fn a_source_names_a_package_by_its_first_parts() {
        let names = |source: &str| names_package_of(|name| ["@league/kit", "cup"].contains(&name), source);
        assert_eq!(["@league/kit", "@league/kit/standings", "cup/table", "cup"].map(names), [true; 4]);
        assert_eq!(["@league", "@league/kits", "./cup", "/cup", "cups", ""].map(names), [false; 6]);
    }

    #[test]
    fn what_a_package_or_the_standard_library_gives_is_external() {
        let mut model = Model::default();
        let table = no_plugin_facts(&mut model);
        let prefixes = model::read(&mut model, r#"["pydantic"]"#).unwrap();
        table.shared.of_mut(&mut model).external_module_prefixes = prefixes;
        model.list_files(["kit.py"]);
        let file: FileAnalysis = model::read(&mut model, r#"{"filePath":"kit.py","language":"python"}"#).unwrap();
        let run = Run::new(RunFacts::over(&model, std::slice::from_ref(&file), &table), &[]);
        let external = |source| is_external_import_source(file.file_path, source, &|_| false, &run);
        assert_eq!(["pydantic.fields", "league"].map(external), [Ok(true), Ok(false)]);
    }
}
