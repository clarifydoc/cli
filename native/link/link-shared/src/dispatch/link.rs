use link_api::Text;
use model::{Confidence, FileId, FunctionInfo, SymbolLinkRelation};

/// Either end of a link: a function, a method (`Club.play`) or a class of a file, and the line that the link says of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Spot {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
}

impl Spot {
    /// A function that no class holds.
    pub fn of(file: FileId, function: &FunctionInfo) -> Self {
        Spot { file, symbol: function.name.into(), line: function.line }
    }
}

/// A place that a link goes through (`UsageSite`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Usage {
    pub file: FileId,
    pub line: u32,
    /// The places above `file` that a handler came through, nearest first.
    pub through: Vec<(FileId, u32)>,
}

/// A link as a resolver gives it: what it can say of one. The linker makes its own of it and adds the strategy.
#[derive(Clone, Debug, PartialEq)]
pub struct DispatchLink {
    pub source: Spot,
    /// What stands at the source: the name of a call, a tag, an event, or what the resolver calls it.
    pub call_name: Text,
    pub target: Spot,
    pub confidence: Confidence,
    /// Only where the literal of the TypeScript states one. The link is a dispatch else.
    pub relation: Option<SymbolLinkRelation>,
    /// `resolvedBy: "text"`.
    pub by_text: bool,
    /// `viaType` and `viaTypeFile`: the type whose member the target is, and the file that declares it.
    pub via_type: Option<(Text, Option<FileId>)>,
    /// `viaUsage`. An empty list is a field with nothing in it, and none is no field.
    pub via_usage: Option<Vec<Usage>>,
}

impl DispatchLink {
    /// A link that says no more than these.
    pub fn between(source: Spot, call_name: Text, target: Spot, confidence: Confidence) -> Self {
        DispatchLink { source, call_name, target, confidence, relation: None, by_text: false, via_type: None, via_usage: None }
    }
}
