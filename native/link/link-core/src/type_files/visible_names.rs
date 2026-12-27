//! Whether a file can name a class of another one as it writes it: by its imports, its package and its module.

use crate::imports::bindings::takes_all;
use crate::languages::{imports_bind_names, nested_needs_owner};
use crate::shape::{before, ends_at};
use crate::{Cx, Res};
use js_regex::js_regex;
use link_api::Text;
use link_shared::is_below;
use model::{FileId, ImportInfo};

impl Cx<'_, '_> {
    /// Whether an import of the file reaches the class that `holder` nests: by its path, or by a wildcard of its owner (`import
    /// a.Shop.*`).
    // port: src/core/symbol-linker.ts#importNamesNested@1838bd7547b8
    pub(super) fn import_names_nested(self, file: FileId, holder: FileId, name: Text) -> Res<bool> {
        let Some(path) = self.declared_path_of(holder, name)?.and_then(Text::said) else { return Ok(false) };
        let (run, model) = (self.run, self.run.model());
        let owner = before(run.texts.get(path), ".", run.texts.get(name));
        for import in run.imports_of(file) {
            if import.glob(model).is_some() && Some(run.text(import.source)) == owner {
                return Ok(true);
            }
            if self.spelled_path(import, name)? == Some(path) && !self.star_yields_in(file, import, name)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether an import that leads to the file by its stem (`import a.Outer.Config` reaching `Config.scala`) spells the path
    /// of another declaration: where a package holds top-level classes only, the file is a namesake, not the class that is
    /// imported.
    // port: src/core/symbol-linker.ts#importSpellsOtherPath@4b2f5e639aef
    pub(super) fn import_spells_other_path(self, file: FileId, import: &ImportInfo, holder: FileId, name: Text) -> Res<bool> {
        if !nested_needs_owner(self.run, self.run.language_of(file)) {
            return Ok(false);
        }
        let spelled = self.spelled_path(import, name)?.and_then(Text::said);
        let path = self.declared_path_of(holder, name)?.and_then(Text::said);
        Ok(spelled.is_some() && path.is_some() && spelled != path)
    }

    /// Whether the file can name the class of `holder` bare: anywhere but where a package holds top-level classes only.
    // port: src/core/symbol-linker.ts#bareNameVisible@4eff2f1f6f7c
    pub(crate) fn bare_name_visible(self, file: FileId, holder: FileId, name: Text, written: Option<Text>) -> Res<bool> {
        if !nested_needs_owner(self.run, self.run.language_of(file)) {
            return Ok(true);
        }
        let key = (file, holder, name, written.unwrap_or(Text::EMPTY));
        self.caches.type_files.bare_name_visible.get_or_try(key, || self.package_visible(file, holder, name, written))
    }

    /// A file that imports or exports anything is a module: its top-level names are its own.
    // port: src/core/symbol-linker.ts#isModuleFile@e353e0003c23
    pub(super) fn is_module_file(self, file: FileId) -> bool {
        let analysis = self.run.analysis(file);
        !analysis.imports.is_empty() || !analysis.exports.is_empty()
    }

    /// Whether the name could only reach the class of `target` by a global look-up that no import supports, where imports bind
    /// the names: a module that names a class it neither declares nor imports, declared in another module (`new Map()` beside
    /// a project's own `export class Map`). A script on either side, an ambient declaration file, a namespace or wildcard import
    /// into the project and a sub-project that imports by itself all keep the look-up.
    // port: src/core/symbol-linker.ts#unboundAcrossModules@d460dc91328c
    pub(crate) fn unbound_across_modules(self, file: FileId, name: Text, target: FileId) -> Res<bool> {
        let run = self.run;
        if target == file || !imports_bind_names(run, run.language_of(file)) || !self.is_module_file(file) {
            return Ok(false);
        }
        let path = run.path(target);
        if !self.is_module_file(target) || js_regex!(r"\.d\.[cm]?ts$").test(path) {
            return Ok(false);
        }
        let every = run.texts.find("*");
        for import in run.imports_of(file) {
            let source = run.text(import.source);
            // Bound by its import, and to the project only where the import is not a package's or the standard library's.
            if self.names(import, name) {
                return self.external_import(file, source);
            }
            let wildcard = takes_all(run, import);
            let reaches = |module: &str| -> Res<bool> {
                let Some(reached) = self.paths.resolve_target(module, file)? else { return Ok(false) };
                if reached == target || (wildcard && module == source) {
                    return Ok(true);
                }
                // A package: the entry file of a directory that is named as the module, with the class in it.
                let (directory, _) = run.path(reached).rsplit_once('/').unwrap_or((cut_last(run.path(reached)), ""));
                let named = directory.rsplit('/').next() == module.rsplit(['.', '/']).next();
                Ok(named && is_below(path, directory))
            };
            if reaches(source)? {
                return Ok(false);
            }
            // Each name that the import gives may be a module of its own (`from league.pkgs import i18n`).
            let between = if source.contains('/') { "/" } else { "." };
            let between = if source.ends_with(between) { "" } else { between };
            for name in run.specifiers(import).iter().filter(|name| Some(*name) != every) {
                if reaches(&[source, between, run.texts.get(name)].concat())? {
                    return Ok(false);
                }
            }
        }
        Ok(!self.imports_by_itself(run.analysis(file).project_id.into()))
    }

    /// Whether a file of the sub-project has the path of one that says which names need no import.
    fn imports_by_itself(self, project: Text) -> bool {
        let run = self.run;
        let projects = self.caches.type_files.auto_import_projects.get_or_init(|| {
            let says = |file: &&model::FileAnalysis| {
                let rule = run.facts_for(file.language).and_then(|stated| stated.imports_bind_names?.of(run.model()).auto_import);
                rule.is_some_and(|rule| run.pattern(rule).test(run.path(file.file_path)))
            };
            run.files().iter().filter(says).map(|file| Text::from(file.project_id)).collect()
        });
        projects.contains(project)
    }

    /// Whether a namespace that the file imports is the directory of the other one, read with dots
    /// (`League.Clubs/Interfaces/X.cs`).
    // port: src/core/symbol-linker.ts#importsDirectoryOf@766d741e5aed
    pub(super) fn imports_directory_of(self, file: FileId, other: FileId) -> bool {
        let path = self.run.path(other);
        let directory = path.rsplit_once('/').map_or(cut_last(path), |(directory, _)| directory).replace('/', ".");
        self.run.imports_of(file).iter().any(|import| {
            let namespace = js_regex!(r"[\\/:]+", "g").replace(self.run.text(import.source), ".");
            let namespace = namespace.trim_matches('.');
            namespace.contains('.') && ends_at(&directory, namespace, ".")
        })
    }
}

/// `path.slice(0, path.lastIndexOf("/"))` of a path without a folder: all but its last character.
fn cut_last(path: &str) -> &str {
    path.char_indices().next_back().map_or("", |(at, _)| &path[..at])
}
