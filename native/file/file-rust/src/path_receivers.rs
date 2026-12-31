//! Calls on a field whose name a parameter or a local of the function has as well: `self.kit.wash()` beside `kit.wash()`.

use std::borrow::Cow;

use file_program::{Call, Forms, Function, ReceiverSource};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{is_word, trim_end};

/// The value that a name is read of: `self` before `.kit.wash()`. Empty where the name stands alone, and none where a call, an
/// index or a type gives the value.
///
// port: src/extractors/plugins/rust/path-receivers.ts#ownerBefore@57033598fc17
pub fn owner_before(code: &str, at: usize) -> Option<String> {
    let mut parts = Vec::new();
    let mut before = trim_end(&code[..at]);
    // `0..kits.len()` is a range.
    while let Some(rest) = before.strip_suffix('.').filter(|rest| !rest.ends_with('.')) {
        let rest = trim_end(rest);
        let (more, name) = rest.split_at(rest.trim_end_matches(is_word).len());
        if name.is_empty() || more.ends_with(':') {
            return None;
        }
        parts.push(name);
        before = trim_end(more);
    }
    parts.reverse();
    Some(parts.join("."))
}

/// Where a call stands, and what it is made on.
struct Site {
    line: u32,
    column: u32,
    /// Empty where the name stands alone, and none where nothing is known of what it is read of.
    owner: Option<String>,
}

/// The calls of one name.
struct Named {
    name: String,
    /// Their places among all calls of the function, the ones that are held behind the others.
    calls: Vec<usize>,
    sites: Vec<Site>,
}

/// A call has the last two names of its path: `self.kit.wash()` and `kit.wash()` are the same, and the second is left out as a
/// name that is known. Where `kit` is a parameter or a local too, its type would count for the field. So such a call gets what
/// it is made on, and the one that was left out is added. Where nothing says what the path begins with, the call stays as it is:
/// a local often goes into a field of its own name. `text` is the function without comments and strings.
///
// port: src/extractors/plugins/rust/path-receivers.ts#addPathReceivers@36d91968be4e
pub fn add(function: &mut Function, forms: &Forms, text: &str) {
    // Each name, and whether its type is known. Of one without a type is known at most what call gives it, and the linker may
    // not find that one.
    let mut known: LookupMap<&str, bool> = LookupMap::new();
    let params = function.params.iter().map(|param| (&*param.name, param.of.as_deref().unwrap_or("")));
    for (name, of) in params.chain(function.locals.iter().map(|local| (&*local.name, &*local.of))) {
        *known.entry(name).or_default() |= !of.is_empty();
    }
    let is_typed = |owner: &str| head_of(owner) == "self" || known.get(head_of(owner)).is_some_and(|is_typed| *is_typed);
    let mut names: LookupMap<String, usize> = LookupMap::new();
    let mut all: Vec<Named> = Vec::new();
    for (place, call) in function.calls.iter().chain(function.calls.held()).enumerate() {
        if call.name.split_once('.').is_some_and(|(head, member)| !member.contains(['.', '(', ':']) && known.contains_key(head)) {
            let at = *names.entry(call.name.to_string()).or_insert(all.len());
            if at == all.len() {
                all.push(Named { name: call.name.to_string(), calls: Vec::new(), sites: Vec::new() });
            }
            all[at].calls.push(place);
        }
    }
    if all.is_empty() {
        return;
    }
    let is_known = |owner: &str| matches!(head_of(owner), "" | "self") || known.contains_key(head_of(owner));
    let order = read_sites(&names, &mut all, forms, (forms.start_of(function.line as usize - 1), text), is_known);
    let listed = function.calls.len();
    let mut calls: Vec<&mut Call> = function.calls.all_mut().collect();
    let mut left_out = Vec::new();
    for named in order.into_iter().map(|at| &all[at]).filter(|named| named.sites.iter().any(|site| site.path().is_some())) {
        let mut told: LookupSet<Option<&str>> = LookupSet::new();
        for &place in &named.calls {
            let call = &mut *calls[place];
            let Some(site) = named.sites.iter().find(|site| (site.line, site.column) == (call.line, call.column)) else { continue };
            told.insert(site.owner.as_deref());
            if let Some(owner) = site.path() {
                state_owner(call, owner, is_typed(owner));
            }
        }
        if told.is_empty() {
            continue;
        }
        for site in &named.sites {
            if site.owner.is_none() || !told.insert(site.owner.as_deref()) {
                continue;
            }
            let mut call = Call::new(named.name.clone(), site.line, site.column);
            if let Some(owner) = site.path() {
                call.receiver_cut = owner != "self";
                state_owner(&mut call, owner, is_typed(owner));
            }
            left_out.push((named.calls[0] >= listed, call));
        }
    }
    for (is_held, call) in left_out {
        if is_held {
            function.calls.hold(call);
        } else {
            function.calls.push(call);
        }
    }
}

impl Site {
    fn path(&self) -> Option<&str> {
        self.owner.as_deref().filter(|owner| !owner.is_empty())
    }
}

/// The first name of a path: `self` of `self.league.club`.
///
// port: src/extractors/plugins/rust/path-receivers.ts#headOf@6caa77e8254c
pub fn head_of(path: &str) -> &str {
    path.split('.').next().unwrap_or_default()
}

/// Adds the places where a body has calls of these names, and what each is read of, where that is known. The body begins at
/// `first` of the file. The names that have a place, in the order of the first.
fn read_sites(
    names: &LookupMap<String, usize>,
    all: &mut [Named],
    forms: &Forms,
    (first, text): (usize, &str),
    is_known: impl Fn(&str) -> bool,
) -> Vec<usize> {
    let mut order = Vec::new();
    for found in js_regex!(r"\b([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*(?:\(|::\s*<)", "g").match_all(text) {
        let name = [found.get(1).unwrap_or_default(), found.get(2).unwrap_or_default()].join(".");
        let Some(&at) = names.get(&name) else { continue };
        let row = forms.row_of(first + found.start());
        let column = forms.raw[row].column(first + found.start() - forms.start_of(row));
        let owner = owner_before(text, found.start()).filter(|owner| is_known(owner));
        if all[at].sites.is_empty() {
            order.push(at);
        }
        all[at].sites.push(Site { line: row as u32 + 1, column: column as u32, owner });
    }
    order
}

/// Says what a call is made on, where its name does not say all of it.
///
// port: src/extractors/plugins/rust/path-receivers.ts#stateOwner@5e6b71de3cf0
fn state_owner(call: &mut Call, owner: &str, is_typed: bool) {
    let from = Cow::Owned([owner, ".", head_of(&call.name)].concat());
    let facts = call.facts_mut();
    facts.receiver_type = None;
    facts.receiver_untyped |= is_typed;
    facts.receiver_from = Some(ReceiverSource { from: Some(from), is_member: true, ..ReceiverSource::default() });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{record, with_forms};
    use file_program::Param;

    #[test]
    fn a_name_is_read_of_a_path() {
        let owner = |code: &str| owner_before(code, code.rfind("kit").unwrap());
        assert_eq!(owner("wash(kit").as_deref(), Some(""));
        assert_eq!(owner("0..kit").as_deref(), Some(""));
        assert_eq!(owner("return self\n    .club . kit").as_deref(), Some("self.club"));
        assert_eq!([owner("clubs[0].kit"), owner("load().await.kit"), owner("Club::X.kit")], [None, None, None]);
    }

    fn read(text: &str, calls: &[(&'static str, u32, u32)], held: &[(&'static str, u32, u32)]) -> (Vec<String>, Vec<String>) {
        with_forms(text, |forms| {
            let mut function = Function::new("play", 1, forms.count() as u32);
            let param = |name: &'static str, of: &'static str| Param { name: name.into(), of: Some(of.into()), ..Param::default() };
            function.params = vec![param("kit", "Shirt"), param("stage", "Stage")];
            calls.iter().for_each(|&(name, line, column)| function.calls.push(Call::new(name, line, column)));
            held.iter().for_each(|&(name, line, column)| function.calls.hold(Call::new(name, line, column)));
            add(&mut function, forms, forms.code_text);
            (function.calls.iter().map(record).collect(), function.calls.held().map(record).collect())
        })
    }

    #[test]
    fn a_call_on_a_field_says_so() {
        let text = "fn play(&self, kit: Shirt) {\n  let é = \"é\"; self.kit.wash();\n  kit.wash();\n  kit.fold();\n  stage.kit.get(); load().kit.get(); show.kit.get();\n}";
        let (list, held) = read(text, &[("kit.wash", 2, 20), ("kit.fold", 4, 2)], &[("kit.get", 5, 8)]);
        let on = |line: u32, column: u32, name: &str, more: &str| {
            format!(r#"{{"name":"{name}","kind":"internal","target":null,"line":{line},"column":{column}{more}}}"#)
        };
        let from_self = r#","receiverUntyped":true,"receiverFrom":{"from":"self.kit","member":true}"#;
        assert_eq!(list, [on(2, 20, "kit.wash", from_self), on(4, 2, "kit.fold", ""), on(3, 2, "kit.wash", "")]);
        let from_stage = r#","receiverUntyped":true,"receiverFrom":{"from":"stage.kit","member":true}"#;
        assert_eq!(held, [on(5, 8, "kit.get", from_stage)]);
    }

    #[test]
    fn a_call_that_was_left_out_stands_in_the_order_of_the_text() {
        let text = "fn play(&self, kit: Shirt) {\n  kit.dry(); self.kit.wash(); kit.get(); kit.wash();\n  self.kit.dry(); self.kit.get(); stage.kit.wash(); self.kit.wash();\n}";
        let (list, held) = read(text, &[("kit.wash", 2, 18), ("kit.dry", 2, 2)], &[("kit.get", 2, 30)]);
        let places = [(2, 18), (2, 2), (3, 7), (2, 41), (3, 40)].map(|(line, column)| format!(r#""line":{line},"column":{column}"#));
        assert!(list.len() == 5 && list.iter().zip(&places).all(|(call, place)| call.contains(place)), "{list:?}");
        assert_eq!(held.len(), 2);
    }

    #[test]
    fn a_comment_and_a_string_make_no_call() {
        let text =
            "fn play(&self, kit: Shirt) {\n  /* self.kit.wash(); */ kit.wash(); /*\n  self.kit.wash() */\n  show(r#\"{\"a\": \"self.kit.wash()\"}\"#);\n}";
        let (list, _) = read(text, &[("kit.wash", 2, 25)], &[]);
        assert_eq!(list, [r#"{"name":"kit.wash","kind":"internal","target":null,"line":2,"column":25}"#]);
        let (list, _) = read("fn play(&self, kit: Shirt) {\n  open(\"ftp://kits\"); kit.wash(); self /* own */ .kit.wash();\n}", &[("kit.wash", 2, 22)], &[]);
        assert_eq!(list.len(), 2);
    }

    #[test]
    fn a_call_on_the_name_alone_stays_as_it_is() {
        let (list, _) = read("fn play(kit: Shirt) {\n  kit.wash();\n}", &[("kit.wash", 2, 2)], &[]);
        assert_eq!(list, [r#"{"name":"kit.wash","kind":"internal","target":null,"line":2,"column":2}"#]);
    }
}
