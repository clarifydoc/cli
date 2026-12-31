//! What a file sets up for others: who implements what, where a client sends its requests, what a clock runs.

use std::borrow::Cow;

use file_core::facts::keys::{flag, maybe_texts, names, text, write_keys, Order};
use file_core::facts::BaseRef;
use file_core::Record;
use js_regex::js_regex;
use model::Writer;

/// The type that stands for an interface (`DiBinding`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Binding<'t> {
    pub service: Cow<'t, str>,
    pub implementation: Cow<'t, str>,
    /// From 1.
    pub line: u32,
    pub via: &'static str,
    /// The name that it is asked for by.
    pub qualifier: Option<Cow<'t, str>>,
    /// It is given out by that name alone.
    pub keyed_only: bool,
}

impl Record for Binding<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("service").text(&self.service);
        out.key("implementation").text(&self.implementation);
        out.key("line").whole(self.line.into());
        out.key("via").text(self.via);
        text(out, "qualifier", self.qualifier.as_deref());
        flag(out, "keyedOnly", self.keyed_only);
    }
}

/// Where the requests of a client go (`HttpClientRegistration`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ClientBase<'t> {
    pub client: Cow<'t, str>,
    pub scope: &'static str,
    /// `literal` or `env`: what `key` is.
    pub kind: &'static str,
    pub key: Cow<'t, str>,
    /// From 1.
    pub line: u32,
}

impl Record for ClientBase<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("client").text(&self.client);
        out.key("scope").text(self.scope);
        out.key("base").object(|out| {
            out.key("kind").text(self.kind);
            out.key("key").text(&self.key);
        });
        out.key("line").whole(self.line.into());
    }
}

/// Whether a text is written as a path or an address is: `/clubs`, `api/clubs`, `${base}/clubs`.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#URLISH@c43d12b28a7f
// port: src/extractors/plugins/rust/request-wrappers.ts#URLISH@c43d12b28a7f
pub fn begins_as_address(text: &str) -> bool {
    js_regex!(r"^(?:\/|\$\{|https?:\/\/|[\w.-]+\/)\S*$").test(text)
}

/// Whether the name of a parameter says that it is given an address.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#URL_PARAM@b3e1451abb84
// port: src/extractors/plugins/rust/request-wrappers.ts#URL_PARAM@b3e1451abb84
pub fn names_an_address(name: &str) -> bool {
    js_regex!(r"url|uri|path|endpoint|link", "i").test(name)
}

/// A call that is given a path (`PathArgCall`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PathCall<'t> {
    pub callee: Cow<'t, str>,
    pub receiver: Option<Cow<'t, str>>,
    /// What each argument holds, where that is a text.
    pub arguments: Vec<Option<Cow<'t, str>>>,
    /// The name of each argument that is no more than one.
    pub argument_names: Vec<Option<Cow<'t, str>>>,
    pub method: Option<Cow<'t, str>>,
    /// The type of the value that it is made on, and the fields that lead from there to what has the method.
    pub receiver_type: Option<Cow<'t, str>>,
    pub receiver_fields: Vec<Cow<'t, str>>,
    /// The server behind each argument that is a URL.
    pub bases: Vec<Option<BaseRef<'t>>>,
    /// From 1.
    pub line: u32,
    pub order: Order,
}

impl Record for PathCall<'_> {
    fn write(&self, out: &mut Writer) {
        write_keys(
            self,
            &[
                ("callee", |of, key, out| out.key(key).text(&of.callee)),
                ("receiver", |of, key, out| text(out, key, of.receiver.as_deref())),
                ("args", |of, key, out| maybe_texts(out.key(key), &of.arguments)),
                ("argNames", |of, key, out| {
                    if of.argument_names.iter().any(Option::is_some) {
                        maybe_texts(out.key(key), &of.argument_names);
                    }
                }),
                ("method", |of, key, out| text(out, key, of.method.as_deref())),
                ("line", |of, key, out| out.key(key).whole(of.line.into())),
                ("receiverType", |of, key, out| text(out, key, of.receiver_type.as_deref())),
                ("receiverFields", |of, key, out| names(out, key, &of.receiver_fields)),
                ("argBaseRefs", |of, key, out| {
                    if of.bases.iter().any(Option::is_some) {
                        out.key(key).list(&of.bases, |out, base| match base {
                            Some(base) => base.write_to(out),
                            None => out.null(),
                        });
                    }
                }),
            ],
            &self.order,
            out,
        );
    }
}

/// A function that runs when a message comes (`FileAnalysis.messageHandlers`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct MessageHandler<'t> {
    pub message: Cow<'t, str>,
    pub handler: Cow<'t, str>,
    /// From 1.
    pub line: u32,
}

impl Record for MessageHandler<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("message").text(&self.message);
        out.key("handler").text(&self.handler);
        out.key("line").whole(self.line.into());
    }
}

/// A file that the compiler puts into the program (`FilePathRead`), by its path from the folder of the file that says so.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct EmbeddedFile<'t> {
    pub path: Cow<'t, str>,
    /// From 1.
    pub line: u32,
}

impl Record for EmbeddedFile<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("parts").list([&self.path], |out, part| out.text(part));
        out.key("line").whole(self.line.into());
        out.key("anchor").text("file");
        flag(out, "embedded", true);
    }
}

/// What a clock runs (`EntryPointInfo`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Job<'t> {
    pub name: Cow<'t, str>,
    /// From 1.
    pub line: u32,
    pub framework: &'static str,
    pub schedule: Cow<'t, str>,
    pub handler: Option<Cow<'t, str>>,
}

impl Record for Job<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("kind").text("scheduled-job");
        out.key("name").text(&self.name);
        out.key("line").whole(self.line.into());
        out.key("framework").text(self.framework);
        out.key("schedule").text(&self.schedule);
        text(out, "handler", self.handler.as_deref());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::json;

    #[test]
    fn each_says_what_it_sets_up() {
        let binding =
            Binding { service: "Keeper".into(), implementation: "Club".into(), line: 2, via: "bind", qualifier: Some("home".into()), keyed_only: true };
        assert_eq!(json(&binding), r#"{"service":"Keeper","implementation":"Club","line":2,"via":"bind","qualifier":"home","keyedOnly":true}"#);
        let base = ClientBase { client: "league".into(), scope: "file", kind: "env", key: "LEAGUE_URL".into(), line: 5 };
        assert_eq!(json(&base), r#"{"client":"league","scope":"file","base":{"kind":"env","key":"LEAGUE_URL"},"line":5}"#);
        let job = Job { name: "Close".into(), line: 9, framework: "cron", schedule: "@daily".into(), handler: Some("Close".into()) };
        assert_eq!(json(&job), r#"{"kind":"scheduled-job","name":"Close","line":9,"framework":"cron","schedule":"@daily","handler":"Close"}"#);
    }

    #[test]
    fn a_call_names_its_arguments_where_one_is_a_name() {
        let mut call =
            PathCall { callee: "Fetch".into(), arguments: vec![Some("/clubs".into()), None], argument_names: vec![None, None], line: 1, ..PathCall::default() };
        assert_eq!(json(&call), r#"{"callee":"Fetch","args":["/clubs",null],"line":1}"#);
        call.argument_names[1] = Some("club".into());
        (call.receiver, call.method) = (Some("league".into()), Some("GET".into()));
        assert_eq!(json(&call), r#"{"callee":"Fetch","receiver":"league","args":["/clubs",null],"argNames":[null,"club"],"method":"GET","line":1}"#);
        let bases = vec![None, Some(BaseRef { kind: "own-server", key: "keeper.uri()".into() })];
        call = PathCall { receiver: None, argument_names: Vec::new(), order: vec![("method", "receiverFields")], bases, ..call };
        (call.receiver_type, call.receiver_fields) = (Some("Club".into()), vec!["league".into()]);
        assert_eq!(
            json(&call),
            r#"{"callee":"Fetch","args":["/clubs",null],"line":1,"receiverType":"Club","receiverFields":["league"],"method":"GET","argBaseRefs":[null,{"kind":"own-server","key":"keeper.uri()"}]}"#
        );
    }

    #[test]
    fn a_file_names_what_it_takes_in() {
        let handler = MessageHandler { message: "LeagueEvent::Kickoff".into(), handler: "kick_off".into(), line: 4 };
        assert_eq!(json(&handler), r#"{"message":"LeagueEvent::Kickoff","handler":"kick_off","line":4}"#);
        let file = EmbeddedFile { path: "../data/clubs.csv".into(), line: 2 };
        assert_eq!(json(&file), r#"{"parts":["../data/clubs.csv"],"line":2,"anchor":"file","embedded":true}"#);
    }
}
