//! One typed member of a class: from the type as it is written to the class it means.

use super::hints::{own_member_type, package_written_alias};
use super::lookup::Making;
use super::types::Members;
use crate::basics::names::after_last;
use crate::languages::{namespaced_owner_path, parts_in_directory_of};
use crate::lookup::pick::{path_to, written_path};
use crate::tables::{class_key, declares_types, enclosing_twin, nested_are_members, AliasTrail, Point, TwinAsked, TwinSide, TypeRef};
use crate::{Res, Told};
use link_api::{NumberTable, Run, Text};
use model::{said, says, ClassInfo, FileAnalysis, FileId, Str};

/// A member that a declaration gives the class.
#[derive(Clone, Copy)]
pub(super) struct Member<'m> {
    pub name: Str,
    pub written: Option<&'m str>,
    pub qualifier: Option<Str>,
    /// The path of the namespace that the type is written through, where the plugin states one.
    pub type_path: Option<Str>,
    /// Whether it takes the place of a member that is known by the name.
    pub overwrites: bool,
    pub from: Origin<'m>,
}

/// Where a member is declared.
#[derive(Clone, Copy)]
pub(super) struct Origin<'m> {
    pub declared_in: FileId,
    /// The file whose imports the written type is read against: the one that declares the member.
    pub importer: &'m FileAnalysis,
    /// The class whose body writes the type (a base's, a part's), where that is not the one that gets the member.
    pub declaring: Option<&'m ClassInfo>,
}

/// A class while its members are found.
pub(super) struct Typed<'a, 'r, 'm> {
    pub making: &'a Making<'r, 'm>,
    pub file: &'m FileAnalysis,
    pub class: &'m ClassInfo,
    pub name: Text,
    pub members: NumberTable<Text, crate::tables::PointId>,
}

/// The type of a member before a class is found for it.
struct Read<'r, 'm> {
    /// As it is written, `None` where nothing is. The target of an alias that leads through a package takes the place of what
    /// the member itself writes.
    written: Option<&'r str>,
    importer: &'m FileAnalysis,
    /// The class whose body writes it.
    within: Option<&'m ClassInfo>,
    /// The name in the file that writes it, before an import renames it.
    local: Option<Text>,
    /// The name that a class is looked up by. `None`: the member is injected by its key alone.
    name: Option<Text>,
    /// No alias and no nested class gave the name.
    as_written: bool,
    /// The class that is written through its owner. [`Told::Nothing`]: the path names none.
    owned: Told<TypeRef>,
}

impl<'r, 'm> Typed<'_, 'r, 'm> {
    fn run(&self) -> &'r Run<'m> {
        self.making.run()
    }

    /// The local `add` of `buildMemberTypes`.
    pub(super) fn add(&mut self, made: &mut Members, member: Member<'m>) -> Res<()> {
        let (cx, run) = (self.making.cx, self.run());
        let name = cx.name_key(self.file.language, member.name.into());
        if !member.overwrites && self.members.contains(name) {
            return Ok(());
        }
        let Some(read) = self.read(&member)? else { return Ok(()) };
        let (mut point, packaged) = self.class_of(&read, member.from.declared_in)?;
        point.member = member.name.into();
        point.qualifier = said(member.qualifier).map(Text::from);
        if let Some(name) = read.name {
            self.correct(&mut point, name, &read, member.type_path, packaged)?;
            self.choose_twin(&mut point, name, &read, member.from.declaring)?;
        }
        if let Some(written) = read.written.filter(|written| written.contains('<')) {
            point.written = Some(run.texts.keep(written));
            point.written_in = Some(read.importer.file_path);
        }
        let point = made.points.add(point);
        self.members.set(name, point);
        let heads = run.facts_for(self.file.language).and_then(|stated| stated.nested_classes_are_members).map(|nested| nested.of(run.model()).own_heads);
        let is_head = |head: &str| heads.is_some_and(|heads| heads.of(run.model()).iter().any(|own| run.text(*own) == head));
        if let Some(own) = read.written.and_then(|written| own_member_type(written, is_head)) {
            let owner = cx.twins(self.file.file_path).class_key_in(run, self.class);
            made.own_nested.push(crate::tables::OwnNested { point, file: self.file.file_path, owner, name: run.texts.keep(own) });
        }
        Ok(())
    }

    /// `None` where the declaration states neither a type nor a key.
    fn read(&self, member: &Member<'m>) -> Res<Option<Read<'r, 'm>>> {
        let (making, run, file) = (self.making, self.run(), self.file.file_path);
        let (cx, language) = (making.cx, self.file.language);
        let Origin { declared_in, mut importer, declaring } = member.from;
        let mut written: Option<&'r str> = member.written.filter(|written| !written.is_empty());
        let local = cx.scoped_type_name(written, language);
        let renamed = local.map(|local| making.renamed_type(importer.file_path, local)).transpose()?;
        let mut name = renamed;
        if let Some(alias) = renamed {
            let mut trail = AliasTrail::default();
            let is_class = |name, near| !making.files_named(name, near).is_empty();
            let followed = cx.follow_type_alias(cx.tables.type_aliases.as_ref(), alias, file, is_class, Some(&mut trail))?;
            name = Some(followed);
            // Where the parts of a type are those of its folder, an alias for a type of a package (`type Lineups =
            // squad.Lineup[Kind]`) is read as that type, in the file of the alias: the imports there name the package.
            let at = trail.file.filter(|at| declares_types(run, run.analysis(*at)));
            if let (true, Some(target), Some(at)) = (followed != alias && parts_in_directory_of(run, language), trail.written, at) {
                if let Some(target) = package_written_alias(run.texts.get(target), run.texts.get(followed)) {
                    (written, importer) = (Some(target), run.analysis(at));
                }
            }
        }
        let within = declaring.or((importer.file_path == file).then_some(self.class));
        // `Crew* crew_;` in `Garage`, whose `Garage::Crew` another file declares: the nested class.
        let bare = || run.states_loaded(language, |facts| facts.nested_types_scope_bare);
        let nested = |name| cx.nested_member_type(self.name, name, declared_in, |name| making.files_named(name, file), bare()).unwrap_or(name);
        name = name.map(nested).and_then(Text::said);
        if name.is_none() && !says(member.qualifier) {
            return Ok(None);
        }
        // `Right.Builder`: the class that is nested in the file of `Right`, or none, never a namesake of another file.
        let path = name.map(|name| run.texts.get(name)).filter(|path| path.contains('.') && run.states(language, |stated| stated.owner_path_types));
        let mut owned = Told::Unsaid;
        if let Some(path) = path {
            match making.owned_member_type(path, written, importer.file_path, file)? {
                Some(found) => owned = Told::Is(found),
                // A path of a namespace that no class bears out (`Example.League.Club`) is read by its last name.
                None if namespaced_owner_path(run, language) => {
                    name = run.texts.keep(after_last(path, ".")).said();
                }
                None => owned = Told::Nothing,
            }
        }
        Ok(Some(Read { written, importer, within, local, name, as_written: name == renamed, owned }))
    }

    /// The class that the name means by its path, by the package an import binds or by where it stands, and whether it was the
    /// package.
    fn class_of(&self, read: &Read<'r, 'm>, declared_in: FileId) -> Res<(Point, bool)> {
        let (making, run, file) = (self.making, self.run(), self.file.file_path);
        let mut point = Point::of_type(read.name.unwrap_or(Text::EMPTY), None, Text::EMPTY, self.name);
        point.by_owner = matches!(read.owned, Told::Is(_));
        let Some(name) = read.name else { return Ok((point, false)) };
        let text = run.texts.get(name);
        // `League::Club` where constants are looked up by the scopes around them: the class at that path, or none.
        let path = if text.contains("::") {
            making.cx.lexical_path(text, declared_in, self.file.project_id.into(), making.classes().at)?
        } else {
            let found = read.within.map(|within| making.cx.constant_ref_in(making.classes(), name, read.importer, within.line)).transpose()?;
            Told::or_unsaid(found.flatten())
        };
        let mut packaged = Vec::new();
        if let (Told::Unsaid, Told::Unsaid, Some(written)) = (path, read.owned, read.written) {
            let declares = |file| making.classes().at.has(file, name);
            packaged = making.cx.package_qualified_type(read.importer.file_path, written, name, declares)?.unwrap_or_default();
        }
        point.type_name = match (path, read.owned) {
            (Told::Is(found), _) | (_, Told::Is(found)) => found.name,
            _ => name,
        };
        point.type_file = match (read.owned, path) {
            (Told::Is(found), _) | (Told::Unsaid, Told::Is(found)) => Some(found.file),
            (Told::Nothing, _) | (Told::Unsaid, Told::Nothing) => None,
            (Told::Unsaid, Told::Unsaid) if !packaged.is_empty() => making.closest(name, &making.declared_first(name, &packaged), file)?,
            // The name is read in the file that writes it: the `Kit` of a base is that of its own package.
            (Told::Unsaid, Told::Unsaid) => {
                let line = read.within.map(|within| within.line);
                making.member_type_file(name, file, read.importer.file_path, line, read.local.filter(|_| read.as_written))?
            }
        };
        if point.type_file.is_none() && path == Told::Unsaid && making.classes().files.of(name).is_empty() {
            if let Some(found) = making.in_namespace(text, file)? {
                (point.type_name, point.type_file) = (found.name, Some(found.file));
            }
        }
        Ok((point, !packaged.is_empty()))
    }

    /// Takes back a namesake that the way the type is written rules out, and puts in the one it names.
    fn correct(&self, point: &mut Point, name: Text, read: &Read<'r, 'm>, type_path: Option<Str>, packaged: bool) -> Res<()> {
        let (making, run, file) = (self.making, self.run(), self.file.file_path);
        let importer = read.importer;
        // `kit: Kit` beside `class Club: class Kit(Kit)`, where an import binds `Kit`: that one, not the one that `Club` nests.
        if point.type_file == Some(importer.file_path)
            && making.cx.nested_beside_import(importer.file_path, name)
            && path_to(read.written, run.texts.get(name)).len() == 1
        {
            point.type_file = None;
        }
        // `other::Valve` beside a `Valve` that the file keeps in an anonymous namespace: not that class.
        if let (Some(at), Some(written)) = (point.type_file, read.written) {
            let (class, named) = (making.class(at, point.type_name), run.texts.get(point.type_name));
            let has_class = |name: &str| run.texts.find(name).is_some_and(|name| !making.classes().files.of(name).is_empty());
            if making.cx.declared_in_other_namespace(class, written, named, self.file.language, has_class) {
                point.type_file = making.file_of(point.type_name, file, true, None, None)?.filter(|other| *other != file);
            }
        }
        if point.type_name != name {
            return Ok(());
        }
        // A type that is written through the path of a namespace is the class declared in exactly that one.
        let evidence = || run.facts_for(importer.language).and_then(|stated| stated.class_names_by_evidence);
        if let Some(path) = said(type_path).map(|path| run.text(path)) {
            let separator = evidence().map(|evidence| run.text(evidence.of(run.model()).separator));
            if let Some(separator) = separator.filter(|separator| !separator.is_empty()) {
                let candidates = making.files_named(name, file);
                if !candidates.is_empty() {
                    match making.cx.files_by_type_path(importer.file_path, separator, path, &candidates, 0)[..] {
                        [] => point.type_file = None,
                        [only] => point.type_file = Some(only),
                        _ => {}
                    }
                }
            }
        }
        // One that is written through its package or namespace (`league.Scout`) is the class declared there. A namespace of a
        // library takes no namesake, but a file that the import of the package gave stays.
        if let Some(written) = read.written {
            match making.cx.package_qualified_file(written, name, &|name| Ok(making.files_named(name, file)), importer.file_path)? {
                Told::Is(named) => point.type_file = Some(named),
                Told::Nothing if !packaged => {
                    // Written through a module of the project (`away.Club` after `import "away/club" as away`): what the module
                    // declares, or passes on where the file has no namesake.
                    let module = making.module_of(written, name, importer)?;
                    if module.is_some_and(|module| making.declared(module, name).is_some()) {
                        point.type_file = module;
                    } else if module.is_none() || point.type_file == Some(importer.file_path) {
                        point.type_file = None;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// Of several classes of the name in the project or in the file that was found, the one that is meant.
    fn choose_twin(&self, point: &mut Point, name: Text, read: &Read<'r, 'm>, declaring: Option<&'m ClassInfo>) -> Res<()> {
        let (making, run) = (self.making, self.run());
        let (cx, importer) = (making.cx, read.importer);
        let found = |point: &Point| point.type_file.filter(|_| point.type_name == name);
        // `Outcome<Club>` beside `class Outcome` and `class Outcome<T>`: the class with the written number of type parameters.
        if let Some(at) = found(point) {
            let written_at = (importer.file_path, Some(declaring.unwrap_or(self.class).line));
            if let Some(TypeRef { name, file }) = cx.tables.arity_twins.named(cx, name, at, read.written, Some(written_at)) {
                (point.type_name, point.type_file) = (name, Some(file));
            }
        }
        let key = |file: FileId, twin: u32| class_key(run, &run.analysis(file).classes.of(run.model())[twin as usize]);
        // A bare type in an owner that nests a class of the name, in a file that declares the name twice: the twin that the
        // class of the member reaches, not the one that the file declares last.
        if let Some(at) = found(point).filter(|_| run.states(self.file.language, |stated| stated.enclosing_types_first)) {
            let namesake = || cx.first_class(importer.file_path, self.name);
            let scope = read.within.or_else(namesake).filter(|_| !run.texts.get(name).contains('.'));
            let twin = scope.and_then(|scope| enclosing_twin(cx, (importer, scope.line), name, cx.twins(at)));
            if let Some(twin) = twin {
                point.type_name = key(at, twin);
            }
        }
        // `HomeTable.Entry`, or a bare `Entry` that two objects of the file declare, or one that the function around the class
        // declares.
        if let Some(at) = found(point) {
            // Where a nested class is an attribute of its owner, the plugin spells the one that a class body means by its path.
            let by_path = nested_are_members(run, importer.language);
            let written = written_path(run, read.written, run.texts.get(read.local.unwrap_or(name)));
            let line = read.within.filter(|_| !by_path).map(|within| within.line);
            let asked = TwinAsked {
                imports: run.imports_of(importer.file_path).into(),
                line,
                written: &written,
                name,
                side: TwinSide::Class,
                inherited: None,
                header: None,
            };
            if let Some(twin) = cx.twins(importer.file_path).named_twin(run, asked, cx.twins(at))? {
                point.type_name = key(at, twin);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
