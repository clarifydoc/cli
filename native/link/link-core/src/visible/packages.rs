//! What a file sees by the name of a package: the files that declare it, and the sub-project that is it.

use crate::context::Told;
use crate::languages::{imports_name_packages, package_scoped};
use crate::tables::FileSet;
use crate::{Cx, Res};
use link_api::{NumberMap, Run, Text};
use link_shared::{dir_of, family_name};
use model::{said, FileId, Language};
use std::borrow::Cow;
use std::iter::once;
use std::rc::Rc;

/// The files that declare a package, by the family of their ending and the name of the package. A file without a family has
/// its own `None`.
pub(super) type PackageFiles = NumberMap<(Option<Text>, Text), Vec<FileId>>;

/// The sub-project of the file.
pub(crate) fn project_of(run: &Run, file: FileId) -> Text {
    run.analysis(file).project_id.into()
}

impl<'r> Cx<'r, '_> {
    /// Whether the file is a test of its package. Where a package is a folder, only the language's own rule for the name says
    /// so: a folder `test` is a package like any.
    // port: src/core/symbol-linker.ts#packageTest@b91523e13acd
    pub(crate) fn package_test(self, file: FileId) -> bool {
        *self.caches.visible.package_test.of(self.run, file, || {
            let run = self.run;
            let language = run.language_of(file);
            let own = run.facts_for(language).and_then(|stated| stated.test_file_patterns).filter(|own| !own.is_empty());
            match own.filter(|_| package_scoped(run, language)) {
                Some(own) => own.ids().any(|pattern| run.pattern(pattern).test(run.path(file))),
                None => self.is_test_file(file),
            }
        })
    }

    /// The files of the family that declare the package.
    // port: src/core/symbol-linker.ts#filesOfPackage@0478e3d782a0
    fn files_of_package(self, family: Option<Text>, package: &str) -> &'r [FileId] {
        let by_package = self.caches.visible.package_files.get_or_init(|| {
            let mut found = PackageFiles::default();
            for file in self.run.files().iter().filter(|file| imports_name_packages(self.run, file.language)) {
                if let Some(package) = said(file.package_name(self.run.model())) {
                    found.entry((family_name(self.run, file.file_path), package.into())).or_default().push(file.file_path);
                }
            }
            found
        });
        self.run.texts.find(package).and_then(|package| by_package.get(&(family, package))).map_or(&[], Vec::as_slice)
    }

    /// The files that the import of a package names: those of the longest leading part that is a declared package, narrowed to
    /// the ones that declare the name behind it, all of them where none does. `None` where no part is a package.
    // port: src/core/symbol-linker.ts#packageImportFiles@793999529f15
    pub(super) fn package_import_files(self, family: Option<Text>, segments: &[&str]) -> Option<Vec<FileId>> {
        for length in (1..=segments.len()).rev() {
            let files = self.files_of_package(family, &segments[..length].join("."));
            if files.is_empty() {
                continue;
            }
            let member = segments.get(length).and_then(|member| self.run.texts.find(member));
            let declares = |file: &FileId| member.is_some_and(|member| self.tables.symbols.definitions.has(*file, member));
            let declaring: Vec<FileId> = files.iter().copied().filter(declares).collect();
            return Some(if declaring.is_empty() { files.to_vec() } else { declaring });
        }
        None
    }

    /// The files of the package that is this directory, for a file that names it: those of its family that are no tests, without
    /// the file itself.
    // port: src/core/symbol-linker.ts#packageFilesOf@cd5007b19c2c
    pub(crate) fn package_files_of(self, dir: Text, from: FileId) -> Vec<FileId> {
        let family = family_name(self.run, from);
        let files = self.caches.visible.package_dir_files.get_or((family, dir), || Rc::new(self.production_files(dir, family)));
        files.iter().copied().filter(|file| *file != from).collect()
    }

    fn production_files(self, dir: Text, family: Option<Text>) -> Vec<FileId> {
        let production = |file: &FileId| family_name(self.run, *file) == family && !self.package_test(*file);
        self.files_in(dir).iter().copied().filter(production).collect()
    }

    /// The files directly in the directory, which has no `/` at its end.
    fn files_in(self, dir: Text) -> &'r [FileId] {
        let dir = self.run.texts.get(dir);
        if dir.is_empty() {
            self.files_in_folder("")
        } else {
            self.files_in_folder(&format!("{dir}/"))
        }
    }

    /// The files of every package that the package of the file imports. A value has its type wherever some file of the package
    /// imported that. A production file counts the others without the tests, and a test counts itself too. Made once for the
    /// package and for each of its tests.
    // port: src/core/symbol-linker.ts#packageImportsOf@d68ae2c73004
    pub(super) fn package_imports_of(self, file: FileId) -> Res<Rc<FileSet>> {
        let run = self.run;
        let dir = run.texts.keep(dir_of(run.path(file)));
        let is_test = self.package_test(file);
        self.caches.visible.package_imports.get_or_try((dir, is_test.then_some(file)), || {
            let family = family_name(self.run, file);
            let mut found = FileSet::default();
            for &member in self.files_in(dir) {
                if member != file && (family_name(self.run, member) != family || self.package_test(member)) {
                    continue;
                }
                for import in run.imports_of(member) {
                    let target = self.tables.import_directory.of(self, run.text(import.source), member)?;
                    if let Some(target) = target.filter(|target| *target != dir) {
                        self.package_files_of(target, member).into_iter().for_each(|file| found.set(file, ()));
                    }
                }
            }
            Ok(Rc::new(found))
        })
    }

    /// Whether the name is that of a package which the file imports and which the repository does not hold. Only the rule of the
    /// language for its packages says so: that the last names of a path find no directory proves nothing.
    // port: src/core/symbol-linker.ts#headNamesForeignPackage@bdfb1d775680
    pub(crate) fn head_names_foreign_package(self, file: FileId, head: Text) -> Res<bool> {
        let run = self.run;
        let Some(import) = run.imports_of(file).iter().find(|import| run.specifiers(import).has(head)) else { return Ok(false) };
        Ok(self.tables.import_directory.exact(self, run.text(import.source), file)? == Told::Nothing)
    }

    /// The files that a file sees by package: those of its own package and of the ones around it, and those that each import
    /// names, read as it is written and then behind each of these packages. No code outside tests sees a test so. Empty in a
    /// language whose imports name no packages. Made once for a file.
    // port: src/core/symbol-linker.ts#packageScopeOf@3af9e219398b
    pub(crate) fn package_scope_of(self, file: FileId) -> Res<&'r FileSet> {
        let run = self.run;
        self.caches.visible.package_scope.of_or_try(self.run, file, || {
            let mut seen = FileSet::default();
            if !imports_name_packages(run, run.language_of(file)) {
                return Ok(seen);
            }
            let family = family_name(self.run, file);
            let is_test = self.package_test(file);
            let own: Vec<&str> = run.analysis(file).package_name(run.model()).map_or_else(Vec::new, |name| run.text(name).split('.').collect());
            let around = || (1..=own.len()).rev().map(|length| &own[..length]);
            let mut add = |files: &[FileId]| {
                for other in files.iter().filter(|other| **other != file) {
                    if is_test || !self.package_test(*other) {
                        seen.set(*other, ());
                    }
                }
            };
            for package in around() {
                add(self.files_of_package(family, &package.join(".")));
            }
            let own_imports = run.imports_of(file).iter().map(|import| Text::from(import.source));
            for source in own_imports.chain(self.project_imports_of(file).iter().copied()) {
                let segments: Vec<&str> = run.texts.get(source).split('.').filter(|segment| !segment.is_empty()).collect();
                let prefixes = once(&own[..0]).chain(around());
                if let Some(files) = prefixes.map(|prefix| [prefix, &segments].concat()).find_map(|path| self.package_import_files(family, &path)) {
                    add(&files);
                }
            }
            Ok(seen)
        })
    }

    /// Whether the file sees the part of a type that `part` declares. Where imports name packages, a part of another one counts
    /// only where the file imports it.
    // port: src/core/symbol-linker.ts#partVisible@4a3326b16ee1
    pub(crate) fn part_visible(self, file: FileId, part: FileId) -> Res<bool> {
        let model = self.run.model();
        if file == part || !imports_name_packages(self.run, self.run.language_of(file)) {
            return Ok(true);
        }
        let package = |file| self.run.analysis(file).package_name(model);
        let holder = said(package(part));
        Ok(holder.is_none() || holder == package(file) || self.package_scope_of(file)?.contains(part))
    }

    /// The other sub-projects that a file imports by the name of their package. An import that leads to a file is none of
    /// these. Made once for a file.
    // port: src/core/symbol-linker.ts#importedProjectsOf@0f9db7717fd4
    pub(crate) fn imported_projects_of(self, file: FileId) -> Res<&'r [Text]> {
        let projects = self.caches.visible.imported_projects.of_or_try(self.run, file, || {
            let mut found = Vec::new();
            if self.tables.package_projects.is_empty() {
                return Res::Ok(found.into());
            }
            let language = self.run.language_of(file);
            let by_directory = package_scoped(self.run, language);
            for import in self.run.imports_of(file) {
                let leads = if by_directory {
                    self.tables.import_directory.of(self, self.run.text(import.source), file)?.is_some()
                } else {
                    self.import_path(import.source.into(), file)?.is_some()
                };
                if leads {
                    continue;
                }
                let project = self.imported_project(import.source.into(), language)?;
                let other = project.filter(|project| *project != Text::EMPTY && *project != project_of(self.run, file) && !found.contains(project));
                found.extend(other);
            }
            Ok(found.into())
        })?;
        Ok(projects)
    }

    /// [`Cx::package_project_of`], kept: many files import the same package.
    pub(crate) fn imported_project(self, source: Text, language: Language) -> Res<Option<Text>> {
        self.caches.visible.imported_project.get_or_try((source, language), || self.package_project_of(self.run.texts.get(source), language))
    }

    /// The sub-project whose package the import names, that of the longest name where several fit. A longer path still names the
    /// package where the registry says what stands behind the name.
    // port: src/core/symbol-linker.ts#packageProjectOf@06742d4ca590
    pub(crate) fn package_project_of(self, source: &str, language: Language) -> Res<Option<Text>> {
        let (run, model) = (self.run, self.run.model());
        let mut best = None;
        for ecosystem in run.facts_for(language).and_then(|stated| stated.package_ecosystems).unwrap_or_default().of(model) {
            let Some(candidates) = self.tables.package_projects.get(*ecosystem) else { continue };
            let read = run.import_key(language, *ecosystem)?.and_then(|key| key(source));
            let key = read.unwrap_or_else(|| Cow::Owned(source.to_lowercase()));
            if key.is_empty() {
                continue;
            }
            let separator = run.shared_facts().package_separators.get(model, *ecosystem).map(|separator| run.text(*separator));
            for candidate in candidates {
                let name = run.texts.get(candidate.key);
                let within = |rest: &str| rest.is_empty() || separator.is_some_and(|separator| rest.starts_with(separator));
                if key.strip_prefix(name).is_some_and(within) {
                    let length = name.encode_utf16().count();
                    if best.is_none_or(|(longest, _)| length > longest) {
                        best = Some((length, candidate.project));
                    }
                }
            }
        }
        Ok(best.map(|(_, project)| project))
    }
}
