//! The class that an import makes of a name: one it renames, one of a module it binds, one that a barrel hands on.

use crate::basics::names::type_arguments_of;
use crate::imports::MAX_REEXPORT_DEPTH;
use crate::languages::imports_bind_names;
use crate::tables::TypeRef;
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use link_shared::written::is_word;
use link_shared::{is_external_import_source, only};
use model::{said, ExportInfoKind, FileId, Id, ImportInfo, Language};

/// A class under the name that its own file declares, and that file where it is found.
pub(crate) type Imported = (Text, Option<FileId>);

/// The import that renames a class, and the name that the module has for it.
pub(super) type Rename = (Id<ImportInfo>, Text);

impl<'m> Cx<'_, 'm> {
    /// The class of the name as an import that renames it makes it: the class that the module declares under its own name, in
    /// the file that the import names or that a barrel hands on, else wherever the name is declared. `None` where no import
    /// renames it. A name whose class is not found has no file, for it never means another class that is called so.
    ///
    /// The imports that a function makes for itself decide first, by the line of the call. While the tables are made there is none.
    // port: src/core/symbol-linker.ts#importedTypeRef@6decc2c4e18b
    pub(crate) fn imported_type_ref(self, name: Text, file: FileId, project: Text) -> Res<Option<Imported>> {
        if let Some(scoped) = self.scoped_type_ref(name, file)? {
            return Ok(Some(scoped));
        }
        let Some((import, exported)) = self.import_rename(name, file)? else { return Ok(None) };
        let target = self.import_path(import.source.into(), file)?;
        if let Some(target) = target.filter(|target| *target != file) {
            if let Some(class) = self.class_or_forwarded(target, exported)? {
                return Ok(Some((class.name, Some(class.file))));
            }
        }
        // An import that names its module by a path and leads to no file of the project is a package's.
        if target.is_none() && imports_bind_names(self.run, self.run.language_of(file)) {
            return Ok(Some((exported, None)));
        }
        // An import in braces names a package and lists the class: the one that the package declares goes before a namesake.
        if target.is_none() && self.run.specifiers(import).has(name) {
            if let Some(declaring) = self.package_class_file(import, exported, file) {
                return Ok(Some((exported, Some(declaring))));
            }
        }
        let found = self.type_file_for(exported, file, project, name)?;
        // A class that the container registers is no export of the module that an import names.
        let registered = |file| self.class_info(TypeRef { name: exported, file }).is_some_and(|class| class.registered(self.run.model()).is_some());
        let found = match found.filter(|found| !registered(*found)) {
            Some(found) if self.within_import_confinement(import.source.into(), file, found, None)? => Some(found),
            _ => None,
        };
        Ok(Some((exported, found)))
    }

    /// The import that binds the name under another one than the module's own (`import { Engine as Motor }`, `use
    /// garage::Mechanic as Fixer`), and that name. A default binding names the module's default, whatever the module calls it.
    // port: src/core/symbol-linker.ts#importRename@a19fe7d2ae47
    pub(crate) fn import_rename(self, local: Text, file: FileId) -> Res<Option<(&'m ImportInfo, Text)>> {
        let model = self.run.model();
        let rename = self.caches.type_files.import_renames.get_or_try((file, local), || -> Res<_> {
            for id in self.run.analysis(file).imports.ids() {
                let import = id.of(model);
                if self.guards_name(import, local) && self.import_path(import.source.into(), file)?.is_some() {
                    return Ok(None);
                }
                let exported = if self.default_binding(import, local) {
                    self.import_path(import.source.into(), file)?.and_then(|target| self.default_export_name(target))
                } else {
                    self.own_value(import.aliases(model), local).and_then(Text::said).or_else(|| self.renamed_by_path(import, local))
                };
                if let Some(exported) = exported.filter(|exported| *exported != local) {
                    return Ok(Some((id, exported)));
                }
            }
            Ok(None)
        })?;
        Ok(rename.map(|(import, exported)| (import.of(model), exported)))
    }

    /// The type that the import gives the name to by its whole path (`using Side = League.Club;`), where each class of that
    /// type's name states its package: only then a path can be told from that of a library.
    fn renamed_by_path(self, import: &ImportInfo, local: Text) -> Option<Text> {
        let exported = self.named_by_path(import, local)?;
        self.packages_stated(exported).then_some(exported)
    }

    /// Whether the project declares classes of the name, all of them in files that state their package.
    // port: src/core/symbol-linker.ts#packagesStated@daa7774a14a7
    fn packages_stated(self, name: Text) -> bool {
        let files = self.tables.class_files.of(name);
        !files.is_empty() && files.iter().all(|file| !self.package_of(*file).is_empty())
    }

    /// The class of the file's own that a library's type of the same name holds, which is imported under `name` (Rust `Held<'_,
    /// Club>` with `use bench::Club as Held;` beside a `Club`): a call on the wrapper passes through to it, where the language
    /// has wrappers that do so. A path in the brackets may name another file's class: none.
    // port: src/core/symbol-linker.ts#heldNamesake@6af609f94198
    pub(crate) fn held_namesake(self, name: Text, written: &str, file: FileId) -> Res<Option<TypeRef>> {
        let run = self.run;
        let wrappers = run.loaded_facts_for(run.language_of(file)).and_then(|facts| facts.transparent_type_wrappers);
        if wrappers.is_none_or(|wrappers| wrappers.is_empty()) {
            return Ok(None);
        }
        let held = only(type_arguments_of(written).into_iter().filter(|held| !held.starts_with('\'')));
        let own = held.and_then(|held| run.texts.find(held)).filter(|own| self.tables.class_at.has(file, *own));
        let Some(own) = own else { return Ok(None) };
        let imported = self.imported_type_ref(name, file, project_of(run, file))?;
        Ok((imported == Some((own, None))).then_some(TypeRef { name: own, file }))
    }

    /// The one file of the package that the import names which declares the class at its top level.
    // port: src/core/symbol-linker.ts#packageClassFile@317d5be72e4b
    pub(crate) fn package_class_file(self, import: &ImportInfo, name: Text, file: FileId) -> Option<FileId> {
        let source = self.run.text(import.source);
        let package = source.strip_prefix("_root_.").unwrap_or(source);
        let mut declaring = None;
        for other in self.tables.class_files.of(name) {
            if *other == file || !self.declares_in_package(*other, package, name) {
                continue;
            }
            if declaring.replace(*other).is_some() {
                return None;
            }
        }
        declaring
    }

    /// The class of the name that the file declares, else the one that it hands on.
    pub(crate) fn class_or_forwarded(self, file: FileId, name: Text) -> Res<Option<TypeRef>> {
        if self.tables.class_at.has(file, name) {
            return Ok(Some(TypeRef { name, file }));
        }
        self.forwarded_class(file, name)
    }

    /// The class that the file hands on under the name, followed through further barrels. Two different ones decide nothing.
    // port: src/core/symbol-linker.ts#forwardedClass@cf0a478f8de3
    pub(crate) fn forwarded_class(self, file: FileId, name: Text) -> Res<Option<TypeRef>> {
        self.forwarded_at(file, name, 0, &mut Vec::new())
    }

    fn forwarded_at(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<TypeRef>> {
        if depth > MAX_REEXPORT_DEPTH || seen.contains(&file) {
            return Ok(None);
        }
        seen.push(file);
        let mut found = None;
        for export in self.run.analysis(file).exports.of(self.run.model()) {
            let hands_on = export.kind == ExportInfoKind::ReExport;
            let hit = match (said(export.source), said(export.source_name)) {
                // A name for a class of its own (`export { Club as Squad }`, `export default Club`).
                (None, Some(own)) if export.name == name && (hands_on || export.kind == ExportInfoKind::Default) => {
                    let class = TypeRef { name: own.into(), file };
                    self.class_of(class).map(|_| class)
                }
                (Some(source), _) if hands_on => {
                    let every = self.run.text(export.name) == "*";
                    if !every && export.name != name {
                        continue;
                    }
                    let Some(target) = self.paths.resolve_target(self.run.text(source), file)?.filter(|target| *target != file) else { continue };
                    let inner = export.source_name.filter(|_| !every).map_or(name, Text::from);
                    if self.tables.class_at.has(target, inner) {
                        Some(TypeRef { name: inner, file: target })
                    } else {
                        self.forwarded_at(target, inner, depth + 1, seen)?
                    }
                }
                _ => continue,
            };
            if hit.is_some() && found.is_some() && found != hit {
                return Ok(None);
            }
            found = hit.or(found);
        }
        Ok(found)
    }

    /// A type that is written through a module which an import binds (`m.Club` after `import league.models as m`): the class
    /// that the file of the module declares. `None` where it is not written so, where no import of the file binds the
    /// qualifier, where the module is no file of the project and where that declares no such class.
    // port: src/core/symbol-linker.ts#moduleQualifiedType@55c390a2a48b
    pub(crate) fn module_qualified_type(self, written: &str, name: Text, file: FileId) -> Res<Option<TypeRef>> {
        let Some(qualifier) = qualifier_of(written, self.run.texts.get(name)) else { return Ok(None) };
        let model = self.run.model();
        let own_rules = self.run.ask(self.run.language_of(file)).resolve_import()?.is_some();
        let resolve = |source: Text| if own_rules { self.resolve_import(file, source, Some(name)) } else { self.import_path(source, file) };
        let mut found: Vec<TypeRef> = Vec::new();
        let bound = self.run.texts.find(qualifier);
        for import in self.run.imports_of(file) {
            let source = self.run.text(import.source);
            let Some(bound) =
                bound.filter(|bound| !import.is_type && (import.is_namespace || !source.contains('/')) && self.run.specifiers(import).has(*bound))
            else {
                continue;
            };
            let module = if import.is_namespace {
                resolve(import.source.into())?
            } else {
                // `from league import models as lm`: the file of the package that the alias stands for.
                let module = self.run.texts.get(self.own_value(import.aliases(model), bound).unwrap_or(bound));
                let dot = if source.ends_with('.') { "" } else { "." };
                resolve(self.run.texts.keep(&format!("{source}{dot}{module}")))?.filter(|file| names_module(self.run.path(*file), module))
            };
            let Some(module) = module.filter(|module| *module != file) else { continue };
            found.extend(self.class_or_forwarded(module, name)?.filter(|class| !found.contains(class)));
        }
        // `cup.draw.Draw` after `from league import cup`: the class of the module inside the package.
        if found.is_empty() && qualifier.contains('.') {
            let path: Vec<Text> = qualifier.split('.').map(|step| self.run.texts.keep(step)).collect();
            if let Some(module) = self.package_submodule(file, &path)? {
                return self.class_or_forwarded(module, name);
            }
        }
        Ok(only(found))
    }

    /// Whether the source of an import is outside the project. Where imports name packages that files declare, one with a dot is
    /// the project's if a file of that package declares the class at its top level.
    // port: src/core/symbol-linker.ts#externalImport@d23c82725cd1
    pub(super) fn external_import(self, file: FileId, source: &str) -> Res<bool> {
        let (run, language) = (self.run, self.run.language_of(file));
        if !is_external_import_source(file, source, &|path| run.file(path).is_some(), run)? {
            return Ok(false);
        }
        let Some((package, name)) = source.rsplit_once('.').filter(|_| self.imports_declared_packages(language)) else { return Ok(true) };
        let Some(name) = run.texts.find(name) else { return Ok(true) };
        Ok(!self.tables.class_files.of(name).iter().any(|other| self.declares_in_package(*other, package, name)))
    }

    pub(super) fn imports_declared_packages(self, language: Language) -> bool {
        self.run.states(language, |stated| stated.imports_declared_packages)
    }
}

/// What stands before `.name` in the written type, where nothing longer begins or ends there:
/// `(?:^|[^\w.])([A-Za-z_][\w.]*)\.name(?![\w.])`.
fn qualifier_of<'w>(written: &'w str, name: &str) -> Option<&'w str> {
    let in_path = |c: char| is_word(c) || c == '.';
    let mut from = 0;
    while let Some(start) = written[from..].find(in_path).map(|at| from + at) {
        let end = written[start..].find(|c| !in_path(c)).map_or(written.len(), |at| start + at);
        let first = written.as_bytes()[start];
        if first == b'_' || first.is_ascii_alphabetic() {
            let named = |dot: &usize| written[dot + 1..].strip_prefix(name).is_some_and(|rest| !rest.starts_with(in_path));
            let dots = written[start..end].rmatch_indices('.').map(|(at, _)| start + at);
            if let Some(dot) = dots.filter(|dot| *dot > start).find(named) {
                return Some(&written[start..dot]);
            }
        }
        from = end;
    }
    None
}

/// Whether the name is what an import calls the module that the file is: its own stem, or the directory whose index it is.
// port: src/core/twin-classes.ts#namesModule@efe4d9751a1d
pub(crate) fn names_module(path: &str, name: &str) -> bool {
    let mut segments = path.rsplit('/');
    segments.next().is_some_and(|file| without_ending(file) == name) || segments.next() == Some(name)
}

/// `replace(/\.[^.]+$/, "")`
pub(crate) fn without_ending(file: &str) -> &str {
    match file.rfind('.') {
        Some(dot) if dot + 1 < file.len() => &file[..dot],
        _ => file,
    }
}
