//! The other names of types (`src/core/type-aliases.ts`): a field declared with `type Repo = ClubRepository` is typed by what
//! the alias stands for.

use super::append;
use crate::calls::Written;
use crate::languages::same_type_space;
use crate::tables::{AliasDef, AliasIndex, AliasTrail};
use crate::{Cx, Res};
use link_api::Text;
use link_shared::{receiver_type_candidates, receiver_type_name};
use model::{trim, FileId};

/// Every alias that the files declare, by its name; one that states several types is a union. `None` where there is none.
// port: src/core/type-aliases.ts#buildTypeAliasIndex@b88b03400871
pub(crate) fn type_aliases(cx: Cx) -> Res<Option<AliasIndex>> {
    let run = cx.run;
    let mut index = AliasIndex::default();
    for file in run.files() {
        for alias in file.type_aliases(run.model()).unwrap_or_default().of(run.model()) {
            let (name, stated) = (Text::from(alias.name), run.text(alias.r#type));
            let def = |target| AliasDef { file: file.file_path, file_scoped: alias.file_scoped == Some(true), target, written: None, whole: None };
            match receiver_type_name(stated, file.language, false, run) {
                None if receiver_type_candidates(stated, file.language, run).is_some() => append(&mut index.unions, name, def(alias.r#type.into())),
                None => {}
                Some(target) if target == run.text(alias.name) => {}
                Some(target) => {
                    let whole = alias.written.unwrap_or(alias.r#type).into();
                    append(&mut index.by_name, name, AliasDef { written: Some(alias.r#type.into()), whole: Some(whole), ..def(run.texts.keep(&target)) });
                }
            }
        }
    }
    Ok(finish(index))
}

/// The collection types that the files declare (Go's `type Clubs []*Club`), each standing for its type as written. They have
/// the form of aliases, so one is followed as an alias is; no one is a union.
// port: src/core/type-aliases.ts#buildCollectionTypeIndex@9ce72d7d93ab
pub(crate) fn collection_types(cx: Cx) -> Res<Option<AliasIndex>> {
    let run = cx.run;
    let mut index = AliasIndex::default();
    for file in run.files() {
        for collection in file.collection_types(run.model()).unwrap_or_default().of(run.model()) {
            let target = trim(run.text(collection.r#type));
            if !target.is_empty() && target != run.text(collection.name) {
                let def = AliasDef {
                    file: file.file_path,
                    file_scoped: collection.file_scoped == Some(true),
                    target: run.texts.keep(target),
                    written: None,
                    whole: None,
                };
                append(&mut index.by_name, collection.name.into(), def);
            }
        }
    }
    Ok(finish(index))
}

// port: src/core/type-aliases.ts#finishIndex@4748f8ae5349
fn finish(index: AliasIndex) -> Option<AliasIndex> {
    (index.by_name.len() + index.unions.len() > 0).then_some(index)
}

impl Cx<'_, '_> {
    /// The type that `name` stands for in the file, the name itself where it is no alias. An alias may lead to another.
    /// `is_class` says whether a class of the name is in the type space of the file. `trail` gets what is passed on the way.
    // port: src/core/type-aliases.ts#followTypeAlias@4855ceb31191
    pub(crate) fn follow_type_alias(
        self,
        index: Option<&AliasIndex>,
        name: Text,
        file: FileId,
        is_class: impl Fn(Text, FileId) -> Res<bool>,
        mut trail: Option<&mut AliasTrail>,
    ) -> Res<Text> {
        /// As many aliases are followed at most (`type A = B; type B = Club`).
        const MAX_ALIAS_HOPS: usize = 4;

        let Some(index) = index else { return Ok(name) };
        let (mut name, mut near) = (name, file);
        let mut seen = [Text::EMPTY; MAX_ALIAS_HOPS];
        for hop in 0..MAX_ALIAS_HOPS {
            let Some(defs) = index.by_name.get(name).filter(|_| !seen[..hop].contains(&name)) else { break };
            seen[hop] = name;
            let Some(def) = self.pick_alias(defs, name, near, &is_class)? else { break };
            (name, near) = (def.target, def.file);
            if let Some(trail) = &mut trail {
                trail.file = Some(near);
                trail.written = def.written;
                trail.steps.extend(def.whole);
            }
        }
        Ok(name)
    }

    /// The type that a union of this name states in the file (`type Either = Club | Player`), whose names are read in the file
    /// that declares it. `None` where the name is no union there, or a class or another alias of the name too.
    // port: src/core/type-aliases.ts#followUnionAlias@094489177f21
    pub(crate) fn follow_union_alias(self, index: &AliasIndex, name: Text, file: FileId, is_class: impl Fn(Text, FileId) -> Res<bool>) -> Res<Option<Written>> {
        let Some(defs) = index.unions.get(name) else { return Ok(None) };
        let seen = |def: &AliasDef| (!def.file_scoped || def.file == file) && same_type_space(self.run, file, def.file);
        if index.by_name.get(name).is_some() && defs.iter().any(seen) {
            return Ok(None);
        }
        let union = self.pick_alias(defs, name, file, is_class)?;
        Ok(union.map(|union| Written { text: union.target, file: union.file }))
    }

    /// The alias that the name means in the file: the one that the file declares, else the one that an import of the name
    /// leads to, else, where no class of the name is in the type space of the file, that of its sub-project, or of all files
    /// where the sub-project has none. Several that agree on the type are one there.
    // port: src/core/type-aliases.ts#pickAlias@a0f9ca7ee0b0
    fn pick_alias(self, defs: &[AliasDef], name: Text, near: FileId, is_class: impl Fn(Text, FileId) -> Res<bool>) -> Res<Option<AliasDef>> {
        let run = self.run;
        let seen = |def: &&AliasDef| (!def.file_scoped || def.file == near) && same_type_space(run, near, def.file);
        let defs: Vec<AliasDef> = defs.iter().filter(seen).copied().collect();
        let of_file = |file: FileId| defs.iter().find(|def| def.file == file).copied();
        if defs.is_empty() {
            return Ok(None);
        }
        if let Some(own) = of_file(near) {
            return Ok(Some(own));
        }
        for import in run.imports_of(near) {
            if run.specifiers(import).has(name) {
                let target = self.paths.resolve_target(run.text(import.source), near)?;
                if let Some(def) = target.and_then(of_file) {
                    return Ok(Some(def));
                }
            }
        }
        if is_class(name, near)? {
            return Ok(None);
        }
        let project = |file: FileId| run.analysis(file).project_id;
        let own: Vec<AliasDef> = defs.iter().filter(|def| project(def.file) == project(near)).copied().collect();
        let pool = if own.is_empty() { defs } else { own };
        Ok(pool.iter().all(|def| def.target == pool[0].target).then_some(pool[0]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    /// What a name of a file stands for, and what was passed on the way.
    fn followed(cx: Cx, index: Option<&AliasIndex>, [name, file]: [&str; 2], classes: &[&str]) -> (String, AliasTrail) {
        let mut trail = AliasTrail::default();
        let is_class = |name: Text, _| Ok(classes.contains(&cx.run.texts.get(name)));
        let found = cx.follow_type_alias(index, cx.run.texts.keep(name), cx.file_of(file), is_class, Some(&mut trail)).unwrap();
        (cx.run.texts.get(found).to_string(), trail)
    }

    #[track_caller]
    fn all(given: &[(&str, &str)], classes: &[&str], expected: &[([&str; 2], &str)]) {
        with_run(Given { files: given, ..Given::default() }, |cx| {
            let index = type_aliases(cx).unwrap();
            for (asked, target) in expected {
                assert_eq!(followed(cx, index.as_ref(), *asked, classes).0, *target, "{asked:?}");
            }
        });
    }

    #[test]
    fn an_alias_stands_for_the_type_it_names() {
        let aliases = r#""typeAliases":[
            {"name":"Repo","type":"league.Clubs[Kind]","written":"*league.Clubs[Kind]","line":1},{"name":"Side","type":"Club","line":2,"fileScoped":true},
            {"name":"Self","type":"*Self","line":3},{"name":"Many","type":"[]Club","line":4},{"name":"Either","type":"Club | Player","line":5}]"#;
        with_run(Given { files: &[("a.go", aliases), ("b.go", "")], ..Given::default() }, |cx| {
            let index = type_aliases(cx).unwrap().unwrap();
            let [names, unions] =
                [&index.by_name, &index.unions].map(|rows| rows.rows().iter().map(|(name, defs)| (cx.run.texts.get(*name), defs.len())).collect::<Vec<_>>());
            assert_eq!((names, unions), (vec![("Repo", 1), ("Side", 1)], vec![("Either", 1)]), "neither its own name nor a collection");
            let either = &index.unions.rows()[0].1[0];
            assert_eq!((cx.run.texts.get(either.target), either.written, either.whole), ("Club | Player", None, None));

            let (target, trail) = followed(cx, Some(&index), ["Repo", "b.go"], &[]);
            let text = |text: Text| cx.run.texts.get(text);
            assert_eq!((&*target, trail.file, trail.written.map(text)), ("Clubs", Some(cx.file_of("a.go")), Some("league.Clubs[Kind]")));
            assert_eq!(trail.steps.into_iter().map(text).collect::<Vec<_>>(), ["*league.Clubs[Kind]"]);
            for (asked, target) in [(["Side", "a.go"], "Club"), (["Side", "b.go"], "Side"), (["Other", "a.go"], "Other")] {
                assert_eq!(followed(cx, Some(&index), asked, &[]).0, target);
            }
            assert_eq!(followed(cx, None, ["Repo", "a.go"], &[]), ("Repo".to_string(), AliasTrail::default()));
        });
        with_run(Given { files: &[("a.go", r#""typeAliases":[{"name":"Self","type":"Self","line":3}]"#)], ..Given::default() }, |cx| {
            assert!(type_aliases(cx).unwrap().is_none() && collection_types(cx).unwrap().is_none());
        });
    }

    #[test]
    fn the_nearest_alias_of_a_name_is_meant() {
        let alias = |target: &str| format!(r#""typeAliases":[{{"name":"Repo","type":"{target}","line":1}}]"#);
        let import = r#""projectId":"x","imports":[{"source":"kit.ts","specifiers":["Other"]},{"source":"kit.ts","specifiers":["Repo"]},{"source":"none.ts","specifiers":["Repo"]}]"#;
        let of = |target: &str, project: &str| format!(r#"{},"projectId":"{project}""#, alias(target));
        let (own, kit, far, same) = (of("Own", "x"), of("Kit", "y"), of("Far", "z"), of("Near", "x"));
        let ts = |files: &[(&str, &str)], classes: &[&str], expected: &[([&str; 2], &str)]| {
            with_run(Given { language: "typescript", files, ..Given::default() }, |cx| {
                let index = type_aliases(cx).unwrap();
                for (asked, target) in expected {
                    assert_eq!(followed(cx, index.as_ref(), *asked, classes).0, *target, "{asked:?}");
                }
            });
        };
        ts(&[("own.ts", &own), ("kit.ts", &kit)], &["Repo"], &[(["Repo", "own.ts"], "Own"), (["Repo", "kit.ts"], "Kit")]);
        ts(
            &[("far.ts", &far), ("kit.ts", &kit), ("use.ts", import), ("plain.ts", "")],
            &["Repo"],
            &[(["Repo", "use.ts"], "Kit"), (["Repo", "plain.ts"], "Repo")],
        );
        ts(&[("far.ts", &far), ("near.ts", &same), ("plain.ts", r#""projectId":"x""#)], &[], &[(["Repo", "plain.ts"], "Near")]);
        ts(&[("far.ts", &far), ("kit.ts", &kit), ("plain.ts", r#""projectId":"x""#)], &[], &[(["Repo", "plain.ts"], "Repo")]);
        ts(&[("far.ts", &far), ("kit.ts", &of("Far", "y")), ("plain.ts", r#""projectId":"x""#)], &[], &[(["Repo", "plain.ts"], "Far")]);
    }

    #[test]
    fn four_aliases_are_followed_and_none_twice() {
        let chain = |rows: &[[&str; 2]]| {
            let rows: Vec<String> = rows.iter().map(|[name, target]| format!(r#"{{"name":"{name}","type":"{target}","line":1}}"#)).collect();
            format!(r#""typeAliases":[{}]"#, rows.join(","))
        };
        let long = chain(&[["A", "B"], ["B", "C"], ["C", "D"], ["D", "E"], ["E", "Club"], ["Home", "Away"], ["Away", "Home"]]);
        all(&[("a.go", &long)], &[], &[(["A", "a.go"], "E"), (["B", "a.go"], "Club"), (["Home", "a.go"], "Home")]);
    }

    #[test]
    fn a_named_collection_stands_for_its_type_as_written() {
        let types = r#""collectionTypes":[{"name":"Clubs","type":" []*Club ","line":1},{"name":"Blank","type":" ","line":2},{"name":"Same","type":"Same","line":2},{"name":"Few","type":"[]Few","line":2,"fileScoped":true}]"#;
        with_run(Given { files: &[("a.go", types), ("b.go", "")], ..Given::default() }, |cx| {
            let index = collection_types(cx).unwrap().unwrap();
            assert_eq!((index.by_name.len(), index.unions.len()), (2, 0));
            for (asked, target) in [(["Clubs", "b.go"], "[]*Club"), (["Few", "a.go"], "[]Few"), (["Few", "b.go"], "Few")] {
                let (found, trail) = followed(cx, Some(&index), asked, &[]);
                assert_eq!((&*found, trail.written, trail.steps.len()), (target, None, 0));
            }
        });
    }
}
