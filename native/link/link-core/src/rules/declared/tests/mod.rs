//! The rules of this folder over small projects.

mod from;
mod library;
mod links;
mod refusals;

use crate::calls::Made;
use crate::tests::{call, class, classes, fields, function, list, with_run, Given};
use crate::{Cx, Link, Point, Res};
use link_api::{Hooks, Text};

/// The file that calls: its class `Match` has the method `start` with one call on line 5.
const CALLER: &str = "match.kt";

/// The files of a project in the language `go`, which states only what a test says of it.
struct League<'a> {
    files: Vec<(&'a str, String)>,
    stated: &'a str,
    loaded: &'a str,
    hooks: &'static Hooks,
}

/// The file of the caller: what the call has beside its name and its line, and what its method, its class and its file have.
fn caller([called, has, method, in_class, file]: [&str; 5]) -> (&'static str, String) {
    let start = function("start", [3, 9], &fields(&[&list("calls", &[call(called, 5, has)]), method]));
    (CALLER, fields(&[&classes(&[class("Match", [1, 10], &[start], in_class)]), file]))
}

/// One that calls `club.kickOff`.
fn kicks_off(method: &str) -> (&'static str, String) {
    caller(["club.kickOff", "", method, "", ""])
}

fn method(name: &str, line: u32) -> String {
    function(name, [line, line + 1], "")
}

/// A class of ten lines from `line` on that has `kickOff` on its second line.
fn with_kick_off(name: &str, line: u32, more: &str) -> String {
    class(name, [line, line + 9], &[method("kickOff", line + 1)], more)
}

fn without_members(name: &str, line: u32, more: &str) -> String {
    class(name, [line, line + 9], &[], more)
}

fn one_class(class: String) -> String {
    classes(&[class])
}

/// A list of one parameter with this type.
fn takes(name: &str, written: &str, more: &str) -> String {
    list("params", &[named(name, written, more)])
}

/// A name with its type, as a parameter, a local and a field have it.
fn named(name: &str, written: &str, more: &str) -> String {
    crate::tests::object(&[&format!(r#""name":"{name}","type":"{written}""#), more])
}

const IS_RECEIVER: &str = r#""isReceiver":true"#;

impl<'a> League<'a> {
    fn of<const N: usize>(files: [(&'a str, String); N]) -> Self {
        League { files: files.into(), stated: "", loaded: "", hooks: &Hooks::NONE }
    }

    fn states(self, stated: &'a str) -> Self {
        League { stated, ..self }
    }

    fn ask<T>(&self, ask: impl FnOnce(Cx) -> T) -> T {
        let files: Vec<(&str, &str)> = self.files.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
        with_run(Given { files: &files, stated: self.stated, loaded: self.loaded, hooks: self.hooks, ..Given::default() }, ask)
    }

    /// The links of a call of `kickOff` on a value of the type, first the one that is answered, then those beside it.
    fn on_type(&self, name: &str, file: Option<&str>) -> Vec<String> {
        self.on_point(name, file, |_, _| ())
    }

    /// The same for a value of which more is known than its type.
    fn on_point(&self, name: &str, file: Option<&str>, change: impl FnOnce(Cx, &mut Point)) -> Vec<String> {
        self.ask(|cx| {
            let mut point = Point::of_type(cx.name(name), file.map(|file| cx.file_of(file)), Text::EMPTY, cx.name("Match"));
            change(cx, &mut point);
            told(cx, cx.link_through_point(cx.site(CALLER, "Match.start", 5), point, cx.name("kickOff"), None))
        })
    }

    /// The links of the call of the caller by the declared type of its receiver.
    fn declared(&self) -> Vec<String> {
        self.ask(|cx| {
            let site = cx.site(CALLER, "Match.start", 5);
            let parts = cx.dotted_parts(site.name);
            told(cx, cx.resolve_through_declared_type(site, &parts, parts[parts.len() - 1]))
        })
    }
}

/// The link and those beside it, each as `file symbol:line strategy`, with ` on type` where it says on which type the member
/// was called.
fn told(cx: Cx, link: Res<Option<Link>>) -> Vec<String> {
    let texts = &cx.run.texts;
    let shown = |link: &Link| {
        let on = link.via_type.map_or(String::new(), |name| [" on ", texts.get(name)].concat());
        format!("{} {}:{} {:?}{on}", cx.run.path(link.target_file), texts.get(link.target_symbol), link.target_line, link.strategy)
    };
    let beside = cx.caches.calls.extra.borrow();
    link.unwrap().iter().chain(beside.iter().map(|Made { link, .. }| link)).map(shown).collect()
}
