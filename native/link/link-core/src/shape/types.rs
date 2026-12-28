//! What the text of a call says of a type: a path of types, a construction.

use super::behind;
use crate::{Cx, Site};
use js_regex::JsRegex;
use link_api::{is_said, Text};
use link_shared::written::is_capitalized;
use model::{trim, CallInfoKind, Confidence, LanguagePluginManifestPathCallTypesNeedScope, ManifestFactsHas};
use std::rc::Rc;

impl<'r, 'm> Cx<'r, 'm> {
    fn path_rule(self, site: Site<'m>) -> Option<&'m LanguagePluginManifestPathCallTypesNeedScope> {
        let rule = self.run.facts_for(self.run.language_of(site.file))?.path_call_types_need_scope?;
        Some(rule.of(self.run.model()))
    }

    /// `pathCallTypesNeedScope.typeSegment`.
    fn type_segment(self, site: Site<'m>) -> Option<Rc<JsRegex>> {
        Some(self.run.pattern(self.path_rule(site)?.type_segment?))
    }

    /// `receiverType` as a path: its segments in the separator of the language.
    fn receiver_path(self, site: Site<'m>) -> Option<Vec<&'r str>> {
        let separator = self.run.text(self.path_rule(site)?.separator);
        let receiver = site.receiver_type.and_then(Text::said)?;
        Some(trim(self.run.texts.get(receiver)).split(separator).collect())
    }

    /// Whether the receiver is a type that another type holds (`Garage::Bay::open()`): it is found by no rule for a path.
    // port: src/core/symbol-linker.ts#isAssociatedTypePath@579adb9f6c8c
    pub(crate) fn is_associated_type_path(self, site: Site<'m>) -> bool {
        if !is_said(site.receiver_type) {
            return false;
        }
        let (Some(segment), Some(path)) = (self.type_segment(site), self.receiver_path(site)) else { return false };
        let Some((last, before)) = path.split_last() else { return false };
        if before.is_empty() || behind(self.run.texts.get(site.name), last).is_none() {
            return false;
        }
        before.iter().filter(|name| segment.test(**name)).any(|name| !self.names_module_file(site.file, self.run.texts.keep(name)))
    }

    /// Whether the call writes its receiver as the path of a type, where the language binds such a type by what is in scope.
    pub(crate) fn calls_by_path(self, site: Site<'m>) -> bool {
        self.receiver_path(site).is_some_and(|path| self.is_path_call(site, &path))
    }

    // port: src/core/symbol-linker.ts#isPathCall@10c8fdda345b
    fn is_path_call(self, site: Site<'m>, path: &[&str]) -> bool {
        let (Some(rule), Some(head)) = (self.path_rule(site), path.last()) else { return false };
        let member = behind(self.run.texts.get(site.name), head);
        !rule.self_types.of(self.run.model()).iter().any(|own| self.run.text(*own) == *head) && member.is_some_and(|member| !member.contains('.'))
    }

    /// A path whose last segment is spelled as a type (`crate::Pitch::mow()`), while no class has the name and a file of the
    /// sub-project is the module of it: the call as the lowercase spelling has it, of a function of that module. Only a path
    /// of two or more: an import of a foreign type could bind a bare `Pitch::mow()`.
    // port: src/core/symbol-linker.ts#capitalizedModuleCall@204df32d9502
    pub(crate) fn capitalized_module_call(self, site: Site<'m>) -> Option<Site<'m>> {
        if site.kind != CallInfoKind::Internal || !is_said(site.receiver_type) {
            return None;
        }
        let (Some(segment), Some(path)) = (self.type_segment(site), self.receiver_path(site)) else { return None };
        if !self.is_path_call(site, &path) || path.len() < 2 {
            return None;
        }
        let texts = &self.run.texts;
        let head = path[path.len() - 1];
        let is_class = || self.run.texts.find(head).is_some_and(|head| !self.tables.class_files.of(head).is_empty());
        if !segment.test(head) || is_class() || !self.names_module_file(site.file, texts.keep(head)) {
            return None;
        }
        let rule = self.path_rule(site)?;
        let separator = self.run.text(rule.separator);
        let (module, member) = (path.join(separator), &texts.get(site.name)[head.len() + 1..]);
        Some(Site {
            name: texts.keep(&[&module, separator, member].concat()),
            kind: CallInfoKind::CrossFile,
            target: Some(texts.keep(&module)),
            member: Some(texts.keep(member)),
            module_member: true,
            receiver_type: None,
            confidence: Some(Confidence::Extracted),
            ..site
        })
    }

    /// Whether the call names its class from the outermost scope (`::Garage.park`), in a language that looks constants up by
    /// their scopes.
    // port: src/core/symbol-linker.ts#writtenFromTop@7da3cd7b6e01
    pub(crate) fn written_from_top(self, site: Site<'m>) -> bool {
        site.call.global_scope(self.run.model()).is_some()
            && is_capitalized(self.run.texts.get(site.name))
            && self.run.gives(self.run.language_of(site.file), ManifestFactsHas::LexicalConstants)
    }
}
