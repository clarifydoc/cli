//! The members that a call reaches because of where the caller stands: in its own class, on its own instance, on the base.

use super::{Asked, Found, Step};
use crate::basics::callers::class_of_caller;
use crate::classes::{plain_symbol, Hit};
use crate::rules::{OtherMember, Specialized};
use crate::tables::{class_key, classes_open_at, TypeRef};
use crate::{Cx, Fit, Link, Res, Site, SymbolDef};
use js_regex::js_regex;
use link_api::Text;
use model::{says, ClassInfo, Confidence, FunctionInfo, Id, SymbolLinkStrategy};
use std::ops::ControlFlow::{Break, Continue};

impl<'m> Cx<'_, 'm> {
    /// The link of a call that a base answers, with the class it was called on.
    pub(super) fn link_through_base(self, site: Site<'m>, hit: Hit, class: Text, strategy: SymbolLinkStrategy) -> Res<Option<Link>> {
        let link = self.make_link(site, hit, Confidence::Inferred, strategy)?;
        Ok(Some(link.through(TypeRef { name: class, file: site.file })))
    }

    /// Whether the member is one of the class itself, in the file of the caller.
    fn is_own(self, site: Site<'m>, hit: Hit, class: Text) -> bool {
        hit.file == site.file && self.is_under(hit.symbol, class)
    }

    /// The definition without a member of another class of the file that is out of reach. One that may be called on a receiver
    /// that the reader left out is the answer, as a guess.
    fn reach_of_other_member(self, site: Site<'m>, mut found: Found, member: SymbolDef) -> Res<Step<Found>> {
        let other = self.member_class_of(site.file, &member).and_then(|class| self.tables.class_at.get(site.file, class));
        match self.other_class_member(site, found.owner_class, other.copied(), site.name)? {
            OtherMember::Keep => {}
            OtherMember::Guess => return self.guess(site, Hit::of(site.file, &member)),
            OtherMember::Drop { refused } => (found.def, found.other_refused) = (None, refused),
        }
        Ok(Continue(found))
    }

    fn guess(self, site: Site<'m>, target: impl Into<Hit>) -> Res<Step<Found>> {
        self.answer(site, target, Confidence::Inferred, SymbolLinkStrategy::Direct)
    }

    /// The one of several classes of the name whose code holds the call. `None` where the name has one class, in however many
    /// parts.
    fn twin_around(self, site: Site<'m>, asked: &Asked<'m>, name: Text) -> Option<&'m ClassInfo> {
        let model = self.run.model();
        let twins = || asked.analysis.classes.of(model).iter().filter(|class| self.run.class_name(class) == name);
        if twins().nth(1).is_none() || twins().all(|class| class.partial(model).is_some()) {
            return None;
        }
        twins().find(|class| class.line <= site.line && site.line <= class.end_line)
    }

    /// A member that a bare name reaches because the caller stands in its class, or in a class inside that one; and the class
    /// of the caller. What another class of the file declares is not in reach.
    pub(super) fn member_of_the_callers_class(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found) -> Res<Step<Found>> {
        let (run, Site { file, name, .. }) = (self.run, site);
        let &Asked { analysis, internal, .. } = asked;
        let owner_class = if asked.bare_name && !asked.bare_is_function && internal && found.file == file { self.caller_class(site)? } else { None };
        // The empty name does not count where the class is tested by itself.
        let in_class = owner_class.and_then(Text::said);
        found.owner_class = owner_class;
        if let Some(twin) = in_class.and_then(|owner| self.twin_around(site, asked, owner)) {
            let own = self.member_symbol(TypeRef { name: class_key(run, twin), file }, name)?.copied();
            match found.def.filter(|def| own.is_none() && self.member_class_of(file, def).is_some()) {
                Some(other) => found = step!(self.reach_of_other_member(site, found, other)),
                None => found.def = own.or(found.def),
            }
        } else if let Some(owner) = owner_class {
            found = step!(self.member_or_function(site, asked, found, owner));
        }
        if found.def.is_none() && self.several_there(name, asked, found) {
            if let Some(owner) = in_class {
                if let Some(link) = self.member_of_a_class_around(site, asked, owner)? {
                    return Ok(Break(Some(link)));
                }
            }
            if internal && found.file == file {
                // It is a member of none of the classes that have it, and no function of another file either. Where receivers are
                // left out and the call names none of these members, the headers may still declare it.
                let hidden = run.states(analysis.language, |facts| facts.bare_calls_hide_receivers);
                found.other_refused = hidden && self.names_no_member_of(site, owner_class, self.holders_of(file, name), name)?;
                if !found.other_refused {
                    return self.beside_link(site, asked).map(Break);
                }
            }
        }
        // With every member refused, the name means what a field of the caller's class holds.
        if found.other_refused && self.names_own_field(site, owner_class, name)? {
            return Ok(Break(None));
        }
        // `s = attrs` and `s()` in one module: the function that the alias names.
        if found.def.is_none_or(|def| def.reexport()) && internal && !asked.is_qualified {
            if let Some(aliased) = self.aliased_definition(found.file, name)? {
                if let Some(link) = self.class_constructed(site, aliased.file, aliased.def.name)? {
                    return Ok(Break(Some(link)));
                }
                if !aliased.namespace {
                    (found.file, found.def) = (aliased.file, Some(aliased.def));
                }
            }
        }
        Ok(Continue(found))
    }

    /// The member of the caller's class `owner` that a bare name means, before a function of the file where the class hides it;
    /// else the function that the name found.
    fn member_or_function(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found, owner: Text) -> Res<Step<Found>> {
        let (run, model, Site { file, call, name, .. }) = (self.run, self.run.model(), site);
        let (def, from) = (found.def, TypeRef { name: owner, file });
        let of_a_class = def.is_some_and(|def| self.member_class_of(file, &def).is_some());
        let beside = def.filter(|_| owner != Text::EMPTY && !of_a_class);
        let hides = run.states(asked.analysis.language, |facts| facts.bare_members_hide_functions);
        let from_outside = || call.global_scope(model).is_some() || says(call.namespace_qualified(model)) || site.receiver_cut(model).is_some();
        let in_reach = beside.is_some() && hides && !from_outside() && !self.imported_in_body(site)?;
        let specialized = if in_reach { self.means_specialization(site, owner, name)? } else { Specialized::No };
        if let Specialized::By(function) = specialized {
            let function = function.of(model);
            return self.guess(site, (file, function.name.into(), function.line));
        }
        let own_member = || self.find_method_in_class(owner, file, name, None, self.caller_side(site)?, false);
        let (mut own, mut member_first) = (None, false);
        if in_reach && specialized != Specialized::Yes {
            let member = own_member()?;
            own = Some(member);
            member_first = self.hides_functions(from, member, name)?;
            if !member_first {
                if let Some(around) = self.static_member_around(from, name)? {
                    let inside = || run.texts.get(owner).strip_prefix(run.texts.get(around.owner)).is_some_and(|path| path.starts_with("::"));
                    let strategy = if around.hit.file == file && inside() { SymbolLinkStrategy::Direct } else { SymbolLinkStrategy::Inheritance };
                    return self.answer(site, around.hit, Confidence::Inferred, strategy);
                }
            }
        }
        // A method that the table of the classes does not hold, of a class that the file declares twice.
        let of_a_twin = beside.is_some_and(|def| self.member_of_twin(file, &def));
        if def.is_some() && !of_a_class && !member_first && !of_a_twin {
            return Ok(Continue(found));
        }
        let overload = if member_first { self.inherited_overload(site, owner, name)? } else { None };
        let hit = match (overload, own) {
            (Some(overload), _) => Some(overload),
            (None, Some(own)) => own,
            (None, None) => own_member()?,
        };
        match hit {
            Some(hit) if self.is_own(site, hit, owner) => {
                // The member template, where one that is written out for its arguments may be what runs.
                if specialized == Specialized::Maybe {
                    return self.guess(site, hit);
                }
                if def.is_none_or(|def| def.name != hit.symbol || def.line != hit.line) {
                    found.def = self.symbol_in(file, hit.symbol)?.copied();
                }
            }
            Some(hit) => return self.link_through_base(site, hit, owner, SymbolLinkStrategy::Inheritance).map(Break),
            None => {
                if let Some(other) = def.filter(|_| !of_a_twin) {
                    return self.reach_of_other_member(site, found, other);
                }
            }
        }
        Ok(Continue(found))
    }

    /// The member of the innermost class around that of the caller, where the language lets an inner class see those.
    fn member_of_a_class_around(self, site: Site<'m>, asked: &Asked<'m>, owner: Text) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        if run.states_loaded(asked.analysis.language, |facts| facts.nested_classes_share_nothing) {
            return Ok(None);
        }
        let classes = asked.analysis.classes.of(model);
        for outer in classes_open_at(model, classes, site.line, false) {
            let outer = run.class_name(&classes[outer as usize]);
            if outer == owner {
                continue;
            }
            if let Some(hit) = self.find_method_in_class(outer, site.file, site.name, None, self.caller_side(site)?, false)? {
                let strategy = if self.is_own(site, hit, outer) { SymbolLinkStrategy::Direct } else { SymbolLinkStrategy::Inheritance };
                return self.make_link(site, hit, Confidence::Inferred, strategy).map(Some);
            }
        }
        Ok(None)
    }

    /// The definition that the file of the import only hands on, or that it exports as its default.
    pub(super) fn behind_a_re_export(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found) -> Res<Step<Found>> {
        let Some(target) = asked.imported_from.filter(|_| asked.cross_file && asked.shape.parts <= 2) else { return Ok(Continue(found)) };
        let is_qualified = asked.is_qualified;
        let (head, leaf) = self.ends_of(site, asked);
        let is_default = asked.imports_here.iter().any(|import| import.source == target && self.default_binding(import, head));
        let via_default = if is_default { self.default_definition(found.file)? } else { None };
        let via_namespace = is_qualified && self.binds_whole_module(&asked.imports_here, head, found.file);
        let led_on = found.def.is_none_or(|def| def.reexport());
        // A default that the module calls as the import does is what the look-up by the name found.
        let default = via_default.filter(|default| {
            let same = default.file == found.file && found.def.is_some_and(|def| def.name == default.def.name);
            let named = || self.run.texts.get(default.def.name) != "default";
            !same && (named() || led_on || (!is_qualified && self.function_at(default.file, default.def).is_some()))
        });
        let forwarded = match default {
            Some(default) => Some(default),
            None if led_on => self.forwarded_definition(found.file, if is_qualified && !via_namespace { head } else { found.exported.unwrap_or(leaf) })?,
            None => None,
        };
        let Some(forwarded) = forwarded else { return Ok(Continue(found)) };
        let name = forwarded.def.name;
        if is_qualified && !via_namespace {
            // The member of what the head stands for: of the module (`export * as kits from "./kits"`), or of the class or object.
            let member = if forwarded.namespace {
                self.definition_in(forwarded.file, leaf)?.map(|member| (member.file, member.def))
            } else {
                let of = |owner| self.member_symbol(TypeRef { name: owner, file: forwarded.file }, leaf);
                let own = match of(head)? {
                    None if name != head => of(name)?,
                    own => own,
                };
                own.map(|def| (forwarded.file, *def))
            };
            if let Some((file, def)) = member {
                (found.file, found.def) = (file, Some(def));
            } else if !forwarded.namespace {
                // The member is looked for there, as for an import that names the file itself.
                (found.file, found.def) = (forwarded.file, None);
                found.bound_name = Some(name).filter(|name| *name != head);
                found.bound_default = self.run.texts.get(name) == "default";
            }
        } else if !forwarded.namespace {
            // A name that stands for a whole module is nothing that a call runs. A class is constructed.
            if let Some(link) = self.class_constructed(site, forwarded.file, name)? {
                return Ok(Break(Some(link)));
            }
            (found.file, found.def) = (forwarded.file, Some(forwarded.def));
        }
        Ok(Continue(found))
    }

    /// The definition, looked for once more as a member of the caller's own class. Every rule for a name without one begins
    /// behind it.
    pub(super) fn through_self_or_super(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found) -> Res<Step<Found>> {
        let (model, Site { file, name, .. }) = (self.run.model(), site);
        if found.def.is_none() && asked.of_two && asked.internal && found.file == file {
            found.def = step!(self.self_member(site, asked));
        }
        if found.def.is_none() && asked.internal && self.run.texts.get(name) == "super" {
            // The receiver of `super.train()` is no call of its own.
            let called = |of: Id<FunctionInfo>| {
                of.of(model).calls.of(model).iter().any(|c| c.line == site.line && js_regex!(r"^super\s*(?:\([^]*\))?\s*\.").test(self.run.text(c.name)))
            };
            let receiver = self.find_enclosing_callable(site, site.symbol)?.is_some_and(called);
            return Ok(Break(if receiver { None } else { self.super_target(site)? }));
        }
        Ok(Continue(found))
    }

    /// The member that a call on the caller's own instance names (`self.park()`, `this.park()`): of the class around the
    /// caller, else of one of its bases, never of whichever class of the file has the name.
    fn self_member(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Step<Option<SymbolDef>>> {
        let (run, model, texts, file) = (self.run, self.run.model(), &self.run.texts, site.file);
        let (head, leaf) = self.ends_of(site, asked);
        let head = texts.get(head);
        if !matches!(head, "self" | "Self" | "this" | "cls" | "static") && !js_regex!(r"^(?:me|myclass)$", "i").test(head) {
            return Ok(Continue(None));
        }
        let classes = asked.analysis.classes.of(model);
        let own_twin = self.twins(file).held_twin_around(run, site.line).map(|twin| &classes[twin as usize]);
        let of_caller = || class_of_caller(texts.get(site.symbol)).map(|class| texts.keep(class));
        let consumer = own_twin.map(|twin| run.class_name(twin)).or_else(of_caller);
        let known = consumer.filter(|class| self.tables.class_at.has(file, *class));
        // Where a type has one declaration and blocks of members apart, a block of the caller's file comes first.
        let blocks = run.facts_for(asked.analysis.language).and_then(|facts| facts.member_blocks);
        let hit = match known {
            Some(class) => {
                let key = own_twin.map_or(class, |twin| class_key(run, twin));
                self.find_method_in_class(key, file, leaf, blocks.map(|_| file), self.caller_side(site)?, false)?
            }
            None => None,
        };
        if let Some((hit, class)) = hit.zip(known) {
            if !self.is_own(site, hit, class) {
                return self.link_through_base(site, hit, class, SymbolLinkStrategy::Inheritance).map(Break);
            }
            if let Some(def) = self.definition_of(hit)? {
                return Ok(Continue(Some(*def)));
            }
        }
        // `self.Kit()` where the caller's class or a base of it nests `Kit`: that class, never one that another class nests.
        let mut nesting = None;
        if hit.is_none() && self.nested_are_members(file) && self.nested_class_names().contains(leaf) {
            let around = match consumer {
                Some(class) => Some(class),
                None => self.caller_class(site)?,
            };
            nesting = around.and_then(|class| self.class_open_at(file, class, site.line));
        }
        if let Some(owner) = nesting {
            let owner = TypeRef { name: self.twins(file).class_key_in(run, owner), file };
            if let Some(inner) = self.nested_class_member(owner, leaf, false)? {
                let confidence = if inner.file == file { Confidence::Extracted } else { Confidence::Inferred };
                let count = Fit::of_call(run, site.call).count;
                return self.nested_construction(site, inner, count, confidence, SymbolLinkStrategy::Direct).map(|link| Break(Some(link)));
            }
        }
        let mut def = if hit.is_none() { self.member_symbol_in(file, leaf, false)?.copied() } else { None };
        if let Some(own) = def {
            // What the class around the call and its bases do not have is no member of another one of its name.
            let of_a_namesake = |twin: &ClassInfo| {
                let class = self.member_class_of(file, &own).map(|class| texts.get(class)).unwrap_or("");
                *plain_symbol(class) == *texts.get(run.class_name(twin))
            };
            if (nesting.is_some() && self.nested_elsewhere(file, own, true)) || own_twin.is_some_and(of_a_namesake) {
                def = None;
            } else {
                // The member comes from an ancestor that the project does not declare (`self.list()` over the mixin of a
                // library), never from a class of the file that the instance cannot be.
                let of_caller = match consumer {
                    Some(class) => class,
                    None => self.caller_class(site)?.unwrap_or(Text::EMPTY),
                };
                if self.unrelated_member(file, of_caller, site.line, own)? || self.other_types_member(file, head, of_caller, site.line, own)? {
                    def = None;
                }
            }
        }
        if def.is_none() && known.is_none() && self.tables.symbols.several_declared(file, leaf) {
            let owner = if self.tables.class_at.has(file, site.symbol) { Some(site.symbol) } else { self.caller_class(site)? };
            if let Some(owner) = owner.filter(|owner| self.tables.class_at.has(file, *owner)) {
                if let Some(hit) = self.find_method_in_class(owner, file, leaf, None, self.caller_side(site)?, false)? {
                    let strategy = if self.is_own(site, hit, owner) { SymbolLinkStrategy::Direct } else { SymbolLinkStrategy::Inheritance };
                    return self.link_through_base(site, hit, owner, strategy).map(Break);
                }
            }
        }
        // Without a class around the caller, `this` is the object that the functions of the file and of its imports make up.
        if def.is_none() && consumer.is_none() && head == "this" {
            if let Some(hit) = self.in_scope_member(file, leaf, false)? {
                return self.answer(site, hit.found, Confidence::Inferred, SymbolLinkStrategy::ImportFile);
            }
        }
        Ok(Continue(def))
    }
}
