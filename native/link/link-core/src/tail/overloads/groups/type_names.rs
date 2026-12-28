//! The names that types are written by, and what they may mean where a call stands.

use super::super::{CallSite, LinkId, OverloadId, Picking};
use crate::name_set::NameSet;
use crate::Res;
use std::rc::Rc;

/// The aliases of the project (`projectAliases`).
pub(in crate::tail::overloads) struct ProjectAliases {
    pub names: NameSet,
    /// `Owner::Alias`
    pub members: NameSet,
}

impl<'m> Picking<'_, '_, 'm> {
    /// The type parameters that the call sees: of its caller, of what holds that, of its class and the supertypes of it. None
    /// where the site has another reading of its caller than the first.
    pub(in crate::tail::overloads) fn type_parameters_at(&self, site: &CallSite<'m>) -> Res<Rc<NameSet>> {
        unwritten!("typeParametersAt", 3057; site)
    }

    pub(in crate::tail::overloads) fn project_aliases(&self) -> Res<Rc<ProjectAliases>> {
        unwritten!("projectAliases", 3064)
    }

    /// The simple names that the project gives a meaning: of its classes, its aliases and its type parameters.
    pub(in crate::tail::overloads) fn project_type_names(&self) -> Res<Rc<NameSet>> {
        unwritten!("projectTypeNames", 3075)
    }

    /// Whether a type of the path (`Club::Kit`) is declared where the call can mean it.
    pub(in crate::tail::overloads) fn declared_for(&self, site: &CallSite<'m>, path: &str) -> Res<bool> {
        unwritten!("declaredFor", 3089; site, path)
    }

    /// Whether the call passes a type as a value that the parameter of the overload surely does not take.
    pub(in crate::tail::overloads) fn refuses_type_argument(&self, overload: OverloadId, site: &CallSite<'m>, group: &[OverloadId], link: LinkId) -> Res<bool> {
        unwritten!("refusesTypeArgument", 3107; overload, site, group, link)
    }
}
