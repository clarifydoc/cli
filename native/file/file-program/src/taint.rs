//! What is known of the values of requests in a file, and how it stands in the analysis (`TaintFacts`).

use std::borrow::Cow;

use file_core::facts::keys::whole;
use file_core::Tainted;
use model::{SecurityCategory, Value, Writer};

/// What a walk of a file's tree finds.
#[derive(Debug, Default)]
pub struct Taint<'t> {
    pub tainted: Tainted,
    /// The functions that hand a parameter on to a call that must not have it.
    pub functions: Vec<TaintedFunction<'t>>,
    /// The calls of functions of other files that are given a value of a request.
    pub calls: Vec<TaintedCall<'t>>,
}

/// The lines that a value goes over, from 1, and what happens on each.
pub type Steps = Vec<(u32, String)>;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct TaintedFunction<'t> {
    pub name: Cow<'t, str>,
    pub line: u32,
    /// It is called through what holds it, and the line is that of this.
    pub is_held: bool,
    pub sinks: Vec<Sink<'t>>,
}

/// A call that a parameter reaches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sink<'t> {
    /// The place of the parameter, from 0.
    pub param: u32,
    pub line: u32,
    pub category: SecurityCategory,
    pub cwe: &'static str,
    /// What the value is there: `the SQL text`.
    pub what: Cow<'t, str>,
    pub callee: Cow<'t, str>,
    pub path: Steps,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct TaintedCall<'t> {
    pub line: u32,
    pub column: Option<u32>,
    pub callee: Cow<'t, str>,
    pub arguments: Vec<TaintedArgument>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct TaintedArgument {
    /// Its place, from 0.
    pub index: u32,
    /// The line where the value is read from the request.
    pub from: u32,
    pub path: Steps,
}

fn write_steps(out: &mut Writer, steps: &Steps) {
    out.key("path").list(steps, |out, (line, note)| {
        out.object(|out| {
            out.key("line").whole((*line).into());
            out.key("note").text(note);
        });
    });
}

impl Taint<'_> {
    pub(crate) fn write(&self, out: &mut Writer) {
        if self.functions.is_empty() && self.calls.is_empty() {
            return;
        }
        self.write_facts(out.key("taintFacts"));
    }

    /// Writes what stands under the key, there or not.
    pub fn write_facts(&self, out: &mut Writer) {
        out.object(|out| {
            out.key("summaries").list(&self.functions, |out, function| {
                out.object(|out| {
                    out.key("name").text(&function.name);
                    out.key("line").whole(function.line.into());
                    if function.is_held {
                        out.key("exact").boolean(true);
                    }
                    out.key("sinks").list(&function.sinks, |out, sink| out.object(|out| sink.write(out)));
                });
            });
            out.key("calls").list(&self.calls, |out, call| {
                out.object(|out| {
                    out.key("line").whole(call.line.into());
                    whole(out, "column", call.column);
                    out.key("callee").text(&call.callee);
                    out.key("args").list(&call.arguments, |out, argument| {
                        out.object(|out| {
                            out.key("index").whole(argument.index.into());
                            out.key("from").whole(argument.from.into());
                            write_steps(out, &argument.path);
                        });
                    });
                });
            });
        });
    }
}

impl Sink<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("param").whole(self.param.into());
        out.key("line").whole(self.line.into());
        self.category.write(out.key("category"), &());
        out.key("cwe").text(self.cwe);
        out.key("what").text(&self.what);
        out.key("callee").text(&self.callee);
        write_steps(out, &self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(taint: &Taint) -> String {
        Writer::text_of(|out| out.object(|out| taint.write(out)))
    }

    #[test]
    fn a_file_says_where_values_of_requests_go() {
        assert_eq!(json(&Taint::default()), "{}");
        let path = vec![(2, "club".to_string())];
        let sink = Sink {
            param: 1,
            line: 3,
            category: SecurityCategory::SqlInjection,
            cwe: "CWE-89",
            what: "the SQL text".into(),
            callee: "db.Query".into(),
            path: path.clone(),
        };
        let call = TaintedCall { line: 7, column: None, callee: "league.Find".into(), arguments: vec![TaintedArgument { index: 0, from: 6, path }] };
        let taint = Taint {
            functions: vec![TaintedFunction { name: "find".into(), line: 1, sinks: vec![sink], ..TaintedFunction::default() }],
            calls: vec![call],
            ..Taint::default()
        };
        assert_eq!(
            json(&taint),
            r#"{"taintFacts":{"summaries":[{"name":"find","line":1,"sinks":[{"param":1,"line":3,"category":"sql-injection","cwe":"CWE-89","what":"the SQL text","callee":"db.Query","path":[{"line":2,"note":"club"}]}]}],"calls":[{"line":7,"callee":"league.Find","args":[{"index":0,"from":6,"path":[{"line":2,"note":"club"}]}]}]}}"#
        );
    }
}
