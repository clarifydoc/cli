use crate::tail::Tail;
use crate::Res;

/// Adds the links from who calls a generic handler to the methods of the one implementation that it hands over.
pub(in crate::tail) fn parameter_dispatch_links(tail: &mut Tail) -> Res<()> {
    unwritten!("parameterDispatchLinks", 1252; tail)
}
