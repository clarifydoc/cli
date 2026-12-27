use link_api::Text;
use model::FileId;

/// Where a name is read: in the function `symbol` of `file`. It stands for the four parameters `analysis`, `sourceFile`,
/// `sourceSymbol` and `consumer` of the TypeScript, where the first two are always one file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Place {
    pub file: FileId,
    /// The caller, as the facts or a link spell it. `<setup>` and [`Text::EMPTY`] are the code of the file itself.
    pub symbol: Text,
    /// The class that the caller stands in; empty for none.
    pub consumer: Text,
}
