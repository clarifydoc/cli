//! The call on a local that holds a module (`const bay = require(…)`).

use super::{NameShape, SETUP};
use crate::classes::Hit;
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use link_shared::written::is_name;
use model::{said, says, Confidence, FileId, FunctionInfoLocalTypes, ManifestFactsHas, SymbolLinkStrategy};

/// `/^([A-Za-z_]\w*)\(\)$/`: the callee of a call without arguments.
fn plain_callee(from: &str) -> Option<&str> {
    from.strip_suffix("()").filter(|callee| is_name(callee))
}

impl<'m> Cx<'_, 'm> {
    /// The function of the module that every local of the name holds: one that was loaded by its written name, or what a
    /// function gave that says it returns a module. The module is looked for from the file that writes its name. Any other
    /// value of the name, or a second module, decides nothing.
    // port: src/core/symbol-linker.ts#moduleLocalCall@976089a93a62
    pub(crate) fn module_local_call(self, site: Site<'m>, shape: NameShape) -> Res<Option<Link>> {
        let (model, language) = (self.run.model(), self.run.language_of(site.file));
        let callable = self.find_enclosing_callable(site, site.symbol)?;
        let Some(callable) = callable else { return Ok(None) };
        if self.run.texts.get(site.symbol) == SETUP {
            return Ok(None);
        }
        // What the languages that tell apart upper and lower case have no text of, no local is named.
        let head = match shape.head {
            Some(head) => head,
            None if !self.case_insensitive(language) => return Ok(None),
            None => self.run.texts.keep(self.run.texts.get(site.name).split('.').next().unwrap_or("")),
        };
        let is_head = |name: Text| name == head || self.same_name(language, name, head);
        let locals: Vec<_> = self.caller_locals(site, callable).filter(|local| is_head(local.name.into())).collect();
        if locals.is_empty() || callable.of(model).params.of(model).iter().any(|param| is_head(param.name.into())) {
            return Ok(None);
        }
        if !self.run.gives(language, ManifestFactsHas::ResolveImport) {
            return Ok(None);
        }
        let name = self.run.texts.get(site.name);
        let leaf = self.run.texts.keep(name.split_once('.').map_or("", |(_, leaf)| leaf));
        let mut target = None;
        for local in locals {
            let Some((from, module)) = self.module_in(site, local)? else { return Ok(None) };
            let Some(module) = self.resolve_import(from, module, Some(leaf))? else { return Ok(None) };
            if target.is_some_and(|target| target != module) {
                return Ok(None);
            }
            target = Some(module);
        }
        let Some(target) = target else { return Ok(None) };
        let def = self.tables.symbols.get(target, leaf).filter(|def| def.name == leaf);
        def.map(|def| self.make_link(site, Hit::of(target, def), Confidence::Inferred, SymbolLinkStrategy::ImportFile)).transpose()
    }

    /// The module that a local holds, as it is written, and the file that writes it.
    fn module_in(self, site: Site<'m>, local: &FunctionInfoLocalTypes) -> Res<Option<(FileId, Text)>> {
        let model = self.run.model();
        if says(local.r#type) {
            return Ok(None);
        }
        if let Some(module) = said(local.module(model)) {
            return Ok(Some((site.file, module.into())));
        }
        let given_whole = local.awaited != Some(true) && local.element(model).is_none() && local.from_index.is_none();
        let Some(from) = said(local.from).filter(|_| given_whole && local.destructured(model).is_none() && local.member(model).is_none()) else {
            return Ok(None);
        };
        let Some(callee) = plain_callee(self.run.text(from)) else { return Ok(None) };
        let callee = self.run.texts.keep(callee);
        let mut file = site.file;
        let mut def = self.symbol_in(file, callee)?.filter(|def| def.name == callee);
        if def.is_none() {
            let Some(link) = self.imported_function_link(file, site.symbol, callee)? else { return Ok(None) };
            file = link.target_file;
            def = self.symbol_in(file, link.target_symbol)?.filter(|def| def.name == callee);
        }
        Ok(def.and_then(|def| self.rest_of(*def).returns_module).map(|module| (file, module)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use js_regex::js_regex;

    #[test]
    fn the_walk_over_a_callee_finds_what_the_pattern_finds() {
        for from in ["bay()", "_bay7()", "7bay()", "()", "bay(1)", "bay", "bay()\n", "garage.bay()", "$bay()", "bäy()", "bay()()"] {
            let found = js_regex!(r"^([A-Za-z_]\w*)\(\)$").exec(from, 0);
            assert_eq!(plain_callee(from), found.as_ref().and_then(|found| found.get(1)), "{from:?}");
        }
    }
}
