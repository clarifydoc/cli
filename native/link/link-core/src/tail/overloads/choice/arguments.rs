//! What a call passes, as far as the project says.

use super::super::{ArgumentKinds, CallSite, Group, Line, LinkId, OverloadId, Picking};
use crate::{Fit, Res};
use link_api::Text;
use model::SymbolLinkStrategy;
use std::rc::Rc;

impl<'m> Picking<'_, '_, 'm> {
    /// The kinds of the arguments of the call, each variable by its declared type, as the language of the overload keys them.
    /// Only asked of an overload with a type key.
    pub(in crate::tail::overloads) fn arguments_of(&self, site: &CallSite<'m>, link: LinkId, overload: OverloadId) -> Res<Rc<ArgumentKinds>> {
        unwritten!("argumentsOf", 3267; site, link, overload)
    }

    /// The labels that the call writes, for whether they fit the parameters of the list. A link through a value writes none.
    pub(in crate::tail::overloads) fn labels_of(&self, site: &CallSite<'m>, list: &[OverloadId], link: LinkId) -> Res<Fit> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        if self.link(link).strategy == SymbolLinkStrategy::ValueFlow {
            return Ok(Fit::default());
        }
        let call = site.call.of(model);
        let Some(first) = list.first().map(|first| self.overload(*first)).filter(|first| first.labelled) else {
            let labels = call.arg_labels(model).map(|labels| labels.of(model).iter().copied().map(Text::from).collect());
            return Ok(Fit { labels, ..Fit::default() });
        };
        if !cx.labels_bind_over(site.file, first.file, call) {
            return Ok(Fit::default());
        }
        let bound = Fit::bound(run, call);
        // The labels of another language tell overloads apart where they are those of the definition; else they are those of the
        // exported name.
        let exported = run.language_of(site.file) != run.language_of(first.file) && self.labels_fit(list, &bound)?.is_empty();
        Ok(Fit { exported, ..bound })
    }

    /// The overload among these lines that holds the call and hands a parameter on, converted: it is none of those meant.
    pub(in crate::tail::overloads) fn converting_holder(&self, link: LinkId, lines: &[Line], list: &Group) -> Res<Option<Line>> {
        unwritten!("convertingHolder", 3428; link, lines, list)
    }
}
