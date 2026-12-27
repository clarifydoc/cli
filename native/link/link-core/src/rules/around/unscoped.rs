//! The link of a call by all the rules: what the body says, under the names that the call can have, and what the facts of the
//! call then leave of it.

use crate::calls::{guards, Dropped};
use crate::flow::merged_verdict;
use crate::link::relation_for_strategy;
use crate::scopes::span_holds;
use crate::shape::dotted_leaf;
use crate::tables::{bare_supertype_name, CallSite};
use crate::{Cx, InvokeVerdict, Link, LinkForm, Res, Site, Told};
use js_regex::js_regex;
use link_api::Text;
use model::{
    CallInfoConstruction, CallInfoKind, CallInfoThroughVerb, ClassInfo, Confidence, DeclarationSpan, FunctionInfo, Id, ManifestFactsHas, SymbolLinkStrategy,
};

/// `TYPED_RECEIVER_STRATEGIES`: the rules that go by the type of the receiver.
const BY_RECEIVER_TYPE: [SymbolLinkStrategy; 3] = [SymbolLinkStrategy::Injection, SymbolLinkStrategy::InterfaceRedirect, SymbolLinkStrategy::DiBinding];

impl<'r, 'm> Cx<'r, 'm> {
    /// What the facts say of a call that invokes a value. Where the line does not tell which of several functions of one name
    /// it stands in, they say it together.
    // port: src/core/symbol-linker.ts#invokeVerdict@25f8fb7f80e3
    fn invoke_verdict(self, site: Site<'m>) -> Option<InvokeVerdict> {
        let Site { file, symbol, line, name: call, .. } = site;
        let sites = self.tables.invoke_sites.as_ref().filter(|sites| sites.files.contains(file))?;
        let ids = self.tables.line_twins.as_ref().map(|twins| twins.ids_at(self, file, symbol, line, site.column(), call));
        let said = ids.unwrap_or_else(|| vec![symbol]).into_iter().filter_map(|symbol| sites.sites.get(CallSite { file, symbol, line, call }).cloned());
        said.reduce(merged_verdict)
    }

    /// The link of the call by all the rules.
    // port: src/core/symbol-linker.ts#resolveCallAt@b4d38f9be4e7
    pub(crate) fn resolve_call_at(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let (file, name) = (site.file, site.name);
        let site = self.unless_bound_here(site);
        let via = site.via(model).and_then(Text::said);
        let invoke = if site.passed(model).is_none() && via.is_none() { self.invoke_verdict(site) } else { None };
        if invoke == Some(InvokeVerdict::Suppress) {
            return Ok(None);
        }
        let mut link = self.resolve_call_unscoped(site)?;
        if link.is_none() {
            link = self.by_the_fallback_name(site)?;
        }
        if link.is_none() {
            link = self.trait_impl_on_caller_type(site)?;
        }
        let Some(mut link) = link else { return Ok(None) };
        let own_file = link.target_file == file;
        let is_reached = match &invoke {
            None => true,
            Some(InvokeVerdict::Field { field, of }) => self.lands_on_field(*field, *of, &link),
            // What a factory gives holds functions that the factory runs: a call of the binding invokes another thing.
            Some(_) if link.strategy == SymbolLinkStrategy::FactoryVia => true,
            Some(InvokeVerdict::Spans(spans)) => own_file && (link.confidence == Some(Confidence::Inferred) || self.on_declaration(spans, &link)),
            Some(_) => own_file,
        };
        if !is_reached {
            return Ok(None);
        }
        let symbol = texts.get(link.target_symbol);
        if let Some(span) = site.call.declared_at(model).filter(|_| own_file) {
            let of_name = || symbol.strip_prefix(texts.get(name)).is_some_and(|rest| rest.starts_with('.'));
            if link.target_symbol == name || link.strategy == SymbolLinkStrategy::Constructor && of_name() {
                link = self.pinned_to_declaration(site, span, link)?;
            }
        }
        if site.call.bound_outside(model).is_some() && site.kind != CallInfoKind::CrossFile && own_file && link.target_symbol == name {
            return Ok(None);
        }
        if own_file && site.line != 0 && run.states(run.language_of(file), |stated| stated.lexical_call_scope) {
            return self.of_the_class_in_scope(site, link);
        }
        Ok(Some(link))
    }

    /// The link to a member of a class that the file declares several times: where the scopes of the call name another one of
    /// them, the link goes to its member of the name, and there is none where that class has no such member.
    fn of_the_class_in_scope(self, site: Site<'m>, link: Link) -> Res<Option<Link>> {
        let (run, model, file, line) = (self.run, self.run.model(), site.file, link.target_line);
        let written = run.texts.get(link.target_symbol).split_once('.').filter(|(owner, _)| !owner.is_empty());
        let Some((owner, member)) = written.map(|(owner, member)| (run.texts.keep(owner), member)) else { return Ok(Some(link)) };
        if self.twins(file).called(run, owner).len() < 2 {
            return Ok(Some(link));
        }
        let Told::Is(chosen) = self.local_class_definition(Site::unwritten(file, site.symbol, owner, site.line))? else { return Ok(Some(link)) };
        let (chosen, classes) = (chosen.of(model), run.analysis(file).classes.of(model));
        let holds = |class: &ClassInfo, line: u32| class.line <= line && line <= class.end_line;
        if holds(chosen, line) {
            return Ok(Some(link));
        }
        // A class of a function beside one at the top is reached through what the function returns and never by the bare name.
        let reached = self.twins(file).called(run, owner).find(|class| holds(&classes[*class as usize], line));
        if reached.is_some_and(|reached| !self.twins(file).classes_by_name(run).contains(&reached)) {
            return Ok(Some(link));
        }
        // `super().play()` in `class Club(Club)`: the name is that class, and the base's member runs.
        if link.strategy == SymbolLinkStrategy::Inheritance && holds(chosen, site.line) {
            return Ok(Some(link));
        }
        let method = chosen.methods.of(model).iter().find(|method| run.text(method.name) == member);
        Ok(method.map(|method| Link { target_line: method.line, ..link }))
    }

    /// The call as one inside the file where an import explains it and does not bind its name: a scope of the file declares
    /// the name, or the import is of all of a class (`import static club.Kit.*`) and the file sees another class of the head.
    fn unless_bound_here(self, site: Site<'m>) -> Site<'m> {
        let (run, model) = (self.run, self.run.model());
        if site.kind != CallInfoKind::CrossFile {
            return site;
        }
        let from = run.imports_of(site.file).iter().filter(|import| Some(Text::from(import.source)) == site.target);
        let said = |text: Option<Text>| text.and_then(Text::said).is_some();
        if site.call.declared_at(model).is_some()
            && !said(site.via(model))
            && !said(site.member)
            && from.clone().any(|import| run.specifiers(import).has(site.name))
        {
            return site.internal();
        }
        let head = run.texts.get(site.name).split_once('.').filter(|_| said(site.target)).map(|(head, _)| run.texts.keep(head));
        let yields = |head| from.clone().next().is_some() && from.clone().all(|import| self.star_yields_in(site.file, import, head));
        if head.is_some_and(yields) {
            return site.internal();
        }
        site
    }

    /// The link by the name that the reader gives a path whose head has no known type (`CallInfo.fallbackName`).
    ///
    /// Of the end of a longer path (`kit.Wash` of `bus.kit.Wash`) the first name is a member of what the head names, so no local
    /// of that name is what it reads. Where that finds nothing sure, the local is the guess: a field is often called like the
    /// value it holds. Not where the local is the head itself, where the guess is a weak one or the caller, or where its class
    /// has a field of the name.
    fn by_the_fallback_name(self, site: Site<'m>) -> Res<Option<Link>> {
        let (model, texts, calls) = (self.run.model(), &self.run.texts, &self.caches.calls);
        let Some(fallback) = site.fallback_name(model).map(Text::from).and_then(Text::said) else { return Ok(None) };
        let receiver_type = site.fallback_receiver_type(model).map(Text::from).and_then(Text::said).or(site.receiver_type);
        let tailed = Site { name: fallback, receiver_type, ..site.without(Dropped::FALLBACK) };
        let (name, end) = (texts.get(site.name), texts.get(fallback));
        let tail = end.split_once('.').filter(|_| name.strip_suffix(end).is_some_and(|before| before.ends_with('.')));
        let tail = tail.map(|(tail, _)| texts.keep(tail));
        let _tail = guards::set(&calls.tail_head, tail);
        let mut link = self.resolve_call_unscoped(tailed)?;
        let unsure = link.is_none_or(|link| link.confidence == Some(Confidence::Ambiguous));
        if let Some(tail) = tail.and_then(Text::said).filter(|tail| unsure && name.split('.').next() != Some(texts.get(*tail))) {
            calls.tail_head.set(None);
            let bound = self.resolve_call_unscoped(tailed)?;
            let is_guess = |bound: &Link| {
                bound.confidence != Some(Confidence::Ambiguous)
                    && (bound.target_file, bound.target_symbol) != (site.file, site.symbol)
                    && !self.holds_field_named(bound, tail)
            };
            link = bound.filter(is_guess).or(link);
        }
        Ok(link.map(|link| Link { call_name: site.name, ..link }))
    }

    /// A link to a function or a class of the caller's own file, held to the declaration that the scopes bind the name to.
    // port: src/core/symbol-linker.ts#pinnedToDeclaration@3e6677ace466
    fn pinned_to_declaration(self, site: Site<'m>, span: Id<DeclarationSpan>, link: Link) -> Res<Link> {
        let (run, model) = (self.run, self.run.model());
        if self.on_declaration(&[span], &link) {
            return Ok(Link { declared: true, ..link });
        }
        // The class that is written there, where the index has a later one of its name.
        let mut classes = run.analysis(site.file).classes.of(model).iter();
        if let Some(class) = classes.find(|class| run.class_name(class) == site.name && span_holds(span.of(model), class.line, None)) {
            let link = if link.strategy == SymbolLinkStrategy::Constructor { Self::by_strategy(link, SymbolLinkStrategy::Direct) } else { link };
            let on_class = Link { target_symbol: site.name, target_line: class.line, target_column: None, declared: true, ..link };
            return if site.reference { Ok(on_class) } else { self.construction_of(on_class, site, Some(class)) };
        }
        // Who declares the name hands the function on, or a factory gives it back.
        if link.confidence == Some(Confidence::Inferred) || link.strategy == SymbolLinkStrategy::FactoryVia {
            return Ok(link);
        }
        // `handedToHolder`.
        outside!(13354)
    }

    /// `<Self as Ranked>::rank(self)`, where the project has no trait `Ranked`: what the caller's own type declares for that
    /// trait, other than the caller itself.
    // port: src/core/symbol-linker.ts#traitImplOnCallerType@b7c7f7fe6d0b
    fn trait_impl_on_caller_type(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let Some(wanted) = site.call.fallback_trait(model).map(|wanted| run.text(wanted)).filter(|wanted| !wanted.is_empty()) else { return Ok(None) };
        let name = texts.get(site.name).replace("::", ".");
        let Some(leaf) = dotted_leaf(&name) else { return Ok(None) };
        let Some(owner) = self.caller_class(site)?.and_then(Text::said) else { return Ok(None) };
        let Some(class) = self.tables.class_at.get(site.file, owner) else { return Ok(None) };
        let symbol = texts.keep(&[texts.get(owner), ".", leaf].concat());
        // A type has one definition of the name for each trait, so the caller is told by its lines.
        let is_caller = |method: &FunctionInfo| symbol == site.symbol && site.line >= method.line && site.line <= method.end_line;
        let of_trait = |method: &FunctionInfo| method.trait_impl(model).is_some_and(|of| bare_supertype_name(run.text(of)) == wanted);
        let mut methods = class.of(model).methods.of(model).iter();
        let Some(method) = methods.find(|method| run.text(method.name) == leaf && of_trait(method) && !is_caller(method)) else { return Ok(None) };
        let link = Link::direct(site, (site.file, symbol, method.line), relation_for_strategy(SymbolLinkStrategy::Direct));
        Ok(Some(Link { confidence: Some(Confidence::Inferred), via_type: Some(owner), via_type_file: Some(site.file), form: LinkForm::Made, ..link }))
    }

    /// The link by the body of the rules, with what the call says of itself held against it.
    // port: src/core/symbol-linker.ts#resolveCallUnscoped@db99b32064f2
    // port: src/core/symbol-linker.ts#resolveRun@f0db76cc5ccd
    fn resolve_call_unscoped(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let (call, language) = (site.call, run.language_of(site.file));
        let mut link = self.resolve_call_to_definition_body(site)?;
        if !site.reference {
            link = self.own_over_unfit_import(site, link)?;
            if link.is_none() {
                link = self.through_namespace_by_bare_name(site)?;
            }
        }
        let is_built = |link: &Link| link.strategy == SymbolLinkStrategy::Constructor;
        // A literal of a type (`Kit{…}`) builds it: a function of the name is nothing it means.
        if link.is_some_and(|link| !is_built(&link)) && call.construction(model) == Some(CallInfoConstruction::Literal) {
            let name = texts.keep(&["new ", &texts.get(site.name).replace("::", ".")].concat());
            let built = self.resolve_call_to_definition_body(Site { name, ..site })?;
            link = built.filter(is_built).map(|link| Link { call_name: site.name, ..link });
        }
        // `::draw(…)` names the function of no namespace.
        if let Some(at) = link.filter(|_| call.global_scope(model).is_some() && !run.gives(language, ManifestFactsHas::LexicalConstants)) {
            if !self.declared_globally(&at) {
                let on_line = |line| Link { target_line: line, ..at };
                let mut named = self.functions_named(at.target_file, site.name).map(|function| function.of(model).line);
                let global = named.find(|line| self.declared_globally(&on_line(*line))).filter(|_| at.target_symbol == site.name);
                // `reachedFromGlobalScope`.
                let Some(line) = global else { outside!(13837) };
                link = Some(on_line(line));
            }
        }
        if let Some(at) = link.filter(|_| call.namespace_qualified(model).is_some_and(|path| !run.text(path).is_empty())) {
            if self.names_method(&at) {
                link = None;
            } else if self.declared_globally(&at) {
                // `namespacesOwnFunction`.
                outside!(13842);
            }
        }
        if let Some(at) = link.filter(|link| is_built(link) && call.arg_count.is_some()) {
            if self.converts_by_name(language, site.name)? {
                link = Some(Self::by_strategy(self.on_built_class(at), SymbolLinkStrategy::ClassName));
            }
        }
        if call.jump(model).is_some() {
            link = link.map(|link| Link { jump: true, ..link });
        }
        if let Some(verb) = site.through_verb(model) {
            let parts = texts.get(site.name).split('.').count();
            if parts == 1 {
                link = self.verb_receiver_member(site, verb, link)?;
            } else {
                // Nothing here says whose member a chain names: neither its last name alone nor what built its head does.
                let is_guess = |link: &Link| match link.strategy {
                    SymbolLinkStrategy::UniqueGlobal | SymbolLinkStrategy::UniqueGlobalBlind => true,
                    SymbolLinkStrategy::FactoryVia => parts > 2,
                    _ => false,
                };
                link = link.filter(|link| !is_guess(link));
            }
        }
        Ok(link.map(|link| {
            // One of several values that a record holds under the key is a guess, whichever rule found it.
            let confidence = if call.alternative(model) == Some(true) { Some(Confidence::Ambiguous) } else { link.confidence };
            Link { target_line: self.accessor_twin_line(&link, site), confidence, ..link }
        }))
    }

    /// The link of a bare name that is called through a verb of functions (`kit.call(shirt)`). It reads as a call of a function
    /// `kit`; where there is none, it is the method that the object names like the verb.
    // port: src/core/symbol-linker.ts#verbReceiverMember@e6090cfca2e4
    fn verb_receiver_member(self, site: Site<'m>, verb: CallInfoThroughVerb, link: Option<Link>) -> Res<Option<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        if let Some(link) = link {
            let is_function = || self.functions_named(link.target_file, link.target_symbol).any(|function| function.of(model).line == link.target_line);
            if link.target_symbol != site.name || is_function() {
                return Ok(Some(link));
            }
        }
        let verb = match verb {
            CallInfoThroughVerb::Call => "call",
            CallInfoThroughVerb::Apply => "apply",
        };
        let name = texts.get(site.name);
        let binds = |specifier: &str| specifier == name || specifier.strip_suffix(name).is_some_and(|before| before.ends_with(" as "));
        let imports = self.imports_at_line(site.file, Some(site.line));
        let bound_by_import = imports.iter().any(|import| import.specifiers.of(model).iter().any(|specifier| binds(run.text(*specifier))));
        let bound_here = self.shadowed_locally(site.file, site.symbol, site.name)?;
        let member = texts.keep(&[name, ".", verb].concat());
        let found = self.resolve_call_to_definition_body(Site { name: member, ..site.without(Dropped::THROUGH_VERB) })?;
        let is_member = |found: &Link| {
            if bound_here {
                let of_verb = texts.get(found.target_symbol).strip_suffix(verb).is_some_and(|owner| owner.ends_with('.'));
                return BY_RECEIVER_TYPE.contains(&found.strategy) && of_verb;
            }
            found.target_symbol == member && (found.target_file == site.file || bound_by_import)
        };
        Ok(found.filter(is_member).map(|found| Link { call_name: site.name, ..found }).or(link))
    }

    /// The function or the class that a call through a namespace (`league::draw()`) names, found by its bare name where no rule
    /// for namespaces answers.
    // port: src/core/symbol-linker.ts#throughNamespaceByBareName@cc1c60ab8b20
    fn through_namespace_by_bare_name(self, site: Site<'m>) -> Res<Option<Link>> {
        let (texts, language) = (&self.run.texts, self.run.language_of(site.file));
        if site.kind != CallInfoKind::Internal || site.receiver_type.is_none() {
            return Ok(None);
        }
        let name = texts.get(site.name);
        let Some((_, leaf)) = name.split_once('.').filter(|(head, _)| !head.is_empty()) else { return Ok(None) };
        let path = crate::basics::links::receiver_namespace(name, site.receiver_type.map(|of| texts.get(of)), leaf);
        if path.is_none() || !js_regex!(r"^[A-Za-z_]\w*$").test(leaf) {
            return Ok(None);
        }
        if !self.has_function_namespaces(language) && !self.has_class_namespaces(language)? {
            return Ok(None);
        }
        // `namespaceScope`.
        outside!(13456)
    }
}

#[cfg(test)]
mod tests;
