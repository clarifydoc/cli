//! A call of a function's body, and the list of them.

use std::borrow::Cow;

use model::Writer;

use super::keys::{flag, names, text, whole, write_keys, Order};
use crate::records::{write_record, Record};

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
    /// The function calls a value of its own.
    pub bound_locally: bool,
    pub receiver_type: Option<Cow<'t, str>>,
    pub arguments: Vec<Cow<'t, str>>,
    pub receiver_is_element: bool,
    /// A name that every library has, which can be one of the project.
    pub noise_named: bool,
    pub argument_sources: Vec<ArgumentSource<'t>>,
    /// A nearer binding holds the receiver's name, and nothing says of what type.
    pub receiver_untyped: bool,
    /// Where the value comes from that this binding holds.
    pub receiver_from: Option<ReceiverSource<'t>>,
    pub reaches: Reaches<'t>,
    /// The function of the module that it reaches, where the name of the call has a path before it.
    pub member: Option<Cow<'t, str>>,
    pub order: Order,
}

/// What a call reaches.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub enum Reaches<'t> {
    /// Something of the file, or nothing that is known.
    #[default]
    Internal,
    /// A file or a module, as an import or a path of the text names it, and how sure that is.
    CrossFile {
        target: Cow<'t, str>,
        confidence: &'static str,
    },
    Request,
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
            bound_locally: false,
            receiver_type: None,
            arguments: Vec::new(),
            receiver_is_element: false,
            noise_named: false,
            argument_sources: Vec::new(),
            receiver_untyped: false,
            receiver_from: None,
            reaches: Reaches::Internal,
            member: None,
            order: Order::new(),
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

    /// The file or the module that it reaches.
    pub fn target(&self) -> Option<&Cow<'t, str>> {
        if let Reaches::CrossFile { target, .. } = &self.facts().reaches {
            Some(target)
        } else {
            None
        }
    }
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
        write_keys(
            self,
            &[
                ("name", |of, key, out| out.key(key).text(&of.name)),
                ("kind", |of, key, out| {
                    out.key(key).text(match of.facts().reaches {
                        Reaches::Internal => "internal",
                        Reaches::CrossFile { .. } => "cross-file",
                        Reaches::Request => "api-call",
                    });
                }),
                ("target", |of, key, out| out.key(key).text_or_null(of.target().map(|target| &**target))),
                ("line", |of, key, out| out.key(key).whole(of.line.into())),
                ("column", |of, key, out| out.key(key).whole(of.column.into())),
                ("construction", |of, key, out| text(out, key, of.facts().constructs.then_some("literal"))),
                ("passed", |of, key, out| text(out, key, of.facts().is_passed.then_some("argument"))),
                ("fallbackName", |of, key, out| text(out, key, of.facts().fallback_name.as_deref())),
                ("fallbackReceiverType", |of, key, out| text(out, key, of.facts().fallback_of.as_deref())),
                ("fallbackTrait", |of, key, out| text(out, key, of.facts().fallback_trait.as_deref())),
                ("receiverCut", |of, key, out| flag(out, key, of.receiver_cut)),
                ("receiverUntyped", |of, key, out| flag(out, key, of.facts().receiver_untyped)),
                ("boundLocally", |of, key, out| flag(out, key, of.facts().bound_locally)),
                ("receiverType", |of, key, out| text(out, key, of.receiver_type())),
                ("receiverFrom", |of, key, out| {
                    if let Some(source) = &of.facts().receiver_from {
                        out.key(key).object(|out| source.write(out));
                    }
                }),
                ("args", |of, key, out| names(out, key, &of.facts().arguments)),
                ("receiverIsElement", |of, key, out| flag(out, key, of.facts().receiver_is_element)),
                ("noiseNamed", |of, key, out| flag(out, key, of.facts().noise_named)),
                ("argSources", |of, key, out| out.some_list(key, &of.facts().argument_sources, write_record)),
                ("argOrigins", |of, key, out| out.some_list(key, &of.argument_origins, write_record)),
                ("member", |of, key, out| text(out, key, of.facts().member.as_deref())),
                ("moduleMember", |of, key, out| flag(out, key, of.facts().member.is_some())),
                ("confidence", |of, key, out| {
                    let confidence = match of.facts().reaches {
                        Reaches::Internal => None,
                        Reaches::CrossFile { confidence, .. } => Some(confidence),
                        Reaches::Request => Some("EXTRACTED"),
                    };
                    text(out, key, confidence);
                }),
            ],
            &self.facts().order,
            out,
        );
    }
}

impl Record for ArgumentSource<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("index").whole(self.index.into());
        whole(out, "line", self.line);
        text(out, "literal", self.literal.as_deref());
        whole(out, "param", self.param);
        text(out, "method", self.method.as_deref());
        text(out, "builds", self.builds.as_deref());
    }
}

impl Record for ArgumentOrigin<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("index").whole(self.index.into());
        text(out, "field", self.field.as_deref());
        out.key("origin").object(|out| self.origin.write(out));
        text(out, "transform", self.transform.as_deref());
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
        call.facts_mut().order.push(("fallbackName", "receiverFrom"));
        assert!(json(&call).ends_with(r#","receiverType":"Kit","fallbackName":"kit.wash"}"#));
    }

    #[test]
    fn a_call_of_another_file_says_which() {
        let mut call = Call::new("squad::pick", 2, 4);
        call.facts_mut().reaches = Reaches::CrossFile { target: "crate::squad".into(), confidence: "EXTRACTED" };
        call.facts_mut().member = Some("pick".into());
        let told = r#"{"name":"squad::pick","kind":"cross-file","target":"crate::squad","line":2,"column":4,"member":"pick","moduleMember":true,"confidence":"EXTRACTED"}"#;
        assert_eq!(json(&call), told);
    }
}
