//! The class that a written type names (`src/extractors/shared/type-parser.ts`).

use crate::is_builtin_type;
use crate::written::is_capitalized;
use link_api::Run;
use model::receiver_type::{is_absent, is_channel, is_name, last_part, parts_of, peeled, without_lifetime, without_word};
use model::type_text::{closing_bracket, match_generic, split_on};
use model::{trim, Language, LanguagePluginMetaNestedTypeSeparator, List, Str};
use std::borrow::Cow;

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
    s = peeled(s, |name| wrappers.iter().any(|one| run.text(*one) == name))?;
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
    let simple = last_part(s)?;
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
    while s.starts_with('(') && closing_bracket(s, 0, (b'(', b')')) == Some(s.len() - 1) {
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
