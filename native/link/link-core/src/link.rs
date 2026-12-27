use crate::Site;
use link_api::Text;
use model::{Confidence, FileId, Num, SymbolLinkRelation, SymbolLinkStrategy};

/// A link as the linker has it (`SymbolLink`): numbers, so that a rule changes a copy. What only few links have comes in a
/// list beside it with the first rule that states it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link {
    pub source_file: FileId,
    pub source_symbol: Text,
    pub source_line: u32,
    pub call_name: Text,
    pub target_file: FileId,
    pub target_symbol: Text,
    pub target_line: u32,
    pub strategy: SymbolLinkStrategy,
    pub relation: SymbolLinkRelation,
    /// None stays none: the call of an imported name states its own.
    pub confidence: Option<Confidence>,
    pub source_column: Option<Num>,
    pub declared: bool,
    pub form: LinkForm,
}

impl Link {
    /// The link of a call to the definition it means, of which nothing more is known: sure, and without a place in the line.
    pub(crate) fn direct(site: Site, target: (FileId, Text, u32), relation: SymbolLinkRelation) -> Self {
        let (target_file, target_symbol, target_line) = target;
        Self {
            source_file: site.file,
            source_symbol: site.symbol,
            source_line: site.call.line,
            call_name: site.name,
            target_file,
            target_symbol,
            target_line,
            strategy: SymbolLinkStrategy::Direct,
            relation,
            confidence: Some(Confidence::Extracted),
            source_column: None,
            declared: false,
            form: LinkForm::General,
        }
    }
}

/// Which literal of the TypeScript made the link. The order of its fields in the output hangs on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkForm {
    /// `strategy`, `relation`, `confidence`.
    General,
    /// `mkLink`: `confidence`, `strategy`, `relation`, `sourceColumn`, `declared`.
    Made,
}
