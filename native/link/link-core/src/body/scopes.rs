//! A name that a namespace, an include, the directory, an import by name, the project or a macro puts in scope (strategies 6a
//! to 6e).

use super::{Asked, Found, Step};
use crate::basics::links::receiver_namespace;
use crate::calls::NamespaceCall;
use crate::catalogs::class_catalog::own_constructor;
use crate::classes::Hit;
use crate::imports::bindings::is_wildcard_import;
use crate::imports::Defined;
use crate::languages::{imports_share_scope, textual_include};
use crate::rules::modules::namespaced::NamespacedHit;
use crate::{Cx, Link, Res, Site, TypeRef};
use js_regex::js_regex;
use link_api::Text;
use model::{said, says, Confidence, ManifestFactsHas, SymbolLinkStrategy};
use std::ops::ControlFlow;

impl<'m> Cx<'_, 'm> {
    /// What the name is in the scopes that the file sees without a path to them. All but the reads of a namespace are for a
    /// bare name that is called.
    pub(super) fn in_the_scopes(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        if !asked.internal {
            return Ok(ControlFlow::Continue(found));
        }
        if let Some(link) = self.through_the_namespace(site, asked)? {
            return Ok(ControlFlow::Break(Some(link)));
        }
        if !asked.is_qualified {
            // What a textual include brings is the file's own text: no other scope answers for it.
            if !site.reference && textual_include(self.run, asked.analysis.language) {
                let Some(hit) = self.included_definition(site.file, site.name)? else { return Ok(ControlFlow::Break(None)) };
                return Ok(self.answer(site, hit, Confidence::Inferred, SymbolLinkStrategy::ImportFile));
            }
            match self.of_included_files(site, asked, found.other_refused)? {
                ControlFlow::Continue(()) => {}
                ControlFlow::Break(answer) => return Ok(ControlFlow::Break(answer)),
            }
            if self.run.states(asked.analysis.language, |facts| facts.directory_scope) {
                if let Some(hit) = self.directory_function(site.file, site.name) {
                    return Ok(self.answer(site, hit, Confidence::Extracted, SymbolLinkStrategy::Direct));
                }
            }
        }
        if site.reference {
            return Ok(ControlFlow::Continue(found));
        }
        if !asked.is_qualified {
            if let Some(link) = self.by_an_import_of_the_name(site)? {
                return Ok(ControlFlow::Break(Some(link)));
            }
        }
        if let Some(link) = self.in_the_project(site, asked)? {
            return Ok(ControlFlow::Break(Some(link)));
        }
        // A macro is what a call falls back on where no function of the name is in scope.
        if !asked.is_qualified {
            if let Some(link) = self.macro_called(site)? {
                return Ok(ControlFlow::Break(Some(link)));
            }
        }
        Ok(ControlFlow::Continue(found))
    }

    fn macro_called(self, site: Site<'m>) -> Res<Option<Link>> {
        let Some((file, called)) = self.macro_definition(site.file, site.name)? else { return Ok(None) };
        let (confidence, strategy) =
            if file == site.file { (Confidence::Extracted, SymbolLinkStrategy::Direct) } else { (Confidence::Inferred, SymbolLinkStrategy::ImportFile) };
        Ok(Some(self.make_link(site, (file, site.name, called.of(self.run.model()).line), confidence, strategy)))
    }

    /// A function by the name of its namespace, or a class of one that is constructed.
    fn through_the_namespace(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Option<Link>> {
        let (texts, language) = (&self.run.texts, asked.analysis.language);
        let name = texts.get(site.name);
        let is_the_caller = |hit: &Defined| hit.file == site.file && hit.def.name == site.symbol;
        if !asked.is_qualified && (says(asked.analysis.declared_namespace) || name.contains('\\')) {
            let names = self.names_in_the_namespace(site, asked);
            let found = self.namespaced_function(site.file, &names, false, None)?.map(|found| found.hit);
            if let Some(hit) = found.filter(|hit| !is_the_caller(hit)) {
                let confidence = if hit.file == site.file { Confidence::Extracted } else { Confidence::Inferred };
                return Ok(Some(self.make_link(site, hit, confidence, SymbolLinkStrategy::Direct)));
            }
        }
        let (_, leaf) = self.ends_of(site, asked);
        if self.has_function_namespaces(language) {
            let path = receiver_namespace(name, site.receiver_type.map(|receiver| texts.get(receiver)), texts.get(leaf));
            let found = if asked.is_qualified && path.is_none() {
                None
            } else {
                self.function_through_namespace((site.file, site.symbol), NamespaceCall::of(site), leaf, path.filter(|_| asked.is_qualified))?
            };
            if let Some(NamespacedHit { hit, contested }) = found {
                // `league::rank(kit)` in a `rank` of another namespace is no call of itself.
                if !is_the_caller(&hit) || asked.is_qualified && self.in_another_namespace(site, (hit.file, hit.def)) {
                    let confidence = if hit.file == site.file && !contested { Confidence::Extracted } else { Confidence::Inferred };
                    return Ok(Some(self.make_link(site, hit, confidence, SymbolLinkStrategy::Direct)));
                }
            }
        }
        if !asked.is_qualified || !self.has_class_namespaces(language) {
            return Ok(None);
        }
        let Some(built) = self.construction_through_namespace(site, leaf)? else { return Ok(None) };
        Ok(Some(self.make_link(site, built, Confidence::Inferred, SymbolLinkStrategy::Constructor)))
    }

    /// The names that a bare call can mean where a file states its namespace: `wash()` is that of the namespace, else the global one.
    /// `\League\wash()` begins at the top, `Kit\wash()` in the namespace of the caller.
    fn names_in_the_namespace(self, site: Site<'m>, asked: &Asked<'m>) -> Vec<String> {
        let run = self.run;
        let name = run.texts.get(site.name);
        if let Some(name) = name.strip_prefix('\\') {
            return vec![name.to_owned()];
        }
        let of_caller = self.enclosing_callable(site.file, site.symbol).and_then(|caller| caller.of(run.model()).namespace(run.model()));
        let mut names = vec![name.to_owned()];
        if let Some(namespace) = said(of_caller.or(asked.analysis.declared_namespace)) {
            names.insert(0, [run.text(namespace), "\\", name].concat());
            names.truncate(if name.contains('\\') { 1 } else { 2 });
        }
        names
    }

    /// The function of the one file that defines the name, among those that put all their names in the scope of the caller: a
    /// script that it reads in, or a module that it imports whole.
    fn of_included_files(self, site: Site<'m>, asked: &Asked<'m>, other_refused: bool) -> Res<Step<()>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let (language, imports) = (asked.analysis.language, run.imports_of(site.file));
        let shares_scope = imports_share_scope(run, language);
        if !shares_scope && !imports.iter().any(|import| is_wildcard_import(run, import)) {
            return Ok(ControlFlow::Continue(()));
        }
        let declarations = run.facts_for(language).filter(|_| shares_scope).and_then(|facts| facts.declaration_extensions);
        let mut hits: Vec<Defined> = Vec::new();
        for import in imports {
            // A script that it runs shares no names with it, and no more does an import that binds only those it lists.
            if import.executes(model).is_some() || import.names_only.is_some() {
                continue;
            }
            let is_module = !shares_scope;
            if is_module && !is_wildcard_import(run, import) {
                continue;
            }
            let source = run.text(import.source);
            let mut file = self.import_path(import.source.into(), site.file)?;
            // A path from `self` or `super` begins at the module that the import stands in, which can be a block that nothing
            // here sees.
            if file.is_none() && is_module && !js_regex!(r"^(?:self|super)(?:::|$)").test(source) && run.gives(language, ManifestFactsHas::ResolveImport) {
                file = self.resolve_import(site.file, import.source.into(), None)?;
            }
            let Some(file) = file.filter(|file| *file != site.file && !hits.iter().any(|hit| hit.file == *file)) else { continue };
            // A header declares what the files beside it define.
            let endings = declarations.map_or(&[][..], |endings| endings.of(model));
            if endings.iter().any(|end| run.path(file).ends_with(run.text(*end))) {
                for body in self.definitions_beside(file, endings, site.name).into_iter().filter(|body| body.file != site.file) {
                    match hits.iter_mut().find(|hit| hit.file == body.file) {
                        Some(hit) => *hit = body,
                        None => hits.push(body),
                    }
                }
            }
            let inline = if is_module { self.imported_item_name_in(site.file, import.source.into(), site.name, file)? } else { None };
            let inline = inline.and_then(Text::said);
            let def = inline.and_then(|inline| self.symbol_in(file, inline)).or_else(|| self.symbol_in(file, site.name));
            let Some(def) = def else {
                if is_module {
                    // `from app.hub import *`, where the hub only passes on what it imports whole itself.
                    let through = self.star_chain_definition(site.file, file, site.name)?;
                    if let Some(through) = through.filter(|through| hits.iter().all(|hit| hit.file != through.file)) {
                        hits.push(through);
                    }
                }
                continue;
            };
            if texts.get(def.name).contains('.') {
                continue;
            }
            let given = if inline == Some(def.name) { site.name } else { def.name };
            if is_module && !self.star_forwards(Some(file), given) {
                continue;
            }
            hits.push(Defined::of(file, *def));
        }
        let [hit] = hits[..] else { return Ok(ControlFlow::Continue(())) };
        // Taken from a member that the call cannot mean, it is no call of a function either that it gives too much.
        if other_refused && self.passes_too_many(language, hit.file, hit.def.name, site.call) {
            return Ok(ControlFlow::Break(None));
        }
        if site.call.arg_kinds(model).is_some_and(|kinds| !kinds.is_empty()) && self.direct_call_misfit(site, hit.file, &hit.def)? {
            return Ok(ControlFlow::Break(None));
        }
        Ok(self.answer(site, hit, Confidence::Inferred, SymbolLinkStrategy::ImportFile))
    }

    /// What an import puts in scope by its name: a member of a module or a type, a class, or a class that is constructed.
    fn by_an_import_of_the_name(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, model, Site { file, name, .. }) = (self.run, self.run.model(), site);
        if let Some(hit) = self.in_scope_member(file, name, false)? {
            return Ok(Some(self.in_scope_link(site, hit)));
        }
        // `Match(3)` under `import a.b.Match`, in a file that imports nothing whole.
        let binders = self.name_binders(file, name);
        if let Some(Defined { file, def, .. }) = self.bound_import_class(file, name, &binders)? {
            return Ok(Some(self.make_link(site, Hit::of(file, &def), Confidence::Extracted, SymbolLinkStrategy::ImportFile)));
        }
        let Some(built) = self.bare_constructed_class(file, site.symbol, name)? else { return Ok(None) };
        let class = built.class.of(model);
        // A trait is not constructed: the call runs what its companion declares.
        if built.is_abstract {
            return Ok(Some(self.make_link(site, (built.file, name, class.line), Confidence::Inferred, SymbolLinkStrategy::ClassName)));
        }
        let own = own_constructor(run, class, run.language_of(built.file), false);
        let target = self.constructor_or_class(TypeRef { name, file: built.file }, class.line, own);
        Ok(Some(self.make_link(site, target, Confidence::Inferred, SymbolLinkStrategy::Constructor)))
    }

    /// A procedure that the global scope of the project holds, bare or behind the name of its module.
    fn in_the_project(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Option<Link>> {
        let texts = &self.run.texts;
        if site.call.with_member(self.run.model()).is_some() {
            return Ok(None);
        }
        let (head, leaf) = match texts.get(site.name).rsplit_once('.') {
            Some((head, leaf)) => (asked.of_two.then(|| texts.keep(model::trim(head))), texts.keep(leaf)),
            None => (Some(Text::EMPTY), site.name),
        };
        let Some(hit) = self.project_global_member(site.file, site.symbol, head, leaf, site.line)? else { return Ok(None) };
        Ok(Some(self.make_link(site, hit, Confidence::Inferred, SymbolLinkStrategy::Direct)))
    }
}
