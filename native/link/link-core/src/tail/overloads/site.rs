//! What a link may be the link of: a call, by the scope that its arguments are read in (`Site`).

use crate::name_set::NameSet;
use link_api::Text;
use model::{CallInfo, ClassInfo, FileId, FunctionInfo, FunctionInfoLocalTypes, Id};
use std::rc::Rc;

/// A local of the caller as the call sees it.
#[derive(Clone, Copy)]
pub(in crate::tail) struct SeenLocal<'m> {
    pub local: &'m FunctionInfoLocalTypes,
    /// The call that makes it, where that is one of a function and no construction
    /// ([`called_template_view`](crate::Cx::called_template_view)). It then stands for `from`, and the local states no type.
    pub called: Option<Text>,
}

/// A call. Calls of one function that pass the same share one, and one function that is listed twice has it twice.
///
/// `groups` makes them. A changed copy (`{ ...site, … }`) draws a number of its own: what is kept by the site is then read again.
#[derive(Clone)]
pub(in crate::tail) struct CallSite<'m> {
    /// Which site: the object of the TypeScript.
    pub number: u32,
    pub call: Id<CallInfo>,
    /// Where the calls that it stands for start on the line.
    pub columns: Vec<Option<u32>>,
    /// The caller.
    pub function: Id<FunctionInfo>,
    /// Which reading of the caller this is, since the TypeScript copies the function to change its locals: 0 for the function
    /// as it is declared, a number of its own for each copy. Only two sites of the same function and the same reading have
    /// "the same function" (`new Set(sites.map((s) => s.fn))`), and only the reading 0 is found by
    /// [`type_parameters_at`](super::Picking::type_parameters_at).
    pub reading: u32,
    /// The locals that the call sees, in their order.
    pub locals: Rc<[SeenLocal<'m>]>,
    /// All locals of the caller, where a block hides some from the call (`Site.whole`).
    pub whole: Option<Rc<[SeenLocal<'m>]>>,
    pub class: Option<&'m ClassInfo>,
    pub file: FileId,
    /// The symbol that the variables of the call are typed in, where that is not the source of the link: the call is one of a
    /// route's body (`Site.typing`).
    pub typing: Option<Text>,
    /// With `typing`: the names that the route itself binds.
    pub route_names: Option<Rc<NameSet>>,
    /// The kinds of the arguments that another function is known to pass, for a reference that is handed to it. They stand for
    /// `argCount` and `argKinds` of the call. Whoever reads those two asks [`CallSite::arg_count`] and [`CallSite::arg_kinds`].
    pub handed: Option<Rc<[Text]>>,
}

impl<'m> CallSite<'m> {
    /// `call.argCount`.
    pub(in crate::tail) fn arg_count(&self, model: &'m model::Model) -> Option<u32> {
        match &self.handed {
            Some(kinds) => Some(u32::try_from(kinds.len()).expect("a call has fewer than 2^32 arguments")),
            None => self.call.of(model).arg_count.map(model::Num::get),
        }
    }

    /// `call.argKinds`.
    pub(in crate::tail) fn arg_kinds(&self, model: &'m model::Model) -> Option<Rc<[Text]>> {
        match &self.handed {
            Some(kinds) => Some(kinds.clone()),
            None => self.call.of(model).arg_kinds(model).map(|kinds| kinds.of(model).iter().copied().map(Text::from).collect()),
        }
    }
}

/// The sites of a link. Shared, because they are asked for again and again while the link is changed.
pub(in crate::tail) type Sites<'m> = Rc<[Rc<CallSite<'m>>]>;
