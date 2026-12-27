//! What stands under a name: the tables and the answers of `crate::catalogs`.

use super::lines::{alone, files, files_by_text, in_file, list, map, pair, texts, Record};
use super::{symbols, Asked, NO_TABLE};
use crate::{AliasDef, AliasIndex, Cx, IndexedBinding, LeafEntry, NamedIn, ProjectClass, Res};
use link_api::{NumberTable, Run, Text};
use model::Writer;

pub(super) fn lines(cx: Cx, name: &str) -> Option<String> {
    let Cx { run, tables, .. } = cx;
    Some(match name {
        "bindings" => {
            tables.bindings.rows().iter().map(|(service, bound)| pair(run.texts.get(*service), |line| bindings(run, line, *service, bound))).collect()
        }
        "classByProject" => tables.class_by_project.rows().iter().map(|(key, class)| of_project(run, *key, class)).collect(),
        "classNameIndex" => files_by_text(run, &tables.class_name_index),
        "collectionTypes.byName" => aliases(run, tables.collection_types.as_ref(), |index| &index.by_name),
        "collectionTypes.unions" => aliases(run, tables.collection_types.as_ref(), |index| &index.unions),
        "dirTailIndex" => files_by_text(run, &tables.dir_tail_index),
        "dottedClassSuffixIndex" => named_in(run, &tables.dotted_class_suffix_index),
        "extensionMethods" => tables.extension_methods.rows().iter().map(|((file, name), ())| alone(|line| line.text(&in_file(run, *file, *name)))).collect(),
        "leafCatalog" => {
            let line = |(name, leaf): &(Text, crate::ByFamily<LeafEntry>)| {
                let families = leaf.families.iter().map(|(family, entry)| (run.texts.get(*family), entry));
                let by_family = |line: &mut Writer| map(line, families, |line, entry| leaf_entry(cx, entry).write(line));
                let entry = leaf_entry(cx, &leaf.all);
                pair(run.texts.get(*name), |line| if leaf.families.is_empty() { entry } else { entry.with("byFamily", by_family) }.write(line))
            };
            tables.leaf_catalog.rows().iter().map(line).collect()
        }
        "namespaceSuffixIndex" => named_in(run, &tables.namespace_suffix_index),
        "projectOf" => run.files().iter().map(|file| pair(run.path(file.file_path), |line| line.text(run.text(file.project_id)))).collect(),
        "qualifiedDefs" => files_by_text(run, &tables.qualified_defs),
        "typeAliases.byName" => aliases(run, tables.type_aliases.as_ref(), |index| &index.by_name),
        "typeAliases.unions" => aliases(run, tables.type_aliases.as_ref(), |index| &index.unions),
        _ => return None,
    })
}

fn bindings(run: &Run, line: &mut Writer, service: Text, bound: &[IndexedBinding]) {
    list(line, bound, |line, one| {
        let binding = Record::of(run, one.binding.of(run.model())).text("service", service);
        let project = Text::from(run.analysis(one.file).project_id);
        Record::new(run).with("binding", |line| binding.write(line)).file("file", one.file).said("isTest", one.is_test).text("projectId", project).write(line);
    });
}

fn of_project(run: &Run, (project, name): (Text, Text), class: &ProjectClass) -> String {
    let record = Record::new(run).number("count", class.count).file("file", class.file).with("files", |line| files(run, line, &class.files));
    pair(&format!("{}\0{}", run.texts.get(project), run.texts.get(name)), |line| record.write(line))
}

fn aliases<'t>(run: &Run, index: Option<&'t AliasIndex>, rows: impl FnOnce(&'t AliasIndex) -> &'t NumberTable<Text, Vec<AliasDef>>) -> String {
    let Some(index) = index else { return NO_TABLE.to_string() };
    let def = |def: &AliasDef| {
        let record = Record::new(run).file("file", def.file).flag("fileScoped", def.file_scoped).text("target", def.target);
        record.text("whole", def.whole).text("written", def.written)
    };
    rows(index).rows().iter().map(|(name, defs)| pair(run.texts.get(*name), |line| list(line, defs, |line, one| def(one).write(line)))).collect()
}

fn named_in(run: &Run, table: &NumberTable<Text, Vec<NamedIn>>) -> String {
    let one = |line: &mut Writer, one: &NamedIn| Record::new(run).file("file", one.file).text("name", one.name).write(line);
    table.rows().iter().map(|(ending, found)| pair(run.texts.get(*ending), |line| list(line, found, one))).collect()
}

fn leaf_entry<'r, 'm>(cx: Cx<'r, 'm>, entry: &LeafEntry) -> Record<'r, 'm> {
    let Cx { run, tables, .. } = cx;
    let record = Record::new(run).number("count", entry.count).with("def", |line| symbols::definition(run, line, &tables.symbols, entry.def));
    record.file("file", entry.file).text("projectId", Text::from(run.analysis(entry.file).project_id))
}

/// The answers of `LineTwins`. A run without them is asked for nothing else.
pub(super) fn answer(cx: Cx, question: &str, asked: Asked) -> Option<Res<String>> {
    let Cx { run, tables, .. } = cx;
    let twins = tables.line_twins.as_ref();
    Some(match question {
        "lineTwins" => Ok(twins.is_some().to_string()),
        "lineTwins.ids" => twin_ids(cx, asked),
        "lineTwins.idsAt" => {
            let [symbol, call] = [1, 4].map(|at| run.texts.keep(asked.text(at)));
            let ids = twins?.ids_at(cx, asked.file(0), symbol, asked.number(2), asked.number_or_none(3), call);
            ids.map(|ids| super::lines::json(|line| texts(run, line, ids)))
        }
        _ => return None,
    })
}

/// The functions of a file and the methods of its classes that are twins, each with its id.
fn twin_ids(cx: Cx, asked: Asked) -> Res<String> {
    let Cx { run, tables, .. } = cx;
    let (file, twins) = (run.analysis(asked.file(0)), tables.line_twins.as_ref().expect("a run with line twins"));
    let mut symbols: Vec<(String, Text, _)> = Vec::new();
    for (n, function) in file.functions.ids().enumerate() {
        symbols.push((format!("functions.{n}"), function.of(run.model()).name.into(), function));
    }
    for (n, class) in file.classes.of(run.model()).iter().enumerate() {
        for (k, method) in class.methods.ids().enumerate() {
            let symbol = format!("{}.{}", run.texts.get(run.class_name(class)), run.text(method.of(run.model()).name));
            symbols.push((format!("classes.{n}.methods.{k}"), run.texts.keep(&symbol), method));
        }
    }
    let mut found = Vec::new();
    for (place, symbol, function) in symbols {
        if twins.is_twin(Some(function))? {
            found.push([run.texts.keep(&place), twins.id_of(cx, symbol, Some(function))?]);
        }
    }
    Ok(super::lines::json(|line| list(line, found, |line, twin| texts(run, line, twin))))
}

#[cfg(test)]
mod tests {
    use crate::tests::{with_tables, Given};
    use crate::{answer, table_lines, AliasDef, AliasIndex, ByFamily, IndexedBinding, LeafEntry, NamedIn, ProjectClass, Stop, Tables};
    use link_api::Run;

    const CLUB: &str = concat!(
        r#""projectId":"league","functions":[{"name":"mow","line":3,"endLine":4}],"#,
        r#""diBindings":[{"service":"Side","implementation":"Club","line":9,"via":"bind","allInterfaces":true}]"#
    );

    fn told<const N: usize>(names: [&str; N], add: impl FnOnce(&Run, &mut Tables)) -> [String; N] {
        with_tables(Given { files: &[("club.go", CLUB)], ..Given::default() }, add, |cx| {
            names.map(|name| table_lines(cx, name).unwrap().trim_end().to_string())
        })
    }

    #[test]
    fn a_binding_stands_under_the_type_it_answers() {
        let lines = told(["bindings", "projectOf"], |run, tables| {
            let binding = run.files()[0].di_bindings(run.model()).unwrap().id(0).unwrap();
            tables.bindings.set(run.texts.keep("Home"), vec![IndexedBinding { binding, file: run.files()[0].file_path, is_test: false }]);
        });
        let binding = r#"{"allInterfaces":true,"implementation":"Club","line":9,"service":"Home","via":"bind"}"#;
        assert_eq!(lines[0], format!(r#"["Home",[{{"binding":{binding},"file":"club.go","isTest":false,"projectId":"league"}}]]"#));
        assert_eq!(lines[1], r#"["club.go","league"]"#);
    }

    #[test]
    fn a_name_has_its_entry_and_one_for_each_family() {
        let lines = told(["leafCatalog", "classByProject"], |run, tables| {
            let [mow, jvm, league] = ["mow", "jvm", "league"].map(|name| run.texts.keep(name));
            let file = run.files()[0].file_path;
            let entry = |count| LeafEntry { file, def: 0, count };
            tables.leaf_catalog.set(mow, ByFamily { all: entry(2), families: vec![(jvm, entry(1))] });
            tables.class_by_project.set((league, mow), ProjectClass { file, count: 2, files: vec![file] });
        });
        let entry =
            |count: u32| format!(r#""count":{count},"def":{{"endLine":4,"line":3,"name":"mow","returnType":null}},"file":"club.go","projectId":"league"}}"#);
        assert_eq!(lines[0], format!(r#"["mow",{{"byFamily":{{"$map":[["jvm",{{{}]]}},{}]"#, entry(1), entry(2)));
        assert_eq!(lines[1], r#"["league\u0000mow",{"count":2,"file":"club.go","files":["club.go"]}]"#);
    }

    #[test]
    fn an_index_of_other_names_is_no_table_where_nothing_has_one() {
        let lines = told(["typeAliases.byName", "typeAliases.unions", "collectionTypes.byName"], |run, tables| {
            let [side, club] = ["Side", "Club"].map(|name| run.texts.keep(name));
            let mut index = AliasIndex::default();
            index.by_name.set(side, vec![AliasDef { file: run.files()[0].file_path, file_scoped: true, target: club, written: Some(side), whole: None }]);
            tables.type_aliases = Some(index);
        });
        assert_eq!(lines, [r#"["Side",[{"file":"club.go","fileScoped":true,"target":"Club","written":"Side"}]]"#, "", "null"]);
    }

    #[test]
    fn an_ending_has_the_definitions_behind_it_and_an_extension_is_no_pair() {
        let lines = told(["namespaceSuffixIndex", "extensionMethods"], |run, tables| {
            let [kit, whole] = ["Kit", "Club::Kit"].map(|name| run.texts.keep(name));
            let file = run.files()[0].file_path;
            tables.namespace_suffix_index.set(kit, vec![NamedIn { file, name: whole }]);
            tables.extension_methods.set((file, kit), ());
        });
        assert_eq!(lines, [r#"["Kit",[{"file":"club.go","name":"Club::Kit"}]]"#, r#""club.go\u0000Kit""#]);
    }

    #[test]
    fn line_twins_are_asked_about_where_a_run_has_them() {
        with_tables(
            Given { files: &[("club.go", CLUB)], ..Given::default() },
            |_, tables| tables.line_twins = None,
            |cx| assert_eq!(answer(cx, "lineTwins", &[]), Some(Ok("false".into()))),
        );
        with_tables(
            Given { files: &[("club.go", CLUB)], ..Given::default() },
            |_, tables| tables.line_twins = Some(Default::default()),
            |cx| {
                assert_eq!(answer(cx, "lineTwins", &[]), Some(Ok("true".into())));
                assert_eq!(answer(cx, "lineTwins.ids", &[Some("club.go")]), Some(Err(Stop::Outside(("line-twins", 56)))));
            },
        );
    }
}
