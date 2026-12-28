//! What the head of a dotted name can stand for: a module, a package, something the project does not have.

use super::memo::Calls;
use crate::basics::names::{before_last, file_stem};
use crate::languages::package_scoped;
use crate::name_set::NameSet;
use crate::type_files::without_ending;
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use js_regex::js_regex;
use link_api::Text;
use model::{trim, CallInfo, FileId, Id, ImportInfo, List};
use std::rc::Rc;

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the head stands for the module that the target is in, so that `head.warm()` calls a function of it: an import
    /// binds it to that file, to a package or a barrel that stands for it, or to a sub-project that the file imports as a
    /// package. A parameter, a local or a package from outside is none.
    // port: src/core/symbol-linker.ts#moduleReceiver@7e7fb77e66de
    pub(crate) fn module_receiver(self, file: FileId, head: Text, target: FileId) -> Res<bool> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        if package_scoped(run, run.language_of(file)) {
            let Some(import) = run.imports_of(file).iter().find(|import| run.specifiers(import).has(head)) else { return Ok(false) };
            let dir = self.tables.import_directory.of(self, run.text(import.source), file)?;
            let around = before_last(run.path(target), "/");
            return Ok(dir.is_some_and(|dir| texts.get(dir) == around));
        }
        let spelled = texts.get(head);
        let names_head = |name: Text| name == head || texts.get(name).strip_prefix(spelled).is_some_and(|rest| rest.starts_with('.'));
        // A name that another function of the file imports for itself binds nothing at this call.
        let imports = self.imports_at_line(file, self.caches.calls.call_at.get().map(|at| at.line));
        for import in imports.iter() {
            let resolved = self.import_path(import.source.into(), file)?;
            // An include binds no name: what its header is called is the only head that it can be the module of.
            let (nameless, named) = match import.include_stem {
                Some(stem) => (false, names_head(stem.into())),
                None => (imports.names(run, import).next().is_none(), imports.names(run, import).any(names_head)),
            };
            if nameless {
                if resolved == Some(target) {
                    return Ok(true);
                }
                continue;
            }
            if !named && self.own_value(import.aliases(model), head).is_none() {
                continue;
            }
            let is_it = match resolved {
                Some(resolved) => resolved == target || js_regex!(r"(?:^|\/)(?:index\.[^/]+|__init__\.pyi?|mod\.rs)$").test(run.path(resolved)),
                None => self.imported_projects_of(file)?.contains(&project_of(run, target)),
            };
            if is_it {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The names of the functions and methods of the run, and of the fields that hold a function.
    // port: src/core/symbol-linker.ts#projectCallableNames@9408fadde286
    fn callable_names(self) -> &'r NameSet {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.modules.callable_names.get_or_init(|| {
            let mut names: Vec<Text> = Vec::new();
            for file in run.files() {
                names.extend(file.functions.of(model).iter().map(|function| Text::from(function.name)));
                for class in file.classes.of(model) {
                    names.extend(class.methods.of(model).iter().map(|method| Text::from(method.name)));
                    let holds_function = |written: Option<_>| js_regex!(r"^func\b").test(written.map_or("", |written| run.text(written)));
                    let properties = class.properties.of(model).iter().filter(|property| holds_function(property.r#type));
                    names.extend(properties.map(|property| Text::from(property.name)));
                }
            }
            names.into_iter().collect()
        })
    }

    /// Whether a chain (`match.Kickoff()`, `testkit.NewWhistle()`) goes through a call that nothing of the project is called
    /// like. Right behind an imported package it may name a type of the project, which it converts to; behind a value it is a
    /// method, and a type of the name is none.
    // port: src/core/symbol-linker.ts#callsOutside@c259e50d036c
    pub(crate) fn calls_outside(self, segments: &[Text], file: FileId) -> Res<bool> {
        let (run, texts) = (self.run, &self.run.texts);
        let callable = self.callable_names();
        for (at, segment) in segments.iter().enumerate().skip(1) {
            let segment = texts.get(*segment);
            let Some(open) = segment.find('(').filter(|open| *open > 0) else { continue };
            let name = texts.find(trim(&segment[..open]));
            if name.is_some_and(|name| callable.contains(name)) {
                continue;
            }
            let is_type = at == 1 && name.is_some_and(|name| self.tables.class_catalog.get(name).is_some());
            if !is_type {
                return Ok(true);
            }
            let head = texts.find(trim(texts.get(segments[0])));
            let imports = self.imports_here(file);
            let binds = |import: &ImportInfo| head.is_some_and(|head| imports.lists(run, import, head));
            if !imports.iter().any(binds) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// What the files are called that the imports of the file lead to, by their path or by the package of a sub-project.
    // port: src/core/symbol-linker.ts#importedStemsOf@c115b223a89a
    pub(crate) fn imported_stems_of(self, file: FileId) -> Res<&'r NameSet> {
        let run = self.run;
        self.caches.rules.modules.imported_stems.of_or_try(self.run, file, || {
            let mut stems: Vec<Text> = Vec::new();
            // The import of a package names a directory and never a file.
            if !package_scoped(run, run.language_of(file)) {
                stems.extend(self.imported_files_of(file)?.rows().iter().map(|(file, ())| self.stem_of(*file)));
            }
            for project in self.imported_projects_of(file)? {
                stems.extend_from_slice(&self.project_stems_of(*project));
            }
            Ok(stems.into_iter().collect())
        })
    }

    // port: src/core/symbol-linker.ts#projectStemsOf@008db80fd2a9
    fn project_stems_of(self, project: Text) -> Rc<NameSet> {
        let run = self.run;
        self.caches.rules.modules.project_stems.get_or(project, || {
            let files = run.files().iter().map(|file| file.file_path).filter(|file| project_of(run, *file) == project);
            Rc::new(files.map(|file| self.stem_of(file)).collect())
        })
    }

    pub(crate) fn stem_of(self, file: FileId) -> Text {
        self.run.texts.keep(&file_stem(self.run.path(file)))
    }

    /// Whether a file of the caller's sub-project and language is the module of the name: it is called so, or it is the entry
    /// of a directory that is.
    // port: src/core/symbol-linker.ts#namesModuleFile@ee5f8ce09503
    pub(crate) fn names_module_file(self, file: FileId, name: Text) -> Res<bool> {
        let (run, texts) = (self.run, &self.run.texts);
        let (project, language) = (project_of(run, file), run.language_of(file));
        let stems = self.caches.rules.modules.module_stems.get_or((project, language), || {
            let mut stems: Vec<Text> = Vec::new();
            for file in run.files().iter().filter(|file| file.language == language && project_of(run, file.file_path) == project) {
                let mut parts = run.path(file.file_path).rsplit('/');
                let stem = without_ending(parts.next().unwrap_or(""));
                stems.push(texts.keep(stem));
                if let ("mod" | "lib" | "main" | "index", Some(directory)) = (stem, parts.next()) {
                    stems.push(texts.keep(directory));
                }
            }
            Rc::new(stems.into_iter().collect())
        });
        Ok(stems.contains(name))
    }

    /// The calls of one function that write the name, in their order. A name that begins with a point is what stands behind a
    /// receiver of one step.
    // port: src/core/symbol-linker.ts#callsWritten@8221fec3a53c
    pub(crate) fn calls_written(self, calls: List<CallInfo>, name: Text) -> Res<Rc<[Id<CallInfo>]>> {
        let (run, model) = (self.run, self.run.model());
        let Some(first) = calls.ids().next() else { return Ok(Rc::from([])) };
        let written = run.texts.get(name);
        let is_leaf = written.starts_with('.');
        let has_leaf = |call: &str| call.find('.').is_some_and(|dot| dot > 0 && call[dot..] == *written);
        let writes = |call: &Id<CallInfo>| {
            let call = call.of(model).name;
            call == name || is_leaf && has_leaf(run.text(call))
        };
        Ok(self.caches.rules.modules.calls_written.get_or((first, name), || -> Calls { calls.ids().filter(writes).collect() }))
    }
}
