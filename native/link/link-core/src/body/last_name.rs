//! The last name alone, where one definition of the project has it (strategy 7).

use super::{Asked, Found, Step};
use crate::basics::names::{last_step, receiver_segment};
use crate::languages::package_scoped;
use crate::shape::SETUP;
use crate::tables::TypeRef;
use crate::visible::packages::project_of;
use crate::{Cx, Entry, Fit, Link, Res, Site, SymbolDef};
use link_api::Text;
use link_shared::extension_family;
use link_shared::written::is_word;
use model::{trim, Confidence, FileId, ManifestFactsHas, SymbolLinkStrategy};
use std::ops::ControlFlow::{Break, Continue};

/// The one definition that has the last name of the call.
#[derive(Clone, Copy)]
struct Candidate {
    file: FileId,
    def: SymbolDef,
    /// The first name of a member (`Garage` of `Garage.park`): its class. `None` for a function.
    class: Option<Text>,
    /// It is of another sub-project that the caller's file imports, or of a crate of its own.
    of_imported_project: bool,
}

/// What the call is made on.
struct Receiver {
    /// The parts of the name of the call; the last one is the member.
    parts: Vec<Text>,
    head: Text,
    /// The head without the mark that asks whether it is there (`tracker?`).
    bare: Text,
    is_capitalized: bool,
    /// The receiver is the head alone.
    of_two: bool,
    /// A part before the member is called itself.
    has_call: bool,
    /// The call states no type for it.
    is_untyped: bool,
    /// The name is what is left of a longer one, whose language writes it from the head on.
    is_cut: bool,
}

impl<'m> Cx<'_, 'm> {
    /// `parser.tokenize()` where nothing types the receiver: the one definition of the project that is called so. That it is
    /// the only one is what speaks for it, so whatever the call or the file says against it counts.
    pub(super) fn by_the_last_name(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        if !asked.internal {
            return Ok(Continue(found));
        }
        if !asked.is_qualified {
            let link = if asked.bare_name { self.macro_called(site)? } else { None };
            return Ok(link.map_or(Continue(found), |link| Break(Some(link))));
        }
        let receiver = self.receiver_of(site);
        let link = match self.only_of_its_name(site, asked, &receiver)? {
            Some(only) => self.link_to_the_only(site, asked, &receiver, only)?,
            None => None,
        };
        Ok(link.map_or(Continue(found), |link| Break(Some(link))))
    }

    fn macro_called(self, site: Site<'m>) -> Res<Option<Link>> {
        let Some((file, called)) = self.macro_definition(site.file, site.name)? else { return Ok(None) };
        let (confidence, strategy) =
            if file == site.file { (Confidence::Extracted, SymbolLinkStrategy::Direct) } else { (Confidence::Inferred, SymbolLinkStrategy::ImportFile) };
        self.make_link(site, (file, site.name, called.of(self.run.model()).line), confidence, strategy).map(Some)
    }

    fn receiver_of(self, site: Site<'m>) -> Receiver {
        let texts = &self.run.texts;
        let parts = self.dotted_parts(site.name);
        let head = trim(texts.get(parts[0]));
        Receiver {
            head: texts.keep(head),
            bare: texts.keep(head.strip_suffix('?').unwrap_or(head)),
            is_capitalized: head.starts_with(|first: char| first.is_ascii_uppercase()),
            of_two: parts.len() == 2,
            has_call: parts.iter().any(|part| texts.get(*part).contains('(')),
            is_untyped: site.receiver_type.and_then(Text::said).is_none(),
            is_cut: self.receiver_cut_name(site),
            parts,
        }
    }

    /// The one definition that has the last name of the call, where the caller can reach it and the receiver is a plain name.
    /// An element or what a call gives has a type that nothing says, and a member that values of the language have is theirs.
    fn only_of_its_name(self, site: Site<'m>, asked: &Asked<'m>, receiver: &Receiver) -> Res<Option<Candidate>> {
        let (run, model, texts, file) = (self.run, self.run.model(), &self.run.texts, site.file);
        let head = texts.get(receiver.bare);
        let is_plain = !head.is_empty() && head.chars().all(|c| is_word(c) || c == '$');
        if !is_plain || matches!(texts.get(receiver.head), "this" | "self" | "Self") {
            return Ok(None);
        }
        let leaf = receiver.parts[receiver.parts.len() - 1];
        let language = asked.analysis.language;
        let facts = run.facts_for(language);
        let Some(entry) = self.leaf_entry_for(self.tables.leaf_catalog.get(leaf), file, Some(language))? else { return Ok(None) };
        let of_language = texts.in_model(leaf).is_some_and(|leaf| run.shared_facts().builtin_members.has(model, leaf));
        let of_untyped =
            || facts.and_then(|facts| facts.untyped_receiver_members).is_some_and(|members| members.of(model).iter().any(|member| *member == leaf));
        if of_language || of_untyped() {
            return Ok(None);
        }
        let (own_project, project) = (project_of(run, file), project_of(run, entry.file));
        // A sibling that the file imports opens every name of its own sub-project only where a crate is one.
        let by_crate = || facts.is_some_and(|facts| facts.path_call_types_need_scope.is_some());
        let of_imported_project = self.imported_crate_projects_of(file)?.contains(project) && (project != own_project || by_crate());
        let place = Entry { file: Some(entry.file), project, count: entry.count };
        if !self.is_safe_heuristic_target(place, file, own_project, of_imported_project)? {
            return Ok(None);
        }
        let def = self.tables.symbols.numbered(entry.def);
        let class = texts.get(def.name).split_once('.').map(|(class, _)| texts.keep(class));
        if let Some(class) = class {
            let is_of_file = self.tables.class_at.get(entry.file, class).is_some_and(|class| class.of(model).file_local(model).is_some());
            // What is private is the class's own, and another file has it only where it declares a part of the class.
            if is_of_file || def.has(SymbolDef::PRIVATE_MEMBER) && !self.tables.class_at.has(file, class) {
                return Ok(None);
            }
        }
        // The member of a base answers for every class below it, unless the call speaks of this one.
        never!(def.has(SymbolDef::OVERRIDES_BASE), 15401);
        if !self.sees_restricted(file, entry.file, self.rest_of(def).restricted_to)? {
            return Ok(None);
        }
        // A class that a function declares is no base outside of it.
        never!(class.is_some() && texts.get(receiver.head) == "super", 15405);
        Ok(Some(Candidate { file: entry.file, def, class, of_imported_project }))
    }

    fn link_to_the_only(self, site: Site<'m>, asked: &Asked<'m>, receiver: &Receiver, only: Candidate) -> Res<Option<Link>> {
        let declared = self.declared_receiver(site, receiver, only)?;
        if self.contradicts(site, asked, receiver, only, declared)? {
            return Ok(None);
        }
        let Some(evidenced) = self.in_reach_by_name(site, receiver, only, declared.name)? else { return Ok(None) };
        let leaf = receiver.parts[receiver.parts.len() - 1];
        // A receiver whose type is known and lacks the member, or comes from a library, has none of another class.
        if self.declared_namesake(site, only.file, false)?
            || only.class.is_some() && self.receiver_type_refuses(site, leaf, (only.file, only.def.name))?
            || self.receiver_from_library(site, only.class)?
        {
            return Ok(None);
        }
        let strategy = if evidenced { SymbolLinkStrategy::UniqueGlobal } else { SymbolLinkStrategy::UniqueGlobalBlind };
        self.make_link(site, (only.file, only.def.name, only.def.line), Confidence::Ambiguous, strategy).map(Some)
    }

    /// The type that the receiver is declared with: what the call or a nearer binding states, what a chain leads to, else what
    /// the caller declares for the head.
    fn declared_receiver(self, site: Site<'m>, receiver: &Receiver, only: Candidate) -> Res<Declared> {
        let (model, texts, language) = (self.run.model(), &self.run.texts, self.run.language_of(site.file));
        let chain = if !receiver.of_two && receiver.is_untyped { self.chain_receiver_type(site)? } else { None };
        let nearer = site.call.receiver_untyped(model).and_then(|_| self.nearer_type_of(site));
        let named = |declared: Option<std::borrow::Cow<str>>| declared.map(|declared| texts.keep(&declared));
        let name = if let (Some(nearer), None) = (nearer, chain) {
            nearer.said().map_or(Ok(None), |nearer| self.named_declared_type(texts.get(nearer), language)).map(named)?
        } else if let Some(stated) = site.receiver_type.and_then(Text::said) {
            let bare = self.receiver_type_name(Some(texts.get(stated)), language, false);
            Some(bare.and_then(Text::said).unwrap_or(stated))
        } else if let Some((name, of_project)) = chain {
            // A type of the project that lacks the member may have it from an extension of another name.
            (!of_project).then_some(name)
        } else if receiver.is_cut {
            None
        } else {
            // The head of a name that is cut off is a field of what stood before it, where some field of the name holds the
            // class. Where none does, what the caller binds to the name is the evidence that is left.
            let cut = site.receiver_cut(model).is_some() && self.a_field_holds(receiver, only)?;
            let caller = if cut { None } else { self.enclosing_callable(site.file, site.symbol)? };
            let caller = caller.map(|caller| (caller, self.line_of_call_in(site.symbol)));
            named(self.declared_by((site.file, site.symbol), caller, receiver.bare, !receiver.of_two)?)
        };
        Ok(Declared { name, by_nearer: nearer.is_some(), by_chain: chain.is_some() })
    }

    /// Whether a field of the project that is called like the head holds the class of the member; true of a function.
    fn a_field_holds(self, receiver: &Receiver, only: Candidate) -> Res<bool> {
        only.class.map_or(Ok(true), |class| self.field_named_holds(receiver.bare, class))
    }

    /// Whether something says that the receiver is no value of the candidate's class.
    fn contradicts(self, site: Site<'m>, asked: &Asked<'m>, receiver: &Receiver, only: Candidate, declared: Declared) -> Res<bool> {
        let (run, model, file, language) = (self.run, self.run.model(), site.file, asked.analysis.language);
        let facts = run.facts_for(language);
        // A method that extends a type is called on one that does not declare it.
        let is_extension = self.tables.extension_methods.contains((only.file, only.def.name));
        let entry_of = |name: Text| self.class_entry_for(self.tables.class_catalog.get(name), file, None);
        // A name that a type of the project is written with is no receiver of another type.
        if receiver.of_two && receiver.is_untyped && self.param_typed_through_foreign_path(file, site.symbol, receiver.head)? {
            return Ok(true);
        }
        let head = if receiver.is_capitalized || receiver.of_two { entry_of(receiver.head)? } else { None };
        // A module that is written as a receiver and is no class of the project is a library's.
        if receiver.of_two && head.is_none() && run.states(language, |facts| facts.modules_as_receivers) {
            return Ok(true);
        }
        let shadowed = self.shadowed_locally(file, site.symbol, receiver.head)?;
        if declared.name.is_none() && receiver.of_two && (receiver.is_untyped || declared.by_nearer) && !receiver.is_cut && !is_extension {
            // A type of a library or of the language, except where a field of the name holds the class.
            let of_library = self.receiver_declared_library(site, receiver.bare)?.is_some();
            let holds = || -> Res<bool> { Ok(site.receiver_cut(model).is_some() && only.class.is_some() && self.a_field_holds(receiver, only)?) };
            if of_library && !holds()? {
                return Ok(true);
            }
        }
        if receiver.is_capitalized && !shadowed {
            match head {
                Some(head) => {
                    let family = |file| extension_family(run.path(file), run);
                    if receiver.of_two && family(head.file) == family(file) {
                        // A call on a class of the project is that class's; where a class is bound by evidence alone, the
                        // one that found none is not found again by its member.
                        let by_evidence = facts.is_some_and(|facts| facts.class_names_by_evidence.is_some());
                        if by_evidence || only.class != Some(receiver.head) && !is_extension {
                            return Ok(true);
                        }
                    }
                }
                // `HttpClient.get()` of a class that the project does not have.
                None if receiver.of_two => return Ok(true),
                None => never!(run.gives(language, ManifestFactsHas::LexicalConstants), 15455),
            }
        }
        // A binding of the module states its type as a local does.
        let bound = match declared.name {
            None if receiver.of_two && receiver.is_untyped && !receiver.is_cut && !shadowed && run.states(language, |facts| facts.module_locals_in_scope) => {
                let caller = self.enclosing_callable(file, site.symbol)?;
                let binds = caller.and_then(|caller| caller.of(model).bound_names(model));
                if binds.is_some_and(|names| names.of(model).iter().any(|name| *name == receiver.head)) {
                    None
                } else {
                    let setup = run.texts.keep(SETUP);
                    let caller = self.enclosing_callable(file, setup)?.map(|caller| (caller, self.line_of_call_in(setup)));
                    self.declared_by((file, setup), caller, receiver.head, false)?.map(|bound| run.texts.keep(&bound))
                }
            }
            name => name,
        };
        if let Some(bound) = bound.and_then(Text::said) {
            if self.imported_library_class(file, bound, None)? {
                return Ok(true);
            }
        }
        match declared.name {
            None => self.path_leads_away(site, receiver, only, shadowed),
            Some(name) if only.class == Some(name) || is_extension => Ok(false),
            Some(name) => {
                let entry = if name == Text::EMPTY { None } else { entry_of(name)? };
                if self.declared_names_owner(name, only.file, only.def.name)?
                    || entry.is_some_and(|entry| entry.count == 1 && entry.file == only.file)
                    || receiver.of_two && self.declared_may_hold(name, only.def.name, file, language)?
                {
                    return Ok(false);
                }
                // What is read off a value of a library's type is of some type of a library, and a part that the project adds
                // to one may serve it.
                let off_library = !receiver.of_two && receiver.is_untyped && !declared.by_chain && (entry.is_none() || declared.by_nearer);
                if let Some(class) = only.class.filter(|_| off_library) {
                    if self.library_type_part(TypeRef { name: class, file: only.file })? {
                        let fit = Fit::of_call(run, site.call);
                        never!(fit.count.is_some() || fit.labels.is_some(), 15487);
                        return Ok(false);
                    }
                }
                Ok(true)
            }
        }
    }

    /// Whether the call writes its class through a namespace or a package that is none of the project's
    /// (`System.IO.File.Exists`). A head that is a value is no namespace.
    fn path_leads_away(self, site: Site<'m>, receiver: &Receiver, only: Candidate, shadowed: bool) -> Res<bool> {
        let (Some(class), false, false) = (only.class, receiver.has_call, receiver.of_two) else { return Ok(false) };
        let (run, before) = (self.run, receiver.parts.len() - 1);
        if receiver.parts[before - 1] != class {
            let language = run.language_of(site.file);
            let names_packages = run.states(language, |facts| facts.imports_declared_packages) || run.states(language, |facts| facts.imports_name_packages);
            never!(before >= 3 && names_packages && self.spells_a_package(&receiver.parts[..before]), 15479);
            return Ok(false);
        }
        if shadowed {
            return Ok(false);
        }
        let path: Vec<&str> = receiver.parts[..before].iter().map(|part| run.texts.get(*part)).collect();
        self.qualified_elsewhere(only.file, &path.join("."), class, site.file)
    }

    /// Whether the names are those of packages (`java.nio.file`) and the last one is that of a class.
    fn spells_a_package(self, names: &[Text]) -> bool {
        let is_package = |name: &str| name.starts_with(|c: char| c.is_ascii_lowercase()) && name.chars().all(|c| matches!(c, 'a'..='z' | '0'..='9' | '_'));
        let Some((class, packages)) = names.split_last() else { return false };
        let class = self.run.texts.get(*class);
        let is_class = class.starts_with(|c: char| c.is_ascii_uppercase()) && class.chars().all(is_word) && class.contains(|c: char| c.is_ascii_lowercase());
        is_class && packages.iter().all(|name| is_package(self.run.texts.get(*name)))
    }

    /// Whether the file shows the definition (`Some(true)`), or imports nothing that could show one (`Some(false)`). `None`
    /// where it is out of reach, or where the receiver is something else by its name.
    fn in_reach_by_name(self, site: Site<'m>, receiver: &Receiver, only: Candidate, declared: Option<Text>) -> Res<Option<bool>> {
        let (run, model, texts, file) = (self.run, self.run.model(), &self.run.texts, site.file);
        let (language, class) = (run.language_of(file), only.class);
        // The declared element of an array has the type that the rules before this one read.
        if site.call.receiver_is_element(model).is_some() {
            return Ok(None);
        }
        let parts = &receiver.parts;
        let packages = package_scoped(run, language);
        let on_result = parts.len() > 2 && parts[1..parts.len() - 1].iter().any(|part| texts.get(*part).contains('('));
        // A function is reached through a module, and in a package never through what a call gives.
        if class.is_none() && (packages && on_result || !self.module_receiver(file, receiver.bare, only.file)?) {
            return Ok(None);
        }
        let caller = self.enclosing_callable(file, site.symbol)?;
        if packages && self.is_foreign_value(site, receiver, caller)? {
            return Ok(None);
        }
        // `match_report.close` on a `MatchReport`: the segment right before the member may name its type.
        let before = texts.get(parts[parts.len() - 2]);
        let receiver_name = receiver_segment(before.split('(').next().unwrap_or(""));
        let last = class.map_or("", |class| last_step(texts.get(class)));
        let named_type = if class.is_some() && !receiver_name.is_empty() && receiver_name.chars().all(|c| is_word(c) || c == '$') {
            run.ask(language).type_named_by_receiver()?.and_then(|rule| rule(&receiver_name)).filter(|name| !name.is_empty())
        } else {
            None
        };
        let untyped = || caller.and_then(|caller| caller.of(model).untyped_locals(model));
        if named_type.as_deref() != Some(last) && untyped().is_some_and(|locals| locals.of(model).iter().any(|local| *local == receiver.bare)) {
            return Ok(None);
        }
        if let Some(class) = class {
            let starts_small = texts.get(receiver.head).starts_with(|c: char| c.is_ascii_lowercase() || c == '_' || c == '$');
            let is_blind = declared.is_none() && receiver.is_untyped && receiver.of_two && starts_small;
            if is_blind && run.states(language, |facts| facts.untyped_receiver_needs_class_in_sight) {
                let spelled = texts.keep(&receiver_name);
                if !self.class_in_sight(file, class, only.file, spelled)? && !self.names_class(texts.keep(last), spelled)? {
                    return Ok(None);
                }
            }
            if self.calls_by_path(site) && !self.path_call_in_scope(file, site.receiver_type, TypeRef { name: class, file: only.file })? {
                return Ok(None);
            }
            let owner = if self.tables.class_at.has(only.file, class) { class } else { texts.keep(last) };
            if self.private_class_elsewhere(only.file, file, owner) {
                return Ok(None);
            }
        }
        let evidenced = named_type.is_some_and(|name| last.ends_with(&name))
            || self.same_directory(only.file, file)?
            || self.imports_file(file, only.file)?
            || self.imported_stems_of(file)?.contains(self.stem_of(only.file));
        if evidenced {
            return Ok(Some(true));
        }
        Ok((!on_result && (only.of_imported_project || self.imports_nothing(file)?)).then_some(false))
    }

    /// Whether the receiver is a package from outside of the project or comes from one: by a call that nothing of the project
    /// answers, or from a local that such a call made.
    fn is_foreign_value(self, site: Site<'m>, receiver: &Receiver, caller: Option<model::Id<model::FunctionInfo>>) -> Res<bool> {
        let (texts, file) = (&self.run.texts, site.file);
        let parts = &receiver.parts;
        if self.head_names_foreign_package(file, receiver.bare)? || self.calls_outside(&parts[..parts.len() - 1], file)? {
            return Ok(true);
        }
        let Some(caller) = caller else { return Ok(false) };
        for local in self.locals_in_sight(site.symbol, caller).filter(|local| local.name == receiver.head) {
            let Some(from) = local.from.map(Text::from).filter(|from| texts.get(*from).contains('.')) else { continue };
            let from = self.dotted_parts(from);
            if from.len() == 2 && self.head_names_foreign_package(file, from[0])? || self.calls_outside(&from, file)? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// The type that a receiver is declared with, and what said it.
#[derive(Clone, Copy)]
struct Declared {
    name: Option<Text>,
    /// A binding between the caller's head and the call states what the name is there.
    by_nearer: bool,
    /// The receiver is a chain that leads to a type.
    by_chain: bool,
}
