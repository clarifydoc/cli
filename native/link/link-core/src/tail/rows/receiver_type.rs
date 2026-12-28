use crate::{Cx, Link, Res};
use link_api::Text;

impl Cx<'_, '_> {
    /// The type that the receiver of a call is written with: that of the member, the parameter or the local that it names, or the
    /// class of the caller for a call on itself. `None` where none is stated.
    pub(in crate::tail) fn written_receiver_type(self, link: &Link) -> Res<Option<Text>> {
        unwritten!("writtenReceiverType", 28247; self, link)
    }
}
