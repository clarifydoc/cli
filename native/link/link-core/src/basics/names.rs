//! What a written name or type says by its text alone.

use crate::groups::add_once;
use crate::name_set::NameSet;
use crate::Cx;
use js_regex::js_regex;
use link_api::{NumberMap, Run, Text};
pub(crate) use link_shared::written::last_step;
use link_shared::{file_name, split_top_level, Split, Tail};
use model::{is_space, trim, Language, Str};
use std::borrow::Cow;

/// The keys that a language's types are compared by where they are values (the keys of `WIDENS_TO`).
const VALUE_KEYS: [&str; 8] = ["byte", "short", "char", "int", "long", "float", "double", "boolean"];

/// Where the last separator of a path begins. One of a single byte is looked for from behind without a searcher.
fn last_separator(path: &str, separator: &str) -> Option<usize> {
    match separator.as_bytes() {
        [byte] => path.bytes().rposition(|at| at == *byte),
        _ => path.rfind(separator),
    }
}

/// What stands behind the last separator of a path, or all of a path without one: `written.split(separator).pop()`. For a
/// name that `.` and `::` part alike take `last_step`.
pub(crate) fn after_last<'t>(path: &'t str, separator: &str) -> &'t str {
    last_separator(path, separator).map_or(path, |at| &path[at + separator.len()..])
}

/// What stands before the last separator of a path, or nothing for a path without one. `before_last_point` is another rule:
/// it keeps what TypeScript's `slice` keeps of a symbol without a point.
pub(crate) fn before_last<'t>(path: &'t str, separator: &str) -> &'t str {
    last_separator(path, separator).map_or("", |at| &path[..at])
}

/// Whether the text is one name as JavaScript writes it: `/^[\w$]+$/`.
pub(crate) fn is_name(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$'))
}

/// The first of the names that dots divide: `actions` of `actions.save`, and `save` as it is (`name.split(".")[0]`).
pub(crate) fn head_of_name(name: &str) -> &str {
    name.split_once('.').map_or(name, |(head, _)| head)
}

/// What stands before the first dot of a symbol. `None` without a dot, and where nothing stands before it.
pub(crate) fn before_first_dot(symbol: &str) -> Option<&str> {
    symbol.split_once('.').map(|(before, _)| before).filter(|before| !before.is_empty())
}

/// The names of a path of namespaces and classes, outermost first. A name that nothing is written for is none.
// port: src/core/symbol-linker.ts#pathParts@6b17fdb5baf8
pub(crate) fn path_parts(path: &str) -> impl Iterator<Item = &str> {
    path.split("::").flat_map(|part| part.split('.')).map(trim).filter(|name| !name.is_empty())
}

/// A written type up to its first `<`: `league.Table` of `league.Table<Club>`, and `Club[]` as it is. Not trimmed. For a type
/// whose other brackets end its name too take `before_brackets`.
pub(crate) fn before_generics(written: &str) -> &str {
    written.find('<').map_or(written, |at| &written[..at])
}

/// A written supertype up to its first `<`, `[` or `(`: `Base` of `Base[T]` and of `Base(metaclass=M)`. Not trimmed. It is not
/// `before_generics`, which leaves the marks of a list or a function type on the name.
pub(crate) fn before_brackets(written: &str) -> &str {
    written.find(['<', '[', '(']).map_or(written, |at| &written[..at])
}

/// `symbol.slice(0, symbol.lastIndexOf("."))`: of a symbol without a point, all but its last character.
pub(crate) fn before_last_point(symbol: &str) -> &str {
    let end = symbol.rfind('.').or_else(|| symbol.char_indices().next_back().map(|(at, _)| at));
    &symbol[..end.unwrap_or(0)]
}

/// The simple name of a written type without its arguments and what qualifies it.
// port: src/core/symbol-linker.ts#typeHeadName@aa7aa4f782df
pub(crate) fn type_head_name(written: &str) -> &str {
    last_step(trim(written.split(['<', '[']).next().unwrap_or("")))
}

/// The symbol without its parameters.
pub(crate) fn without_parameters(symbol: &str) -> &str {
    symbol.split_once('(').map_or(symbol, |(name, _)| name)
}

/// The written type without the blanks around it and without the `?` at its end: how a type parameter is named.
// port: src/core/symbol-linker.ts#plainParamType@71aee96a63a7
pub(crate) fn plain_param_type(written: &str) -> &str {
    let written = trim(written);
    written.strip_suffix('?').unwrap_or(written)
}

/// The type arguments that a written type states (`Attached[Update]`, `Box<Club>?`). Empty: it states none.
// port: src/core/symbol-linker.ts#typeArgumentsOf@cf7b559fa5d1
pub(crate) fn type_arguments_of(written: &str) -> Vec<&str> {
    let written = trim(written);
    let written = written.strip_suffix(['?', '!']).unwrap_or(written);
    let Some(open) = written.find(['<', '[']).filter(|open| *open > 0) else { return Vec::new() };
    let close = if written[open..].starts_with('<') { '>' } else { ']' };
    let Some(inner) = written[open + 1..].strip_suffix(close) else { return Vec::new() };
    split_top_level(inner, Split { brackets: "()[]<>", quotes: "", trim: true, tail: Tail::Keep, ..Split::default() })
}

/// The name of a file without its folders and its ending, in small letters.
// port: src/core/symbol-linker.ts#fileStem@ba7d88dfe732
pub(crate) fn file_stem(path: &str) -> String {
    let base = file_name(path);
    base.rfind('.').filter(|dot| *dot > 0).map_or(base, |dot| &base[..dot]).to_lowercase()
}

/// The names that a path can mean in a namespace, from the innermost one outwards.
// port: src/core/symbol-linker.ts#outwardNames@4cb754e0d791
pub(crate) fn outward_names(namespace: Option<&str>, path: &str) -> Vec<String> {
    let mut around = namespace.unwrap_or("");
    let mut names = Vec::new();
    while !around.is_empty() {
        names.push([around, "::", path].concat());
        around = before_last(around, "::");
    }
    names.push(path.to_owned());
    names
}

/// A step of a receiver without the marks behind it: `team ?` and `team!!` are `team`.
// port: src/core/symbol-linker.ts#receiverSegment@6753c5031720
pub(crate) fn receiver_segment(step: &str) -> Cow<'_, str> {
    let bare_length = |step: &str| step.strip_suffix('?').unwrap_or_else(|| step.trim_end_matches('!')).len();
    match without_spaces(step) {
        Cow::Borrowed(step) => Cow::Borrowed(&step[..bare_length(step)]),
        Cow::Owned(mut step) => {
            step.truncate(bare_length(&step));
            Cow::Owned(step)
        }
    }
}

/// A name with dots as a compiler reads it: without spacing and without `global::` in front.
// port: src/core/symbol-linker.ts#normalizeQualifiedName@5cbc40e814f5
pub(crate) fn normalize_qualified_name(name: &str) -> String {
    let name = without_spaces(name);
    name.strip_prefix("global::").map_or_else(|| name.to_string(), str::to_owned)
}

/// The text without its spaces; the text itself where it has none.
pub(crate) fn without_spaces(text: &str) -> Cow<'_, str> {
    if text.contains(is_space) {
        Cow::Owned(text.chars().filter(|c| !is_space(*c)).collect())
    } else {
        Cow::Borrowed(text)
    }
}

/// The kind of an argument that says where its type is to be looked up, and no type.
// port: src/core/overload-args.ts#isDeferredKind@7809dd49f9ee
pub(crate) fn is_deferred_kind(kind: &str) -> bool {
    kind.starts_with(['@', '.', '+'])
}

/// Whether the key is that of a value: one that all languages have, or one of `extra`.
// port: src/core/overload-args.ts#isValueKey@b71f1f707895
pub(crate) fn is_value_key(run: &Run, key: &str, extra: &[Str]) -> bool {
    VALUE_KEYS.contains(&key) || key == "string" || extra.iter().any(|own| run.text(*own) == key)
}

/// A key without the stars behind it, and how many there are. `None` where there are none or nothing else.
// port: src/core/overload-args.ts#pointerParts@9c8003d646ae
pub(crate) fn pointer_parts(key: &str) -> Option<(&str, usize)> {
    let element = key.trim_end_matches('*');
    (!element.is_empty() && element.len() < key.len()).then(|| (element, key.len() - element.len()))
}

/// `link_shared::awaited_type` with the types that a language states.
pub(crate) fn awaited_type<'t>(run: &Run, written: &'t str, async_types: &[Str]) -> &'t str {
    link_shared::awaited_type(written, async_types.iter().map(|stated| run.text(*stated)))
}

/// The names that the edges lead to from these, and these.
// port: src/core/symbol-linker.ts#nameClosure@7dc9e2712979
pub(crate) fn name_closure(edges: &NumberMap<Text, NameSet>, from: impl IntoIterator<Item = Text>) -> NameSet {
    let mut seen: Vec<Text> = Vec::new();
    from.into_iter().for_each(|name| add_once(&mut seen, name));
    let mut at = 0;
    while let Some(name) = seen.get(at) {
        let next = edges.get(name).into_iter().flat_map(|names| names.iter());
        next.for_each(|next| add_once(&mut seen, *next));
        at += 1;
    }
    seen.into_iter().collect()
}

/// `` `(?:^|[^\w.])([A-Za-z_]\w*)\.${name}(?![\w.])` ``: what stands before the first place that writes the name behind one dot.
pub(super) fn head_of_type<'t>(written: &'t str, name: &str) -> Option<&'t str> {
    let mut from = 0;
    while let Some(found) = js_regex!(r"(?:^|[^\w.])([A-Za-z_]\w*)\.").exec(written, from) {
        let head = found.span(1)?;
        let rest = &written[head.end + 1..];
        if rest.strip_prefix(name).is_some_and(|behind| !behind.starts_with(|c: char| c == '.' || c == '_' || c.is_ascii_alphanumeric())) {
            return Some(&written[head]);
        }
        from = head.end + 1;
    }
    None
}

impl Cx<'_, '_> {
    /// The key of a function in a namespace: `\` between the parts, in small letters where the language calls it so.
    // port: src/core/symbol-linker.ts#namespaceKey@80cf66f0cfb3
    pub(crate) fn namespace_key(self, language: Language, name: &str) -> Text {
        let key = name.replace("::", "\\");
        self.run.texts.keep(&self.folded_callable(language, key))
    }

    /// The name or the path in the parts that a dot separates.
    pub(crate) fn dotted_parts(self, name: Text) -> Vec<Text> {
        self.run.texts.get(name).split('.').map(|part| self.run.texts.keep(part)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    #[test]
    fn a_written_type_stands_without_the_mark_of_a_missing_value() {
        assert_eq!([" Goal? ", "Goal", "Goal??", "?", ""].map(plain_param_type), ["Goal", "Goal", "Goal?", "", ""]);
    }

    #[test]
    fn a_path_is_cut_at_its_last_separator() {
        let cut = |path: &'static str, separator| (before_last(path, separator), after_last(path, separator));
        assert_eq!([cut("league.Club.play", "."), cut(".play", "."), cut("Club.", ".")], [("league.Club", "play"), ("", "play"), ("Club", "")]);
        assert_eq!([cut("league::kit::Shirt", "::"), cut("a:::b", "::")], [("league::kit", "Shirt"), ("a:", "b")]);
        assert_eq!([cut("Club", "."), cut("Club", "::"), cut("", ".")], [("", "Club"), ("", "Club"), ("", "")]);
    }

    #[test]
    fn a_path_has_the_names_that_are_written() {
        let parts = |path: &'static str| path_parts(path).collect::<Vec<_>>();
        assert_eq!(parts("league.kit::Shirt"), ["league", "kit", "Shirt"]);
        assert_eq!([parts("::league:: Club ."), parts("a:::b"), parts(" ")], [vec!["league", "Club"], vec!["a", ":b"], vec![]]);
    }

    #[test]
    fn a_type_is_cut_before_its_arguments_or_before_any_bracket() {
        let written = ["Table<Club>", "Club[]", "Base(staff)<Club>", "<Club>", "Club", ""];
        assert_eq!(written.map(before_generics), ["Table", "Club[]", "Base(staff)", "", "Club", ""]);
        assert_eq!(written.map(before_brackets), ["Table", "Club", "Base", "", "Club", ""]);
    }

    #[test]
    fn the_head_of_a_type_has_no_arguments() {
        let heads = [" league.Table<Club> ", "Table[Club]", "std::vector <int>", "[]Club"].map(type_head_name);
        assert_eq!(heads, ["Table", "Table", "vector", ""]);
    }

    #[test]
    fn the_arguments_of_a_type_stand_in_its_last_brackets() {
        let of = |written: &'static str| type_arguments_of(written);
        assert_eq!([of(" Box<Club>? "), of("Attached[Update]"), of("Box[Club]!")], [["Club"], ["Update"], ["Club"]]);
        assert_eq!(of("Map<Club, Table<Car, Kit>>"), ["Club", "Table<Car, Kit>"]);
        assert_eq!(of("Box<>"), [""]);
        for written in ["Club", "[Club]", "Box<Club>[", "Box[Club>", "Box<Club>??", ""] {
            assert!(of(written).is_empty(), "{written}");
        }
    }

    #[test]
    fn the_stem_of_a_file_is_what_stands_before_its_last_ending() {
        assert_eq!(["src/Kit.spec.ts", "Kit", "src/.env"].map(file_stem), ["kit.spec", "kit", ".env"]);
    }

    #[test]
    fn a_path_is_looked_up_from_the_inside_out() {
        assert_eq!(outward_names(Some("league::kit"), "wash"), ["league::kit::wash", "league::wash", "wash"]);
        assert_eq!([outward_names(None, "wash"), outward_names(Some(""), "wash")], [["wash"], ["wash"]]);
    }

    #[test]
    fn a_step_goes_without_its_marks() {
        assert_eq!(["team ?", "team!!", "team?!", "te am", "?"].map(receiver_segment), ["team", "team", "team?", "team", ""]);
    }

    #[test]
    fn an_awaited_type_is_the_first_argument_of_a_later_result() {
        with_run(Given { stated: r#""asyncResultTypes":["Task","*Result"]"#, ..Given::default() }, |cx| {
            let types = cx.run.facts_for(Language::Go).unwrap().async_result_types.unwrap().of(cx.run.model());
            let awaited = |written| awaited_type(cx.run, written, types);
            assert_eq!([awaited("Task<Player>"), awaited("league.Task[ Map[A, B] , C]")], ["Player", "Map[A, B]"]);
            assert_eq!([awaited("io::KitResult<(A, B)>"), awaited("Task<>")], ["(A, B)", ""]);
            assert_eq!([awaited("Club<Player>"), awaited("Task<Player>?"), awaited("<Task>")], ["Club<Player>", "Task<Player>?", "<Task>"]);
            assert_eq!(awaited_type(cx.run, "Task<Player>", &[]), "Task<Player>");
        });
    }

    #[test]
    fn a_name_leads_to_all_that_lie_behind_it() {
        with_run(Given::default(), |cx| {
            let name = |name| cx.name(name);
            let edge = |from, to: &[&str]| (name(from), to.iter().map(|to| cx.name(to)).collect::<NameSet>());
            let mut edges: NumberMap<Text, NameSet> = NumberMap::default();
            for (from, to) in [edge("Cup", &["Match", "Prize"]), edge("Match", &["Event", "Cup"])] {
                edges.insert(from, to);
            }
            let found = name_closure(&edges, [name("Cup")]);
            assert!(found.len() == 4 && ["Cup", "Match", "Prize", "Event"].iter().all(|one| found.contains(name(one))));
            assert_eq!(name_closure(&edges, [name("Event")]).len(), 1);
        });
    }

    #[test]
    fn the_key_of_a_namespace_folds_case_with_the_functions() {
        let key =
            |stated| with_run(Given { stated, ..Given::default() }, |cx| cx.run.texts.get(cx.namespace_key(Language::Go, "League::Kit::wash")).to_owned());
        assert_eq!([key(""), key(r#""caseInsensitiveCallables":true"#)], ["League\\Kit\\wash", "league\\kit\\wash"]);
    }

    #[test]
    fn a_kind_and_a_key_say_what_they_are() {
        assert_eq!(["@kit", ".wash", "+a", "int", ""].map(is_deferred_kind), [true, true, true, false, false]);
        assert_eq!([pointer_parts("Kit**"), pointer_parts("Kit"), pointer_parts("**")], [Some(("Kit", 2)), None, None]);
        with_run(Given { stated: r#""asyncResultTypes":["uint"]"#, ..Given::default() }, |cx| {
            let own = cx.run.facts_for(Language::Go).unwrap().async_result_types.unwrap().of(cx.run.model());
            assert_eq!(["int", "string", "uint", "Club"].map(|key| is_value_key(cx.run, key, own)), [true, true, true, false]);
            assert!(!is_value_key(cx.run, "uint", &[]));
        });
    }

    #[test]
    fn a_name_is_cut_at_every_dot() {
        with_run(Given::default(), |cx| {
            let parts = |name| cx.dotted_parts(cx.name(name)).into_iter().map(|part| cx.run.texts.get(part).to_owned()).collect::<Vec<_>>();
            assert_eq!([parts("team.kit.wash"), parts("wash")], [vec!["team", "kit", "wash"], vec!["wash"]]);
        });
    }

    #[test]
    fn the_head_before_a_type_is_a_whole_word() {
        let head = |written| head_of_type(written, "Club");
        assert_eq!([head("league.Club"), head("*league.Club[int]"), head("map[a.Kit]b.Club")], [Some("league"), Some("league"), Some("b")]);
        assert_eq!([head("a.b.Club"), head("league.Clubs"), head("league.Club.Kit"), head("Club")], [None; 4]);
    }
}
