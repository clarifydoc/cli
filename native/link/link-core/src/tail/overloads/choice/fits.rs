//! Whether an overload takes the arguments of a call. `kinds` are those of [`Picking::arguments_of`].

use super::super::{CallSite, LinkId, OverloadId, Picking, Taking};
use crate::{Fit, Res};
use link_api::Text;

impl<'m> Picking<'_, '_, 'm> {
    /// How the overload takes each argument, where the languages on both sides order overloads by whether they box. None
    /// where they do not.
    pub(in crate::tail::overloads) fn taking_of(&self, overload: OverloadId, site: &CallSite<'m>, link: LinkId) -> Res<Option<Taking>> {
        unwritten!("takingOf", 3326; overload, site, link)
    }

    /// Whether an argument that is a value, or of a class of the project, cannot be what the overload takes there.
    pub(in crate::tail::overloads) fn value_misfit(&self, overload: OverloadId, kinds: &[Text]) -> Res<bool> {
        unwritten!("valueMisfit", 3462; overload, kinds)
    }

    /// Whether no argument confirms the overload, so that one of a library may be meant. `raw`: the kinds as the call has them.
    pub(super) fn unconfirmed_by(&self, overload: OverloadId, kinds: &[Text], raw: Option<&[Text]>) -> Res<bool> {
        unwritten!("unconfirmedBy", 3497; overload, kinds, raw)
    }

    /// Whether each argument is known to be what the overload takes.
    pub(in crate::tail::overloads) fn confirmed_by(&self, overload: OverloadId, kinds: &[Text]) -> Res<bool> {
        unwritten!("confirmedBy", 3520; overload, kinds)
    }

    /// Whether an argument is known to misfit the overload.
    pub(super) fn misfit_by(&self, overload: OverloadId, kinds: &[Text]) -> Res<bool> {
        unwritten!("misfitBy", 3535; overload, kinds)
    }

    /// The overloads whose parameters take the labels of the call (`src/core/overload-fit.ts`), in the order of the list.
    // `picks` has a method of a supertype to ask about that is no overload: `Cx::overloads_fitting` answers that one.
    pub(in crate::tail::overloads) fn labels_fit(&self, list: &[OverloadId], call: &Fit) -> Res<Vec<OverloadId>> {
        unwritten!("overloadsLabelsFit", 188; list, call)
    }
}
