use super::host::{FlowHost, HeldTarget};
use crate::Res;
use link_api::Text;
use model::{FileId, FunctionInfo, Id};

impl FlowHost<'_, '_, '_> {
    /// The function that a name means where the scope `symbol` of the file writes it on the line. No name is guessed. `within` is
    /// the function of the symbol that holds the name, where that is one of several on a line. The answer says nothing of an
    /// overload.
    pub(in crate::tail) fn resolve_seed(&self, file: FileId, symbol: Text, name: Text, line: u32, within: Option<Id<FunctionInfo>>) -> Res<Option<HeldTarget>> {
        unwritten!("valueFlowLinks.resolveSeed", 11668; self, file, symbol, name, line, within)
    }
}
