//! The last rule, which reads the type arguments of the call, and the link itself.

use super::{Asked, Found};
use crate::link::relation_for_strategy;
use crate::shape::HAS_ANGLE;
use crate::{Cx, Link, Res, Site, SymbolDef};
use js_regex::js_regex;
use link_api::Text;
use model::{Confidence, SymbolLinkStrategy};

impl<'m> Cx<'_, 'm> {
    /// The type that the call hands its generic callee, where it means nothing else, and the link to the definition: how sure
    /// it is.
    pub(super) fn end(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Option<Link>> {
        let (model, Site { file, .. }, Found { file: target_file, owner_class, .. }) = (self.run.model(), site, found);
        let &Asked { internal, bare_name, .. } = asked;
        if found.def.is_none() {
            if let Some(link) = self.type_argument_link(site)? {
                return Ok(Some(link));
            }
        }
        if internal && bare_name && target_file == file && site.via(model).and_then(Text::said).is_none() {
            if let Some(link) = self.made_by_a_factory(site, asked, found.def)? {
                return Ok(Some(link));
            }
        }
        let Some(def) = found.def else { return Ok(None) };
        let relation = relation_for_strategy(found.strategy);
        let mut link = Link { strategy: found.strategy, ..Link::direct(site, (target_file, def.name, def.line), relation) };
        if asked.cross_file {
            link.confidence = site.confidence;
        }
        // A bare name in a class can be a member of a base that the files do not show.
        if link.confidence == Some(Confidence::Extracted) && bare_name && !asked.bare_is_function {
            let owner = if owner_class.is_some() { owner_class } else { self.caller_class(site)? };
            if let Some(owner) = owner.and_then(Text::said) {
                let own = target_file == file && (self.is_under(def.name, owner) || self.member_class_of(target_file, &def) == Some(owner));
                if !own && !self.tables.class_at.has(target_file, def.name) && self.unseen_ancestor(owner, file)? {
                    link.confidence = Some(Confidence::Inferred);
                }
            }
        }
        if def.trait_ambiguous() {
            link.confidence = Some(Confidence::Ambiguous);
        }
        if site.reference {
            return Ok(Some(link));
        }
        self.construction_link(link, site).map(Some)
    }

    /// `context.Set<Entities.Account>()` depends on `Account`, where the project has one class of the name (strategy 8). Of
    /// several only the types of the program would say which.
    fn type_argument_link(self, site: Site<'m>) -> Res<Option<Link>> {
        if self.shape(site.name).is & HAS_ANGLE == 0 {
            return Ok(None);
        }
        let texts = &self.run.texts;
        let argument = js_regex!(r"<\s*([A-Za-z_][\w.]*)").first_group(texts.get(site.name));
        let Some(argument) = argument else { return Ok(None) };
        let name = argument.rsplit('.').next().unwrap_or(argument);
        let Some(name) = texts.find(name) else { return Ok(None) };
        let Some(entry) = self.class_entry_for(self.tables.class_catalog.get(name), site.file, None)? else { return Ok(None) };
        // A bare one that an import of the file takes from a library is that library's.
        let of_library = !argument.contains('.') && self.imported_library_class(site.file, name, None)?;
        if of_library || !self.means_only_class(site.file, entry, name)? {
            return Ok(None);
        }
        let (symbol, line) = entry.constructor.unwrap_or((name, entry.line));
        self.make_link(site, (entry.file, symbol, line), Confidence::Inferred, SymbolLinkStrategy::TypeArgument).map(Some)
    }

    /// The call of a name that holds what an imported factory gave (`const warmup = makeWarmup({ … })`): it reaches the factory,
    /// whatever members the object that was handed to it has. The name is one that the file exports, else a binding of the caller
    /// or of the module.
    fn made_by_a_factory(self, site: Site<'m>, asked: &Asked<'m>, def: Option<SymbolDef>) -> Res<Option<Link>> {
        let (model, file) = (self.run.model(), site.file);
        let made = match def {
            Some(def) => {
                let exports = asked.analysis.exports.of(model).iter();
                let mut of_factory = exports.filter(|export| export.name == def.name && export.line == def.line);
                let factory = of_factory.find_map(|export| export.factory_of.map(Text::from).and_then(Text::said));
                let made = factory.and_then(|factory| self.import_of_factory(file, factory).map(|source| (factory, source)));
                made.filter(|_| !self.tables.class_at.has(file, def.name)).map(|made| (made, Some(def.name)))
            }
            None if site.member.and_then(Text::said).is_some() => None,
            None => self.local_factory_binding(file, site.symbol, site.name)?.map(|bound| ((bound.factory, bound.source), None)),
        };
        let Some((made, exported)) = made else { return Ok(None) };
        if let Some(name) = exported {
            if self.function_name_index(file)?.names.contains(name) {
                return Ok(None);
            }
        }
        self.via_factory_link(site, made, Cx::resolve_call_to_definition_body)
    }
}
