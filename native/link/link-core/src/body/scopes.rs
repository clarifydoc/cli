//! A name that a namespace, an include, the directory, an import by name, the project or a macro puts in scope (strategies 6a
//! to 6e).

use super::{Asked, Found, Step};
use crate::basics::links::receiver_namespace;
use crate::catalogs::class_catalog::own_constructor;
use crate::imports::bindings::is_wildcard_import;
use crate::imports::Defined;
use crate::languages::{imports_share_scope, textual_include};
use crate::{Cx, Link, Res, Site};
use js_regex::js_regex;
use link_api::Text;
use model::{says, Confidence, FileId, ManifestFactsHas, SymbolLinkStrategy};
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
            never!(!site.reference && textual_include(self.run, asked.analysis.language), 15281);
            match self.of_included_files(site, asked, found.other_refused)? {
                ControlFlow::Continue(()) => {}
                ControlFlow::Break(answer) => return Ok(ControlFlow::Break(answer)),
            }
            if self.run.states(asked.analysis.language, |facts| facts.directory_scope) {
                if let Some(hit) = self.directory_function(site.file, site.name)? {
                    return self.answer(site, (hit.file, hit.def.name, hit.def.line), Confidence::Extracted, SymbolLinkStrategy::Direct);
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
            if let Some((file, found)) = self.macro_definition(site.file, site.name)? {
                let of_file = file == site.file;
                let confidence = if of_file { Confidence::Extracted } else { Confidence::Inferred };
                let strategy = if of_file { SymbolLinkStrategy::Direct } else { SymbolLinkStrategy::ImportFile };
                return self.answer(site, (file, site.name, found.of(self.run.model()).line), confidence, strategy);
            }
        }
        Ok(ControlFlow::Continue(found))
    }

    fn answer<T>(self, site: Site<'m>, target: (FileId, Text, u32), confidence: Confidence, strategy: SymbolLinkStrategy) -> Res<Step<T>> {
        Ok(ControlFlow::Break(Some(self.make_link(site, target, confidence, strategy)?)))
    }

    /// A function by the name of its namespace, or a class of one that is constructed. No function of a namespace is looked up
    /// so far.
    fn through_the_namespace(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Option<Link>> {
        let (texts, language) = (&self.run.texts, asked.analysis.language);
        let name = texts.get(site.name);
        never!(!asked.is_qualified && (says(asked.analysis.declared_namespace) || name.contains('\\')), 15249);
        let leaf = texts.keep(name.rsplit('.').next().unwrap_or(""));
        if self.has_function_namespaces(language) {
            let receiver = site.receiver_type.map(|receiver| texts.get(receiver));
            never!(!asked.is_qualified || receiver_namespace(name, receiver, texts.get(leaf)).is_some(), 15258);
        }
        if !asked.is_qualified || !self.has_class_namespaces(language)? {
            return Ok(None);
        }
        let Some(built) = self.construction_through_namespace(site, leaf)? else { return Ok(None) };
        self.make_link(site, (built.file, built.symbol, built.line), Confidence::Inferred, SymbolLinkStrategy::Constructor).map(Some)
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
            let ends = declarations.is_some_and(|ends| ends.of(model).iter().any(|end| run.path(file).ends_with(run.text(*end))));
            never!(ends, 15299);
            let inline = if is_module { self.imported_item_name_in(site.file, import.source.into(), site.name, file)? } else { None };
            let inline = inline.and_then(Text::said);
            let mut def = match inline {
                Some(inline) => self.symbol_in(file, inline)?,
                None => None,
            };
            if def.is_none() {
                def = self.symbol_in(file, site.name)?;
            }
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
            if is_module && !self.star_forwards(Some(file), given)? {
                continue;
            }
            hits.push(Defined::of(file, *def));
        }
        let [hit] = hits[..] else { return Ok(ControlFlow::Continue(())) };
        never!(other_refused, 15319);
        if site.call.arg_kinds(model).is_some_and(|kinds| !kinds.is_empty()) && self.direct_call_misfit(site, &hit.def)? {
            return Ok(ControlFlow::Break(None));
        }
        self.answer(site, (hit.file, hit.def.name, hit.def.line), Confidence::Inferred, SymbolLinkStrategy::ImportFile)
    }

    /// What an import puts in scope by its name: a member of a module or a type, a class, or a class that is constructed.
    fn by_an_import_of_the_name(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, model, Site { file, name, .. }) = (self.run, self.run.model(), site);
        if let Some(hit) = self.in_scope_member(file, name, false)? {
            let confidence = if hit.named { Confidence::Extracted } else { Confidence::Inferred };
            let Defined { file, def, .. } = hit.found;
            return self.make_link(site, (file, def.name, def.line), confidence, SymbolLinkStrategy::ImportFile).map(Some);
        }
        // `Match(3)` under `import a.b.Match`, in a file that imports nothing whole.
        let binders = self.name_binders(file, name)?;
        if let Some(Defined { file, def, .. }) = self.bound_import_class(file, name, &binders)? {
            return self.make_link(site, (file, def.name, def.line), Confidence::Extracted, SymbolLinkStrategy::ImportFile).map(Some);
        }
        let Some(built) = self.bare_constructed_class(file, site.symbol, name)? else { return Ok(None) };
        let class = built.class.of(model);
        // A trait is not constructed: the call runs what its companion declares.
        if built.is_abstract {
            return self.make_link(site, (built.file, name, class.line), Confidence::Inferred, SymbolLinkStrategy::ClassName).map(Some);
        }
        let (symbol, line) = match own_constructor(run, class, run.language_of(built.file), false) {
            Some(own) => (run.texts.keep(&[run.texts.get(name), ".", run.text(own.name)].concat()), own.line),
            None => (name, class.line),
        };
        self.make_link(site, (built.file, symbol, line), Confidence::Inferred, SymbolLinkStrategy::Constructor).map(Some)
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
        self.make_link(site, (hit.file, hit.symbol, hit.line), Confidence::Inferred, SymbolLinkStrategy::Direct).map(Some)
    }
}
