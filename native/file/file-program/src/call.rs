//! A call of a function's body, and the list of them.

use std::borrow::Cow;

use file_core::Record;
use model::Writer;

use crate::recorder::{Nearest, Receiver};

/// A call. What only few of them have lies in `more`.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Call<'t> {
    pub name: Cow<'t, str>,
    /// From 1.
    pub line: u32,
    /// From 0, as JavaScript counts characters. A reader that counts characters gives them.
    pub column: u32,
    /// The receiver goes on before what the name says of it.
    pub receiver_cut: bool,
    pub argument_origins: Vec<ArgumentOrigin<'t>>,
    more: Option<Box<CallFacts<'t>>>,
}

/// What is known of some calls.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct CallFacts<'t> {
    /// A value is made here, and no function called.
    pub constructs: bool,
    /// The name is handed on, and not called here.
    pub is_passed: bool,
    pub fallback_name: Option<Cow<'t, str>>,
    /// The type that `fallback_name` is a member of.
    pub fallback_of: Option<Cow<'t, str>>,
    /// The trait or interface that has the member where the type has none.
    pub fallback_trait: Option<Cow<'t, str>>,
    /// What it may be was told after the type of its receiver, and stands behind it.
    pub falls_back_late: bool,
    /// The function calls a value of its own.
    pub bound_locally: bool,
    pub receiver_type: Option<Cow<'t, str>>,
    /// The path before the name says the type of the receiver.
    pub is_type_written: bool,
    pub arguments: Vec<Cow<'t, str>>,
    pub receiver_is_element: bool,
    /// A name that every library has, which can be one of the project.
    pub noise_named: bool,
    pub argument_sources: Vec<ArgumentSource<'t>>,
    /// A nearer binding holds the receiver's name, and nothing says of what type.
    pub receiver_untyped: bool,
    /// Where the value comes from that this binding holds.
    pub receiver_from: Option<ReceiverSource<'t>>,
    /// The file or the module that it is a call of, as an import or a path of the text names it.
    pub target: Option<Cow<'t, str>>,
    /// The function of `target`, where the name of the call has a path before it.
    pub member: Option<Cow<'t, str>>,
}

/// Where the value of a receiver comes from (`CallInfo.receiverFrom`).
#[derive(Debug, Default, Clone, PartialEq, Eq, Hash)]
pub struct ReceiverSource<'t> {
    /// The path or the call that gives it.
    pub from: Option<Cow<'t, str>>,
    /// Its type, where the name of the call cannot have it.
    pub of: Option<Cow<'t, str>>,
    pub handed: Option<Handed>,
    pub is_element: bool,
    /// It is what an iterator gives with one reference less.
    pub is_dereferenced: bool,
    pub is_awaited: bool,
    pub is_member: bool,
}

/// The parameter of a closure, by the call that the closure is handed to.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Handed {
    pub line: u32,
    pub argument: u32,
    pub param: u32,
}

/// Where an argument comes from (`CallInfo.argOrigins`).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct ArgumentOrigin<'t> {
    /// The place in the list. -1 is the receiver of the call.
    pub index: i32,
    /// The field of the value that is handed on.
    pub field: Option<Cow<'t, str>>,
    pub origin: Origin<'t>,
    pub transform: Option<Cow<'t, str>>,
}

/// Where a value comes from (`CallArgOrigin.origin`).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Origin<'t> {
    pub kind: &'static str,
    pub name: Option<Cow<'t, str>>,
    pub index: Option<u32>,
    pub member: Option<Cow<'t, str>>,
    pub value: Option<Cow<'t, str>>,
}

/// Where the callee of an argument is made (`CallInfo.argSources`).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct ArgumentSource<'t> {
    pub index: u32,
    pub line: Option<u32>,
    /// The string that it is.
    pub literal: Option<Cow<'t, str>>,
    pub param: Option<u32>,
    pub method: Option<Cow<'t, str>>,
    pub builds: Option<Cow<'t, str>>,
}

impl<'t> CallFacts<'t> {
    /// Takes over what is said of the receiver of a call whose name has some parts.
    ///
    // port: src/extractors/shared/call-graph.ts#stateNearerReceiver@6c4ee475c579
    pub(crate) fn say_receiver(&mut self, said: Receiver<'t>, name_parts: usize) {
        self.is_type_written = said.of.is_some();
        self.receiver_type = said.of;
        self.fallback_of = said.fallback_of;
        self.fallback_trait = said.fallback_trait;
        let Some(Nearest { of, source }) = said.nearest else { return };
        self.receiver_untyped = true;
        // A type with a point goes the way of a declared one: a module or a package can stand before it.
        let is_plain = of.as_deref().is_some_and(|of| !of.is_empty() && !of.contains('.'));
        if is_plain && !source.is_element && !source.is_awaited && name_parts == 2 {
            self.receiver_type = of;
        } else if of.is_some() || source.from.is_some() {
            self.receiver_from = Some(ReceiverSource { of, ..source });
        }
    }
}

impl<'t> Call<'t> {
    pub fn new(name: impl Into<Cow<'t, str>>, line: u32, column: u32) -> Self {
        Call { name: name.into(), line, column, ..Call::default() }
    }

    pub fn facts(&self) -> &CallFacts<'t> {
        const NONE: &CallFacts = &CallFacts {
            constructs: false,
            is_passed: false,
            fallback_name: None,
            fallback_of: None,
            fallback_trait: None,
            falls_back_late: false,
            bound_locally: false,
            receiver_type: None,
            is_type_written: false,
            arguments: Vec::new(),
            receiver_is_element: false,
            noise_named: false,
            argument_sources: Vec::new(),
            receiver_untyped: false,
            receiver_from: None,
            target: None,
            member: None,
        };
        self.more.as_deref().unwrap_or(NONE)
    }

    pub fn facts_mut(&mut self) -> &mut CallFacts<'t> {
        self.more.get_or_insert_default()
    }

    /// The same call at another place, where nothing says yet of what type its receiver is.
    pub fn at(&self, line: u32, column: u32) -> Self {
        let mut call = Call { line, column, ..self.clone() };
        if let Some(facts) = &mut call.more {
            facts.receiver_type = None;
        }
        call
    }

    /// The last part of its name.
    pub fn leaf(&self) -> &str {
        self.name.rsplit('.').next().unwrap_or_default()
    }

    pub fn receiver_type(&self) -> Option<&str> {
        self.facts().receiver_type.as_deref()
    }
}

/// Writes a key that is there only where it is true.
pub(crate) fn flag(out: &mut Writer, key: &str, value: bool) {
    if value {
        out.key(key).boolean(true);
    }
}

pub(crate) fn text(out: &mut Writer, key: &str, value: Option<&str>) {
    if let Some(value) = value {
        out.key(key).text(value);
    }
}

pub(crate) fn whole(out: &mut Writer, key: &str, value: Option<u32>) {
    if let Some(value) = value {
        out.key(key).whole(value.into());
    }
}

pub(crate) fn names<S: AsRef<str>>(out: &mut Writer, key: &str, values: &[S]) {
    out.some_list(key, values, |out, value| out.text(value.as_ref()));
}

pub(crate) fn text_list(out: &mut Writer, values: &[Cow<str>]) {
    out.list(values, |out, value| out.text(value));
}

impl Origin<'_> {
    pub fn write(&self, out: &mut Writer) {
        out.key("kind").text(self.kind);
        text(out, "name", self.name.as_deref());
        whole(out, "index", self.index);
        text(out, "member", self.member.as_deref());
        text(out, "value", self.value.as_deref());
    }
}

impl ReceiverSource<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("from").text(self.from.as_deref().unwrap_or(""));
        text(out, "type", self.of.as_deref());
        if let Some(Handed { line, argument, param }) = self.handed {
            out.key("handed").object(|out| {
                out.key("line").whole(line.into());
                out.key("arg").whole(argument.into());
                out.key("param").whole(param.into());
            });
        }
        flag(out, "element", self.is_element);
        text(out, "iterator", self.is_dereferenced.then_some("dereferenced"));
        flag(out, "awaited", self.is_awaited);
        flag(out, "member", self.is_member);
    }
}

impl Record for Call<'_> {
    fn write(&self, out: &mut Writer) {
        let more = self.facts();
        out.key("name").text(&self.name);
        out.key("kind").text(if more.target.is_some() { "cross-file" } else { "internal" });
        out.key("target").text_or_null(more.target.as_deref());
        out.key("line").whole(self.line.into());
        out.key("column").whole(self.column.into());
        if more.constructs {
            out.key("construction").text("literal");
        }
        if more.is_passed {
            out.key("passed").text("argument");
        }
        let (early, late) = if more.falls_back_late { (None, more.fallback_name.as_deref()) } else { (more.fallback_name.as_deref(), None) };
        let (written, told) = if more.is_type_written { (more.receiver_type.as_deref(), None) } else { (None, more.receiver_type.as_deref()) };
        text(out, "receiverType", written);
        if more.is_type_written {
            flag(out, "receiverCut", self.receiver_cut);
        }
        text(out, "fallbackName", early);
        text(out, "fallbackReceiverType", more.fallback_of.as_deref());
        text(out, "fallbackTrait", more.fallback_trait.as_deref());
        if !more.is_type_written {
            flag(out, "receiverCut", self.receiver_cut);
        }
        flag(out, "receiverUntyped", more.receiver_untyped);
        flag(out, "boundLocally", more.bound_locally);
        text(out, "receiverType", told);
        if let Some(source) = &more.receiver_from {
            out.key("receiverFrom").object(|out| source.write(out));
        }
        text(out, "fallbackName", late);
        names(out, "args", &more.arguments);
        flag(out, "receiverIsElement", more.receiver_is_element);
        flag(out, "noiseNamed", more.noise_named);
        out.some_list("argSources", &more.argument_sources, |out, source| {
            out.object(|out| {
                out.key("index").whole(source.index.into());
                whole(out, "line", source.line);
                text(out, "literal", source.literal.as_deref());
                whole(out, "param", source.param);
                text(out, "method", source.method.as_deref());
                text(out, "builds", source.builds.as_deref());
            });
        });
        out.some_list("argOrigins", &self.argument_origins, |out, argument| {
            out.object(|out| {
                out.key("index").whole(argument.index.into());
                text(out, "field", argument.field.as_deref());
                out.key("origin").object(|out| argument.origin.write(out));
                text(out, "transform", argument.transform.as_deref());
            });
        });
        text(out, "member", more.member.as_deref());
        flag(out, "moduleMember", more.member.is_some());
        text(out, "confidence", more.target.is_some().then_some("EXTRACTED"));
    }
}

/// The calls of a body. One whose name says nothing (`find`, `close`) is held: what its receiver is can still say that it
/// is one of the project, and until that is known it is none of the list.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct CallList<'t> {
    pub list: Vec<Call<'t>>,
    held: Vec<Held<'t>>,
}

#[derive(Debug, Clone, PartialEq)]
struct Held<'t> {
    /// How many calls the list had when it was found.
    index: usize,
    call: Call<'t>,
}

impl<'t> From<Vec<Call<'t>>> for CallList<'t> {
    fn from(list: Vec<Call<'t>>) -> Self {
        CallList { list, held: Vec::new() }
    }
}

impl<'t> std::ops::Deref for CallList<'t> {
    type Target = Vec<Call<'t>>;

    fn deref(&self) -> &Self::Target {
        &self.list
    }
}

impl std::ops::DerefMut for CallList<'_> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.list
    }
}

impl<'t> CallList<'t> {
    // port: src/extractors/shared/call-graph.ts#holdNoiseCall@dc861765ee99
    pub fn hold(&mut self, call: Call<'t>) {
        self.held.push(Held { index: self.list.len(), call });
    }

    /// The calls that are held.
    // port: src/extractors/shared/call-graph.ts#heldCallsOf@ee3298d2c7b4
    pub fn held_mut(&mut self) -> impl Iterator<Item = &mut Call<'t>> {
        self.held.iter_mut().map(|held| &mut held.call)
    }

    /// All calls, the ones that are held behind the others.
    pub fn all_mut(&mut self) -> impl Iterator<Item = &mut Call<'t>> {
        self.list.iter_mut().chain(self.held.iter_mut().map(|held| &mut held.call))
    }

    pub fn held(&self) -> impl Iterator<Item = &Call<'t>> {
        self.held.iter().map(|held| &held.call)
    }

    /// The calls that are held are gone: the TypeScript holds them beside a list, and here it makes a new one.
    pub fn forget_held(&mut self) {
        self.held.clear();
    }

    /// The held calls that `keeps` accepts stand in the list from now on, each where it was found. The others go.
    // port: src/extractors/shared/call-graph.ts#restoreHeldCalls@79660cd37d2c
    pub fn restore(&mut self, mut keeps: impl FnMut(&mut Call<'t>) -> bool) {
        let held = std::mem::take(&mut self.held);
        if held.is_empty() {
            return;
        }
        let mut kept = held.into_iter().filter_map(|mut held| keeps(&mut held.call).then_some(held)).peekable();
        let mut all = Vec::with_capacity(self.list.len() + kept.size_hint().1.unwrap_or(0));
        for (index, call) in std::mem::take(&mut self.list).into_iter().enumerate() {
            while let Some(held) = kept.next_if(|held| held.index <= index) {
                all.push(held.call);
            }
            all.push(call);
        }
        all.extend(kept.map(|held| held.call));
        self.list = all;
    }

    /// Puts back each held call that `change` says yes of.
    pub fn restore_changed(&mut self, mut change: impl FnMut(&mut Call<'t>) -> bool) {
        let mut at = 0;
        while at < self.held.len() {
            if change(&mut self.held[at].call) {
                self.put_back(at);
            } else {
                at += 1;
            }
        }
    }

    /// A held call stands in the list from now on; the others stay held, each at its place.
    // port: src/extractors/shared/call-graph.ts#restoreHeldCall@af87b00d9854
    fn put_back(&mut self, at: usize) {
        let found = self.held.remove(at);
        self.list.insert(found.index.min(self.list.len()), found.call);
        self.held[at..].iter_mut().for_each(|held| held.index += 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::json;

    #[test]
    fn a_receiver_that_nothing_names_is_said_before_its_type() {
        let mut call = Call::new("club.kick", 2, 4);
        let facts = call.facts_mut();
        (facts.receiver_untyped, facts.receiver_type, facts.arguments) = (true, Some("*Club".into()), vec!["ball".into()]);
        let start = r#"{"name":"club.kick","kind":"internal","target":null,"line":2,"column":4"#;
        assert_eq!(json(&call), format!(r#"{start},"receiverUntyped":true,"receiverType":"*Club","args":["ball"]}}"#));
    }

    #[test]
    fn a_name_that_a_call_falls_back_on_stands_where_it_was_told() {
        let mut call = Call::new("club.kit.wash", 2, 4);
        let facts = call.facts_mut();
        (facts.fallback_name, facts.receiver_type) = (Some("kit.wash".into()), Some("Kit".into()));
        assert!(json(&call).ends_with(r#","fallbackName":"kit.wash","receiverType":"Kit"}"#));
        call.facts_mut().falls_back_late = true;
        assert!(json(&call).ends_with(r#","receiverType":"Kit","fallbackName":"kit.wash"}"#));
    }

    #[test]
    fn what_a_path_says_of_a_receiver_stands_first() {
        let mut call = Call::new("Ranked.rank", 2, 4);
        let said = Receiver { of: Some("Ranked".into()), fallback_of: Some("Club".into()), fallback_trait: Some("Ranked".into()), nearest: None };
        call.facts_mut().say_receiver(said, 2);
        call.facts_mut().fallback_name = Some("Club.rank".into());
        assert!(
            json(&call).ends_with(r#""column":4,"receiverType":"Ranked","fallbackName":"Club.rank","fallbackReceiverType":"Club","fallbackTrait":"Ranked"}"#)
        );
    }

    #[test]
    fn a_call_of_another_file_says_which() {
        let mut call = Call::new("squad::pick", 2, 4);
        (call.facts_mut().target, call.facts_mut().member) = (Some("crate::squad".into()), Some("pick".into()));
        let told = r#"{"name":"squad::pick","kind":"cross-file","target":"crate::squad","line":2,"column":4,"member":"pick","moduleMember":true,"confidence":"EXTRACTED"}"#;
        assert_eq!(json(&call), told);
    }

    #[test]
    fn where_a_receiver_comes_from_is_written() {
        let mut call = Call::new("club.kick", 2, 4);
        let source =
            ReceiverSource { is_element: true, is_dereferenced: true, handed: Some(Handed { line: 1, argument: 0, param: 2 }), ..ReceiverSource::default() };
        call.facts_mut().say_receiver(Receiver { nearest: Some(Nearest { of: Some("Club".into()), source }), ..Receiver::default() }, 2);
        let told = r#""receiverFrom":{"from":"","type":"Club","handed":{"line":1,"arg":0,"param":2},"element":true,"iterator":"dereferenced"}}"#;
        assert!(json(&call).ends_with(told), "{}", json(&call));
    }
}
