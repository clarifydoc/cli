//! What a language states of its files, its packages and its types, asked by more than one part of the linker.

use link_api::{Run, Text};
use link_shared::{dir_with_slash, family_name};
use model::{FileId, Key, Language};

/// Whether the language splits one type across the files of a folder: only there classes of one name in one folder are one
/// type.
// port: src/core/definition-pick.ts#typesSpanFiles@f948cf063691
pub(crate) fn types_span_files(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.types_span_files)
}

/// The folder whose files write the types of the file together, where the language splits a type so.
pub(crate) fn shared_folder(run: &Run, file: FileId) -> Option<Text> {
    types_span_files(run, run.language_of(file)).then(|| run.texts.keep(dir_with_slash(run.path(file))))
}

/// Whether an import binds the names that the file then writes.
pub(crate) fn imports_bind_names(run: &Run, language: Language) -> bool {
    run.facts_for(language).is_some_and(|stated| stated.imports_bind_names.is_some())
}

/// Whether an import names a package and not the file or the name that is taken from it.
pub(crate) fn imports_name_packages(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.imports_name_packages)
}

/// Whether the parts of a type stand in the files of its own folder only.
// port: src/core/symbol-linker.ts#partsInDirectoryOf@26f91e77fd74
pub(crate) fn parts_in_directory_of(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.type_parts_in_directory)
}

/// Whether the package of the language is its folder and its imports name folders: an import then loads every file of one.
// port: src/core/symbol-linker.ts#packageScoped@3a294e93d7d6
pub(crate) fn package_scoped(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.imports_name_directories) && run.states(language, |stated| stated.directory_scope)
}

/// Whether the top-level classes alone make the package of the language: a nested class is named bare inside its owner only.
// port: src/core/symbol-linker.ts#nestedNeedsOwner@dd01b0857f90
pub(crate) fn nested_needs_owner(run: &Run, language: Language) -> bool {
    let of_package = run.states(language, |stated| stated.imports_declared_packages) || imports_name_packages(run, language);
    of_package && !types_span_files(run, language)
}

/// Whether capitalized namespaces may stand before the owners in the path of a nested type.
// port: src/core/symbol-linker.ts#namespacedOwnerPath@8f2d939bc1a6
pub(crate) fn namespaced_owner_path(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.owner_path_namespaces)
}

/// Whether the language declares in headers beside the bodies: a class may then be written without a body.
// port: src/core/symbol-linker.ts#declaredInHeaders@ba5dda5b5244
pub(crate) fn declared_in_headers(run: &Run, language: Language) -> bool {
    imports_share_scope(run, language) && run.facts_for(language).is_some_and(|stated| stated.declaration_extensions.is_some())
}

/// Whether an import puts the top-level functions of the imported file in scope.
// port: src/core/definition-pick.ts#importsShareScope@578cf1d3f940
pub(crate) fn imports_share_scope(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.imports_share_scope)
}

/// Whether an object and a class of one name in a file are two sides of one type.
// port: src/core/symbol-linker.ts#companionPairs@6c417c09efed
pub(crate) fn companion_pairs(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.companion_pairs)
}

/// Whether an include puts the text of a file where it stands.
// port: src/core/symbol-linker.ts#textualInclude@36a45a18cd3b
pub(crate) fn textual_include(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.textual_include)
}

/// The language family of a file: the one that the language states, else the language. Every file of a run has a language, so
/// its ending is not asked.
// port: src/core/symbol-linker.ts#familyOf@f04ade7fdf2d
pub(crate) fn family_of(run: &Run, language: Language) -> Text {
    let stated = run.facts_for(language).and_then(|stated| stated.family);
    stated.map_or_else(|| run.texts.keep(language.text(run.model())), Text::from)
}

/// Whether code of one file can name a type of the other one: they are of one family by their endings, or where a format
/// has none, of one language.
// port: src/core/typed-receivers.ts#sameTypeSpace@c880359ea408
pub(crate) fn same_type_space(run: &Run, a: FileId, b: FileId) -> bool {
    in_type_space(run, (a, run.language_of(a)), b)
}

/// The same for code of `a` that is read as `language`: an import can be asked about for a file of another one.
pub(crate) fn in_type_space(run: &Run, (a, language): (FileId, Language), b: FileId) -> bool {
    match [a, b].map(|file| family_name(run, file).and_then(Text::said)) {
        [Some(a), Some(b)] => a == b,
        _ => language == run.language_of(b),
    }
}

/// Whether the endings of two files are of one family, or neither is of any. `same_type_space` is another rule: it goes by the
/// language where an ending has no family. A loop that holds one side reads that side once with `family_name`.
pub(crate) fn same_family(run: &Run, a: FileId, b: FileId) -> bool {
    family_name(run, a) == family_name(run, b)
}

/// Those of the files whose types code of `file` can name.
pub(crate) fn of_type_space(run: &Run, file: FileId, files: &[FileId]) -> Vec<FileId> {
    files.iter().copied().filter(|holder| same_type_space(run, file, *holder)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    const FILES: &str = r#"[{"filePath":"kit.go","language":"go"},{"filePath":"kit.java","language":"java"},{"filePath":"kit","language":"go"}]"#;

    #[test]
    fn a_language_states_how_its_files_make_a_package_and_a_type() {
        let go = r#""typesSpanFiles":true,"typePartsInDirectory":true,"importsNameDirectories":true,"directoryScope":true,"importsNamePackages":true"#;
        let java = r#""importsDeclaredPackages":true,"importsShareScope":true,"declarationExtensions":[".h"],"ownerPathNamespaces":true,"family":"jvm","companionPairs":true,"textualInclude":true"#;
        let facts = format!(r#"{{"go":{{"has":{{}},{go}}},"java":{{"has":{{}},{java}}}}}"#);
        with_facts(FILES, [&facts, "{}"], |run| {
            let answers = |ask: fn(&Run, Language) -> bool| [Language::Go, Language::Java, Language::Rust].map(|language| ask(run, language));
            assert_eq!(answers(types_span_files), [true, false, false]);
            assert_eq!(answers(parts_in_directory_of), [true, false, false]);
            assert_eq!(answers(package_scoped), [true, false, false]);
            assert_eq!(answers(nested_needs_owner), [false, true, false]);
            assert_eq!(answers(namespaced_owner_path), [false, true, false]);
            assert_eq!(answers(imports_share_scope), [false, true, false]);
            assert_eq!(answers(declared_in_headers), [false, true, false]);
            assert_eq!(answers(companion_pairs), [false, true, false]);
            assert_eq!(answers(textual_include), [false, true, false]);
            assert_eq!([Language::Go, Language::Java].map(|language| run.texts.get(family_of(run, language))), ["go", "jvm"]);
        });
    }

    #[test]
    fn a_file_without_a_family_is_compared_by_its_language() {
        with_facts(FILES, NO_FACTS, |run| {
            let [go, java, bare] = ["kit.go", "kit.java", "kit"].map(|path| run.file(path).unwrap());
            assert!(same_type_space(run, go, bare) && !same_type_space(run, go, java));
            // No family is stated here, and none is that of none.
            assert!(same_family(run, go, java));
        });
    }
}
