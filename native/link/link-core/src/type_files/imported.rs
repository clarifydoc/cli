//! The class that an import makes of a name: one it renames, one of a module it binds, one that a barrel hands on.

use crate::imports::MAX_REEXPORT_DEPTH;
use crate::tables::TypeRef;
use crate::{Cx, Res};
use link_api::Text;
use link_shared::is_external_import_source;
use model::{said, ExportInfoKind, FileId, ImportInfo, Language};

/// A class under the name that its own file declares, and that file where it is found.
pub(crate) type Imported = (Text, Option<FileId>);

impl<'m> Cx<'_, 'm> {
    /// The class of the name as an import that renames it makes it: the class that the module declares under its own name, in
    /// the file that the import names or that a barrel hands on, else wherever the name is declared. `None` where no import
    /// renames it. A name whose class is not found has no file, for it never means another class that is called so.
    ///
    /// The imports that a function makes for itself decide by the line of the call. While the tables are made there is none.
    // port: src/core/symbol-linker.ts#importedTypeRef@6decc2c4e18b
    pub(crate) fn imported_type_ref(self, name: Text, file: FileId, project: Text) -> Res<Option<Imported>> {
        let Some((import, exported)) = self.import_rename(name, file)? else { return Ok(None) };
        let target = self.import_path(import.source.into(), file)?;
        if let Some(target) = target.filter(|target| *target != file) {
            if let Some(class) = self.class_or_forwarded(target, exported)? {
                return Ok(Some((class.name, Some(class.file))));
            }
        }
        // An import that names its module by a path and leads to no file of the project is a package's.
        let names_paths = self.run.facts_for(self.run.language_of(file)).is_some_and(|stated| stated.imports_bind_names.is_some());
        if target.is_none() && names_paths {
            return Ok(Some((exported, None)));
        }
        // An import in braces names a package and lists the class: the one that the package declares goes before a namesake.
        if target.is_none() && self.run.specifiers(import).has(name) {
            if let Some(declaring) = self.package_class_file(import, exported, file)? {
                return Ok(Some((exported, Some(declaring))));
            }
        }
        let found = self.type_file_for(exported, file, project, name)?;
        // A class that the container registers is no export of the module that an import names.
        let registered =
            |file| self.class_of(TypeRef { name: exported, file }).is_some_and(|class| class.of(self.run.model()).registered(self.run.model()).is_some());
        let found = match found.filter(|found| !registered(*found)) {
            Some(found) if self.within_import_confinement(import.source.into(), file, found, None)? => Some(found),
            _ => None,
        };
        Ok(Some((exported, found)))
    }

    /// The import that binds the name under another one than the module's own (`import { Engine as Motor }`, `use
    /// garage::Mechanic as Fixer`), and that name. A default binding names the module's default, whatever the module calls it.
    // port: src/core/symbol-linker.ts#importRename@8463e8b32ec9
    fn import_rename(self, local: Text, file: FileId) -> Res<Option<(&'m ImportInfo, Text)>> {
        let model = self.run.model();
        for import in self.run.imports_of(file) {
            if self.guards_name(import, local) && self.import_path(import.source.into(), file)?.is_some() {
                return Ok(None);
            }
            let exported = if self.default_binding(import, local) {
                self.import_path(import.source.into(), file)?.and_then(|target| {
                    let exports = self.run.analysis(target).exports.of(model);
                    exports.iter().find(|export| export.kind == ExportInfoKind::Default).and_then(|export| said(export.source_name)).map(Text::from)
                })
            } else {
                self.own_value(import.aliases(model), local).filter(|exported| *exported != Text::EMPTY)
            };
            if let Some(exported) = exported.filter(|exported| *exported != local) {
                return Ok(Some((import, exported)));
            }
        }
        Ok(None)
    }

    /// The one file of the package that the import names which declares the class at its top level.
    // port: src/core/symbol-linker.ts#packageClassFile@317d5be72e4b
    pub(super) fn package_class_file(self, import: &ImportInfo, name: Text, file: FileId) -> Res<Option<FileId>> {
        let source = self.run.text(import.source);
        let package = source.strip_prefix("_root_.").unwrap_or(source);
        let mut declaring = None;
        for other in self.tables.class_files.of(name) {
            let stated = self.run.analysis(*other).package_name(self.run.model());
            if *other == file || stated.is_none_or(|stated| self.run.text(stated) != package) || !self.top_level_class(*other, name)? {
                continue;
            }
            if declaring.replace(*other).is_some() {
                return Ok(None);
            }
        }
        Ok(declaring)
    }

    /// The class of the name that the file declares, else the one that it hands on.
    pub(super) fn class_or_forwarded(self, file: FileId, name: Text) -> Res<Option<TypeRef>> {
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
    // port: src/core/symbol-linker.ts#moduleQualifiedType@2c470da39910
    pub(crate) fn module_qualified_type(self, written: &str, name: Text, file: FileId) -> Res<Option<TypeRef>> {
        let Some(qualifier) = qualifier_of(written, self.run.texts.get(name)) else { return Ok(None) };
        let (model, stated) = (self.run.model(), self.run.facts_for(self.run.language_of(file)));
        let own_rules = self.run.ask(self.run.language_of(file)).resolve_import()?.is_some();
        let resolve = |source: Text| if own_rules { self.resolve_import(file, source, Some(name)) } else { self.import_path(source, file) };
        let mut found: Vec<TypeRef> = Vec::new();
        let bound = self.run.texts.find(qualifier);
        for import in self.run.imports_of(file) {
            let source = self.run.text(import.source);
            let Some(bound) = bound.filter(|bound| !import.is_type && !source.contains('/') && self.run.specifiers(import).has(*bound)) else { continue };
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
        // `cup.draw.Draw` after `from league import cup`: the module inside the package is not ported.
        never!(found.is_empty() && own_rules && qualifier.contains('.') && stated.is_some_and(|stated| stated.submodules_are_members == Some(true)), 16290);
        Ok(if found.len() == 1 { Some(found[0]) } else { None })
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
        for other in self.tables.class_files.of(name) {
            let stated = run.analysis(*other).package_name(run.model());
            if stated.is_some_and(|stated| run.text(stated) == package) && self.top_level_class(*other, name)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub(super) fn imports_declared_packages(self, language: Language) -> bool {
        self.run.states(language, |stated| stated.imports_declared_packages)
    }
}

/// What stands before `.name` in the written type, where nothing longer begins or ends there:
/// `(?:^|[^\w.])([A-Za-z_][\w.]*)\.name(?![\w.])`.
fn qualifier_of<'w>(written: &'w str, name: &str) -> Option<&'w str> {
    let in_path = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.';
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
fn names_module(path: &str, name: &str) -> bool {
    let mut segments = path.rsplit('/');
    segments.next().is_some_and(|file| without_ending(file) == name) || segments.next() == Some(name)
}

/// `replace(/\.[^.]+$/, "")`
pub(super) fn without_ending(file: &str) -> &str {
    match file.rfind('.') {
        Some(dot) if dot + 1 < file.len() => &file[..dot],
        _ => file,
    }
}
