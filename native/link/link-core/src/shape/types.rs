//! What the text of a call says of a type: a path of types, a construction.

use super::{says, NameShape, CLASS_HEAD, NEW_WORD};
use crate::{Cx, Link, Res, Site, SymbolDef};
use js_regex::{dynamic, JsRegex};
use link_api::Text;
use model::{trim, CallFactsHas, CallInfo, CallInfoConstruction, CallInfoKind, FileId, LanguagePluginManifestPathCallTypesNeedScope, Str};
use std::rc::Rc;

impl<'m> Cx<'_, 'm> {
    fn path_rule(self, site: Site<'m>) -> Option<&'m LanguagePluginManifestPathCallTypesNeedScope> {
        let rule = self.run.facts_for(self.run.analysis(site.file).language)?.path_call_types_need_scope?;
        Some(rule.of(self.run.model()))
    }

    /// `pathCallTypesNeedScope.typeSegment`, compiled once for a language.
    fn type_segment(self, site: Site<'m>) -> Option<Rc<JsRegex>> {
        let segment = &self.caches.shape.type_segments[self.run.analysis(site.file).language as usize];
        let compile = || {
            let pattern = self.path_rule(site)?.type_segment?.of(self.run.model());
            Some(dynamic(self.run.text(pattern.source), self.run.text(pattern.flags)).expect("a pattern of the language's facts"))
        };
        segment.get_or_init(compile).clone()
    }

    /// `receiverType` as a path: its segments in the separator of the language.
    fn receiver_path(self, site: Site<'m>) -> Option<Vec<&'m str>> {
        let separator = self.run.text(self.path_rule(site)?.separator);
        let receiver = site.call.receiver_type.filter(|receiver| says(Some(*receiver)))?;
        Some(trim(self.run.text(receiver)).split(separator).collect())
    }

    /// It is one nowhere so far.
    // port: src/core/symbol-linker.ts#isAssociatedTypePath@579adb9f6c8c
    pub(crate) fn is_associated_type_path(self, site: Site<'m>) -> Res<bool> {
        if !says(site.call.receiver_type) {
            return Ok(false);
        }
        let (Some(segment), Some(path)) = (self.type_segment(site), self.receiver_path(site)) else { return Ok(false) };
        let Some((last, before)) = path.split_last() else { return Ok(false) };
        let on_last = || self.run.texts.get(site.name).strip_prefix(last).is_some_and(|rest| rest.starts_with('.'));
        never!(!before.is_empty() && on_last() && before.iter().any(|name| segment.test(*name)), 23465);
        Ok(false)
    }

    // port: src/core/symbol-linker.ts#isPathCall@10c8fdda345b
    fn is_path_call(self, site: Site<'m>, path: &[&str]) -> bool {
        let (Some(rule), Some(head)) = (self.path_rule(site), path.last()) else { return false };
        let member = self.run.texts.get(site.name).strip_prefix(head).and_then(|rest| rest.strip_prefix('.'));
        !rule.self_types.of(self.run.model()).iter().any(|own| self.run.text(*own) == *head) && member.is_some_and(|member| !member.contains('.'))
    }

    /// Finds none so far.
    // port: src/core/symbol-linker.ts#capitalizedModuleCall@204df32d9502
    pub(crate) fn capitalized_module_call(self, site: Site<'m>) -> Res<()> {
        if site.call.kind != CallInfoKind::Internal || !says(site.call.receiver_type) {
            return Ok(());
        }
        let (Some(segment), Some(path)) = (self.type_segment(site), self.receiver_path(site)) else { return Ok(()) };
        if !self.is_path_call(site, &path) || path.len() < 2 {
            return Ok(());
        }
        let head = path[path.len() - 1];
        let is_class = || self.run.texts.find(head).is_some_and(|head| !self.tables.class_files.of(head).is_empty());
        never!(segment.test(head) && !is_class(), 23480);
        Ok(())
    }

    /// Finds none so far.
    // port: src/core/symbol-linker.ts#bareNestedConstruction@aa02b14821be
    pub(crate) fn bare_nested_construction(self, site: Site<'m>, shape: NameShape) -> Res<()> {
        let (model, language) = (self.run.model(), self.run.analysis(site.file).language);
        if shape.parts > 2 || shape.is & CLASS_HEAD == 0 {
            return Ok(());
        }
        if self.run.loaded_facts_for(language).and_then(|facts| facts.nested_types_scope_bare) != Some(true) {
            return Ok(());
        }
        if shape.parts == 2 {
            let names: &[Str] = self.run.facts_for(language).and_then(|facts| facts.constructor_names).map_or(&[], |names| names.of(model));
            if !shape.tail.is_some_and(|tail| names.iter().any(|name| Text::from(*name) == tail)) {
                return Ok(());
            }
        }
        outside!(22772)
    }

    /// Whether what the call gives cannot be what the function takes. It is so nowhere so far.
    // port: src/core/symbol-linker.ts#directCallMisfit@c5345e4d3399
    pub(crate) fn direct_call_misfit(self, site: Site<'m>, _target: FileId, def: &SymbolDef) -> Res<bool> {
        let model = self.run.model();
        let facts = self.run.loaded_facts_for(self.run.analysis(site.file).language);
        let Some(calls) = facts.and_then(|facts| facts.calls) else { return Ok(false) };
        let has = |hook| calls.of(model).has.get(model, hook).is_some();
        if !has(CallFactsHas::OverloadTypeKey) || !has(CallFactsHas::MisfitCheckedParam) || self.run.texts.get(def.name).contains('.') {
            return Ok(false);
        }
        let kinds = site.call.arg_kinds(model).map_or(&[][..], |kinds| kinds.of(model));
        never!(kinds.iter().any(|kind| self.run.text(*kind).starts_with('@')), 19718);
        Ok(false)
    }

    /// The link to the constructor where the call builds the class it names; so far the link stays as it is.
    // port: src/core/symbol-linker.ts#constructionLink@ccfcfef780bb
    pub(crate) fn construction_link(self, link: Link, call: &CallInfo) -> Res<Link> {
        never!(call.construction(self.run.model()) == Some(CallInfoConstruction::Literal), 5972);
        let counted = call.arg_count.is_some() && call.arg_count_approximate.is_none();
        if !counted && self.shape(link.call_name).is & NEW_WORD == 0 {
            return Ok(link);
        }
        never!(self.tables.class_at.get(link.target_file, link.target_symbol).is_some(), 5980);
        Ok(link)
    }

    /// Whether the call names its class from the outermost scope (`::Garage.park`). None does so far.
    // port: src/core/symbol-linker.ts#writtenFromTop@7da3cd7b6e01
    pub(crate) fn written_from_top(self, site: Site<'m>) -> Res<bool> {
        never!(site.call.global_scope(self.run.model()).is_some(), 13517);
        Ok(false)
    }
}
