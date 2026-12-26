//! The call on a local that holds a module (`const bay = require(…)`).

use super::{says, NameShape};
use crate::{Cx, Res, Site};
use link_api::Text;
use model::ManifestFactsHas;

/// `/^([A-Za-z_]\w*)\(\)$/`: the callee of a call without arguments.
fn plain_callee(from: &str) -> Option<&str> {
    let callee = from.strip_suffix("()")?;
    let is_name = !callee.starts_with(|c: char| c.is_ascii_digit()) && callee.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    (is_name && !callee.is_empty()).then_some(callee)
}

impl<'m> Cx<'_, 'm> {
    /// Finds none so far. The first local of the name ends it: the TypeScript asks the next one only after it found a
    /// module.
    // port: src/core/symbol-linker.ts#moduleLocalCall@976089a93a62
    pub(crate) fn module_local_call(self, site: Site<'m>, shape: NameShape) -> Res<()> {
        let (model, language) = (self.run.model(), self.run.analysis(site.file).language);
        let callable = self.find_enclosing_callable(site, site.symbol)?;
        let Some(callable) = callable else { return Ok(()) };
        if self.run.texts.get(site.symbol) == "<setup>" {
            return Ok(());
        }
        let facts = self.run.facts_for(language);
        // What the languages that tell apart upper and lower case have no text of, no local is named.
        let head = match shape.head {
            Some(head) => head,
            None if facts.and_then(|facts| facts.case_insensitive_names) != Some(true) => return Ok(()),
            None => self.run.texts.keep(self.run.texts.get(site.name).split('.').next().unwrap_or("")),
        };
        let is_head = |name: Text| name == head || self.same_name(language, name, head);
        let Some(local) = self.caller_locals(site, callable).find(|local| is_head(local.name.into())) else { return Ok(()) };
        if callable.of(model).params.of(model).iter().any(|param| is_head(param.name.into())) {
            return Ok(());
        }
        if facts.is_none_or(|facts| facts.has.get(model, ManifestFactsHas::ResolveImport).is_none()) {
            return Ok(());
        }
        let typed = says(Some(local.r#type));
        never!(says(local.module(model)), 20569);
        let given_whole = local.awaited != Some(true) && local.element(model).is_none() && local.from_index.is_none();
        let Some(from) = local.from.filter(|from| !typed && says(Some(*from))) else { return Ok(()) };
        if !given_whole || local.destructured(model).is_some() || local.member(model).is_some() {
            return Ok(());
        }
        let Some(callee) = plain_callee(self.run.text(from)) else { return Ok(()) };
        // A callee that no fact names has no definition here, so an import is asked for it.
        let Some(callee) = self.run.texts.find(callee) else { outside!(20576) };
        never!(self.symbol_in(site.file, callee)?.is_none_or(|def| def.name != callee), 20576);
        never!(self.functions_named(site.file, callee).any(|function| says(function.of(model).returns_module(model))), 20581);
        Ok(())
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
