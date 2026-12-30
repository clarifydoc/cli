//! The calls of a function: which of those in its body are kept, and what each is.
//!
//! What a language needs of it is here as far as one has asked: names. A call that hands a function on, arguments, bound
//! names, receivers with a type and the roots of databases are not there yet (`extractCalls`, `restoreTypedReceiverCalls`
//! and `classifyCalls` in TypeScript).

use file_core::SETUP;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{Kind, Writer};

use crate::found::{Function, Import};

/// The members that every value of a language has, which say nothing of a project.
// port: src/extractors/shared/call-graph.ts#NOISE_CALLS@07c74076f79d
#[rustfmt::skip]
const NOISE_CALLS: &[&str] = &[
    "then", "catch", "finally", "json", "text", "blob", "arrayBuffer", "formData", "send", "status", "end", "log", "warn", "error", "info",
    "debug", "toString", "valueOf", "toJSON", "push", "pop", "shift", "unshift", "map", "filter", "reduce", "forEach", "find", "some",
    "every", "keys", "values", "entries", "join", "split", "trim", "replace", "parseInt", "parseFloat", "stringify", "parse",
];

pub struct Call<'t> {
    pub name: &'t str,
    /// From 1.
    pub line: u32,
    /// From 0, as JavaScript counts characters.
    pub column: u32,
    is: Is,
}

/// What a call reaches.
enum Is {
    Internal,
    /// A module that the file imports.
    CrossFile(String),
    Request,
}

/// The calls of one body, each name once.
#[derive(Default)]
pub struct Calls<'t> {
    kept: Vec<Call<'t>>,
    /// Those of a member that says nothing, and how many were kept before each: what stands before its name can still say
    /// that it is one of the project.
    held: Vec<(usize, Call<'t>)>,
    seen: LookupSet<&'t str>,
}

impl<'t> Calls<'t> {
    // port: src/extractors/shared/call-graph.ts#extractCalls@228fc188e850
    // port: src/extractors/shared/call-graph.ts#extractTopLevelCalls@1accba4dc435
    // port: src/extractors/shared/call-graph.ts#isNoise@b6b18b65364b
    pub fn add(&mut self, name: &'t str, (line, column): (u32, u32)) {
        if !self.seen.insert(name) {
            return;
        }
        let call = Call { name, line, column, is: Is::Internal };
        let member = name.rsplit_once('.').map(|(_, member)| member);
        if !NOISE_CALLS.contains(&member.unwrap_or(name)) {
            self.kept.push(call);
        } else if member.is_some() {
            self.held.push((self.kept.len(), call));
        }
    }

    pub fn is_empty(&self) -> bool {
        self.kept.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = &Call<'t>> {
        self.kept.iter()
    }

    pub fn retain(&mut self, keeps: impl FnMut(&Call<'t>) -> bool) {
        self.kept.retain(keeps);
    }

    /// Puts those back that were held and are called on a type, each where it stood.
    // port: src/core/typed-receivers.ts#restoreTypedReceiverCalls@82f2765a73c6
    // port: src/extractors/shared/call-graph.ts#restoreHeldCalls@79660cd37d2c
    pub(crate) fn restore(&mut self) {
        let mut held = std::mem::take(&mut self.held);
        held.retain(|(_, call)| is_on_type(call.name));
        if held.is_empty() {
            return;
        }
        let mut held = held.into_iter().peekable();
        let mut all = Vec::with_capacity(self.kept.len() + held.len());
        for (n, call) in std::mem::take(&mut self.kept).into_iter().enumerate() {
            while let Some((_, before)) = held.next_if(|(at, _)| *at <= n) {
                all.push(before);
            }
            all.push(call);
        }
        all.extend(held.map(|(_, call)| call));
        self.kept = all;
    }
}

/// Whether a name is that of a member of a type: `Club.find`.
// port: src/core/typed-receivers.ts#classReceiver@17466d725100
// port: src/core/typed-receivers.ts#TYPE_SHAPED@8688e6605a10
fn is_on_type(name: &str) -> bool {
    let Some((head, member)) = name.split_once('.') else { return false };
    !member.contains('.') && js_regex!(r"^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$").test(head) && !matches!(head, "None" | "NoneType")
}

/// The members of a client that send a request.
// port: src/extractors/shared/call-patterns.ts#API_METHODS@5e134ad9992b
#[rustfmt::skip]
const API_METHODS: &[&str] = &[
    "exchange", "getForObject", "getForEntity", "postForObject", "postForEntity", "send", "request",
];

/// Says of each call what it is, by the imports of the file, by its own functions and by the names of what sends requests.
// port: src/extractors/shared/call-graph.ts#classifyCalls@0c64589596d3
// port: src/extractors/shared/call-patterns.ts#isApiCall@8c10432d3420
// port: src/extractors/shared/call-patterns.ts#matchesRoot@ea986aaa0beb
pub(crate) fn classify(functions: &mut [Function], imports: &[Import], roots: &[&str]) {
    let own: LookupSet<&str> = functions.iter().filter(|function| function.name != SETUP).flat_map(|function| [function.name, root(function.name)]).collect();
    let mut modules: Option<LookupMap<&str, &str>> = None;
    for call in functions.iter_mut().flat_map(|function| &mut function.calls.kept) {
        let root = root(call.name);
        if root != call.name {
            let modules = modules.get_or_insert_with(|| by_last_part(imports));
            if let Some(module) = modules.get(root) {
                call.is = Is::CrossFile(module.to_string());
                continue;
            }
        }
        if !own.contains(root) && sends_a_request(call.name, root, roots) {
            call.is = Is::Request;
        }
    }
}

fn root(name: &str) -> &str {
    name.split_once('.').map_or(name, |(root, _)| root)
}

/// The first import whose name ends so, behind its last point.
// port: src/extractors/shared/call-graph.ts#importsByLastSegmentOf@8447d9011d89
fn by_last_part<'i>(imports: &'i [Import]) -> LookupMap<&'i str, &'i str> {
    let mut modules = LookupMap::new();
    for source in imports.iter().map(|import| &*import.source) {
        modules.entry(source.rsplit_once('.').map_or(source, |(_, last)| last)).or_insert(source);
    }
    modules
}

fn sends_a_request(name: &str, root: &str, roots: &[&str]) -> bool {
    let member = name.rsplit_once('.').map(|(_, member)| member);
    roots.iter().any(|known| root.eq_ignore_ascii_case(known)) || member.is_some_and(|member| API_METHODS.contains(&member))
}

impl Call<'_> {
    pub(crate) fn write(&self, out: &mut Writer) {
        let (kind, target, confidence) = match &self.is {
            Is::Internal => ("internal", None, None),
            Is::CrossFile(module) => ("cross-file", Some(module), Some("AMBIGUOUS")),
            Is::Request => ("api-call", None, Some("EXTRACTED")),
        };
        out.open(Kind::Object);
        out.key("name").text(self.name);
        out.key("kind").text(kind);
        match (out.key("target"), target) {
            (out, Some(target)) => out.text(target),
            (out, None) => out.null(),
        }
        out.key("line").whole(self.line.into());
        out.key("column").whole(self.column.into());
        if let Some(confidence) = confidence {
            out.key("confidence").text(confidence);
        }
        out.close(Kind::Object);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn calls(names: &[&'static str]) -> Calls<'static> {
        let mut calls = Calls::default();
        (0..).zip(names).for_each(|(n, name)| calls.add(name, (1, n)));
        calls
    }

    fn names(calls: &Calls<'static>) -> Vec<&'static str> {
        calls.iter().map(|call| call.name).collect()
    }

    #[test]
    fn a_name_is_kept_once_and_noise_only_on_a_type() {
        let mut club =
            calls(&["Kit.map", "pass", "pass", "log", "kit.find", "Club.find", "Club.find", "shoot", "CLUB.find", "A.Club.find", "None.get", "Pitch.send"]);
        assert_eq!(names(&club), ["pass", "shoot", "None.get"]);
        club.restore();
        assert_eq!(names(&club), ["Kit.map", "pass", "Club.find", "shoot", "None.get", "Pitch.send"]);
        assert!(calls(&["log", "Kit.map"]).is_empty());
    }

    #[test]
    fn a_call_is_what_its_name_and_the_imports_say() {
        let imports = ["lib/club.kit", "home.kit", "pitch"].map(|source| Import::new(source, 1));
        let outside = calls(&["kit.wash", "KIT.wash", "pitch.mow", "Fetch", "fetch.it", "ball.exchange", "coach.request", "coach", "whistle"]);
        let mut functions = [
            Function { name: SETUP, calls: outside, ..Function::default() },
            Function { name: "coach.talk", calls: calls(&["<setup>", "fetch"]), ..Function::default() },
        ];
        classify(&mut functions, &imports, &["fetch"]);
        let is = |call: &Call| match &call.is {
            Is::Internal => "-".to_string(),
            Is::CrossFile(module) => module.clone(),
            Is::Request => "!".to_string(),
        };
        let of = |function: &Function| function.calls.iter().map(is).collect::<Vec<_>>();
        assert_eq!(of(&functions[0]), ["lib/club.kit", "-", "pitch", "!", "!", "!", "-", "-", "-"]);
        assert_eq!(of(&functions[1]), ["-", "!"]);
    }
}
