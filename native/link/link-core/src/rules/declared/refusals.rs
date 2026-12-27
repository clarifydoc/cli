//! Whether the type of a receiver speaks against the member that a guess by its name has picked.

use super::library_types::{MAX_INITIALIZER_DEPTH, MAX_RECEIVER_CHAIN, SELF_HEADS};
use crate::basics::names::{before_last_point, last_step};
use crate::calls::{Chain, Initializer};
use crate::classes::MemberSide;
use crate::lookup::constants::lexical_path_of;
use crate::{Cx, Place, Point, Res, Segment, Site, TypeRef};
use js_regex::js_regex;
use link_api::Text;
use link_shared::written::is_word;
use model::{ClassInfoKind, FileId, FunctionInfo, FunctionInfoLocalTypes, Id, Language, ManifestFactsHas};

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the type of the receiver, where the walk over the types can find it, refuses a member that a guess by the name
    /// has picked. The type is what the strategy of the declared type reads: a local typed by the call that gives its value,
    /// each step of a chain by the fields and the methods declared for it. Where that is a type of the project which does not
    /// have the member, with all that it descends from and mixes in, the call is on a value of that type and another class's
    /// member of the name is chance (`season_ticket.player_id` is its column, never `Contract.player_id`). An extension is
    /// called on a type that does not declare it, so no type refuses one.
    // port: src/core/symbol-linker.ts#receiverTypeRefuses@13ce0d91580e
    pub(crate) fn receiver_type_refuses(self, site: Site<'m>, leaf: Text, target: (FileId, Text)) -> Res<bool> {
        let (model, language) = (self.run.model(), self.run.language_of(site.file));
        if self.tables.extension_methods.contains(target) {
            return Ok(false);
        }
        if self.library_value_refuses(site, target)? {
            return Ok(true);
        }
        // A type that the call states itself is read by the veto of the unique name, as it is written.
        let is_said = |text: Option<Text>| text.and_then(Text::said).is_some();
        if is_said(site.receiver_type) || is_said(site.call.receiver_qualifier(model).map(Text::from)) || self.receiver_cut_name(site) {
            return Ok(false);
        }
        let Some(receiver) = self.call_receiver(site, language)? else { return Ok(false) };
        let Some(head) = receiver.first().copied() else { return Ok(false) };
        if receiver.len() > MAX_RECEIVER_CHAIN + 1 || head.ctor || head.call {
            return Ok(false);
        }
        let place = self.place_of(site);
        let caller = self.find_enclosing_callable(site, site.symbol)?;
        if !self.binds_head(site, place, caller, &receiver)? {
            return Ok(false);
        }
        if let Some(caller) = caller {
            if receiver.len() == 1 && self.is_entered_from_library(site, place, caller, head.name)? {
                return Ok(true);
            }
        }
        let hides_param = || caller.is_some_and(|caller| caller.of(model).params.of(model).iter().any(|param| param.name == head.name));
        if site.call.receiver_untyped(model).is_some() || site.call.bound_locally(model).is_some() && hides_param() {
            return Ok(false);
        }
        let receiver = if site.receiver_cut(model).is_none() {
            receiver
        } else {
            match self.cut_field(place, &receiver)? {
                CutField::Unrelated => return Ok(false),
                CutField::Library => return Ok(true),
                CutField::Of(receiver) => receiver,
            }
        };
        match self.chain_point(place, &receiver, 0, false, None, None)? {
            Some(point) => self.point_refuses(site, point, leaf, target),
            None => Ok(false),
        }
    }

    /// Whether the callable itself says what the head is: one of its locals or parameters, a step from its own object on
    /// (`this.club.x`) or, where a name spells the receiver from its head, a typed field of the caller's class or a binding of
    /// the module. Where a name keeps only its last steps, a field of that name is not the receiver at all.
    fn binds_head(self, site: Site<'m>, place: Place, caller: Option<Id<FunctionInfo>>, receiver: &[Segment]) -> Res<bool> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(site.file));
        let head = receiver[0].name;
        if SELF_HEADS.contains(&run.texts.get(head)) {
            return Ok(receiver.len() >= 2);
        }
        if let Some(caller) = caller {
            let is_param = || caller.of(model).params.of(model).iter().any(|param| self.same_name(language, param.name.into(), head));
            if self.caller_locals(site, caller).any(|local| self.same_name(language, local.name.into(), head)) || is_param() {
                return Ok(true);
            }
        }
        let is_untyped = || {
            let untyped = caller.and_then(|caller| caller.of(model).untyped_locals(model));
            untyped.is_some_and(|names| names.of(model).iter().any(|name| *name == head))
        };
        if !run.states(language, |stated| stated.call_paths_from_head) || site.receiver_cut(model).is_some() || is_untyped() {
            return Ok(false);
        }
        Ok(self.scoped_name(place, head, 0, None)?.is_some())
    }

    /// Whether every local of the name is what a method of a class gives that is made here through a name of no project file
    /// (`with client.Session() as visit:`, where `client` is the module of a library or a parameter without a type). The value is
    /// of no class of the project then, whichever has the member.
    fn is_entered_from_library(self, site: Site<'m>, place: Place, caller: Id<FunctionInfo>, name: Text) -> Res<bool> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(site.file));
        let mut locals = self.caller_locals(site, caller).filter(|local| self.same_name(language, local.name.into(), name)).peekable();
        if locals.peek().is_none() {
            return Ok(false);
        }
        for local in locals {
            let entered = local.entered(model).filter(|_| Text::from(local.r#type).said().is_none());
            let Some(made) = entered.and_then(|_| maker_of_entered(run.text(local.from?))) else { return Ok(false) };
            let from = Initializer { from: Some(run.texts.keep(&[made, "()"].concat())), ..Initializer::default() };
            if self.initializer_point(place, &from, 0)?.is_some_and(|point| point.type_file.is_some()) {
                return Ok(false);
            }
            let head = made.split('.').next().unwrap_or(made);
            if !self.foreign_or_untyped(site, caller, run.texts.keep(head), 0)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Whether the name is known to hold nothing of the project where the callable reads it: a parameter without a type, a
    /// local that a call on such a name gives its value, or an import that no file of the project answers. Every other name is
    /// undecided, which is no.
    // port: src/core/symbol-linker.ts#foreignOrUntyped@11a80f8f686b
    pub(super) fn foreign_or_untyped(self, site: Site<'m>, caller: Id<FunctionInfo>, name: Text, depth: u32) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let mut locals = self.caller_locals(site, caller).filter(|local| local.name == name).peekable();
        if locals.peek().is_some() {
            if depth >= MAX_INITIALIZER_DEPTH {
                return Ok(false);
            }
            for local in locals {
                let maker = Some(local).filter(|local| Text::from(local.r#type).said().is_none()).and_then(|local| self.maker_of(local));
                let Some(maker) = maker.filter(|maker| *maker != name) else { return Ok(false) };
                if !self.foreign_or_untyped(site, caller, maker, depth + 1)? {
                    return Ok(false);
                }
            }
            return Ok(true);
        }
        let function = caller.of(model);
        if let Some(param) = function.params.of(model).iter().find(|param| param.name == name) {
            return Ok(param.r#type.map(Text::from).and_then(Text::said).is_none());
        }
        let is_bound = function.bound_names(model).is_some_and(|names| names.of(model).iter().any(|bound| *bound == name));
        if is_bound || !run.gives(run.language_of(site.file), ManifestFactsHas::ResolveImport) {
            return Ok(false);
        }
        let mut is_imported = false;
        for import in run.imports_of(site.file) {
            if !(run.specifiers(import).has(name) && !self.lists_original(import, name) || self.renames_to(import, name)) {
                continue;
            }
            is_imported = true;
            let original = self.own_value(import.aliases(model), name).unwrap_or(name);
            if self.resolve_import(site.file, import.source.into(), Some(original))?.is_some() {
                return Ok(false);
            }
        }
        Ok(is_imported)
    }

    /// The first name of what the local is made from: `league` in `league.open()` and in `league(1)`.
    fn maker_of(self, local: &FunctionInfoLocalTypes) -> Option<Text> {
        let from = self.run.text(local.from?);
        let end = from.find(|c| !is_word(c)).filter(|end| *end > 0 && from[*end..].starts_with(['.', '(']))?;
        Some(self.run.texts.keep(&from[..end]))
    }

    /// Whether the receiver is a value that the members of a library gave, so that no method of the project is its own
    /// (`job.waitFor()` on `var job = new ProcessBuilder(cmd).start()`). A class of the project with one of the names may be the
    /// one that is read, and a function whose first parameter takes the value adds a method to it (a category's
    /// `static void shout(String self)`).
    // port: src/core/symbol-linker.ts#libraryValueRefuses@6dd4f54c41f3
    fn library_value_refuses(self, site: Site<'m>, target: (FileId, Text)) -> Res<bool> {
        let model = self.run.model();
        let through = site.call.receiver_declared(model).and_then(|declared| declared.of(model).library).map_or(&[][..], |names| names.of(model));
        let Some(last) = through.last() else { return Ok(false) };
        if through.iter().any(|name| self.tables.class_catalog.contains((*name).into()) || self.is_alias_name((*name).into())) {
            return Ok(false);
        }
        let callee = self.enclosing_callable(target.0, target.1)?;
        let own = callee.and_then(|callee| callee.of(model).params.of(model).iter().find(|param| param.is_receiver(model) != Some(true)));
        let Some(own) = own else { return Ok(true) };
        Ok(own.r#type.is_some_and(|written| Text::from(written).said().is_some() && written != *last))
    }

    /// The receiver of a name that is cut from a longer path. What binds the name of its head is the owner of the receiver only
    /// where its class declares a field of that very name (`squad.squad.get_mut(` named `squad.get_mut`), and the receiver is
    /// that field then. Whatever else binds the name has nothing to do with the call.
    fn cut_field(self, place: Place, receiver: &[Segment]) -> Res<CutField> {
        let [head] = receiver else { return Ok(CutField::Unrelated) };
        let owner = self.chain_point(place, receiver, 0, false, None, None)?.filter(|owner| owner.type_file.is_some());
        let Some(owner) = owner else { return Ok(CutField::Unrelated) };
        if self.field_declared_type((owner.type_name, owner.type_file), head.name, true)?.is_none() {
            return Ok(CutField::Unrelated);
        }
        let receiver: Chain = [*head, Segment::named(head.name)].into();
        let field = self.chain_point(place, &receiver, 0, false, None, None)?;
        let Some((file, field)) = field.and_then(|field| Some((field.type_file?, field))) else { return Ok(CutField::Library) };
        let is_class = self.tables.class_at.has(file, self.declared_type_name(file, field.type_name)?);
        Ok(if is_class { CutField::Of(receiver) } else { CutField::Library })
    }

    /// The same where the receiver has a type.
    fn point_refuses(self, site: Site<'m>, point: Point, leaf: Text, target: (FileId, Text)) -> Res<bool> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(site.file));
        let owner = before_last_point(run.texts.get(target.1));
        if point.library {
            // `std::fs::File` beside a private `File` of the project has no member of a class with another name, but one of a trait.
            let class = run.texts.find(owner).and_then(|owner| self.class_info(TypeRef { name: owner, file: target.0 }));
            return Ok(class.is_some_and(|class| class.kind != Some(ClassInfoKind::Interface) && run.class_name(class) != point.type_name));
        }
        let Some(file) = point.type_file.filter(|_| point.type_name != Text::EMPTY && point.qualifier.and_then(Text::said).is_none()) else {
            return Ok(false);
        };
        let class = TypeRef { name: self.declared_type_name(file, point.type_name)?, file };
        if !self.tables.class_at.has(file, class.name) {
            return Ok(false);
        }
        let member = self.member_called(language, leaf);
        // A class that hands its members on (`holder->park()` through `operator->`) reaches those of the class it returns.
        for handed in self.forwarded_classes(language, file, class.name)? {
            if self.has_target(handed, member, site.file, target)?.0 {
                return Ok(false);
            }
        }
        // A namesake in another namespace (`Cup::Concerns::Club` beside `Club`) may be a part of the type that is mixed in where
        // the analysis does not read it, and is refused only where nothing can mix it in.
        if !owner.is_empty() && last_step(owner) == last_step(run.texts.get(class.name)) {
            return self.is_namesake_at_other_path(language, class, TypeRef { name: run.texts.keep(owner), file: target.0 });
        }
        let (is_target, has_member) = self.has_target(class, member, site.file, target)?;
        if is_target || has_member {
            return Ok(!is_target);
        }
        // A base that no class stands for (a template alias, `Instantiate<T>::type`) may have it.
        let opaque = |class: TypeRef| self.class_info(class).is_some_and(|class| class.opaque_base(model).is_some());
        Ok(!self.base_chain(class)?.into_iter().any(opaque))
    }

    /// Whether the member that the class has is the target, and whether it has one.
    fn has_target(self, class: TypeRef, member: Text, near: FileId, target: (FileId, Text)) -> Res<(bool, bool)> {
        let own = self.member_of(class, member, Some(near), MemberSide::Instance, false)?;
        Ok((own.is_some_and(|own| (own.file, own.symbol) == target), own.is_some()))
    }

    /// Whether the other class, whose last name is that of the class, is another one for certain: declared at another constant
    /// path, no module, which something may mix in, and nothing that the class descends from. Not where the language looks no
    /// constants up by their place.
    // port: src/core/symbol-linker.ts#namesakeAtOtherPath@9a086946fea2
    fn is_namesake_at_other_path(self, language: Language, class: TypeRef, other: TypeRef) -> Res<bool> {
        let run = self.run;
        let is_module = || self.class_info(other).is_some_and(|other| other.module(run.model()).is_some());
        let Some(path_of) = lexical_path_of(run, language)?.filter(|_| !is_module()) else { return Ok(false) };
        let (Some(path), Some(other)) = (self.constant_path_at(path_of, class), self.constant_path_at(path_of, other)) else { return Ok(false) };
        if path == other {
            return Ok(false);
        }
        let ancestors = self.ancestor_paths_of(language, run.texts.keep(&path))?;
        Ok(!ancestors.iter().any(|ancestor| run.texts.get(*ancestor) == other))
    }
}

/// What the head of a cut name is.
enum CutField {
    /// Nothing that the call is about.
    Unrelated,
    /// A field that holds the value of a library.
    Library,
    /// The field of its own name, reached from its owner.
    Of(Chain),
}

/// What makes the object whose method gives an entered value: `client.Session` in `client.Session.__enter__()`.
pub(super) fn maker_of_entered(from: &str) -> Option<&str> {
    js_regex!(r"^(\w+(?:\.\w+)+)\.\w+\(\)$").exec(from, 0)?.get(1)
}
