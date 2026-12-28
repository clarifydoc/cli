use crate::tail::Tail;
use crate::Res;

/// Adds the links to the functions that the calls of a function hand to the parameters it calls.
pub(in crate::tail) fn handed_parameter_links(tail: &mut Tail) -> Res<()> {
    unwritten!("handedParameterLinks", 1398; tail)
}
