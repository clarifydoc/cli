use crate::classes::Hit;
use crate::tables::TypeRef;
use crate::{AlsoAt, Columns, Site, TypeArguments, Usages};
use link_api::Text;
use model::{CallInfoLinkAs, Confidence, FileId, Num, SymbolLinkRelation, SymbolLinkStrategy};

/// A link as the linker has it (`SymbolLink`): numbers, so that a rule changes a copy. `{ ...link }` of the TypeScript is
/// `Link { …, ..link }`, which keeps every field that it does not name.
///
/// The rules write the fields as far as `form` while the calls of the files are linked. The steps after that, which work on
/// the whole list, write those behind it. What is a list in the TypeScript is a number here and lies in [`Calls`](crate::Calls).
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

    /// The target is a method of an instance that the source builds in place.
    pub own_instance: bool,
    /// An edge that helps to read a trace and is no dependency. Only ever `true`: nothing writes `false`.
    pub navigational: bool,
    /// `target_line` tells which overload the call reaches, and so is part of what the link is.
    pub overload: bool,
    /// How many overloads of the target the call fits, where its arguments do not tell which.
    pub overloads_fit: Option<Num>,
    /// The decorator as it is written where it is applied, with its arguments.
    pub decorator: Option<Text>,
    /// The caller's final id, where its file declares that name twice.
    pub twin: Option<Text>,
    /// The need that says who hands the target over: ask [`Link::handed_need`].
    pub handed: Option<Num>,
    /// Where the calls start that the link stands for, where its line holds another call of the name.
    pub call_columns: Option<Columns>,
    /// The other calls that the link stands for.
    pub also_at: Option<AlsoAt>,
    /// `resolvedBy: "text"`, which the solver of the value flow says of its links. The linker writes no other value there.
    pub resolved_by_text: bool,
}

/// A call by where it stands, which is the function that makes it and the line, and by its name.
pub(crate) type CallKey = (Hit, Text);

impl Link {
    /// A link within the file that says nothing yet, for who fills it field by field: a recorded one that is read, a test.
    pub fn blank(file: FileId) -> Self {
        let nowhere = (file, Text::EMPTY, 0);
        Self { confidence: None, ..Self::between(nowhere, Text::EMPTY, nowhere.into()) }
    }

    /// The link of a call to the definition it means, of which nothing more is known: sure, and without a place in the line.
    pub(crate) fn direct(site: Site, target: Hit) -> Self {
        Self::between((site.file, site.symbol, site.line), site.name, target)
    }

    /// The same where no call is linked, but a row that names what it means. The source is its file, its symbol and its line.
    pub(crate) fn between(source: impl Into<Hit>, call_name: Text, target: Hit) -> Self {
        let source = source.into();
        Self {
            source_file: source.file,
            source_symbol: source.symbol,
            source_line: source.line,
            call_name,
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
            own_instance: false,
            navigational: false,
            overload: false,
            overloads_fit: None,
            decorator: None,
            twin: None,
            handed: None,
            call_columns: None,
            also_at: None,
            resolved_by_text: false,
        }
    }

    /// Where the link starts.
    pub(crate) fn source(&self) -> Hit {
        Hit { file: self.source_file, symbol: self.source_symbol, line: self.source_line }
    }

    /// What it means.
    pub(crate) fn target(&self) -> Hit {
        Hit { file: self.target_file, symbol: self.target_symbol, line: self.target_line }
    }

    /// The call that it stands for.
    pub(crate) fn call_key(&self) -> CallKey {
        (self.source(), self.call_name)
    }

    /// The number of the need (`handed`), which is 0 for the first one.
    pub fn handed_need(&self) -> Option<u32> {
        self.handed.map(Num::get)
    }

    /// The link, handed over by who the need says.
    pub fn with_handed(self, need: u32) -> Self {
        Self { handed: Num::new(need), ..self }
    }

    /// Marks a link whose line tells which overload of its target it reaches.
    // port: src/core/symbol-dedup.ts#markOverloadLink@7588caeb247d
    pub(crate) fn mark_overload(&mut self) {
        self.overload = true;
    }

    /// Whether the link was found by the last name alone, whatever stands before it.
    pub(crate) fn by_name_alone(&self) -> bool {
        matches!(self.strategy, SymbolLinkStrategy::UniqueGlobal | SymbolLinkStrategy::UniqueGlobalBlind)
    }

    /// Whether the rule that made the link only took a definition for want of another one.
    pub(crate) fn is_guess(&self) -> bool {
        self.by_name_alone() || self.strategy == SymbolLinkStrategy::TypeArgument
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

    /// The link with what its call says of itself: strategy and relation replace those of the link, each alone, and the
    /// confidence only weakens it. A link that states none counts as a sure one.
    // port: src/core/symbol-linker.ts#stampLinkAs@6d15cb1ad473
    pub(crate) fn stamped(self, said: &CallInfoLinkAs) -> Self {
        let weaker = said.confidence.filter(|said| rank(*said) < rank(self.confidence.unwrap_or(Confidence::Extracted)));
        Self {
            strategy: said.strategy.unwrap_or(self.strategy),
            relation: said.relation.unwrap_or(self.relation),
            confidence: weaker.or(self.confidence),
            ..self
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

/// `BEST_RANK`: which of two is the surer.
pub(crate) fn rank(confidence: Confidence) -> u32 {
    match confidence {
        Confidence::Extracted => 3,
        Confidence::Inferred => 2,
        Confidence::Ambiguous => 1,
    }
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

    #[test]
    fn what_a_call_says_of_its_link_never_makes_it_surer() {
        use crate::tests::{call, function, functions, list, with_run, Given};
        let says = |fields: &str| call("wash", 2, &format!(r#""linkAs":{{{fields}}}"#));
        let calls =
            [says(r#""strategy":"value-flow""#), says(r#""relation":"reference""#), says(r#""confidence":"INFERRED""#), says(r#""confidence":"EXTRACTED""#)];
        let play = functions(&[function("play", [1, 9], &list("calls", &calls))]);
        with_run(Given { files: &[("src/club.ts", &play)], ..Given::default() }, |cx| {
            let model = cx.run.model();
            let file = cx.file_of("src/club.ts");
            let calls = cx.run.analysis(file).functions.of(model)[0].calls.of(model);
            let said: Vec<_> = calls.iter().map(|call| call.link_as(model).unwrap().of(model)).collect();
            let link =
                Link { source_column: Num::new(4), ..Link::direct(Site::new(file, cx.name("play"), &calls[0], false), (file, cx.name("wash"), 1).into()) };
            assert_eq!(link.stamped(said[0]), Link { strategy: SymbolLinkStrategy::ValueFlow, ..link }, "the relation stays");
            assert_eq!(link.stamped(said[1]), Link { relation: SymbolLinkRelation::Reference, ..link });
            let inferred = Link { confidence: Some(Confidence::Inferred), ..link };
            assert_eq!(link.stamped(said[2]), inferred);
            let unsaid = Link { confidence: None, ..link };
            assert_eq!(unsaid.stamped(said[2]), inferred, "it counts as a sure one");
            assert_eq!(unsaid.stamped(said[3]), unsaid);
            let guess = Link { confidence: Some(Confidence::Ambiguous), ..link };
            assert_eq!((guess.stamped(said[2]), guess.stamped(said[3])), (guess, guess));
        });
    }
}
