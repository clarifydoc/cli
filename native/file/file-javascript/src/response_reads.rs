//! The fields of an answer that the code reads.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use model::trim;

use crate::index::Index;
use crate::mentions::mentions;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// How a client gives the body of an answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BodyStyle {
    /// Its `json()`.
    Json,
    /// Its `data`.
    Data,
    /// The answer is the body.
    Direct,
}

/// What a list or a promise has, which is no field of a body.
///
// port: src/extractors/plugins/javascript/response-reads.ts#NOT_FIELDS@bb67eb3eabcd
#[rustfmt::skip]
const NOT_FIELDS: [&str; 27] = [
    "length", "map", "filter", "forEach", "find", "findIndex", "some", "every", "reduce", "slice", "includes", "indexOf",
    "push", "sort", "concat", "join", "flat", "flatMap", "at", "entries", "keys", "values", "then", "catch", "finally",
    "toString", "valueOf",
];

/// What a declaration binds: a name, or the keys that it takes, each with the name it has from there on.
enum Bound<'t> {
    Name(&'t str),
    Keys(Vec<(&'t str, Option<&'t str>)>),
}

// port: src/extractors/plugins/javascript/response-reads.ts#bindingOf@b64560e65077
fn binding_of<'t>(declarator: Node<'t>) -> Option<Bound<'t>> {
    let (k, f) = (kinds(), fields());
    let pattern = declarator.child(f.name)?;
    if pattern.is(k.identifier) {
        return Some(Bound::Name(pattern.text()));
    }
    let key = |part: Node<'t>| {
        if part.is(k.shorthand_property_identifier_pattern) {
            Some((part.text(), Some(part.text())))
        } else if part.is(k.pair_pattern) {
            Some((part.text_of(f.key).filter(|key| !key.is_empty())?, part.child_of(f.value, k.identifier).map(Node::text)))
        } else {
            let left = Some(part).filter(|part| part.is(k.object_assignment_pattern))?.text_of(f.left)?;
            Some((left, Some(left)))
        }
    };
    pattern.is(k.object_pattern).then(|| Bound::Keys(pattern.named_children().filter_map(key).collect()))
}

/// The declaration whose value a call is, awaited or in parentheses too.
///
// port: src/extractors/plugins/javascript/response-reads.ts#declaratorOf@22587c0ecac2
// port: src/extractors/plugins/javascript/expected-response.ts#declaratorOf@22587c0ecac2
pub fn declarator_of(node: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let outer = node.around().find(|outer| !outer.is_one_of(&[k.await_expression, k.parenthesized_expression]));
    outer.filter(|outer| outer.is(k.variable_declarator))
}

/// The block that a declaration stands in, or the whole file.
pub fn block_of(declarator: Node<'_>) -> Option<Node<'_>> {
    declarator.around().find(|outer| outer.is_one_of(&[kinds().statement_block, kinds().program]))
}

/// The fields that are read of a name: `name.goals`, `name?.goals`.
///
/// `/(?<![\w$.])name\??\.([A-Za-z_$][\w$]*)/g`.
///
// port: src/extractors/plugins/javascript/response-reads.ts#readsOf@37cd2ca511ec
fn reads_of<'t>(text: &'t str, name: &str, fields: &mut Vec<&'t str>) {
    let is_part = |c: char| model::is_word(c) || c == '$';
    let mut from = 0;
    while let Some(found) = text[from..].find(name).filter(|_| !name.is_empty()) {
        let start = from + found;
        let behind = &text[start + name.len()..];
        let member = behind.strip_prefix('?').unwrap_or(behind).strip_prefix('.');
        let field = member.map(|member| &member[..member.find(|c| !is_part(c)).unwrap_or(member.len())]);
        let field = field.filter(|field| is_name(field) && !text[..start].ends_with(|c| is_part(c) || c == '.'));
        fields.extend(field);
        from = start + name.chars().next().map_or(1, char::len_utf8);
    }
}

/// What a part of the body is bound to, where `value` is the end of the pattern that says what stands there. A key that has a
/// value for where it is not there is read of an answer's `json()` alone.
fn read_bound<'t>(text: &'t str, name: &str, value: [&str; 2], with_defaults: bool, fields: &mut Vec<&'t str>) {
    if !mentions(text, name) {
        return;
    }
    let bound =
        dynamic(&[r"(?:const|let|var)\s+(\w+|\{[^}]*\})\s*=\s*", value[0], &escape(name), value[1]].concat(), "g").expect("an escaped name is a pattern");
    for target in bound.match_all(text).filter_map(|found| found.get(1)) {
        if target.starts_with('{') {
            let keys = unquoted(target).split(',').map(|key| trim(key.split(':').next().unwrap_or_default()));
            fields.extend(keys.map(|key| if with_defaults { without_default(key) } else { key }));
        } else {
            reads_of(text, target, fields);
        }
    }
}

/// `replace(/\s*=.*$/, "")`.
fn without_default(key: &str) -> &str {
    js_regex!(r"\s*=.*$").exec(key, 0).map_or(key, |default| &key[..default.start()])
}

/// The fields of the body that the block of a call reads after it, in the order of their names. None where the answer is not
/// bound there: it is returned, handed on, or read in a chain.
///
// port: src/extractors/plugins/javascript/response-reads.ts#responseReadsOf@eff52b5174a1
pub fn response_reads_of<'t>(_: &Index<'t>, call: Node<'t>, style: BodyStyle) -> Vec<Text<'t>> {
    let Some(declarator) = declarator_of(call) else { return Vec::new() };
    let (Some(block), Some(bound)) = (block_of(declarator), binding_of(declarator)) else { return Vec::new() };
    let text = &block.text()[declarator.end() - block.start()..];
    let mut fields = Vec::new();
    match (style, bound) {
        (BodyStyle::Direct, Bound::Name(name)) => reads_of(text, name, &mut fields),
        (BodyStyle::Direct, Bound::Keys(keys)) => fields.extend(keys.into_iter().map(|(key, _)| key)),
        (BodyStyle::Data, Bound::Name(name)) => {
            reads_of(text, &format!("{name}.data"), &mut fields);
            read_bound(text, name, ["", r"\.data\b(?!\.)"], false, &mut fields);
        }
        (BodyStyle::Data, Bound::Keys(keys)) => {
            keys.into_iter().filter(|(key, _)| *key == "data").filter_map(|(_, name)| name).for_each(|name| reads_of(text, name, &mut fields));
        }
        (BodyStyle::Json, Bound::Name(name)) => read_bound(text, name, [r"await\s+", r"\.json\(\s*\)"], true, &mut fields),
        (BodyStyle::Json, Bound::Keys(_)) => {}
    }
    fields.retain(|field| !NOT_FIELDS.contains(field) && js_regex!(r"^[A-Za-z_$][\w$]*$").test(*field));
    fields.sort_unstable();
    fields.dedup();
    fields.into_iter().map(Text::Borrowed).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str, style: BodyStyle) -> String {
        with_tree(text, |index| {
            let calls = index.of(kinds().call_expression).map(|call| response_reads_of(index, call, style).join(" "));
            calls.filter(|fields| !fields.is_empty()).collect::<Vec<_>>().join(" | ")
        })
    }

    #[test]
    fn the_fields_of_an_answer_are_read_after_it() {
        use BodyStyle::*;
        for (text, style, expected) in [
            ("const res = await fetch(url); const { goals, club: home, cup = 1 } = await res.json();", Json, "club cup goals"),
            ("const res = await fetch(url); const body = await res.json(); body.goals; body?.club.name; my.body.away", Json, "club goals"),
            ("const { data } = await axios.get(url); data.club; data.map(kick)", Data, "club"),
            ("const { data: goals = 1 } = await axios.get(url); goals.club", Data, ""),
            ("const res = await api.get(url); res.data.total; const { home, away = 2 } = res.data; let cup = res.data; cup.name", Data, "home name total"),
            ("const clubs = (await $fetch(url)); clubs.$count; clubs.length", Direct, "$count"),
            ("const { goals, away: club, 'cup': b } = await load(url)", Direct, "away goals"),
            ("function kick() { const res = load(url); } res.goals", Direct, ""),
            ("return load(url)", Direct, ""),
        ] {
            assert_eq!(read(text, style), expected, "{text}");
        }
    }
}
