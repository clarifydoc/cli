//! The class of the caller and what it extends: a name without a receiver, `self.` and `super.` (strategy 1).

use super::{Asked, Found, Step};
use crate::classes::declaration::is_type_part;
use crate::members::SELF_HEADS;
use crate::shape::behind;
use crate::tables::{class_key, written_type_leaf};
use crate::visible::project_of;
use crate::{Cx, Fit, Link, MemberSide, Res, Site, SymbolDef, Told, TypeRef};
use link_api::Text;
use model::{ClassInfo, Confidence, FileId, SymbolLinkStrategy};
use std::ops::ControlFlow;

/// The words for the object as its base class sees it, whatever the language.
const SUPER_HEADS: [&str; 4] = ["super", "parent", "base", "MyBase"];

/// Whether the receiver is the object as its base sees it: `super` and `super(…)`.
pub(super) fn is_super(head: &str) -> bool {
    let word = match head.split_once('(') {
        Some((word, given)) if given.ends_with(')') && !given.contains(model::LINE_ENDS) => word,
        _ => head,
    };
    SUPER_HEADS.contains(&word)
}

/// What a call says of the member it looks for.
#[derive(Clone, Copy)]
struct Wanted {
    leaf: Text,
    /// `super.park()`: what the class itself declares is not it.
    on_super: bool,
    /// The class that `super(Club, self)` starts above.
    start: Option<Text>,
}

/// Where the look-up on `super` starts.
#[derive(Clone, Copy)]
struct Start {
    class: TypeRef,
    /// The class names supertypes beside the one it extends.
    implements: bool,
}

impl<'m> Cx<'_, 'm> {
    /// A member of a base of the caller's class, for a call on the instance itself. A call on a field of it is none of these:
    /// `this.club.find()` calls the `find` of the field, whatever the base has.
    pub(super) fn along_the_own_class(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        let (run, model, texts, Site { file, name, .. }) = (self.run, self.run.model(), &self.run.texts, site);
        let (head, leaf) = texts.get(name).split_once('.').unwrap_or(("", texts.get(name)));
        let on_super = asked.of_two && is_super(head);
        let on_itself = on_super || if asked.is_qualified { asked.of_two && SELF_HEADS.contains(&head) } else { !asked.bare_is_function };
        if !asked.internal || !on_itself {
            return Ok(ControlFlow::Continue(found));
        }
        // The class that the call stands in, and never another one of the file. A free function stands in none.
        let walked = match found.owner_class {
            None if asked.is_qualified => self.caller_class(site)?.and_then(Text::said),
            of_bare_name => of_bare_name,
        };
        // Where no class of the file holds the call, `super` is a base that the site does not state (a class expression over a
        // parameter). The other words are plain variables in some languages, and `super(Club, self)` names its class.
        let without_class = walked.is_none() && on_super && head == "super";
        // Of two classes of the name, the one that a function holds is the one whose lines hold the call.
        let own_twin = walked.and_then(|class| self.twins(file).held_twin_at(run, class, site.line));
        let is_walked = |(at, class): &(u32, &ClassInfo)| match (own_twin, walked) {
            (Some(twin), _) => *at == twin,
            (None, Some(walked)) => run.class_name(class) == walked,
            (None, None) => !without_class,
        };
        let start = match run.ask(asked.analysis.language).calls().filter(|_| on_super) {
            Some(calls) => calls.super_start_class()?.and_then(|start_of| start_of(head)).map(|class| texts.keep(class)),
            None => None,
        };
        let wanted = Wanted { leaf: texts.keep(leaf), on_super, start };
        for (_, class) in (0..).zip(asked.analysis.classes.of(model)).filter(is_walked) {
            if let ControlFlow::Break(answer) = self.above_class(site, wanted, class, own_twin.is_some())? {
                return Ok(ControlFlow::Break(answer));
            }
        }
        if let Some(link) = self.mixed_in(site, asked, wanted.leaf)? {
            return Ok(ControlFlow::Break(Some(link)));
        }
        if let Some(link) = self.beside_link(site, asked)? {
            return Ok(ControlFlow::Break(Some(link)));
        }
        // A member that an import puts in scope by its bare name comes next (`import static`). A whole module in scope is left to
        // the steps behind.
        if asked.bare_name && found.owner_class.is_some_and(|class| class != Text::EMPTY) {
            if let Some(hit) = self.in_scope_member(file, name, true)? {
                let def = hit.found.def;
                if self.member_class_of(hit.found.file, &def).is_some() {
                    let confidence = if hit.named { Confidence::Extracted } else { Confidence::Inferred };
                    return Ok(ControlFlow::Break(Some(self.make_link(
                        site,
                        (hit.found.file, def.name, def.line),
                        confidence,
                        SymbolLinkStrategy::ImportFile,
                    )?)));
                }
            }
        }
        Ok(ControlFlow::Continue(found))
    }

    /// The link to a member that the call inherits, which the call does not say by name.
    fn inherited(self, site: Site<'m>, target: (FileId, Text, u32)) -> Res<Link> {
        self.make_link(site, target, Confidence::Inferred, SymbolLinkStrategy::Inheritance)
    }

    /// What the call reaches above one class: `Break(None)` where it reaches nothing and no other class is asked.
    fn above_class(self, site: Site<'m>, wanted: Wanted, class: &'m ClassInfo, is_twin: bool) -> Res<Step<()>> {
        let (run, file, leaf) = (self.run, site.file, wanted.leaf);
        let name = run.class_name(class);
        let own = TypeRef { name: if is_twin { class_key(run, class) } else { name }, file };
        if wanted.on_super {
            let start = match wanted.start.filter(|start| *start != name) {
                Some(start) => self.two_argument_start(start, file)?,
                None => Some(Start { class: own, implements: !class.implements.is_empty() }),
            };
            // The base of the caller is not what a class means that nothing declares or imports.
            let Some(start) = start else { return Ok(ControlFlow::Break(None)) };
            if !start.implements {
                match self.super_chain_target(start.class, leaf, site.call)? {
                    Told::Is(hit) => return Ok(ControlFlow::Break(Some(self.inherited(site, (hit.file, hit.symbol, hit.line))?))),
                    Told::Nothing => return Ok(ControlFlow::Break(None)),
                    Told::Unsaid => {}
                }
            }
            // `super().Kit()` builds the class that the nearest base nests.
            if self.nested_class_names().contains(leaf) {
                let from = if start.class == (TypeRef { name, file }) {
                    let open = self.class_open_at(file, name, site.line).unwrap_or(class);
                    TypeRef { name: self.twins(file).class_key_in(run, open), file }
                } else {
                    start.class
                };
                if let Some(inner) = self.nested_class_member(from, leaf, true)? {
                    let count = Fit::of_call(run, site.call).count;
                    let link = self.nested_construction(site, inner, count, Confidence::Inferred, SymbolLinkStrategy::Inheritance)?;
                    return Ok(ControlFlow::Break(Some(link)));
                }
            }
        }
        let is_part = |class: TypeRef| self.class_info(class).is_some_and(|class| is_type_part(run, class));
        let mut chain = vec![class];
        // Past a type of which another part states the base, a type that stands beside a base is no member.
        let mut apart = is_part(own);
        let mut seen: Vec<TypeRef> = Vec::new();
        let mut above = self.parent_class_of(own)?;
        while let Some(base) = above.filter(|base| !seen.contains(base)) {
            seen.push(base);
            chain.extend(self.class_info(base));
            if let Some(def) = self.member_of_base(own, class, base, wanted, &chain, apart)? {
                // Where the base reads a property through an accessor that the class overrides, it is that override.
                let target = match self.accessor_override(def.name, leaf, TypeRef { name, file }, None)? {
                    Some(own) => (own.file, own.symbol, own.line),
                    None => (base.file, def.name, def.line),
                };
                let link = self.inherited(site, target)?;
                // `super.park()` is on the base and not on an instance of the class.
                let on_own = !wanted.on_super && self.is_under(site.symbol, name);
                let link = if on_own { Link { via_type: Some(name), via_type_file: Some(file), ..link } } else { link };
                return Ok(ControlFlow::Break(Some(link)));
            }
            apart = apart || is_part(base);
            above = self.parent_class_of(base)?;
        }
        Ok(ControlFlow::Continue(()))
    }

    /// The member as the base itself has it. What the file of the base defines under the bare name counts where it is a member
    /// of the base, of a supertype that a class of the chain names, or the one that the look-up from the class finds.
    /// `own` is the class with the key that its look-up goes by.
    fn member_of_base(self, own: TypeRef, class: &ClassInfo, base: TypeRef, wanted: Wanted, chain: &[&ClassInfo], apart: bool) -> Res<Option<SymbolDef>> {
        let (run, model, leaf) = (self.run, self.run.model(), wanted.leaf);
        // A base that is one of two answers by its key alone: the bare name is that of the other one too.
        let by_key = run.texts.get(base.name).contains("@L");
        let beside = if by_key { None } else { self.member_symbol_in(base.file, leaf, false)?.copied() };
        let is_class = |def: &SymbolDef| self.class_parts_named(base.file).of(def.name).any(|part| part.of(model).line == def.line);
        if let Some(bare) = beside.filter(|def| !(apart && is_class(def))) {
            let owner = self.member_part_of(base.file, bare);
            let is_named = |owner: Text| {
                let supertypes = |class: &ClassInfo| class.extends.into_iter().chain(class.implements.of(model).iter().copied());
                let owner = run.texts.get(owner);
                chain
                    .iter()
                    .flat_map(|class| supertypes(class))
                    .map(|written| run.text(written))
                    .any(|written| !written.is_empty() && written_type_leaf(written) == owner)
            };
            let is_foreign = match owner {
                Some(owner) => owner != base.name && !is_named(owner),
                None => self.nested_elsewhere(base.file, bare, true),
            };
            // The look-up starts at the class, and what that declares is no answer to a call on `super`.
            let is_own = wanted.on_super && owner == Some(run.class_name(class));
            let is_reached = || -> Res<bool> {
                let reached = self.find_method_in_class(own.name, own.file, leaf, None, MemberSide::Instance, false)?;
                Ok(reached.is_some_and(|hit| hit.file == base.file && hit.symbol == bare.name))
            };
            if !is_foreign || (!is_own && is_reached()?) {
                return Ok(Some(bare));
            }
        }
        Ok(self.member_symbol(base, leaf)?.copied())
    }

    /// The class that `super(Club, self)` names, where the file of the caller declares or imports it.
    // port: src/core/symbol-linker.ts#twoArgSuperStart@99ec88425b0b
    fn two_argument_start(self, name: Text, file: FileId) -> Res<Option<Start>> {
        let declares = self.run.analysis(file).classes.of(self.run.model()).iter().any(|class| self.run.class_name(class) == name);
        let at = if declares { Some(file) } else { self.locate_class(name, file, project_of(self.run, file))? };
        let class = at.map(|file| TypeRef { name, file });
        Ok(class.and_then(|class| Some(Start { class, implements: !self.class_info(class)?.implements.is_empty() })))
    }

    /// A method that the class of the caller takes from a module, a trait or an interface.
    fn mixed_in(self, site: Site<'m>, asked: &Asked<'m>, leaf: Text) -> Res<Option<Link>> {
        // Where a member needs a receiver, a bare name is none.
        if !asked.is_qualified && self.run.states(asked.analysis.language, |facts| facts.explicit_self_members) {
            return Ok(None);
        }
        let Some(hit) = self.mixin_member(site.file, site.symbol, leaf, self.caller_side(site)?)? else { return Ok(None) };
        let link = self.inherited(site, (hit.file, hit.symbol, hit.line))?;
        let texts = &self.run.texts;
        let own = texts.get(site.symbol).split_once('.').map_or("", |(own, _)| own);
        // It is called on an instance of the caller's class.
        let on_own = behind(texts.get(hit.symbol), own).is_none();
        Ok(Some(if on_own { Link { via_type: Some(texts.keep(own)), via_type_file: Some(site.file), ..link } } else { link }))
    }

    /// The member that a method of a module calls on the object it runs on, where what mixes the module in has it from elsewhere.
    pub(super) fn beside_link(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Option<Link>> {
        let name = self.run.texts.get(site.name);
        let (head, leaf) = name.split_once('.').unwrap_or(("", name));
        let on_itself = if asked.is_qualified { asked.of_two && SELF_HEADS.contains(&head) } else { !asked.bare_is_function };
        if !on_itself || site.receiver_cut(self.run.model()).is_some() || !asked.internal {
            return Ok(None);
        }
        let leaf = self.run.texts.keep(leaf);
        if self.is_constructor_call(Some(asked.analysis.language), leaf)? {
            return Ok(None);
        }
        let hit = self.includers_member(site.file, site.symbol, site.line, leaf)?;
        hit.map(|hit| self.inherited(site, (hit.file, hit.symbol, hit.line))).transpose()
    }
}
