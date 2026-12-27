//! Classes of one name that differ in the number of their type parameters (`src/core/arity-twins.ts`).
//!
//! C# names a class by its name and that number: `Outcome` beside `Outcome<T>`, in one file or in two.

use super::Cache;
use crate::lookup::evidence::package_at;
use crate::tables::{class_key, classes_open_at, type_parameter_count, OwnerIndex, TypeRef};
use crate::{Cx, Res};
use link_api::{NumberMap, NumberTable, Text};
use link_shared::{split_top_level, Split, Tail};
use model::{trim, ClassInfo, FileAnalysis, FileId, Id, Language};
use std::cmp::Reverse;

/// The classes of a run that share a name and a namespace and differ in their number of type parameters. A class that is
/// written in parts is left to the look-up by name, which reads its other files.
#[derive(Default)]
pub struct ArityTwins {
    by_name: NumberTable<Text, Vec<Declaration>>,
    /// What an alias that has the name of twins stands for: of the ones that only their file sees, then of the others.
    of_file: NumberMap<(FileId, Text), Text>,
    of_project: NumberMap<(Language, Text, Text), Text>,
}

struct Declaration {
    class: Id<ClassInfo>,
    file: FileId,
    arity: usize,
    scope: Scope,
    /// The classes around it and its own name.
    path: Text,
}

/// What twins share.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Scope {
    language: Language,
    project: Text,
    namespace: Text,
}

/// How a written type spells a class.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Spelling<'w> {
    /// How many type arguments it states.
    arity: usize,
    /// The path before the name (`League.Cup`), empty for none.
    qualifier: &'w str,
}

// port: src/core/arity-twins.ts#ArityTwins.constructor@4d27784d3a83
pub(crate) fn arity_twins(cx: Cx) -> Res<ArityTwins> {
    let (run, model) = (cx.run, cx.run.model());
    let counted = || run.files().iter().filter(|file| run.states(file.language, |facts| facts.type_parameter_count_names_class));
    let mut named: NumberTable<Text, Vec<(&FileAnalysis, Id<ClassInfo>)>> = NumberTable::default();
    for file in counted() {
        for (id, class) in file.classes.ids().zip(file.classes.of(model)).filter(|(_, class)| class.synthetic(model).is_none()) {
            match named.get_mut(run.class_name(class)) {
                Some(classes) => classes.push((file, id)),
                None => named.set(run.class_name(class), vec![(file, id)]),
            }
        }
    }
    let mut twins = ArityTwins::default();
    for (name, all) in named.rows() {
        let arity = |class: Id<ClassInfo>| type_parameter_count(run, class.of(model));
        if all.iter().all(|(_, class)| arity(*class) == arity(all[0].1)) {
            continue;
        }
        let mut scopes: Vec<(Scope, Vec<Declaration>)> = Vec::new();
        for &(file, id) in all {
            let class = id.of(model);
            let namespace = run.texts.keep(package_at(run, file, Some(class.line)));
            let scope = Scope { language: file.language, project: file.project_id.into(), namespace };
            let path = owners_of(cx, file).class_symbol(run, class);
            let declared = Declaration { class: id, file: file.file_path, arity: arity(id), scope, path };
            match scopes.iter_mut().find(|(known, _)| *known == scope) {
                Some((_, declarations)) => declarations.push(declared),
                None => scopes.push((scope, vec![declared])),
            }
        }
        let differ =
            |all: &[Declaration]| all.iter().any(|one| one.arity != all[0].arity) && !all.iter().any(|one| one.class.of(model).partial(model).is_some());
        let kept: Vec<Declaration> = scopes.into_iter().filter(|(_, all)| differ(all)).flat_map(|(_, all)| all).collect();
        if !kept.is_empty() {
            twins.by_name.set(*name, kept);
        }
    }
    if twins.by_name.is_empty() {
        return Ok(twins);
    }
    for file in counted() {
        for alias in file.type_aliases(model).unwrap_or_default().of(model) {
            let name = Text::from(alias.name);
            if twins.by_name.get(name).is_none() {
                continue;
            }
            if alias.file_scoped == Some(true) {
                twins.of_file.insert((file.file_path, name), alias.r#type.into());
            } else {
                twins.of_project.insert((file.language, file.project_id.into(), name), alias.r#type.into());
            }
        }
    }
    Ok(twins)
}

// port: src/core/arity-twins.ts#ArityTwins.ownersOf@338a0e644fdd
fn owners_of<'r>(cx: Cx<'r, '_>, file: &FileAnalysis) -> &'r OwnerIndex {
    let Cache { owners, .. } = &cx.caches.contracts;
    owners.of(file.file_path, || OwnerIndex::of(cx.run, file))
}

impl ArityTwins {
    /// Whether a file of the run declares the name with two numbers of type parameters in one namespace.
    // port: src/core/arity-twins.ts#ArityTwins.has@acf2c98294a3
    pub fn has(&self, name: Text) -> Res<bool> {
        Ok(self.by_name.get(name).is_some())
    }

    /// What the name stands for in the file where an alias gives it that name (`using Outcome = League.Outcome<Club>`).
    // port: src/core/arity-twins.ts#ArityTwins.aliased@2bc4dd281f0b
    // port: src/core/arity-twins.ts#ArityTwins.everyFile@70535878ba3e
    // port: src/core/arity-twins.ts#aliasKey@9745ae13c8e6
    fn aliased(&self, name: Text, file: &FileAnalysis) -> Option<Text> {
        let of_project = || self.of_project.get(&(file.language, file.project_id.into(), name));
        self.of_file.get(&(file.file_path, name)).or_else(of_project).copied()
    }

    /// The class that `written` means, where the look-up by name found `name` in `file` and it has such a twin; `None` where
    /// that answer stands: the text shows no count, no twin has it, or two declarations do (`#if`). `at` is the file that
    /// writes it, and the line where it is known.
    ///
    /// It is the one of the written count in the innermost scope around the line that holds one. A bare name that an alias of
    /// the file takes means what the alias states, unless the scope of the line declares the name.
    // port: src/core/arity-twins.ts#ArityTwins.named@c36dcb72a65a
    pub fn named(&self, cx: Cx, name: Text, file: FileId, written: Option<&str>, at: Option<(FileId, Option<u32>)>) -> Res<Option<TypeRef>> {
        let (run, model) = (cx.run, cx.run.model());
        let Some(all) = self.by_name.get(name) else { return Ok(None) };
        let here = || all.iter().filter(|one| one.file == file);
        let spelled = |written| spelling_of(written, run.texts.get(name));
        let Some(mut spelling) = written.filter(|_| here().next().is_some()).and_then(spelled) else { return Ok(None) };
        let from = at.map(|(from, line)| (run.analysis(from), line));
        let paths = paths_at(cx, name, from);
        if let (Some((from, line)), Spelling { arity: 0, qualifier: "" }) = (from, spelling) {
            if let Some(alias) = self.aliased(name, from) {
                let package = package_at(run, from, line);
                let encloses =
                    |namespace: &str| namespace.is_empty() || package.strip_prefix(namespace).is_some_and(|rest| rest.is_empty() || rest.starts_with('.'));
                if !here().any(|one| paths.contains(&one.path) && encloses(run.texts.get(one.scope.namespace))) {
                    let Some(stated) = spelled(run.texts.get(alias)) else { return Ok(None) };
                    spelling = stated;
                }
            }
        }
        let fitting = || all.iter().filter(|one| one.arity == spelling.arity && here().any(|declared| declared.scope == one.scope));
        let one = |hits: &[&Declaration]| match hits {
            [one] => Some(ref_to(cx, run.analysis(one.file), one.class.of(model))),
            _ => None,
        };
        // Written through its namespace or its owner: that one, wherever the line stands.
        if !spelling.qualifier.is_empty() {
            let end = format!(".{}.{}", spelling.qualifier, run.texts.get(name));
            let is_at_end = |one: &&Declaration| format!(".{}.{}", run.texts.get(one.scope.namespace), run.texts.get(one.path)).ends_with(&end);
            return Ok(one(&fitting().filter(is_at_end).collect::<Vec<_>>()));
        }
        let at_path = |path: &Text| fitting().filter(|one| one.path == *path).collect::<Vec<_>>();
        Ok(paths.iter().map(at_path).find(|hits| !hits.is_empty()).and_then(|hits| one(&hits)))
    }

    /// Whether the two files each declare the name in one group of twins.
    // port: src/core/arity-twins.ts#ArityTwins.together@26ccc25412fe
    pub fn together(&self, _cx: Cx, name: Text, file: FileId, other: FileId) -> Res<bool> {
        let all = self.by_name.get(name).map_or(&[][..], Vec::as_slice);
        let of = |file: FileId| all.iter().filter(move |one| one.file == file);
        Ok(of(file).any(|one| of(other).any(|there| there.scope == one.scope)))
    }
}

/// The paths at which a name that is written on the line may be declared, from the innermost class around it to the top.
fn paths_at(cx: Cx, name: Text, from: Option<(&FileAnalysis, Option<u32>)>) -> Vec<Text> {
    let (run, model) = (cx.run, cx.run.model());
    let mut around: Vec<Text> = Vec::new();
    if let Some((from, Some(line @ 1..))) = from {
        let classes = from.classes.of(model);
        around.extend(classes_open_at(model, classes, line, true).into_iter().map(|class| owners_of(cx, from).class_symbol(run, &classes[class as usize])));
        around.sort_by_key(|path| Reverse(run.texts.get(*path).matches('.').count()));
    }
    let within = |scope: Text| run.texts.keep(&format!("{}.{}", run.texts.get(scope), run.texts.get(name)));
    around.into_iter().map(within).chain([name]).collect()
}

/// The class by its own key where its file declares the name twice.
// port: src/core/arity-twins.ts#ArityTwins.refTo@a2fca7dd9ba1
fn ref_to(cx: Cx, file: &FileAnalysis, class: &ClassInfo) -> TypeRef {
    let name = cx.run.class_name(class);
    TypeRef { name: if cx.twins(file.file_path).has(name) { class_key(cx.run, class) } else { name }, file: file.file_path }
}

/// How `written` spells the class `name`: no arguments for `Outcome`, one for `League.Outcome<Club>?`. Where the name stands
/// inside another type (`Task<Outcome<Club>>`) every mention must agree. `None` where the text does not spell the class (an
/// alias, a type that nobody wrote), its mentions differ, or its owner is written with arguments (`Table<T>.Outcome`).
// port: src/core/arity-twins.ts#spellingOf@09f0fb2c9087
fn spelling_of<'w>(written: &'w str, name: &str) -> Option<Spelling<'w>> {
    let bytes = written.as_bytes();
    let is_word = |byte: &u8| byte.is_ascii_alphanumeric() || *byte == b'_';
    let before = |at: usize| at.checked_sub(1).map(|at| bytes[at]);
    let mut found: Option<Spelling> = None;
    for (at, _) in written.match_indices(name) {
        let end = at + name.len();
        if before(at).is_some_and(|byte| is_word(&byte) || matches!(byte, b'@' | b'$')) || bytes.get(end).is_some_and(|byte| is_word(byte) || *byte == b'$') {
            continue;
        }
        let head = bytes[..at].iter().rposition(|byte| !is_word(byte) && !matches!(byte, b'.' | b':')).map_or(0, |at| at + 1);
        if head < at && before(head) == Some(b'>') {
            return None;
        }
        let next = bytes[end..].iter().position(|byte| *byte != b' ').map_or(bytes.len(), |spaces| end + spaces);
        let arity = match bytes.get(next) {
            // `Outcome.Reason`: the owner of what is meant.
            Some(b'.') => continue,
            Some(b'<') => count_arguments(&written[next..])?,
            _ => 0,
        };
        let path = written[head..at].trim_end_matches(['.', ':']);
        let spelling =
            Spelling { arity, qualifier: path.strip_prefix("global").and_then(|path| path.strip_prefix("::")).or(path.strip_prefix("::")).unwrap_or(path) };
        // The type itself, whatever its arguments mention.
        if trim(&written[..head]).is_empty() {
            return Some(spelling);
        }
        if found.is_some_and(|found| found != spelling) {
            return None;
        }
        found = Some(spelling);
    }
    found
}

/// How many type arguments the text states that begins with their bracket: `<Club>` is 1, `<>` 1, `<,>` 2. `None` where
/// nothing closes it.
// port: src/core/arity-twins.ts#countArguments@977f1260068b
fn count_arguments(text: &str) -> Option<usize> {
    let mut depth = 0;
    let end = text.bytes().position(|byte| {
        depth += i32::from(byte == b'<') - i32::from(byte == b'>');
        byte == b'>' && depth == 0
    })?;
    Some(split_top_level(&text[1..end], Split { brackets: "<>()[]", quotes: "", tail: Tail::Keep, ..Split::default() }).len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    fn spelled(written: &str) -> Option<(usize, &str)> {
        spelling_of(written, "Outcome").map(|spelling| (spelling.arity, spelling.qualifier))
    }

    #[test]
    fn the_type_arguments_behind_the_name_are_counted() {
        let counts = ["Outcome", "Outcome?", "Outcome<Club>?", "Outcome<Dictionary<string, Club>, (int, int)>", "Outcome<,>", "Outcome<>", "Outcome  <Club>"]
            .map(|written| spelled(written).map(|(arity, _)| arity));
        assert_eq!(counts, [Some(0), Some(0), Some(1), Some(2), Some(2), Some(1), Some(1)]);
    }

    #[test]
    fn the_path_before_the_name_is_its_qualifier() {
        let paths = ["League.Cup.Outcome<Club>", "global::League.Outcome", "::Outcome", "globalCup::Outcome", "?League.Outcome", "Größe.Outcome"];
        assert_eq!(paths.map(|written| spelled(written).map(|(_, path)| path)), ["League.Cup", "League", "", "globalCup", "League", "e"].map(Some));
    }

    #[test]
    fn inside_another_type_every_mention_agrees() {
        let written =
            ["Task<Outcome<Club>>", "List<Outcome>", "Map<Outcome, Outcome<Club>>", "Map<A.Outcome, B.Outcome>", "Outcome<Outcome<A, B>>", " Outcome<A<B>>"];
        assert_eq!(written.map(|written| spelled(written).map(|(arity, _)| arity)), [Some(1), Some(0), None, None, Some(1), Some(1)]);
    }

    #[test]
    fn a_text_that_does_not_spell_the_class_says_nothing() {
        let written = [
            "",
            "Verdict<Club>",
            "OutcomeTable<Club>",
            "MyOutcome",
            "@Outcome",
            "Outcome$",
            "Outcome.Reason",
            "Outcome .Reason",
            "Table<Club>.Outcome",
            "Outcome<Club",
        ];
        assert_eq!(written.map(spelled), [None; 10]);
        assert_eq!(spelled("Outcome.Outcome<Club>"), Some((1, "Outcome")), "the owner has the name too");
        assert_eq!(spelled("Table<Club>Outcome"), Some((0, "")), "a bracket that touches the name is no owner's");
    }

    const CUP: &str = r#""packageName":"Cup","projectId":"cup","typeAliases":[{"name":"Outcome","type":"Outcome<Club>","line":1,"fileScoped":true}],
        "classes":[{"name":"Outcome","line":3,"endLine":4},{"name":"Outcome","line":5,"endLine":6,"typeParameters":["T"]},
        {"name":"Table","line":10,"endLine":19},{"name":"Outcome","line":11,"endLine":12,"typeParameters":["T"],"owner":"Table"},{"name":"Outcome","line":13,"endLine":14,"typeParameters":["A","B"],"owner":"Table"}]"#;
    const FILES: [(&str, &str); 7] = [
        ("cup.cs", CUP),
        (
            "draw.cs",
            r#""packageName":"Cup","projectId":"cup","classes":[{"name":"Outcome","line":1,"endLine":2,"typeParameters":["A","B","C"]},{"name":"Kit","line":3,"endLine":4}]"#,
        ),
        (
            "away.cs",
            r#""packageName":"Away","projectId":"cup","classes":[{"name":"Outcome","line":1,"endLine":2,"typeParameters":["T"]},{"name":"Kit","line":3,"endLine":4,"typeParameters":["T"]}]"#,
        ),
        ("user.cs", r#""packageName":"Cup.Home","projectId":"cup","typeAliases":[{"name":"Outcome","type":"Kit","line":1,"fileScoped":true}]"#),
        ("far.cs", r#""packageName":"Far","projectId":"cup""#),
        (
            "part.cs",
            r#""projectId":"cup","classes":[{"name":"Side","line":1,"endLine":2,"partial":true},{"name":"Side","line":3,"endLine":4,"typeParameters":["T"]}]"#,
        ),
        (
            "other.cs",
            r#""projectId":"league","typeAliases":[{"name":"Outcome","type":"Cup.Outcome<Club>","line":1}],"classes":[{"name":"Kit","line":3,"endLine":4,"typeParameters":["T"]}]"#,
        ),
    ];

    fn with_files<T>(files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
        let stated = r#""typeParameterCountNamesClass":true,"lexicalClassRanges":true"#;
        with_run(Given { language: "csharp", stated, files, ..Given::default() }, ask)
    }

    fn named(cx: Cx, file: &str, written: &str, from: Option<(&str, Option<u32>)>) -> Option<String> {
        let from = from.map(|(from, line)| (cx.file_of(from), line));
        let found = cx.tables.arity_twins.named(cx, cx.name("Outcome"), cx.file_of(file), Some(written), from).unwrap()?;
        Some(format!("{} {}", cx.run.path(found.file), cx.run.texts.get(found.name)))
    }

    #[test]
    fn twins_share_a_namespace_and_differ_in_their_number() {
        with_files(&FILES, |cx| {
            let twins = &cx.tables.arity_twins;
            assert_eq!(
                ["Outcome", "Kit", "Side", "Table"].map(|name| twins.has(cx.name(name)).unwrap()),
                [true, false, false, false],
                "one in each namespace, one in parts"
            );
            let together = |a: &str, b: &str| twins.together(cx, cx.name("Outcome"), cx.file_of(a), cx.file_of(b)).unwrap();
            assert_eq!(
                [together("cup.cs", "draw.cs"), together("cup.cs", "cup.cs"), together("cup.cs", "away.cs"), together("draw.cs", "user.cs")],
                [true, true, false, false]
            );
        });
        with_run(Given { files: &FILES[..2], ..Given::default() }, |cx| {
            assert_eq!(cx.tables.arity_twins.has(cx.name("Outcome")), Ok(false), "no language of it")
        });
    }

    #[test]
    fn the_written_count_tells_the_twin_in_the_innermost_scope() {
        with_files(&FILES, |cx| {
            let far = Some(("far.cs", None));
            assert_eq!(named(cx, "cup.cs", "Outcome<A, B, C>", far).unwrap(), "draw.cs Outcome");
            assert_eq!(named(cx, "draw.cs", "Outcome", far).unwrap(), "cup.cs Outcome@L3");
            assert_eq!(
                [named(cx, "cup.cs", "Outcome<A, B, C, D>", far), named(cx, "far.cs", "Outcome", far), named(cx, "cup.cs", "Kit", far)],
                [None, None, None]
            );
            assert_eq!(named(cx, "cup.cs", "Outcome<Club>", Some(("cup.cs", Some(15)))).unwrap(), "cup.cs Outcome@L11", "in the table");
            assert_eq!(named(cx, "cup.cs", "Outcome<Club>", Some(("cup.cs", Some(20)))).unwrap(), "cup.cs Outcome@L5");
            assert_eq!(named(cx, "cup.cs", "Outcome<Club>", Some(("cup.cs", Some(0)))).unwrap(), "cup.cs Outcome@L5", "0 is no line");
            assert_eq!(named(cx, "cup.cs", "Outcome<A, B>", far), None, "it is in the table alone");
            assert_eq!(named(cx, "cup.cs", "Table.Outcome<A, B>", None).unwrap(), "cup.cs Outcome@L13");
            assert_eq!(named(cx, "cup.cs", "Cup.Outcome<A>", None).unwrap(), "cup.cs Outcome@L5");
            assert_eq!(named(cx, "cup.cs", "Away.Outcome<A>", None), None, "that one is no twin");
            assert_eq!(cx.tables.arity_twins.named(cx, cx.name("Outcome"), cx.file_of("cup.cs"), None, None), Ok(None));
        });
    }

    #[test]
    fn a_bare_name_means_what_an_alias_states_but_where_the_scope_declares_it() {
        with_files(&FILES, |cx| {
            assert_eq!(named(cx, "cup.cs", "Outcome", Some(("cup.cs", Some(20)))).unwrap(), "cup.cs Outcome@L3", "the namespace declares it");
            assert_eq!(named(cx, "cup.cs", "Outcome", Some(("user.cs", Some(5)))).unwrap(), "cup.cs Outcome@L3", "and so does the one around it");
            assert_eq!(named(cx, "cup.cs", "Outcome", Some(("other.cs", Some(5)))).unwrap(), "cup.cs Outcome@L5", "the alias of the project");
            assert_eq!(named(cx, "cup.cs", "Outcome<A, B, C>", Some(("other.cs", Some(5)))).unwrap(), "draw.cs Outcome", "no bare name");
        });
        let far = [
            FILES[0],
            (
                "far.cs",
                r#""packageName":"Cupboard","projectId":"cup","typeAliases":[{"name":"Outcome","type":"Kit","line":1,"fileScoped":true},{"name":"Kit","type":"Outcome","line":2}]"#,
            ),
        ];
        with_files(&far, |cx| assert_eq!(named(cx, "cup.cs", "Outcome", Some(("far.cs", Some(5)))), None, "the alias names no twin"));
    }

    #[test]
    fn two_declarations_of_one_count_decide_nothing() {
        let files = [(
            "cup.cs",
            r#""classes":[{"name":"Outcome","line":1,"endLine":2},{"name":"Outcome","line":3,"endLine":4},{"name":"Outcome","line":5,"endLine":6,"typeParameters":["T"]}]"#,
        )];
        with_files(&files, |cx| {
            assert_eq!([named(cx, "cup.cs", "Outcome", None), named(cx, "cup.cs", "Outcome<A>", None)], [None, Some("cup.cs Outcome@L5".to_string())])
        });
    }
}
