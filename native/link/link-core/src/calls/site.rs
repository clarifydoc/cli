use link_api::Text;
use model::{CallInfo, CallInfoKind, CallInfoPassed, CallInfoRead, CallInfoThroughVerb, Confidence, FileId, HasModel, List, Num, Str};

/// One question: what does this call in this function mean?
///
/// The linker often asks again with a changed call (`{ ...call, kind: "internal", target: null }`). The facts are not
/// changed, so what changes is a field here, filled from the call by [`Site::new`]: a question inside a question is a changed
/// copy, `Site { target: None, ..site }`. **Nobody reads from `call` what this has a field or a function for.** The rest of
/// the call is read from `call`.
#[derive(Clone, Copy)]
pub struct Site<'m> {
    pub file: FileId,
    /// The caller, as the facts or the link spell it (`Garage.park`).
    pub symbol: Text,
    pub call: &'m CallInfo,
    /// The name to look for. The call's own, until a rule asks again under another one.
    pub name: Text,
    /// The name is read, not called.
    pub reference: bool,
    pub kind: CallInfoKind,
    pub target: Option<Text>,
    pub receiver_type: Option<Text>,
    pub member: Option<Text>,
    pub module_member: bool,
    pub line: u32,
    pub column: Option<Num>,
    pub confidence: Option<Confidence>,
    /// The `via` that a rule gives the call; [`Site::via`] reads the one of the facts behind it.
    pub given_via: Option<Text>,
    /// What a rule leaves out of the call.
    pub dropped: Dropped,
    /// The name begins with the subject of the test that the call stands in. The TypeScript writes this into its copy of the
    /// call (`headIsSubject`); no fact has it.
    pub head_is_subject: bool,
    /// The call is made up for an entry of a record, so it is not asked about as a call of a record again
    /// (`RECORD_ENTRY_CALLS`).
    pub of_record: bool,
    /// A route asks for itself. The link that is made for it has its target as the tables name it, with the line of one of two
    /// classes of a name (`Garage@L12.park`), where the link of a call spells the class.
    pub of_route: bool,
}

/// The fields that a changed call does not have any more, as marks of a set.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Dropped(u16);

impl Dropped {
    pub const NONE: Dropped = Dropped(0);
    /// `read`
    pub const READ: Dropped = Dropped(1);
    /// `passed` and `returnedAs`, which go together.
    pub const PASSED: Dropped = Dropped(1 << 1);
    /// `withSubjects`
    pub const SUBJECTS: Dropped = Dropped(1 << 2);
    /// `receiverCut`
    pub const RECEIVER_CUT: Dropped = Dropped(1 << 3);
    /// `syntax`
    pub const SYNTAX: Dropped = Dropped(1 << 4);
    /// `mapMember`
    pub const MAP_MEMBER: Dropped = Dropped(1 << 5);
    /// `mayBeElement`
    pub const MAY_BE_ELEMENT: Dropped = Dropped(1 << 6);
    /// `throughVerb`
    pub const THROUGH_VERB: Dropped = Dropped(1 << 7);
    /// `fallbackName` and `fallbackReceiverType`, which go together.
    pub const FALLBACK: Dropped = Dropped(1 << 8);

    /// Both sets.
    pub const fn and(self, other: Dropped) -> Dropped {
        Dropped(self.0 | other.0)
    }

    const fn has(self, one: Dropped) -> bool {
        self.0 & one.0 != 0
    }
}

macro_rules! may_be_dropped {
    ($($(#[$doc:meta])* $field:ident: $type:ty = $mark:ident;)+) => {
        impl Site<'_> {
            $(
                $(#[$doc])*
                pub fn $field<S: HasModel>(&self, model: &S) -> Option<$type> {
                    if self.dropped.has(Dropped::$mark) {
                        return None;
                    }
                    self.call.$field(model)
                }
            )+
        }
    };
}

may_be_dropped! {
    passed: CallInfoPassed = PASSED;
    returned_as: Str = PASSED;
    with_subjects: List<Str> = SUBJECTS;
    receiver_cut: model::True = RECEIVER_CUT;
    syntax: model::True = SYNTAX;
    map_member: model::True = MAP_MEMBER;
    may_be_element: model::True = MAY_BE_ELEMENT;
    through_verb: CallInfoThroughVerb = THROUGH_VERB;
    fallback_name: Str = FALLBACK;
    fallback_receiver_type: Str = FALLBACK;
}

impl<'m> Site<'m> {
    pub fn new(file: FileId, symbol: Text, call: &'m CallInfo, reference: bool) -> Self {
        Site {
            file,
            symbol,
            call,
            name: call.name.into(),
            reference,
            kind: call.kind,
            target: call.target.map(Text::from),
            receiver_type: call.receiver_type.map(Text::from),
            member: call.member.map(Text::from),
            module_member: call.module_member.is_some(),
            line: call.line,
            column: call.column,
            confidence: call.confidence,
            given_via: None,
            dropped: Dropped::NONE,
            head_is_subject: false,
            of_record: false,
            of_route: false,
        }
    }

    /// The question for a call that no code writes: `{ name, kind: "internal", target: null, line }`.
    pub fn unwritten(file: FileId, symbol: Text, name: Text, line: u32) -> Self {
        Site { name, line, ..Site::new(file, symbol, const { &CallInfo::UNWRITTEN }, false) }
    }

    /// The call as one that no import explains: `{ ...call, kind: "internal", target: null }`.
    pub fn internal(self) -> Self {
        Site { kind: CallInfoKind::Internal, target: None, ..self }
    }

    /// The call without these fields.
    pub fn without(self, fields: Dropped) -> Self {
        Site { dropped: self.dropped.and(fields), ..self }
    }

    pub fn via<S: HasModel>(&self, model: &S) -> Option<Text> {
        self.given_via.or_else(|| self.call.via(model).map(Text::from))
    }

    /// `read`
    pub fn read(&self) -> Option<CallInfoRead> {
        self.call.read.filter(|_| !self.dropped.has(Dropped::READ))
    }

    /// The line of the call, for who asks about the caller itself (`ctx.callAt?.symbol === symbol`).
    pub fn line_in(&self, symbol: Text) -> Option<u32> {
        (self.symbol == symbol).then_some(self.line)
    }

    pub fn column(&self) -> Option<u32> {
        self.column.map(Num::get)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{calls, function, list, with_run, Given};

    const FILE: &str = "src/club.ts";

    #[test]
    fn a_changed_call_leaves_out_what_it_drops() {
        let written = calls(
            "kit.wash",
            5,
            r#""passed":"property","returnedAs":"x","withSubjects":["kit"],"fallbackName":"wash","via":"laundry","read":"getter","column":7"#,
        );
        let play = list("functions", &[function("play", [1, 9], &written)]);
        with_run(Given { files: &[(FILE, &play)], ..Given::default() }, |cx| {
            let (model, site) = (cx.run.model(), cx.site(FILE, "play", 5));
            assert!(site.passed(model).is_some() && site.returned_as(model).is_some() && site.read().is_some());
            let bare = site.without(Dropped::PASSED).without(Dropped::READ.and(Dropped::FALLBACK));
            assert!(bare.passed(model).is_none() && bare.returned_as(model).is_none() && bare.read().is_none() && bare.fallback_name(model).is_none());
            assert!(bare.with_subjects(model).is_some(), "the rest stays");
            assert_eq!(site.via(model), Some(cx.name("laundry")));
            assert_eq!(Site { given_via: Some(cx.name("press")), ..site }.via(model), Some(cx.name("press")));
            assert_eq!((site.column(), site.line_in(cx.name("play")), site.line_in(cx.name("rest"))), (Some(7), Some(5), None));
            let inside = Site { target: Some(cx.name("./kit")), kind: CallInfoKind::CrossFile, ..site }.internal();
            assert_eq!((inside.kind, inside.target, inside.name), (CallInfoKind::Internal, None, site.name));
        });
    }

    #[test]
    fn a_call_that_no_code_writes_has_a_name_and_a_line() {
        let play = list("functions", &[function("play", [1, 9], "")]);
        with_run(Given { files: &[(FILE, &play)], ..Given::default() }, |cx| {
            let site = Site::unwritten(cx.file_of(FILE), cx.name("play"), cx.name("rest"), 0);
            assert_eq!((site.name, site.line, site.kind, site.target, site.column()), (cx.name("rest"), 0, CallInfoKind::Internal, None, None));
            assert!(site.via(cx.run.model()).is_none() && site.call.name == model::Str::EMPTY);
        });
    }
}
