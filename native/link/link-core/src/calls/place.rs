use super::Site;
use crate::basics::callers::class_of_caller;
use link_api::{Run, Text};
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

impl Place {
    /// Where the names of a call are read: in its caller, and in the class that the name of the caller says.
    pub(crate) fn of(run: &Run, site: Site) -> Self {
        let consumer = class_of_caller(run.texts.get(site.symbol)).map_or(Text::EMPTY, |class| run.texts.keep(class));
        Place { file: site.file, symbol: site.symbol, consumer }
    }
}
