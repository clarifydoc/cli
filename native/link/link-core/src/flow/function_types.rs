//! Whether a name that a file writes as a type stands for a function.

use super::is_word;
use crate::languages::{declared_in_headers, family_of};
use crate::tables::FileSet;
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use model::{FileAnalysis, FileId, ImportInfo, Language, LanguagePluginManifestPlatformFunctionTypes as Platform};

/// The files that declare a name as another name of a function type, and those that declare a class of it.
#[derive(Default)]
pub(super) struct Declared {
    aliases: Vec<FileId>,
    classes: Vec<FileId>,
}

/// By the language and the name. Where a header declares for the files that include it, all languages share the `None`.
pub(super) type FunctionTypes = NumberMap<(Option<Language>, Text), Declared>;

/// The classes that the files of a family declare in a package.
pub(super) type PackageClasses = NumberMap<(Text, Text), Vec<Text>>;

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the type that the file writes is a function. The nearest scope that declares the name says it: a class of the name
    /// there, or no declaration in sight, is no.
    // port: src/core/symbol-linker.ts#functionTypeQuestion@f36386e8adb4
    pub(super) fn is_function_type(self, file: FileId, written: Text) -> Res<bool> {
        self.caches.flow.function_type_answers.get_or_try((file, written), || self.judge_function_type(file, self.run.texts.get(written)))
    }

    // port: src/core/symbol-linker.ts#judgeFunctionType@0e4061d7bfa4
    fn judge_function_type(self, file: FileId, written: &str) -> Res<bool> {
        // `Callback<T>?` and `kit.Callback` name the declaration `Callback`.
        let name = model::trim(written);
        let name = name.strip_suffix('?').unwrap_or(name).split('<').next().unwrap_or_default();
        let name = name.rsplit('.').next().unwrap_or_default();
        if name.is_empty() || !name.chars().all(|c| is_word(c) || c == '$') {
            return Ok(false);
        }
        let run = self.run;
        let language = run.language_of(file);
        let name = run.texts.keep(name);
        let platform = run.facts_for(language).and_then(|stated| stated.platform_function_types).map(|platform| platform.of(run.model()));
        if let Some(platform) = platform.filter(|platform| platform.names.of(run.model()).iter().any(|known| *known == name)) {
            // With its package before it, the name is that of the platform.
            return Ok(written.contains('.') || self.is_platform_function_type(run.analysis(file), name, platform));
        }
        let Some(declared) = self.function_types().get(&(self.function_type_pool(language), name)) else { return Ok(false) };
        let answer = |in_scope: &dyn Fn(FileId) -> bool| {
            let [alias, class] = [&declared.aliases, &declared.classes].map(|files| files.iter().any(|file| in_scope(*file)));
            (alias || class).then_some(alias && !class)
        };
        let among = |files: &FileSet| answer(&|file| files.get(file).is_some());
        if let Some(own) = answer(&|other| other == file) {
            return Ok(own);
        }
        if declared_in_headers(run, language) {
            // A namesake in a header that the file never reaches says nothing, whatever sub-project it lies in.
            return Ok(among(self.include_closure(file)?).unwrap_or(false));
        }
        if let Some(imported) = among(self.imported_files_of(file)?) {
            return Ok(imported);
        }
        if run.states(language, |stated| stated.imports_name_packages) && run.states(language, |stated| stated.directory_scope) {
            // Its own package is the affair of the sub-project.
            let seen = self.package_scope_of(file)?;
            let package = |file: FileId| run.analysis(file).package_name(run.model());
            if let Some(packaged) = answer(&|other| seen.get(other).is_some() && package(other) != package(file)) {
                return Ok(packaged);
            }
        }
        let project = project_of(run, file);
        if let Some(near) = answer(&|other| project_of(run, other) == project) {
            return Ok(near);
        }
        let imported = self.imported_projects_of(file)?;
        if let Some(other) = answer(&|other| imported.contains(&project_of(run, other))) {
            return Ok(other);
        }
        // What the build of the sub-project references is in scope without an import.
        let references = self.tables.declared_references.get(project);
        Ok(references.and_then(|references| answer(&|other| references.get(project_of(run, other)).is_some())).unwrap_or(false))
    }

    // port: src/core/symbol-linker.ts#fnTypeKey@eb4ebe517955
    fn function_type_pool(self, language: Language) -> Option<Language> {
        (!declared_in_headers(self.run, language)).then_some(language)
    }

    /// The names that some file declares as a function type. A class counts only under such a name.
    pub(super) fn function_types(self) -> &'r FunctionTypes {
        self.caches.flow.function_types.get_or_init(|| {
            let model = self.run.model();
            let mut types = FunctionTypes::default();
            for file in self.run.files() {
                for name in file.function_type_aliases(model).unwrap_or_default().of(model) {
                    types.entry((self.function_type_pool(file.language), (*name).into())).or_default().aliases.push(file.file_path);
                }
            }
            for file in self.run.files() {
                let pool = self.function_type_pool(file.language);
                for class in file.classes.of(model) {
                    types.entry((pool, self.run.class_name(class))).and_modify(|declared| declared.classes.push(file.file_path));
                }
            }
            types
        })
    }

    /// Whether the bare name of a function type of the platform (`Supplier`) means that one in the file, and no class of the
    /// project: by the import that names it, else by one that brings in a whole package which the project does not declare. A
    /// class of the file's own package is nearer than what such an import brings in.
    // port: src/core/symbol-linker.ts#judgePlatformFunctionType@fa92cd91f09f
    fn is_platform_function_type(self, file: &FileAnalysis, name: Text, platform: &Platform) -> bool {
        let (run, model) = (self.run, self.run.model());
        if platform.implicit.of(model).iter().any(|known| *known == name) {
            return true;
        }
        if file.classes.of(model).iter().any(|class| run.class_name(class) == name) {
            return false;
        }
        let packages = self.package_classes();
        let family = family_of(run, file.language);
        let package = |package: &str| run.texts.find(package).and_then(|package| packages.get(&(family, package)));
        let holds = |of: &str| package(of).is_some_and(|classes| classes.contains(&name));
        let dotted = format!(".{}", run.texts.get(name));
        let imports = run.imports_of(file.file_path);
        let names_it = |import: &&ImportInfo| {
            !import.is_namespace
                && import.executes(model).is_none()
                && run.specifiers(import).iter().any(|listed| listed == name)
                && self.own_value(import.aliases(model), name).is_none_or(|alias| alias == Text::EMPTY)
                && run.text(import.source).ends_with(&dotted)
        };
        if let Some(import) = imports.iter().find(names_it) {
            return !holds(run.text(import.source).strip_suffix(&dotted).unwrap_or_default());
        }
        if file.package_name(model).is_some_and(|own| holds(run.text(own))) {
            return false;
        }
        imports.iter().any(|import| import.is_namespace && import.in_scope.is_none() && package(run.text(import.source)).is_none())
    }

    /// Files of one family share packages: a Kotlin file sees the Java classes of its own.
    fn package_classes(self) -> &'r PackageClasses {
        self.caches.flow.package_classes.get_or_init(|| {
            let model = self.run.model();
            let mut packages = PackageClasses::default();
            for file in self.run.files() {
                if let Some(package) = file.package_name(model).filter(|package| model::says(*package)) {
                    let names = file.classes.of(model).iter().map(|class| self.run.class_name(class));
                    packages.entry((family_of(self.run, file.language), package.into())).or_default().extend(names);
                }
            }
            packages
        })
    }
}
