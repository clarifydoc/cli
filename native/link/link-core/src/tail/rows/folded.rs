//! Two links that are one row: what the row keeps of both (`src/core/symbol-dedup.ts`).

use crate::calls::AlsoCall;
use crate::tail::{LinkId, Links};
use crate::{Calls, Link};
use link_api::{NumberMap, Text, Texts};
use model::{Confidence, FileId, Num};

/// The class that a member was found on where it is not its own: a call on two of them is two calls.
pub(super) type Via = Option<(Option<FileId>, Text)>;

pub(super) fn via_of(link: &Link) -> Via {
    Some((link.via_type_file, link.via_type?.said()?))
}

/// The call names as the dedupe compares them: `v?.note` and `v!!.note` are one.
#[derive(Default)]
pub(super) struct CallNames(NumberMap<Text, Text>);

impl CallNames {
    pub(super) fn compared(&mut self, texts: &Texts, name: Text) -> Text {
        *self.0.entry(name).or_insert_with(|| texts.keep(&normalized_call_name(texts.get(name))))
    }
}

/// The letters and digits of ASCII in small letters, one space for whatever stands between them.
// port: src/core/symbol-dedup.ts#normalizedCallName@3ba1e8756613
fn normalized_call_name(name: &str) -> String {
    let lower = name.to_lowercase();
    let words = lower.split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit()).filter(|word| !word.is_empty());
    words.collect::<Vec<_>>().join(" ")
}

/// What makes two finished links one: the caller, the target and the name, and the marks that keep two calls apart. Those are
/// the overload or the twin of a line that is reached, the twin that calls, and the class that a member was found on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct LinkKey {
    source: (FileId, Text),
    target: (FileId, Text),
    name: Text,
    line: Option<u32>,
    column: Option<Num>,
    twin: Option<Text>,
    via: Via,
}

impl LinkKey {
    // port: src/core/symbol-dedup.ts#symbolLinkKey@22e0103b1851
    pub(super) fn of(texts: &Texts, names: &mut CallNames, link: &Link) -> Self {
        LinkKey {
            source: (link.source_file, link.source_symbol),
            target: (link.target_file, link.target_symbol),
            name: names.compared(texts, link.call_name),
            line: link.overload.then_some(link.target_line),
            column: link.target_column,
            twin: link.twin,
            via: via_of(link),
        }
    }
}

/// How sure a link is, for which of two is kept. One that says nothing comes last.
pub(super) fn rank_of(link: &Link) -> u32 {
    match link.confidence {
        Some(Confidence::Extracted) => 3,
        Some(Confidence::Inferred) => 2,
        Some(Confidence::Ambiguous) => 1,
        None => 0,
    }
}

/// Whether the row that stands for two still names the one overload: neither merely rests on it, its siblings as likely.
// port: src/core/symbol-dedup.ts#sameOverload@f76191255737
pub(super) fn same_overload(a: &Link, b: &Link) -> bool {
    [a, b].iter().all(|link| link.chosen || link.overloads_fit.is_some())
}

/// Keeps on `kept` the place of a link that is folded into it, with the places which that one stood for itself.
// port: src/core/symbol-dedup.ts#foldInto@cdac4193f685
pub(super) fn fold_into(links: &mut Links, calls: &Calls, kept: LinkId, folded: LinkId) {
    if kept == folded {
        return;
    }
    let (into, from) = (links.get(kept), links.get(folded));
    let mut places = Vec::new();
    if (from.source_line, from.source_column) != (into.source_line, into.source_column) {
        places.push(AlsoCall { line: from.source_line, column: from.source_column, confidence: from.confidence });
    }
    // A copy of the link has its list already.
    if let Some(others) = from.also_at.filter(|others| into.also_at != Some(*others)) {
        places.extend(calls.also_at_of(others));
    }
    if places.is_empty() {
        return;
    }
    match into.also_at {
        Some(list) => calls.add_also_at(list, places),
        None => links.change(kept).also_at = Some(calls.keep_also_at(places)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};
    use crate::Cx;

    const ONE_FILE: Given = Given { language: "go", hooks: &link_api::Hooks::NONE, stated: "", loaded: "", files: &[("src/club.go", "")], sub_projects: "[]" };

    #[test]
    fn a_name_is_compared_by_its_letters_and_digits() {
        let same = [("v?.note", "v note"), ("v!!.Note", "v note"), ("$club->rank2()", "club rank2"), ("\u{212a}it", "kit"), ("é", ""), ("ÉquipE", "quipe")];
        for (name, compared) in same {
            assert_eq!(normalized_call_name(name), compared, "{name}");
        }
    }

    #[test]
    fn the_marks_keep_two_calls_apart() {
        with_run(ONE_FILE, |cx| {
            let link = Link { call_name: cx.name("kit?.wash"), target_line: 4, ..Link::blank(cx.file_of("src/club.go")) };
            let names = &mut CallNames::default();
            let mut key = |link: Link| LinkKey::of(&cx.run.texts, names, &link);
            let one = key(link);
            let alike = [
                Link { call_name: cx.name("Kit.wash"), ..link },
                Link { target_line: 9, ..link },
                Link { source_line: 7, ..link },
                Link { via_type: Some(Text::EMPTY), via_type_file: Some(link.source_file), ..link },
            ];
            assert!(alike.into_iter().all(|other| key(other) == one));
            let apart = [
                Link { call_name: cx.name("kit.dry"), ..link },
                Link { overload: true, ..link },
                Link { target_column: Num::new(0), ..link },
                Link { twin: Some(cx.name("Club.wash")), ..link },
                Link { via_type: Some(cx.name("Club")), ..link },
                Link { source_symbol: cx.name("play"), ..link },
                Link { target_symbol: cx.name("play"), ..link },
            ];
            assert!(apart.into_iter().all(|other| key(other) != one));
        });
    }

    fn told(cx: Cx, links: &Links, link: LinkId) -> Vec<(u32, Option<u32>)> {
        let also = links.get(link).also_at.map(|list| cx.caches.calls.also_at_of(list));
        also.unwrap_or_default().iter().map(|other| (other.line, other.column.map(Num::get))).collect()
    }

    #[test]
    fn a_folded_link_leaves_its_place_and_those_it_stood_for() {
        with_run(ONE_FILE, |cx| {
            let calls = &cx.caches.calls;
            let at = |line, column: Option<u32>| Link { source_line: line, source_column: column.and_then(Num::new), ..Link::blank(cx.file_of("src/club.go")) };
            let mut links = Links::default();
            let [first, alike, second, third] = [at(1, None), at(1, None), at(2, Some(5)), at(1, Some(3))].map(|link| links.keep(link, None));
            fold_into(&mut links, calls, first, first);
            fold_into(&mut links, calls, first, alike);
            assert_eq!(links.get(first).also_at, None, "nothing that the link does not say itself");
            fold_into(&mut links, calls, second, third);
            fold_into(&mut links, calls, first, second);
            assert_eq!(told(cx, &links, first), [(2, Some(5)), (1, Some(3))]);
            assert_eq!(told(cx, &links, second), [(1, Some(3))], "each has a list of its own");
            // A copy shares the list: what is added to it stands in both.
            let copy = links.keep(Link { source_line: 9, ..*links.get(first) }, None);
            fold_into(&mut links, calls, copy, first);
            assert_eq!(told(cx, &links, copy), [(2, Some(5)), (1, Some(3)), (1, None)]);
            assert_eq!(told(cx, &links, first), told(cx, &links, copy));
        });
    }

    #[test]
    fn a_row_names_its_overload_where_both_are_sure_of_it() {
        with_run(ONE_FILE, |cx| {
            let plain = Link::blank(cx.file_of("src/club.go"));
            let (chosen, tied) = (Link { chosen: true, ..plain }, Link { overloads_fit: Num::new(0), ..plain });
            assert!(same_overload(&chosen, &tied) && same_overload(&chosen, &chosen));
            assert!(!same_overload(&chosen, &plain) && !same_overload(&plain, &tied));
            let ranks = [None, Some(Confidence::Ambiguous), Some(Confidence::Inferred), Some(Confidence::Extracted)];
            assert_eq!(ranks.map(|confidence| rank_of(&Link { confidence, ..plain })), [0, 1, 2, 3]);
        });
    }
}
