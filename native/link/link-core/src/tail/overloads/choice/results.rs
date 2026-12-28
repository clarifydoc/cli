//! An argument list that is handed to what a call gives back (`calls.resultApplication`).

use super::super::{CallSite, OverloadId, Picking};
use crate::Res;

impl<'m> Picking<'_, '_, 'm> {
    /// Whether an argument list may be handed to the result of the overload. None where that is not known.
    pub(in crate::tail::overloads) fn result_applies(&self, overload: OverloadId) -> Res<Option<bool>> {
        unwritten!("resultApplies", 3565; overload)
    }

    /// Whether the call may hand its arguments to the value of the property. Only asked of a property.
    pub(in crate::tail::overloads) fn property_takes_call(&self, overload: OverloadId, site: &CallSite<'m>) -> Res<bool> {
        unwritten!("propertyTakesCall", 3591; overload, site)
    }
}
