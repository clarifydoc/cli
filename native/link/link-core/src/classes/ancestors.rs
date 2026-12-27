//! The member that a call on a class runs: its own, one of a part of it, one that is mixed in or embedded, or that of a base.

use super::declaration::namespace_text;
use super::{Hit, MemberSide};
use crate::basics::limits::MAX_BASE_DEPTH;
use crate::basics::names::after_last;
use crate::context::Told;
use crate::languages::{imports_share_scope, namespaced_owner_path, types_span_files};
use crate::shape::ends_at;
use crate::tables::{bare_class_name, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Res, SymbolDef};
use link_api::{NumberTable, Text};
use link_shared::written::is_capitalized;
use model::{ClassInfoKind, ClassInfoMixins, ClassInfoMixinsKind, FileId, Language};

/// The classes that a walk along ancestors has passed.
pub(crate) type Seen = NumberTable<TypeRef, ()>;

/// Counts the class to those that have been asked. Whether it is the first time.
pub(crate) fn is_new(seen: &mut Seen, class: TypeRef) -> bool {
    let before = seen.len();
    seen.set(class, ());
    seen.len() > before
}

/// What a walk along the ancestors of a class looks for.
#[derive(Clone, Copy)]
pub(crate) struct MemberWalk<'w> {
    pub method: Text,
    /// The file of the call: where the parts of a class each define the member, its own is the one it runs.
    pub near: Option<FileId>,
    pub side: MemberSide,
    /// With [`MemberSide::Class`] only the members of the class object itself count, else only those of an instance.
    pub class_level: bool,
    /// Behind the superclass come the interfaces too, each with its own ancestors.
    pub through_implements: bool,
    /// The declaration does not count as the answer, and the walk goes on past it.
    pub unusable: Option<&'w dyn Fn(FileId, Text) -> Res<bool>>,
}

impl MemberWalk<'_> {
    pub(crate) fn of(method: Text, near: Option<FileId>, side: MemberSide, class_level: bool) -> Self {
        MemberWalk { method, near, side, class_level, through_implements: false, unusable: None }
    }

    /// The walk for the member of a module, whose methods are those of an instance on whatever takes it in.
    fn in_module(self, method: Text) -> Self {
        MemberWalk { method, near: None, side: MemberSide::Instance, class_level: false, through_implements: false, ..self }
    }

    /// Whether the definition is on the side that is asked for. An instance never reaches a member of the class object.
    fn counts(&self, def: &SymbolDef) -> bool {
        !self.class_level || if self.side == MemberSide::Class { def.has(SymbolDef::CLASS_LEVEL) } else { def.reaches_instance() }
    }
}

impl<'m> Cx<'_, 'm> {
    /// Whether a type is named through its owner (`Right.Builder`) in a language where that is a path of types.
    // port: src/core/symbol-linker.ts#writtenThroughOwner@029f44557a0d
    pub(crate) fn written_through_owner(self, language: Language, written: &str) -> bool {
        written.contains('.') && is_capitalized(written) && self.run.states(language, |stated| stated.owner_path_types)
    }

    /// The name the file declares the class under that the path `written` leads to (`Club` for `League::Club` in
    /// `module League`), else the written one.
    // port: src/core/symbol-linker.ts#declaredTypeName@c443aa8eb5b6
    pub(crate) fn declared_type_name(self, file: FileId, written: Text) -> Res<Text> {
        let (run, texts) = (self.run, &self.run.texts);
        let (language, text) = (run.language_of(file), texts.get(written));
        if self.written_through_owner(language, text) {
            return Ok(match self.owner_path_type(text, file, None, None)? {
                Some(found) => found.name,
                None if namespaced_owner_path(run, language) => texts.keep(after_last(text, ".")),
                None => written,
            });
        }
        if !text.contains("::") || self.tables.class_at.has(file, written) {
            return Ok(written);
        }
        let path = text.strip_prefix("::").unwrap_or(text);
        let (within, leaf) = path.rsplit_once("::").unwrap_or(("", path));
        // A name that nobody has kept is that of no class.
        let Some(leaf) = texts.find(leaf) else { return Ok(written) };
        // `LeagueCore::Valve`, where the file declares `Valve` in the namespace `LeagueCore`.
        let namespace = namespace_text(run, self.class_info(TypeRef { name: leaf, file }));
        if !within.is_empty() && !namespace.is_empty() && ends_at(namespace, within, "::") {
            return Ok(leaf);
        }
        let (paths, mut found) = (self.type_paths()?, None);
        for ending in self.paths_ending_in(leaf)?.filter(|ending| ends_at(texts.get(*ending), path, "::")) {
            for declared in paths.get(ending).into_iter().flatten().filter(|declared| declared.file == file) {
                if *found.get_or_insert(declared.name) != declared.name {
                    return Ok(written);
                }
            }
        }
        Ok(found.unwrap_or(written))
    }

    /// The member that a name means on an instance of the class: its own, else that of a base. `near` is the file that asks,
    /// where that decides between classes of one name. A call on the class itself, or one whose side is still to be found,
    /// asks `find_method_in_class`.
    pub(crate) fn instance_member(self, class: TypeRef, name: Text, near: Option<FileId>) -> Res<Option<Hit>> {
        self.find_method_in_class(class.name, class.file, name, near, MemberSide::Instance, false)
    }

    /// The method that a call on an instance of the class, or on the class itself, runs. Of several bases the order of the
    /// language decides. A property that no call means is the answer only where nothing else bears the name.
    // port: src/core/symbol-linker.ts#findMethodInClass@3da5c4565623
    pub(crate) fn find_method_in_class(
        self,
        class: Text,
        file: FileId,
        method: Text,
        near: Option<FileId>,
        side: MemberSide,
        class_level: bool,
    ) -> Res<Option<Hit>> {
        let class = TypeRef { name: class, file };
        let several = self.run.states(self.run.language_of(file), |stated| stated.multiple_inheritance);
        if several && self.class_info(class).is_some_and(|class| !class.implements.is_empty()) {
            if let Some(order) = self.method_resolution_order(class, &mut Vec::new())? {
                for class in order {
                    if let Some(def) = self.member_symbol(class, method)? {
                        return Ok(Some(Hit::of(class.file, def)));
                    }
                }
                return Ok(None);
            }
        }
        let asked = MemberWalk::of(method, near, side, class_level);
        let Some(hit) = self.method_along_ancestors(class, asked, &mut Seen::default())? else { return Ok(None) };
        if !self.no_call_reaches(hit.file, hit.symbol, near)? {
            return Ok(Some(hit));
        }
        let unusable = |file, symbol| self.no_call_reaches(file, symbol, near);
        let past = MemberWalk { unusable: Some(&unusable), ..asked };
        Ok(self.method_along_ancestors(class, past, &mut Seen::default())?.or(Some(hit)))
    }

    /// Whether no call means the member, since it is a property that holds no function. A caller in another language may read
    /// one by a call: that is the file `caller`, else the one of the call that is resolved.
    // port: src/core/symbol-linker.ts#noCallReaches@825f7ca7cdda
    pub(crate) fn no_call_reaches(self, file: FileId, symbol: Text, caller: Option<FileId>) -> Res<bool> {
        Ok(self.symbol_in(file, symbol)?.is_some_and(|def| self.holds_no_function(def, file, caller)))
    }

    /// [`no_call_reaches`](Self::no_call_reaches), where the definition is known.
    pub(crate) fn holds_no_function(self, def: &SymbolDef, file: FileId, caller: Option<FileId>) -> bool {
        let caller = || caller.or_else(|| self.caches.calls.call_at.get().map(|at| at.file));
        def.uncallable() && caller().is_none_or(|caller| self.run.language_of(caller) == self.run.language_of(file))
    }

    /// The member of the class or of the nearest ancestor that has it, in the order of the language: the modules that the class
    /// puts before itself, the last written first, the class, the modules that it includes, then its base. The modules that
    /// extend it add to the class object alone. `seen` are the classes that are not asked again, and takes those asked here.
    // port: src/core/symbol-linker.ts#methodAlongAncestors@50d592ed35ad
    pub(crate) fn method_along_ancestors(self, class: TypeRef, asked: MemberWalk, seen: &mut Seen) -> Res<Option<Hit>> {
        let mut at = class;
        for depth in 0..MAX_BASE_DEPTH {
            // A constant path (`League::Club`) means the class as its file declares it.
            at.name = self.declared_type_name(at.file, at.name)?;
            if !is_new(seen, at) {
                return Ok(None);
            }
            match self.method_at(at, (depth > 0).then_some(class), asked, seen)? {
                Told::Is(hit) => return Ok(Some(hit)),
                Told::Nothing => return Ok(None),
                Told::Unsaid => {}
            }
            let base = self.next_ancestor(at)?;
            if asked.through_implements {
                let above = match base {
                    Some(base) => self.method_along_ancestors(base, asked, seen)?,
                    None => None,
                };
                return above.map_or_else(|| self.method_of_interfaces(at, asked, seen), |hit| Ok(Some(hit)));
            }
            let Some(base) = base else { return Ok(None) };
            at = base;
        }
        Ok(None)
    }

    /// The member that the class has without its base. `below` is the class that the walk began at, where this one is above it.
    fn method_at(self, class: TypeRef, below: Option<TypeRef>, asked: MemberWalk, seen: &mut Seen) -> Res<Told<Hit>> {
        let run = self.run;
        let mixins = self.class_info(class).and_then(|class| class.mixins(run.model())).unwrap_or_default().of(run.model());
        if asked.side == MemberSide::Instance {
            if let Some(hit) = self.method_of_mixins(class, mixins, ClassInfoMixinsKind::Prepend, asked, seen)? {
                return Ok(Told::Is(hit));
            }
        }
        if let Some(def) = self.member_symbol(class, asked.method)?.filter(|def| asked.counts(def)) {
            let unusable = asked.unusable.map_or(Ok(false), |unusable| unusable(class.file, def.name))?;
            if !unusable {
                // The accessor of a property of a base (`Count` → `GetCount`) runs as the class at the start overrides it.
                let accessor = below.map_or(Ok(None), |below| self.accessor_override(def.name, asked.method, below, asked.near))?;
                return Ok(Told::Is(accessor.unwrap_or(Hit::of(class.file, def))));
            }
        }
        if !(asked.class_level && asked.side == MemberSide::Class) {
            if let Some(beside) = self.method_beside_class(class, asked.method, asked.near)? {
                if asked.unusable.is_none() || !self.no_call_reaches(beside.file, beside.symbol, asked.near)? {
                    return Ok(Told::Is(beside));
                }
            }
            if let Some(hit) = self.out_of_line_member(class, asked.method)? {
                return Ok(Told::Is(hit));
            }
        }
        let promoted = self.promoted_method(class, asked.method, seen)?;
        if promoted != Told::Unsaid {
            return Ok(promoted);
        }
        let embedded = self.embedded_interface_method(class, asked.method, seen)?;
        if embedded != Told::Unsaid {
            return Ok(embedded);
        }
        let taken = if asked.side == MemberSide::Instance { ClassInfoMixinsKind::Include } else { ClassInfoMixinsKind::Extend };
        let mixed = match self.method_of_mixins(class, mixins, taken, asked, seen)? {
            None if asked.side == MemberSide::Class => self.method_of_includer_extensions(class, mixins, asked, seen)?,
            mixed => mixed,
        };
        Ok(mixed.map_or(Told::Unsaid, Told::Is))
    }

    /// The member that a file defines outside the body of the class. Only where a file sees what it includes is one written so.
    fn out_of_line_member(self, class: TypeRef, method: Text) -> Res<Option<Hit>> {
        let (run, language) = (self.run, self.run.language_of(class.file));
        if !types_span_files(run, language) || !imports_share_scope(run, language) {
            return Ok(None);
        }
        match self.out_of_line_namespace_member(class, method)? {
            Some(hit) => Ok(Some(hit)),
            None => self.nested_out_of_line_member(class, method),
        }
    }

    /// The member of the modules that the class takes in this way, the last written first, each with its own modules.
    fn method_of_mixins(self, class: TypeRef, mixins: &[ClassInfoMixins], kind: ClassInfoMixinsKind, asked: MemberWalk, seen: &mut Seen) -> Res<Option<Hit>> {
        for mixin in mixins.iter().rev().filter(|mixin| mixin.kind == kind) {
            let Some(method) = self.mixin_method_name(mixin, asked.method) else { continue };
            let name = Text::from(mixin.name);
            let hit = if mixin.injected_only.is_some() {
                // A module that is used hands over only what it defines for its users; what it takes in itself stays its own.
                self.injected_in(name, class.file, method)?
            } else {
                match self.file_of_supertype(self.run.texts.get(name), class.file, self.class_of(class), Some(name))? {
                    Some(file) => self.method_along_ancestors(TypeRef { name, file }, asked.in_module(method), seen)?,
                    None => None,
                }
            };
            if hit.is_some() {
                return Ok(hit);
            }
        }
        Ok(None)
    }

    /// The member of a module by which an included one extends the class object of its includers (the `ClassMethods` of a Rails
    /// concern).
    fn method_of_includer_extensions(self, class: TypeRef, mixins: &[ClassInfoMixins], asked: MemberWalk, seen: &mut Seen) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        for mixin in mixins.iter().rev().filter(|mixin| mixin.kind == ClassInfoMixinsKind::Include) {
            let name = Text::from(mixin.name);
            let Some(file) = self.locate_class(name, class.file, project_of(run, class.file))? else { continue };
            let module = self.class_info(TypeRef { name: self.declared_type_name(file, name)?, file });
            for written in module.and_then(|module| module.includer_extends(model)).unwrap_or_default().of(model) {
                let name = Text::from(*written);
                let Some(file) = self.locate_class(name, file, project_of(run, file))? else { continue };
                let hit = self.method_along_ancestors(TypeRef { name, file }, asked.in_module(asked.method), seen)?;
                if hit.is_some() {
                    return Ok(hit);
                }
            }
        }
        Ok(None)
    }

    /// The class that the class extends. An interface of its name (`Contracts\Repository` beside the abstract `Repository`) is
    /// no candidate where the name alone leaves it open.
    fn next_ancestor(self, class: TypeRef) -> Res<Option<TypeRef>> {
        let texts = &self.run.texts;
        let stated = self.stated_base(class.name, class.file)?.known().map(|stated| texts.get(stated));
        let written = match stated {
            Some(stated) => bare_class_name(stated),
            None => self.base_of_split_type(class)?.map_or("", |base| bare_class_name(texts.get(base))),
        };
        if written.is_empty() {
            return Ok(None);
        }
        if let Some(stated) = stated {
            match self.class_by_path(stated, class.file, Some(class.name))? {
                Told::Is(nested) => return Ok(Some(nested)),
                Told::Nothing => return Ok(None),
                Told::Unsaid => {}
            }
        }
        let from_interface = self.class_info(class).is_some_and(|class| class.kind == Some(ClassInfoKind::Interface));
        let or_else = |base| self.only_concrete(base, from_interface, class.file, false);
        self.locate_base(class.name, class.file, stated, texts.keep(written), Some(&or_else))
    }

    /// The member of the interfaces that the parts of the class state, each with its own ancestors.
    fn method_of_interfaces(self, class: TypeRef, asked: MemberWalk, seen: &mut Seen) -> Res<Option<Hit>> {
        let (texts, model) = (&self.run.texts, self.run.model());
        let mut stated: Vec<Text> = Vec::new();
        for part in self.type_parts_here(class.file, class.name)?.iter() {
            for written in part.of(model).implements.of(model) {
                crate::groups::add_once(&mut stated, Text::from(*written));
            }
        }
        for written in stated.into_iter().map(|written| texts.get(written)) {
            let base = match self.written_supertype(written, class.file, self.class_of(class))? {
                Told::Is(found) => Some(found),
                Told::Nothing => None,
                Told::Unsaid => self.locate_base(class.name, class.file, Some(written), texts.keep(bare_class_name(written)), None)?,
            };
            let Some(base) = base else { continue };
            let hit = self.method_along_ancestors(base, asked, seen)?;
            if hit.is_some() {
                return Ok(hit);
            }
        }
        Ok(None)
    }

    /// Whether the class, a base of it or a module mixed into one is of a name that the project does not declare.
    // port: src/core/symbol-linker.ts#unseenAncestor@8c1204f54f5a
    pub(crate) fn unseen_ancestor(self, class: Text, file: FileId) -> Res<bool> {
        self.has_unseen_above(TypeRef { name: class, file }, &mut Seen::default())
    }

    fn has_unseen_above(self, at: TypeRef, seen: &mut Seen) -> Res<bool> {
        let model = self.run.model();
        if seen.len() > MAX_BASE_DEPTH * 4 || !is_new(seen, at) {
            return Ok(false);
        }
        let Some(own) = self.class_of(at) else { return Ok(false) };
        let class = own.of(model);
        let mixins = class.mixins(model).unwrap_or_default().of(model);
        let mixed = mixins.iter().filter(|mixin| mixin.kind != ClassInfoMixinsKind::Extend && mixin.injected_only.is_none());
        for written in class.extends.into_iter().chain(mixed.map(|mixin| mixin.name)).map(|written| self.run.text(written)) {
            let bare = bare_class_name(written);
            if bare.is_empty() {
                continue;
            }
            let bare = self.run.texts.keep(bare);
            let Some(file) = self.file_of_supertype(written, at.file, Some(own), Some(bare))? else { return Ok(true) };
            if self.has_unseen_above(TypeRef { name: self.declared_type_name(file, bare)?, file }, seen)? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
