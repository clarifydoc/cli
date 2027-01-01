//! The calls of a function: which of those in its body are kept, and what each is.
//!
//! What a language needs of it is here as far as one has asked: names. A call that hands a function on, arguments, bound
//! names and the roots of databases are not there yet (`extractCalls` and `classifyCalls` in TypeScript). A language whose
//! receivers can be types calls `CallList::restore_on_types` behind its walk (`restoreTypedReceiverCalls`).

use std::borrow::Cow;

use file_core::{Calls, Function, Import, Reaches, SETUP};
use lookup::{LookupMap, LookupSet};

/// The members that every value of a language has, which say nothing of a project.
// port: src/extractors/shared/call-graph.ts#NOISE_CALLS@07c74076f79d
#[rustfmt::skip]
const NOISE_CALLS: &[&str] = &[
    "then", "catch", "finally", "json", "text", "blob", "arrayBuffer", "formData", "send", "status", "end", "log", "warn", "error", "info",
    "debug", "toString", "valueOf", "toJSON", "push", "pop", "shift", "unshift", "map", "filter", "reduce", "forEach", "find", "some",
    "every", "keys", "values", "entries", "join", "split", "trim", "replace", "parseInt", "parseFloat", "stringify", "parse",
];

/// Whether the last part of a name is one that every library has.
///
// port: src/extractors/shared/call-graph.ts#isNoise@b6b18b65364b
pub fn is_noise(name: &str) -> bool {
    NOISE_CALLS.contains(&name.rsplit_once('.').map_or(name, |(_, member)| member))
}

/// Takes a call of the body, if its name is a new one there.
// port: src/extractors/shared/call-graph.ts#extractCalls@e1bf8e221d59
// port: src/extractors/shared/call-graph.ts#extractTopLevelCalls@bc575698e980
pub fn take_call<'t>(calls: &mut Calls<'t>, name: &'t str, place: (u32, u32)) {
    calls.take(name, place, is_noise(name));
}

/// The members of a client that send a request.
// port: src/extractors/shared/call-patterns.ts#API_METHODS@5e134ad9992b
#[rustfmt::skip]
pub const API_METHODS: &[&str] = &[
    "exchange", "getForObject", "getForEntity", "postForObject", "postForEntity", "send", "request",
];

/// Says of each call what it is, by the imports of the file, by its own functions and by the names of what sends requests.
// port: src/extractors/shared/call-graph.ts#classifyCalls@0c64589596d3
// port: src/extractors/shared/call-patterns.ts#isApiCall@8c10432d3420
// port: src/extractors/shared/call-patterns.ts#matchesRoot@ea986aaa0beb
pub(crate) fn classify<'t>(functions: &mut [Function<'t>], imports: &[Import<'t>], roots: &[&str]) {
    let own = functions.iter().map(|function| function.name.clone()).filter(|name| name != SETUP);
    let own: LookupSet<Cow<str>> = own.flat_map(|name| [root_of(name.clone()), name]).collect();
    let mut modules: Option<LookupMap<&str, &Cow<str>>> = None;
    for call in functions.iter_mut().flat_map(|function| function.calls.iter_mut()) {
        let root = root(&call.name);
        if root != call.name {
            let modules = modules.get_or_insert_with(|| by_last_part(imports));
            if let Some(module) = modules.get(root) {
                call.facts_mut().reaches = Reaches::CrossFile { target: (*module).clone(), confidence: "AMBIGUOUS" };
                continue;
            }
        }
        if !own.contains(root) && sends_a_request(&call.name, root, roots) {
            call.facts_mut().reaches = Reaches::Request;
        }
    }
}

fn root(name: &str) -> &str {
    name.split_once('.').map_or(name, |(root, _)| root)
}

fn root_of(name: Cow<str>) -> Cow<str> {
    match name {
        Cow::Borrowed(name) => root(name).into(),
        Cow::Owned(name) => root(&name).to_string().into(),
    }
}

/// The first import whose name ends so, behind its last point.
// port: src/extractors/shared/call-graph.ts#importsByLastSegmentOf@8447d9011d89
fn by_last_part<'i, 't>(imports: &'i [Import<'t>]) -> LookupMap<&'i str, &'i Cow<'t, str>> {
    let mut modules = LookupMap::new();
    for source in imports.iter().map(|import| &import.source) {
        modules.entry(source.rsplit_once('.').map_or(&**source, |(_, last)| last)).or_insert(source);
    }
    modules
}

fn sends_a_request(name: &str, root: &str, roots: &[&str]) -> bool {
    let member = name.rsplit_once('.').map(|(_, member)| member);
    roots.iter().any(|known| root.eq_ignore_ascii_case(known)) || member.is_some_and(|member| API_METHODS.contains(&member))
}

#[cfg(test)]
mod tests {
    use file_core::{Call, CallList};

    use super::*;

    fn calls(names: &[&'static str]) -> CallList<'static> {
        let mut calls = Calls::default();
        (0..).zip(names).for_each(|(n, name)| take_call(&mut calls, name, (1, n)));
        calls.finish()
    }

    fn names<'c>(calls: &'c CallList<'static>) -> Vec<&'c str> {
        calls.iter().map(|call| &*call.name).collect()
    }

    #[test]
    fn a_name_is_kept_once_and_noise_only_on_a_type() {
        let mut club =
            calls(&["Kit.map", "pass", "pass", "log", "kit.find", "Club.find", "Club.find", "shoot", "CLUB.find", "A.Club.find", "None.get", "Pitch.send"]);
        assert_eq!(names(&club), ["pass", "shoot", "None.get"]);
        club.restore_on_types();
        assert_eq!(names(&club), ["Kit.map", "pass", "Club.find", "shoot", "None.get", "Pitch.send"]);
        assert!(calls(&["log", "Kit.map"]).is_empty());
    }

    #[test]
    fn a_call_is_what_its_name_and_the_imports_say() {
        let imports = ["lib/club.kit", "home.kit", "pitch"].map(|source| Import::new(source, 1));
        let outside = calls(&["kit.wash", "KIT.wash", "pitch.mow", "Fetch", "fetch.it", "ball.exchange", "coach.request", "coach", "whistle"]);
        let mut functions = [Function::setup(outside), Function { name: "coach.talk".into(), calls: calls(&["<setup>", "fetch"]), ..Function::default() }];
        classify(&mut functions, &imports, &["fetch"]);
        let is = |call: &Call| match &call.facts().reaches {
            Reaches::Internal => "-".to_string(),
            Reaches::CrossFile { target, .. } => target.to_string(),
            Reaches::Request => "!".to_string(),
        };
        let of = |function: &Function| function.calls.iter().map(is).collect::<Vec<_>>();
        assert_eq!(of(&functions[0]), ["lib/club.kit", "-", "pitch", "!", "!", "!", "-", "-", "-"]);
        assert_eq!(of(&functions[1]), ["-", "!"]);
    }
}
