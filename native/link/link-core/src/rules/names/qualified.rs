//! What the package or the path in front of a type says of the class that it means.

use crate::basics::names::after_last;
use crate::languages::{package_scoped, same_type_space, types_span_files};
use crate::members::qualified::qualifiers_of;
use crate::visible::project_of;
use crate::{Cx, Res, Site, Told, TypeRef};
use link_api::Text;
use link_shared::dir_of;
use model::{FileId, ImportInfo};

impl<'m> Cx<'_, 'm> {
    /// The class of a type that is written with its package (`*entity.Album`, `entity.Label`), where the name alone is several
    /// classes: the one in the folder of that name which the declaring file imports. Of several folders of the name it is the
    /// one whose path ends the most like the import. Of a type over several files of the package it is the richest
    /// declaration.
    // port: src/core/symbol-linker.ts#qualifiedTypeRef@59506883b5d6
    pub(crate) fn qualified_type_ref(self, written: Text, type_name: Text, declared_in: FileId) -> Res<Option<TypeRef>> {
        let run = self.run;
        if let Some(class) = self.package_type_ref(written, type_name, declared_in, 0)? {
            return Ok(Some(class));
        }
        let is_package = |qualifier: &&str| !qualifier.contains('.') && qualifier.starts_with(|first: char| first.is_ascii_lowercase() || first == '_');
        let Some(package) = qualifiers_of(run.texts.get(written), run.texts.get(type_name)).find(is_package) else { return Ok(None) };
        // An import names the package by the end of its path, or by the alias that it binds it to
        // (`leagueprov "example.com/league/prov"`): the folder then goes by the end of the path.
        let binds = types_span_files(run, run.language_of(declared_in)).then(|| run.texts.find(package)).flatten();
        let names_it =
            |import: &&ImportInfo| after_last(run.text(import.source), "/") == package || binds.is_some_and(|package| run.specifiers(import).has(package));
        // A package that the rule of the language places outside the project is none of its folders, whatever its path ends in.
        let packages = package_scoped(run, run.language_of(declared_in));
        let mut sources: Vec<&str> = Vec::new();
        for import in run.imports_of(declared_in).iter().filter(names_it) {
            let source = run.text(import.source);
            if !packages || self.tables.import_directory.exact(self, source, declared_in)? != Told::Nothing {
                sources.push(source);
            }
        }
        if sources.is_empty() {
            return Ok(None);
        }
        // Only the family of languages of the declaring file names a package by its folder: the folder of a generated client in
        // another language is none.
        let dir = |file: FileId| dir_of(run.path(file));
        let is_named = |name: &str| name == package || sources.iter().any(|source| after_last(source, "/") == name);
        let in_folder = |file: &FileId| is_named(after_last(dir(*file), "/")) && same_type_space(run, declared_in, *file);
        let ends_alike = |file: FileId| {
            let alike = |source: &&str| dir(file).rsplit('/').zip(source.rsplit('/')).take_while(|(dir, source)| dir == source).count();
            sources.iter().map(alike).max().unwrap_or(0)
        };
        let folders: Vec<(FileId, usize)> =
            self.tables.class_files.of(type_name).iter().copied().filter(in_folder).map(|file| (file, ends_alike(file))).collect();
        let deepest = folders.iter().map(|(_, alike)| *alike).max();
        let files: Vec<FileId> = folders.iter().filter(|(_, alike)| Some(*alike) == deepest).map(|(file, _)| *file).collect();
        let Some(near) = files.first() else { return Ok(None) };
        let picked = self.pick_definition(type_name, &files, *near, &self.tables.class_at, None)?;
        Ok(picked.map(|file| TypeRef { name: type_name, file }))
    }

    /// Whether the file holds only a namesake of the type that the head of the receiver is declared with: a class of its last
    /// name, where the type is written through a package in which no class of the project of that name is. A path through a
    /// class or an alias of the project (`Rack.Net`, where a base of `Rack` nests `Net`) may still be the project's and says
    /// nothing. `by_receiver`: the file was found by the name of the receiver itself, which the declared type overrules
    /// whatever it is called.
    // port: src/core/symbol-linker.ts#declaredNamesake@81b7978d5cc3
    pub(crate) fn declared_namesake(self, site: Site<'m>, file: FileId, by_receiver: bool) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let declared = site.call.receiver_declared(model).and_then(|declared| declared.of(model).path);
        let Some(path) = declared.map(|path| run.text(path)) else { return Ok(false) };
        let name = run.texts.keep(after_last(path, "."));
        if !by_receiver && self.class_parts_named(file).of(name).next().is_none() {
            return Ok(false);
        }
        let of_project = |part: &str| {
            let part = run.texts.keep(part);
            self.tables.class_catalog.get(part).is_some() || self.is_alias_name(part)
        };
        let owners = path.rsplit_once('.').map(|(owners, _)| owners);
        if owners.is_some_and(|owners| owners.split('.').any(of_project)) {
            return Ok(false);
        }
        self.qualified_elsewhere(file, path, name, site.file)
    }

    /// Whether the class of a file with a package is written through a qualifier that is none of the project: neither a
    /// namespace, nor a class around it, nor an alias. `System.IO.File` is not `League.File`.
    // port: src/core/symbol-linker.ts#qualifiedElsewhere@eb9d7f5557a2
    pub(crate) fn qualified_elsewhere(self, file: FileId, written: &str, name: Text, from: FileId) -> Res<bool> {
        if self.package_or_namespace_of(file).is_empty() {
            return Ok(false);
        }
        Ok(self.package_qualified_file(written, name, &|name| self.nameable_class_files(name, from), from)? == Told::Nothing)
    }

    /// Whether the call is in scope of the type that the part in the file belongs to: a method that stands in a part of its own
    /// file is one of the type which the declaration names, so the scope is that of a declaration in the same sub-project.
    // port: src/core/symbol-linker.ts#declarationInScope@14142049e3be
    pub(crate) fn declaration_in_scope(self, file: FileId, receiver_type: Option<Text>, class: TypeRef) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        if self.class_info(class).is_none_or(|part| part.extension.is_none()) {
            return Ok(false);
        }
        let written = receiver_type.map_or("", |written| run.texts.get(written));
        for &other in self.tables.class_files.of(class.name) {
            if other == class.file || project_of(run, other) != project_of(run, class.file) {
                continue;
            }
            let declaration = TypeRef { file: other, ..class };
            let declares = self.class_info(declaration).is_some_and(|own| own.extension.is_none() && own.file_local(model).is_none());
            if declares && self.path_in_scope(file, written, declaration)? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
