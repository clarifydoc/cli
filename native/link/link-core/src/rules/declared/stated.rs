//! A receiver whose type stands beside the call: written there, read from a check around it, or taken from another file.
use crate::basics::names::before_generics;
use crate::members::owner_path::owner_qualifier;
use crate::tables::TwinSide;
use crate::visible::packages::project_of;
use crate::{Cx, Fit, Link, Place, Point, Res, Site, Told, TypeRef};
use link_api::Text;
use link_shared::is_namespace_path;
use model::{is_space, trim, FileId, SymbolLinkStrategy};

/// Where the type of a receiver is written, whose names it means. The line is known only in the file of the call.
#[derive(Clone, Copy)]
struct WrittenAt {
    file: FileId,
    project: Text,
    line: Option<u32>,
}

/// The class that a written type means so far.
#[derive(Clone, Copy)]
struct Meant {
    name: Text,
    file: Option<FileId>,
    /// An import that renames it, or the path it is written by, says which class it is.
    imported: bool,
    /// A declaration was found by more than the bare name: neither a namesake nor a lone class elsewhere replaces it.
    settled: bool,
}

impl<'m> Cx<'_, 'm> {
    /// The method of the one class of several (`isinstance(x, (Club, Car))`, written `Club|Car`) that declares it. `None` where
    /// another number of them does, or where one of them is no class of the project.
    pub(super) fn through_alternatives(self, site: Site<'m>, place: Place, written: &str, leaf: Text) -> Res<Option<Link>> {
        let (run, language, project) = (self.run, self.run.language_of(site.file), project_of(self.run, site.file));
        let mut hits = Vec::new();
        for alternative in written.split('|').map(trim) {
            let Some(name) = self.receiver_type_name(Some(alternative), language, false).and_then(Text::said) else { return Ok(None) };
            let (name, file) = match self.imported_type_ref(name, site.file, project)? {
                Some(imported) => imported,
                None => {
                    let name = self.dealias(name, site.file, None)?;
                    (name, self.type_file_for(name, site.file, project, name)?)
                }
            };
            let Some(file) = file else { return Ok(None) };
            let class = TypeRef { name: self.declared_type_name(file, name)?, file };
            if self.instance_member(class, leaf, None)?.is_some() {
                hits.push(class);
            }
        }
        let [only] = hits[..] else { return Ok(None) };
        let point = Point::of_type(only.name, Some(only.file), Text::EMPTY, place.consumer);
        self.link_through_point(site, point, leaf, Some(&Fit::of_call(run, site.call)))
    }

    /// The method of the class that the call states for its receiver, or of the one that a container keeps under a key.
    pub(super) fn through_stated_type(self, site: Site<'m>, place: Place, leaf: Text) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let fit = Fit::of_call(run, site.call);
        let qualifier = site.call.receiver_qualifier(model).map(Text::from).and_then(Text::said);
        let written = site.receiver_type.and_then(Text::said);
        // A type that another file writes for the call means what it means there.
        let file = self.caches.calls.receiver_written_in.get().unwrap_or(site.file);
        let at = WrittenAt { file, project: project_of(run, file), line: (file == site.file).then_some(site.line) };
        if let Some(written) = written.filter(|_| qualifier.is_none() && file == site.file) {
            // `if isinstance(x, self.Kit): x.wash()`: the class that the owner nests, before a namesake of its last name.
            match self.member_construction_point(place, written, 0)? {
                Told::Is(held) if held.type_file.is_some() => return self.link_through_point(site, held, leaf, Some(&fit)),
                _ => {}
            }
        }
        let name = self.scoped_type_name(written.map(|written| run.texts.get(written)), run.language_of(site.file)).and_then(Text::said);
        let (name, file) = match name.zip(written) {
            Some((name, written)) => {
                let Some(meant) = self.stated_class(site, place, run.texts.get(written), name, at)? else { return Ok(None) };
                (meant.name, meant.file)
            }
            None if qualifier.is_none() => return Ok(None),
            None => (Text::EMPTY, None),
        };
        let point = Point { qualifier, ..Point::of_type(name, file, Text::EMPTY, place.consumer) };
        let link = self.link_through_point(site, point, leaf, Some(&fit))?;
        // The path of a type names a class, it injects nothing.
        Ok(link.map(|link| match link.strategy {
            SymbolLinkStrategy::Injection if name != Text::EMPTY && self.calls_by_path(site) => link.by(SymbolLinkStrategy::ClassName),
            _ => link,
        }))
    }

    /// The class `name` of the type `stated`, under the name that its own file declares, and the file where it is known. `None`
    /// where what is written speaks against every class that the name could reach.
    fn stated_class(self, site: Site<'m>, place: Place, stated: &str, name: Text, at: WrittenAt) -> Res<Option<Meant>> {
        let run = self.run;
        let trimmed = trim(stated);
        let path = trimmed.strip_prefix("::").unwrap_or(trimmed);
        let Some(meant) = self.named_class(place, stated, name, at)? else { return Ok(None) };
        let Some(meant) = self.behind_namespace(meant, path, at)? else { return Ok(None) };
        let Some(meant) = self.in_written_package(site, meant, path, at)? else { return Ok(None) };
        let Some(file) = meant.file else { return Ok(Some(meant)) };
        let class = TypeRef { name: meant.name, file };
        // A path (`Garage::park()`) names its type by what is in scope, never by a namesake or a lone declaration elsewhere.
        if !meant.imported && self.calls_by_path(site) && !self.path_call_in_scope(site.file, site.receiver_type, class)? {
            return Ok(None);
        }
        if site.call.receiver_untyped(run.model()).is_some() && !self.nearer_type_in_scope(site.file, stated, class)? {
            return Ok(None);
        }
        let mut name = self.declared_type_name(file, meant.name)?;
        if let Some(twin) = self.arity_twin(at.file, at.line, Some(stated), file, name) {
            return Ok(Some(Meant { name: twin.name, file: Some(twin.file), ..meant }));
        }
        if !meant.settled {
            let twin = self.lexical_twin_key((site.file, site.line), run.texts.keep(trimmed), TypeRef { name, file }, TwinSide::Class)?;
            name = twin.unwrap_or(name);
        }
        if path.is_empty() {
            return Ok(Some(Meant { name, ..meant }));
        }
        let head = path.split('[').next();
        let name = self.twin_name_as_written((at.file, at.line), head, TypeRef { name, file }, name, None)?;
        Ok(Some(Meant { name, ..meant }))
    }

    /// The class by what the file says of its name: the owner it is written behind, an import that renames it, an alias, a barrel
    /// that hands it on, the class around the caller. Without a file where the name alone is known.
    fn named_class(self, place: Place, stated: &str, name: Text, at: WrittenAt) -> Res<Option<Meant>> {
        let run = self.run;
        let name = self.unowned_path_leaf(name, at.file, Some(at.project))?;
        let mut by_path = None;
        if self.written_through_owner(run.language_of(at.file), run.texts.get(name)) {
            // The package that it is written with holds it, or nothing does.
            by_path = self.owner_path_type(run.texts.get(name), at.file, Some(at.project), Some(stated))?;
            if by_path.is_none() && !owner_qualifier(Some(stated), run.texts.get(name)).is_empty() {
                return Ok(None);
            }
        }
        let imported = match by_path {
            Some(class) => Some((class.name, Some(class.file))),
            None => match self.path_type_ref(stated, name, at.file, at.line)? {
                Told::Is(file) => Some((name, Some(file))),
                Told::Nothing => return Ok(None),
                Told::Unsaid => match self.through_imported_module(stated, at.file)? {
                    Told::Is(class) => Some((class.name, Some(class.file))),
                    Told::Nothing => return Ok(None),
                    Told::Unsaid => self.imported_type_ref(name, at.file, at.project)?,
                },
            },
        };
        if let Some((name, file)) = imported {
            return Ok(Some(Meant { name, file, imported: true, settled: true }));
        }
        let through_alias = match self.aliased_written_type(name, at.file, at.project, None)? {
            Told::Is(class) => Some(class),
            Told::Nothing => return Ok(None),
            Told::Unsaid => None,
        };
        let name = match through_alias {
            Some(class) => class.name,
            None => self.dealias(name, at.file, None)?,
        };
        let mut near = self.reexported_type(name, at.file)?;
        if near.is_none() {
            near = self.nested_type_ref(place.consumer, name, at.file, false)?.map(|nested| nested.class);
        }
        if near.is_none() {
            near = self.constant_ref_at(name, at.file, at.line)?;
        }
        // The file of an alias stays, whatever class of its name is nearer.
        let direct = through_alias.or(near);
        Ok(Some(Meant { name: near.map_or(name, |near| near.name), file: direct.map(|class| class.file), imported: false, settled: direct.is_some() }))
    }

    /// The same with the declaration in the namespace that the type is written through (`league::Table`), whichever namesake the
    /// bare name reaches as well. The name alone decides where no declaration bears the path out.
    fn behind_namespace(self, meant: Meant, path: &str, at: WrittenAt) -> Res<Option<Meant>> {
        let run = self.run;
        let is_path = !path.is_empty() && path != run.texts.get(meant.name) && is_namespace_path(path);
        let mut found = meant;
        if !meant.settled {
            match if is_path { self.namespaced_type_ref(path, at.file, None)? } else { Told::Unsaid } {
                Told::Is(class) => (found.file, found.settled) = (Some(class.file), true),
                Told::Nothing => return Ok(None),
                Told::Unsaid => found.file = self.type_file_for(meant.name, at.file, at.project, meant.name)?,
            }
        }
        if found.file.is_none() && is_path {
            // A language that names a class by its whole path declares it under that name, which the bare one does not find.
            let whole = run.texts.keep(path);
            if let Some(file) = self.type_file_for(whole, at.file, at.project, whole)? {
                (found.name, found.file) = (whole, Some(file));
            }
        }
        Ok(Some(found))
    }

    /// The same with the declaration in the package that the type is written through. `None` for the type of a library, which is
    /// no namesake that the project has of its last name.
    fn in_written_package(self, site: Site<'m>, meant: Meant, path: &str, at: WrittenAt) -> Res<Option<Meant>> {
        if path.is_empty() {
            return Ok(Some(meant));
        }
        let run = self.run;
        if !meant.settled && self.written_through_library_package(path, meant.name, at.file)? {
            return Ok(None);
        }
        let named = self.package_qualified_file(path, meant.name, &|name| self.nameable_class_files(name, at.file), at.file)?;
        if let Told::Is(file) = named {
            return Ok(Some(Meant { file: Some(file), ..meant }));
        }
        if !meant.settled {
            if let Some(class) = self.package_type_ref(run.texts.keep(path), meant.name, at.file, 0)? {
                return Ok(Some(Meant { file: Some(class.file), ..meant }));
            }
        }
        if named != Told::Nothing {
            return Ok(Some(meant));
        }
        let Some(file) = meant.file else { return Ok(None) };
        // A library's package (`org.example.gear.Kit` beside `import com.example.league.Kit`): not the namesake of an import.
        let declared = site.call.receiver_declared(run.model()).and_then(|declared| declared.of(run.model()).path);
        let head = trim(path.split(['<', '[']).next().unwrap_or(""));
        let is_declared = declared.is_some_and(|declared| run.text(declared) == head);
        Ok(if is_declared && self.declared_namesake(site, file, false)? { None } else { Some(meant) })
    }

    /// Whether the type that a nearer binding writes as a path (`let club: rally::Club`) reaches the class, as the path of a call
    /// does. A bare name is not judged here, nor any type of a language without that rule.
    // port: src/core/symbol-linker.ts#nearerTypeInScope@9e4896866afd
    pub(super) fn nearer_type_in_scope(self, file: FileId, stated: &str, class: TypeRef) -> Res<bool> {
        let behind_marks = stated.trim_start_matches(|c| matches!(c, '&' | '*') || is_space(c));
        let written = trim(before_generics(behind_marks));
        match self.scope_rule(file) {
            Some((_, separator)) if written.contains(separator) => self.path_call_in_scope(file, Some(self.run.texts.keep(written)), class),
            _ => Ok(true),
        }
    }
}
