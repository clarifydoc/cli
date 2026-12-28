use crate::tail::Tail;
use crate::Res;

/// Makes the links from the abstract methods of the classes to all their overrides, into [`Tail::overrides`].
pub(in crate::tail) fn abstract_fanout(tail: &mut Tail) -> Res<()> {
    unwritten!("abstractFanout", 26168; tail)
}

/// Aims a call that landed on an abstract method at the one override below the class that it is dispatched on, and adds a
/// reference to the abstract method for each. The new link stands in the place of the old one, with the call of the old one.
pub(in crate::tail) fn abstract_dispatch_links(tail: &mut Tail) -> Res<()> {
    unwritten!("abstractDispatchLinks", 26112; tail)
}
