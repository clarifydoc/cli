use crate::tail::Tail;
use crate::Res;

/// Adds the links to the members of an object that is handed through the factories of a store. The factory stood in for such a
/// member (`factory-via`): once the member is found, the stand-in of the same call goes out of the list, before the new links
/// come in. Nothing goes where nothing is found.
pub(in crate::tail) fn handed_client_links(tail: &mut Tail) -> Res<()> {
    unwritten!("handedClientLinks", 1635; tail)
}
