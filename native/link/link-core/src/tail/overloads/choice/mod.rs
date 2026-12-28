//! What the arguments of a call choose among the overloads that are left for it. Nothing here moves a link.
//!
//! [`Picking::choose`] is the door: `picks` hands it the list that the place of the call leaves, and it asks once for each
//! call that the link stands for. Two calls that choose differently choose nothing.

mod argument_types;
mod arguments;
mod binding;
mod bound_type;
mod bound_value;
mod boxing;
mod choosing;
mod fits;
mod one_call;
mod params;
mod pointers;
mod rank;
mod ranked_call;
mod results;
#[cfg(test)]
mod tests;
mod variables;

use super::{ArgumentKinds, LinkId, OverloadId};
use crate::name_set::NameSet;
use link_api::{Cached, NumberMap, Text};
use model::Language;
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

pub(super) use rank::{least_specialized_out, rank};

/// The number of the site, the link, the language of the overload and whether its parameters are ranked, and what was read.
type LastArguments = ((u32, LinkId, Language, bool), Rc<ArgumentKinds>);

/// What the choice keeps. Whoever adds a memo gives it the site's number, the reading of the caller or the overload as its
/// key, never the link alone: a link moves between two questions.
#[derive(Default)]
pub(super) struct State {
    /// What was read last of the arguments of one call (`lastArguments`): the number of its site, the link, the language of
    /// the overload and whether it ranks. One entry, as in the TypeScript.
    last_arguments: RefCell<Option<LastArguments>>,
    /// Whether the result of an overload takes an argument list (`appliedResults`), by the overload.
    applied_results: RefCell<NumberMap<OverloadId, Option<bool>>>,
    /// The overloads as a reference reaches them that hands them a receiver or an instance, by the type of the instance.
    handed: Cached<(OverloadId, Option<Text>), OverloadId>,
    /// The names of the methods that classes of the project declare (`declaredMethodName`).
    declared_methods: OnceCell<NameSet>,
    /// The classes that declare a member by which a value takes an argument list (`declaringMember`), by the language that
    /// names those members.
    applicable: Cached<Language, Rc<results::Applicable>>,
}
