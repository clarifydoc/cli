use crate::tail::Tail;
use crate::Res;

/// Drops the routes of a registrar that nothing calls, with the links that leave them. It says which in
/// [`Tail::dropped_routes`].
pub(in crate::tail) fn live(tail: &mut Tail) -> Res<()> {
    unwritten!("dropUncalledRegistrarRoutes", 49; tail)
}
