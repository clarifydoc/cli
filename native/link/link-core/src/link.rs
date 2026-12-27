use crate::classes::Hit;
use crate::tables::TypeRef;
use crate::{Site, TypeArguments, Usages};
use link_api::Text;
use model::{Confidence, FileId, Num, SymbolLinkRelation, SymbolLinkStrategy};

/// A link as the linker has it (`SymbolLink`): numbers, so that a rule changes a copy. `{ ...link }` of the TypeScript is
/// `Link { …, ..link }`, which keeps every field that it does not name.
///
/// It has each field that is written while the calls of the files are linked. The others are written by the steps after that,
/// over the whole list: `overloadsFit`, `callColumns`, `resolvedBy`, `decorator`, `ownInstance`, `navigational`, `twin`,
/// `overload`, `alsoAt` and `handed`.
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
    pub target_column: Option<Num>,
    /// The type that the receiver was read as, and the file that declares it.
    pub via_type: Option<Text>,
    pub via_type_file: Option<FileId>,
    /// The macro whose body makes the call.
    pub via_macro: Option<Text>,
    /// The places that chose the entry of a record.
    pub via_usage: Option<Usages>,
    /// The types that the class of the target is used with: only a route's handler says them.
    pub type_args: Option<TypeArguments>,
    pub declared: bool,
    pub chosen: bool,
    pub entry: bool,
    pub jump: bool,
    pub form: LinkForm,
}

impl Link {
    /// The link of a call to the definition it means, of which nothing more is known: sure, and without a place in the line.
    pub(crate) fn direct(site: Site, target: Hit) -> Self {
        Self {
            source_file: site.file,
            source_symbol: site.symbol,
            source_line: site.line,
            call_name: site.name,
            target_file: target.file,
            target_symbol: target.symbol,
            target_line: target.line,
            strategy: SymbolLinkStrategy::Direct,
            relation: SymbolLinkRelation::Calls,
            confidence: Some(Confidence::Extracted),
            source_column: None,
            target_column: None,
            via_type: None,
            via_type_file: None,
            via_macro: None,
            via_usage: None,
            type_args: None,
            declared: false,
            chosen: false,
            entry: false,
            jump: false,
            form: LinkForm::General,
        }
    }

    /// The link, made by the rule: with the relation that follows from it. The two are written apart only where the TypeScript
    /// states a relation of its own.
    pub(crate) fn by(self, strategy: SymbolLinkStrategy) -> Self {
        Self { strategy, relation: relation_for_strategy(strategy), ..self }
    }

    /// The link, with the class that the call was made on, where the member is not its own.
    pub(crate) fn through(self, class: TypeRef) -> Self {
        Self { via_type: Some(class.name), via_type_file: Some(class.file), ..self }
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

/// The relation that follows from the rule that made a link.
// port: src/types/analysis.ts#relationForStrategy@835e36e14be7
fn relation_for_strategy(strategy: SymbolLinkStrategy) -> SymbolLinkRelation {
    match strategy {
        SymbolLinkStrategy::DispatchOf(_) => SymbolLinkRelation::Dispatch,
        SymbolLinkStrategy::Constructor => SymbolLinkRelation::Instantiates,
        // A redirect is a call that went through the interface to find its target: the caller implements nothing.
        SymbolLinkStrategy::InterfaceFanout => SymbolLinkRelation::Implements,
        SymbolLinkStrategy::ApiRoute => SymbolLinkRelation::Http,
        SymbolLinkStrategy::Queue => SymbolLinkRelation::Mq,
        SymbolLinkStrategy::Reference | SymbolLinkStrategy::LspReference | SymbolLinkStrategy::HeaderPair => SymbolLinkRelation::Reference,
        _ => SymbolLinkRelation::Calls,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rule_says_what_the_link_is() {
        let relations = [
            (SymbolLinkStrategy::Direct, SymbolLinkRelation::Calls),
            (SymbolLinkStrategy::Constructor, SymbolLinkRelation::Instantiates),
            (SymbolLinkStrategy::InterfaceFanout, SymbolLinkRelation::Implements),
            (SymbolLinkStrategy::InterfaceRedirect, SymbolLinkRelation::Calls),
            (SymbolLinkStrategy::ApiRoute, SymbolLinkRelation::Http),
            (SymbolLinkStrategy::Queue, SymbolLinkRelation::Mq),
            (SymbolLinkStrategy::LspReference, SymbolLinkRelation::Reference),
        ];
        for (strategy, relation) in relations {
            assert_eq!(relation_for_strategy(strategy), relation, "{strategy:?}");
        }
    }
}
