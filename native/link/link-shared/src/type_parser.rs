//! The class that a written type names (`src/extractors/shared/type-parser.ts`).

use crate::written::{is_capitalized, is_word, trim_start};
use crate::{is_builtin_type, split_top_level, Split};
use link_api::Run;
use model::{is_space, trim, Language, LanguagePluginMetaNestedTypeSeparator, List, Str};
use std::borrow::Cow;

/// The members of a union that only add absence: `Club | null` still is a `Club`, as is PHP's `Club|false`, whose `false`
/// says that it failed.
const ABSENT_TYPES: [&str; 7] = ["null", "undefined", "None", "NoneType", "nil", "void", "false"];

/// The words that stand before a type and leave it the same one for who calls a member. `any` and `some` are Swift's.
const MODIFIERS: [&str; 9] = ["dyn", "impl", "mut", "readonly", "final", "const", "lateinit", "any", "some"];

/// `/^[A-Za-z_]\w*$/`, and a `$` anywhere where `dollar` says so.
fn is_name(text: &str, dollar: bool) -> bool {
    !text.starts_with(|first: char| first.is_ascii_digit()) && !text.is_empty() && text.chars().all(|c| is_word(c) || dollar && c == '$')
}

fn is_absent(name: &str) -> bool {
    ABSENT_TYPES.contains(&name)
}

/// Two or more capitalized names at the end of a path: the folders of the packages before them are written small. `None`
/// where a part is no name or a small one follows a capitalized one.
fn capitalized_end<'p, 't>(parts: &'p [&'t str], dollar: bool) -> Option<&'p [&'t str]> {
    if !parts.iter().all(|part| is_name(part, dollar)) {
        return None;
    }
    let end = &parts[parts.iter().take_while(|part| !is_capitalized(part)).count()..];
    (end.len() >= 2 && end.iter().all(|part| is_capitalized(part))).then_some(end)
}

/// `com.example.Right.Builder` → `Right.Builder`: the capitalized names at the end of a dotted path, of which there are
/// two or more.
// port: src/extractors/shared/type-parser.ts#ownerTypePath@6faaaacafe8a
pub fn owner_type_path(written: &str) -> Option<Cow<'_, str>> {
    if !written.contains('.') {
        return None;
    }
    let parts: Vec<&str> = written.split('.').map(trim).collect();
    let path = capitalized_end(&parts, true)?.join(".");
    Some(if written.ends_with(&path) { Cow::Borrowed(&written[written.len() - path.len()..]) } else { Cow::Owned(path) })
}

/// `league::Paddock::Iterator` → `Paddock::Iterator`: the names of classes at the end of a path. Namespaces are written
/// small, by convention, and go, as the arguments of a template do. The path comes back with `::` whatever separates it.
// port: src/extractors/shared/type-parser.ts#nestedTypePath@d82d230f93ea
fn nested_type_path(written: &str, separator: &str) -> Option<String> {
    if !written.contains(separator) {
        return None;
    }
    let parts: Vec<&str> = written.split(separator).map(|part| trim(part.split('<').next().unwrap_or(part))).collect();
    capitalized_end(&parts, false).map(|path| path.join("::"))
}

/// The names of a path, whichever of `\`, `::` and `.` separates it.
fn parts_of(path: &str) -> impl Iterator<Item = &str> {
    path.split(['\\', '.']).flat_map(|part| part.split("::"))
}

/// The class whose members a call on a value of the written type reaches: `None` where that is a collection, a union or an
/// intersection of several, a type of the language, or anything else that is not plainly one named type. A wrong class
/// here gives a wrong link that looks sure.
///
///   `?Club`, `Club!`, `Club | undefined`, `*Club`, `&'a dyn Club`, `"Club"`, `App\Club`, `league.Club`   → `Club`
///   `Arc<dyn Club + Send>`, `Optional[Club]`: a wrapper that the language states                         → `Club`
///   `Repository<Player>`                                                                                 → `Repository`
///   `Club[]`, `[]Club`, `map[string]Club`, `Club | Player`                                               → none
///
/// Where namespaces are capitalized a dotted path may begin in one, so the path of the owners is kept only for who asks
/// with `keep_owner_path` and resolves it. Everybody else gets the last name.
// port: src/extractors/shared/type-parser.ts#receiverTypeName@ef52398b6d7e
pub fn receiver_type_name<'t>(raw: &'t str, language: Language, keep_owner_path: bool, run: &Run) -> Option<Cow<'t, str>> {
    let named = |name: &str| is_name(name, true) && !is_absent(name) && !is_builtin_type(name, language, run);
    let mut s = trim(raw);
    // Most types are one name, and of the rules below only the last concerns such a one, and that of a channel.
    if is_name(s, true) {
        return (named(s) && !is_channel(s)).then_some(Cow::Borrowed(s));
    }
    let loaded = run.loaded_facts_for(language);
    let wrappers = loaded.and_then(|loaded| loaded.transparent_type_wrappers).unwrap_or_default().of(run.model());
    for _ in 0..12 {
        s = trim(s);
        if s.is_empty() {
            return None;
        }
        match peel(s, |name| wrappers.iter().any(|one| run.text(*one) == name)) {
            Peeled::To(inner) => s = inner,
            Peeled::NoReceiver => return None,
            Peeled::Bare => break,
        }
    }
    if let Some(loaded) = loaded.filter(|loaded| loaded.nested_type_paths == Some(true)) {
        let separator = match loaded.nested_type_separator {
            Some(LanguagePluginMetaNestedTypeSeparator::U2e) => ".",
            Some(LanguagePluginMetaNestedTypeSeparator::U3aU3a) | None => "::",
        };
        if let Some(path) = nested_type_path(s, separator) {
            return Some(Cow::Owned(path));
        }
    }
    if run.states(language, |stated| stated.owner_path_types) {
        let namespaces = run.states(language, |stated| stated.owner_path_namespaces);
        let path = if keep_owner_path || !namespaces { owner_type_path(s) } else { None };
        if let Some(path) = path {
            // An owner of the platform (`Map.Entry`) holds a type of the platform: no class of the project is it. Where the
            // path may begin in a namespace the last name says whether one is meant.
            let of_platform = |name: Option<&str>| name.is_some_and(|name| is_builtin_type(name, language, run));
            let platform = of_platform(path.split('.').next()) || namespaces && of_platform(path.rsplit('.').next());
            return (!platform).then_some(path);
        }
    }
    let simple = parts_of(s).filter(|part| !part.is_empty()).last()?;
    named(simple).then_some(Cow::Borrowed(simple))
}

/// The type that a value declared as `raw` is, for deciding whether it is a library's: references, `dyn` and every wrapper
/// that the language states come off, down to the innermost argument (`Option<Arc<Club>>` is `Club`). `None` where the text
/// states no type to decide on: a wrapper without an argument, an operator on types, a type that is computed.
///
/// With `members` it is the type whose members a call on the value reaches: a wrapper that does not pass them on is then
/// the type of the value, which gives `None` (the `as_ref()` of an `Option<Club>` is `Option`'s).
// port: src/extractors/shared/type-parser.ts#libraryReceiverType@2e27145ccc77
pub fn library_receiver_type<'t>(raw: &'t str, language: Language, members: bool, run: &Run) -> Option<&'t str> {
    let loaded = run.loaded_facts_for(language);
    if loaded.and_then(|loaded| loaded.computed_type_text).is_some_and(|computed| run.pattern(computed).test(raw)) {
        return None;
    }
    let stated = |words: Option<List<Str>>, name: &str| words.unwrap_or_default().of(run.model()).iter().any(|word| run.text(*word) == name);
    let transparent = |name: &str| stated(loaded.and_then(|loaded| loaded.transparent_type_wrappers), name);
    let peeled = |name: &str| stated(loaded.and_then(|loaded| loaded.peeled_type_wrappers), name);
    let operator = |name: &str| stated(loaded.and_then(|loaded| loaded.type_operators), name);
    let mut s = trim(raw);
    for _ in 0..12 {
        let referred = s.strip_prefix('&').filter(|inner| !inner.is_empty()).map(without_lifetime);
        let inner = referred.map(|inner| without_word(inner, &["mut"]).unwrap_or(inner));
        if let Some(inner) = inner.or_else(|| without_word(s, &["dyn", "impl", "mut"])) {
            s = trim(inner);
            continue;
        }
        let generic = match_generic(s);
        let name = parts_of(generic.as_ref().map_or(s, |generic| generic.name)).last().unwrap_or("");
        if operator(name) {
            return None;
        }
        let passes_on = transparent(name);
        if !passes_on && !peeled(name) {
            break;
        }
        if members && !passes_on {
            return None;
        }
        s = generic.and_then(|generic| split_on(generic.body, ',').first().copied())?;
    }
    Some(s)
}

/// What one layer of a written type leaves.
enum Peeled<'t> {
    To(&'t str),
    /// The value is no one named type.
    NoReceiver,
    /// There is no layer.
    Bare,
}

/// Takes the outermost layer off a type that is trimmed and not empty. `is_wrapper` says whether a generic type passes the
/// calls on it on to its argument.
fn peel(s: &str, is_wrapper: impl Fn(&str) -> bool) -> Peeled<'_> {
    use Peeled::{Bare, NoReceiver, To};
    // A forward reference in quotes (`"ClubRepo"` in Python).
    if let Some(quote) = s.chars().next().filter(|first| matches!(first, '\'' | '"')) {
        let inner = s[1..].strip_suffix(quote);
        if let Some(inner) = inner.filter(|inner| !inner.is_empty() && !inner.contains(['\'', '"'])) {
            return To(inner);
        }
    }
    // Nullability, and what unwraps by itself.
    if let Some(inner) = s.strip_prefix('?').or_else(|| s.strip_suffix(['?', '!'])) {
        return To(inner);
    }
    // References, pointers, trait objects, words of the declaration.
    if let Some(inner) = s.strip_prefix('&').filter(|inner| !inner.is_empty()) {
        return To(without_word(without_lifetime(inner), &["mut"]).unwrap_or(without_lifetime(inner)));
    }
    if let Some(inner) = without_word(s, &MODIFIERS) {
        return To(inner);
    }
    // One pair of parentheses around the whole, as in `(any Club)?`: `(Int) -> Int` is left alone.
    if s.starts_with('(') && match_close(s, 0, '(', ')') == Some(s.len() - 1) {
        return To(&s[1..s.len() - 1]);
    }
    if let Some(inner) = s.strip_prefix('*').filter(|inner| inner.starts_with(|c: char| is_word(c) && !c.is_ascii_digit())) {
        return To(inner);
    }
    // A collection or a channel does not have the methods of its elements. Visual Basic writes a list `Name()`.
    if s.ends_with("[]") || s.ends_with("()") || s.starts_with('[') || s.starts_with("map[") || is_channel(s) {
        return NoReceiver;
    }
    if let Some(name) = basic_generic(s) {
        return To(name);
    }
    // The bounds of a Rust type (`dyn Club + Send`): the trait is the first that is no lifetime.
    let bounds = split_on(s, '+');
    if bounds.len() > 1 {
        return bounds.into_iter().find(|bound| !bound.starts_with('\'')).map_or(NoReceiver, To);
    }
    let union = split_on(s, '|');
    if union.len() > 1 {
        return only_one(union, |member| !is_absent(member));
    }
    // An intersection (`Club & { badge: string }`) has the members of all: where only object types written in place stand
    // beside one named type, that is the receiver. Two named types decide nothing.
    let intersection = split_on(s, '&');
    if intersection.len() > 1 {
        return only_one(intersection, |member| !member.starts_with('{'));
    }
    let Some(generic) = match_generic(s) else { return Bare };
    let name = parts_of(generic.name).last().unwrap_or("");
    // Python's own forms, in brackets only: `Optional<Club>` of Java is a container that is asked for its value.
    if generic.brackets && matches!(name, "Union" | "Optional") {
        return only_one(split_on(generic.body, ','), |member| !is_absent(member));
    }
    if is_wrapper(name) {
        // A lifetime (`MutexGuard<'_, Club>`) is no type.
        let is_lifetime = |argument: &str| argument.strip_prefix('\'').is_some_and(|name| !name.is_empty() && name.chars().all(is_word));
        return split_on(generic.body, ',').into_iter().find(|argument| !is_lifetime(argument)).map_or(NoReceiver, To);
    }
    To(generic.name)
}

/// The one type of several that counts.
fn only_one<'t>(mut types: Vec<&'t str>, counts: impl Fn(&str) -> bool) -> Peeled<'t> {
    types.retain(|one| counts(one));
    match types[..] {
        [one] => Peeled::To(one),
        _ => Peeled::NoReceiver,
    }
}

/// The text after one of the words and the white space behind it, where something is left.
fn without_word<'t>(text: &'t str, words: &[&str]) -> Option<&'t str> {
    let end = text.find(|c: char| !is_word(c))?;
    let rest = trim_start(&text[end..]);
    (words.contains(&&text[..end]) && rest.len() < text.len() - end && !rest.is_empty()).then_some(rest)
}

/// The text without a lifetime at its beginning (`'a mut Club`).
fn without_lifetime(text: &str) -> &str {
    let Some(name) = text.strip_prefix('\'') else { return text };
    let end = name.find(|c: char| !is_word(c)).unwrap_or(name.len());
    let rest = trim_start(&name[end..]);
    if end > 0 && rest.len() < name.len() - end {
        rest
    } else {
        text
    }
}

/// Go's `chan Club` and `<-chan Club`.
fn is_channel(s: &str) -> bool {
    let of = s.strip_prefix("<-").map_or(s, trim_start);
    of.strip_prefix("chan").is_some_and(|rest| !rest.starts_with(is_word))
}

/// `Store` of Visual Basic's `Store(Of Club)`.
fn basic_generic(s: &str) -> Option<&str> {
    let (name, rest) = s.split_at(s.find(|c: char| !is_word(c) && c != '.')?);
    let rest = trim_start(trim_start(rest).strip_prefix('(')?).strip_suffix(')')?;
    let mut after = rest.get(..2).filter(|of| of.eq_ignore_ascii_case("of")).map(|of| rest[of.len()..].chars())?;
    (!name.is_empty() && after.next().is_some_and(is_space) && after.next().is_some()).then_some(name)
}

/// How a value of one of several types has them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Joined {
    /// It is one of them: `Club | Player`.
    Union,
    /// It is all of them: `Club & Named`.
    Intersection,
}

/// The named types that a value may be where the type states several. A member that names no class makes the answer
/// `None`, since the value may be that one; so does a text that states one type and one of more than eight.
// port: src/extractors/shared/type-parser.ts#receiverTypeCandidates@5270dcb91665
pub fn receiver_type_candidates<'t>(raw: &'t str, language: Language, run: &Run) -> Option<(Vec<Cow<'t, str>>, Joined)> {
    const MOST: usize = 8;
    let mut s = trim(raw);
    // Parentheses around the whole.
    while s.starts_with('(') && match_close(s, 0, '(', ')') == Some(s.len() - 1) {
        s = trim(&s[1..s.len() - 1]);
    }
    let (mut members, mut kind) = (split_on(s, '|'), Joined::Union);
    if members.len() > 1 {
        members.retain(|member| !is_absent(member));
    } else {
        (members, kind) = (split_on(s, '&'), Joined::Intersection);
        members.retain(|member| !member.starts_with('{'));
    }
    if !(2..=MOST).contains(&members.len()) {
        return None;
    }
    let mut names: Vec<Cow<'t, str>> = Vec::new();
    for member in members {
        let name = receiver_type_name(member, language, false, run)?;
        if !names.contains(&name) {
            names.push(name);
        }
    }
    (names.len() >= 2).then_some((names, kind))
}

/// `Name<arguments>`, or `Name[arguments]` as Python writes it. The parts are trimmed.
struct Generic<'t> {
    name: &'t str,
    body: &'t str,
    brackets: bool,
}

// port: src/extractors/shared/type-parser.ts#matchGeneric@3753db6bf0b3
fn match_generic(text: &str) -> Option<Generic<'_>> {
    // port: src/extractors/shared/type-parser.ts#firstUnescapedOpen@b19a172ec948
    let open = text.find(['<', '['])?;
    let brackets = text[open..].starts_with('[');
    let (opener, closer) = if brackets { ('[', ']') } else { ('<', '>') };
    let close = match_close(text, open, opener, closer)?;
    let is_whole = trim(&text[close + 1..]).is_empty();
    is_whole.then(|| Generic { name: trim(&text[..open]), body: trim(&text[open + 1..close]), brackets })
}

/// Where the bracket at `open` closes. Other brackets count for nothing.
// port: src/extractors/shared/type-parser.ts#matchClose@7ef53ba755b4
fn match_close(text: &str, open: usize, opener: char, closer: char) -> Option<usize> {
    let mut depth = 0;
    for (at, c) in text[open..].char_indices() {
        if c == opener {
            depth += 1;
        } else if c == closer {
            depth -= 1;
            if depth == 0 {
                return Some(open + at);
            }
        }
    }
    None
}

/// The pieces between the separators outside of all brackets, trimmed and without the empty ones.
// port: src/extractors/shared/type-parser.ts#splitTopLevel@20ed5aff2df7
fn split_on(text: &str, separator: char) -> Vec<&str> {
    split_top_level(text, Split { separator, brackets: "()[]{}<>", quotes: "", trim: true, drop_blank: true, ..Split::default() })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use link_api::{no_plugin_facts, RunFacts};
    use model::{FileAnalysis, Model};

    /// A run of one Java file, and what the plugin of the language states.
    pub(crate) fn with_stated<T>(manifest: &str, loaded: &str, ask: impl FnOnce(&Run) -> T) -> T {
        let mut model = Model::default();
        let mut table = no_plugin_facts(&mut model);
        table.manifests = model::read(&mut model, &format!(r#"{{"java":{{"has":{{}}{manifest}}}}}"#)).unwrap();
        table.loaded = model::read(&mut model, &format!(r#"{{"java":{{"hasLoaded":{{}}{loaded}}}}}"#)).unwrap();
        model.list_files(["Club.java"]);
        let file: FileAnalysis = model::read(&mut model, r#"{"filePath":"Club.java","language":"java"}"#).unwrap();
        ask(&Run::new(RunFacts::over(&model, std::slice::from_ref(&file), &table), &[]))
    }

    pub(crate) fn with_loaded<T>(loaded: &str, ask: impl FnOnce(&Run) -> T) -> T {
        let loaded = if loaded.is_empty() { String::new() } else { format!(",{loaded}") };
        with_stated("", &loaded, ask)
    }

    fn name(run: &Run, written: &str) -> Option<String> {
        receiver_type_name(written, Language::Java, false, run).map(Cow::into_owned)
    }

    #[track_caller]
    fn all_name(run: &Run, expected: Option<&str>, written: &[&str]) {
        for text in written {
            assert_eq!(name(run, text).as_deref(), expected, "{text}");
        }
    }

    #[test]
    fn a_layer_that_changes_no_member_comes_off() {
        with_loaded(r#""transparentTypeWrappers":["Arc","Guard"],"builtinTypes":["String"]"#, |run| {
            let nullable = ["Club", " Club ", "?Club", "Club?", "Club!", "'Club'", "\"Club\"", "(Club)", "( any Club )?", "$Club"];
            all_name(run, Some("Club"), &nullable[..9]);
            all_name(run, Some("$Club"), &nullable[9..]);
            all_name(
                run,
                Some("Club"),
                &["&Club", "& Club", "&mut Club", "&'a Club", "&'a mut Club", "&'a  mut\tdyn Club", "*Club", "const Club", "lateinit  Club"],
            );
            all_name(run, Some("Club"), &["Club | null", "undefined|Club", "Club|false", "Club & { badge: string }", "dyn Club + Send", "'a + Club"]);
            all_name(
                run,
                Some("Club"),
                &["Optional[Club]", "Union[Club, None]", "Arc<Club>", "std::Arc<dyn Club + Send>", "Guard<'_, Club>", "Arc<Arc<Club>>"],
            );
            all_name(
                run,
                Some("Club"),
                &["Club<Player>", "Club[Player]", "league.Club", "App\\Club", "league::Club", "Club.", "a.b.Club(Of String)", "Club ( of X)"],
            );
            all_name(run, Some("Optional"), &["Optional<Club>", "Optional"]);
        });
    }

    #[test]
    fn a_value_of_no_one_named_type_has_no_receiver() {
        with_loaded(r#""transparentTypeWrappers":["Arc"],"builtinTypes":["String"]"#, |run| {
            all_name(run, None, &["", "  ", "Club[]", "Club()", "[]Club", "[Club]", "map[string]Club", "chan Club", "<-chan Club", "<- chan", "chan", "chan$"]);
            all_name(
                run,
                None,
                &["Club | Player", "null | undefined", "Club & Player", "{ a: b } & { c: d }", "Union[Club, Player]", "'a + 'b", "Arc<'a>", "Arc<>"],
            );
            all_name(
                run,
                None,
                &[
                    "String",
                    "String?",
                    "lang.String",
                    "None",
                    "void",
                    "(Int) -> Int",
                    "Club<Player",
                    "Club<Player> x",
                    "&",
                    "9Club",
                    "Clüb",
                    "?",
                    "''",
                    "a::b.Club(Of String)",
                ],
            );
            all_name(run, None, &["*9", "\"a'b\"", "Club (Off X)", "(Of X)", "Club (Of )", "a - b", "Club *", "."]);
            all_name(run, Some("chanting"), &["chanting"]);
            let deep = |layers: usize| [&"?".repeat(layers), "Club"].concat();
            assert_eq!([12, 13].map(|layers| name(run, &deep(layers))), [Some("Club".into()), None], "twelve layers at most");
        });
    }

    #[test]
    fn the_type_of_a_library_is_the_innermost_argument_of_what_holds_it() {
        let stated = r#""transparentTypeWrappers":["Arc"],"peeledTypeWrappers":["Option","Lock"],"typeOperators":["keyof"],"computedTypeText":{"source":"\\(","flags":""}"#;
        with_loaded(stated, |run| {
            let read = |written, members| library_receiver_type(written, Language::Java, members, run);
            for written in ["Club", " &'a mut Club ", "dyn Club", "&dyn Club", "Arc<Club>", "sync::Arc<&mut Club>"] {
                assert_eq!((read(written, false), read(written, true)), (Some("Club"), Some("Club")), "{written}");
            }
            for written in ["Option<Arc<Club>>", "Lock<Club, Fair>"] {
                assert_eq!((read(written, false), read(written, true)), (Some("Club"), None), "{written}");
            }
            for written in ["Arc", "std::sync::Arc", "Option<>", "keyof", "keyof<Club>", "typeof club()"] {
                assert_eq!((read(written, false), read(written, true)), (None, None), "{written}");
            }
            assert_eq!(read("Garage<Club>", true), Some("Garage<Club>"));
            // A lifetime and nothing behind it, and a word that is a name of its own.
            assert_eq!((read("&'a", true), read("&mut", true), read("&", true)), (Some("'a"), Some("mut"), Some("&")));
        });
    }

    #[test]
    fn a_nested_type_keeps_the_path_of_its_classes() {
        with_loaded(r#""nestedTypePaths":true"#, |run| {
            all_name(run, Some("Paddock::Iterator"), &["league::Paddock::Iterator", "Paddock<T>::Iterator", "Paddock :: Iterator", "Paddock::Iterator<K>"]);
            all_name(run, Some("Iterator"), &["league::Iterator", "Paddock::cars::Iterator", "$a::Paddock::Iterator", "Paddock.Iterator"]);
        });
        with_loaded(r#""nestedTypePaths":true,"nestedTypeSeparator":".""#, |run| {
            all_name(run, Some("Paddock::Iterator"), &["league.Paddock.Iterator"]);
            all_name(run, Some("Iterator"), &["Paddock::Iterator"]);
        });
    }

    #[test]
    fn an_owner_path_stays_where_the_language_says_so() {
        let builtin = r#","builtinTypes":["Entry","Map"]"#;
        with_stated(r#","ownerPathTypes":true"#, builtin, |run| {
            all_name(run, Some("Right.Builder"), &["com.example.Right.Builder", "Right.Builder<T>", "Right . Builder"]);
            all_name(run, Some("Right.Entry"), &["Right.Entry"]);
            all_name(run, Some("Builder"), &["example.Builder", "Right.of.Builder"]);
            all_name(run, None, &["Map.Entry", "java.util.Map.Entry", "util.Entry"]);
        });
        with_stated(r#","ownerPathTypes":true,"ownerPathNamespaces":true"#, builtin, |run| {
            let keeping = |written: &'static str| receiver_type_name(written, Language::Java, true, run);
            all_name(run, Some("Builder"), &["Right.Builder"]);
            assert_eq!(
                ["Right.Builder", "Right.Entry", "Map.Builder", "Builder"].map(keeping),
                [Some("Right.Builder".into()), None, None, Some("Builder".into())]
            );
        });
    }

    #[test]
    fn several_types_are_candidates_where_each_names_a_class() {
        with_loaded(r#""builtinTypes":["String"]"#, |run| {
            let candidates = |written: &'static str| receiver_type_candidates(written, Language::Java, run);
            let both = |kind| Some((vec![Cow::Borrowed("Club"), Cow::Borrowed("Player")], kind));
            for written in ["Club | Player", "((Club | null | Player))", "Club<T> | ?Player | Club"] {
                assert_eq!(candidates(written), both(Joined::Union), "{written}");
            }
            assert_eq!(candidates("Club & { a: b } & Player"), both(Joined::Intersection));
            for written in ["", "Club", "Club | null", "Club | Club", "Club | String", "Club | Player[]", "Club & { a: b }", "A|B|C|D|E|F|G|H|I"] {
                assert_eq!(candidates(written), None, "{written}");
            }
            assert_eq!(candidates("A|B|C|D|E|F|G|H").map(|(names, _)| names.len()), Some(8));
        });
    }
}
