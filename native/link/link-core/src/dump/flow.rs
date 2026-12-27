//! The class that a name means in the whole project, the calls that invoke a value and the types of libraries: the tables
//! of `crate::catalog` and `crate::flow`.

use super::lines::{alone, at, files, list, map, pair, texts, Record};
use super::NO_TABLE;
use crate::{ByFamily, CallSite, ClassEntry, Cx, FileSet, InvokeVerdict, LibraryTypes, Res};
use link_api::{Run, Text};
use model::{FileId, Key, Kind, Writer};

pub(super) fn lines(cx: Cx, name: &str) -> Option<String> {
    let Cx { run, tables, .. } = cx;
    Some(match name {
        "classCatalog" => {
            tables.class_catalog.rows().iter().map(|(name, class)| pair(run.texts.get(*name), |line| class_entries(run, class).write(line))).collect()
        }
        "invokeFiles" => match &tables.invoke_sites {
            Some(sites) => sites.files.rows().iter().map(|(file, ())| alone(|line| line.text(run.path(*file)))).collect(),
            None => NO_TABLE.to_string(),
        },
        "invokeSites" => match &tables.invoke_sites {
            Some(sites) => sites.sites.rows().iter().map(|(site, held)| pair(&site_key(run, site), |line| verdict(run, line, held))).collect(),
            None => NO_TABLE.to_string(),
        },
        "libraryTypes" => match &tables.library_types {
            Some(files) => files.iter().map(|of| alone(|line| library_types(run, of).write(line))).collect(),
            None => NO_TABLE.to_string(),
        },
        _ => return memo(cx, name.strip_prefix("memo.")?),
    })
}

/// The answers to a question about a file, for every file: what TypeScript keeps in the memo of this name. A file at which
/// the port stops has no line.
fn memo(cx: Cx, name: &str) -> Option<String> {
    let run = cx.run;
    let each = |ask: &dyn Fn(&mut Writer, FileId) -> Res<()>| {
        let answered = run.files().iter().filter_map(|file| {
            let mut stopped = false;
            let line = pair(run.path(file.file_path), |line| stopped = ask(line, file.file_path).is_err());
            (!stopped).then_some(line)
        });
        answered.collect()
    };
    let seen = |line: &mut Writer, found: &FileSet| list(line, found.rows(), |line, (file, ())| line.text(run.path(*file)));
    Some(match name {
        "classParts" => each(&|line, file| {
            let (parts, classes) = (cx.class_parts_named(file)?, run.analysis(file).classes);
            let names: Vec<Text> = classes.of(run.model()).iter().map(|class| run.class_name(class)).collect();
            let place = |class| classes.ids().position(|one| one == class).expect("a class of the file");
            let first = names.iter().enumerate().filter(|(n, name)| !names[..*n].contains(name));
            let rows = first.map(|(_, name)| (run.texts.get(*name), parts.of(*name)));
            map(line, rows, |line, parts| {
                list(line, parts, |line, class| at(line, &format!("{}.classes.{}", file.index(), place(class))));
            });
            Ok(())
        }),
        "importedFiles" => each(&|line, file| {
            files(run, line, cx.imported_files(file)?);
            Ok(())
        }),
        "importedFilesCache" => each(&|line, file| {
            seen(line, cx.imported_files_of(file)?);
            Ok(())
        }),
        "importedProjectsCache" => each(&|line, file| {
            texts(run, line, cx.imported_projects_of(file)?.iter().copied());
            Ok(())
        }),
        "includeClosure" => each(&|line, file| {
            seen(line, cx.include_closure(file)?);
            Ok(())
        }),
        "packageScopeCache" => each(&|line, file| {
            seen(line, cx.package_scope_of(file)?);
            Ok(())
        }),
        "packageTestMemo" => each(&|line, file| {
            line.boolean(cx.package_test(file)?);
            Ok(())
        }),
        _ => return None,
    })
}

fn class_entries<'r, 'm>(run: &'r Run<'m>, class: &ByFamily<ClassEntry>) -> Record<'r, 'm> {
    let families = class.families.iter().map(|(family, entry)| (run.texts.get(*family), entry));
    let all = class_entry(run, &class.all);
    match class.families.is_empty() {
        true => all,
        false => all.with("byFamily", |line| map(line, families, |line, entry| class_entry(run, entry).write(line))),
    }
}

fn class_entry<'r, 'm>(run: &'r Run<'m>, entry: &ClassEntry) -> Record<'r, 'm> {
    let record = Record::new(run).file("file", entry.file).text("projectId", entry.project).number("classLine", entry.line).number("count", entry.count);
    let (symbol, line) = entry.constructor.unzip();
    record.text("ctorSymbol", symbol).number("ctorLine", line).flag("partsApart", entry.parts_apart)
}

/// `callSiteKey`
fn site_key(run: &Run, site: &CallSite) -> String {
    format!("{}\0{}\0{}\0{}", run.path(site.file), run.texts.get(site.symbol), site.line, run.texts.get(site.call))
}

fn verdict(run: &Run, line: &mut Writer, held: &InvokeVerdict) {
    match held {
        InvokeVerdict::Suppress => line.text("suppress"),
        InvokeVerdict::SameFile => line.text("same-file"),
        InvokeVerdict::Field { field, of } => {
            let class = Record::new(run).text("name", of.name).file("file", of.file);
            Record::new(run).text("field", *field).with("of", |line| class.write(line)).write(line);
        }
        InvokeVerdict::Spans(spans) => list(line, spans, |line, span| Record::of(run, span.of(run.model())).write(line)),
    }
}

fn library_types<'r, 'm>(run: &'r Run<'m>, of: &LibraryTypes) -> Record<'r, 'm> {
    let name = |line: &mut Writer, (name, reason): &(Text, model::LibraryNameReason)| {
        line.open(Kind::List);
        for text in [run.texts.get(*name), reason.text(run.model())] {
            line.item();
            line.text(text);
        }
        line.close(Kind::List);
    };
    Record::new(run).file("file", of.file).with("names", |line| list(line, &of.names, name))
}

#[cfg(test)]
mod tests {
    use crate::tests::{with_tables, Given};
    use crate::{table_lines, ByFamily, CallSite, ClassEntry, InvokeSites, InvokeVerdict, LibraryTypes, Tables, TypeRef};
    use link_api::Run;
    use model::LibraryNameReason;

    fn told<const N: usize>(names: [&str; N], add: impl FnOnce(&Run, &mut Tables)) -> [String; N] {
        with_tables(Given { files: &[("club.go", "")], ..Given::default() }, add, |cx| names.map(|name| table_lines(cx, name).unwrap()))
    }

    #[test]
    fn a_class_has_its_entry_and_one_for_each_family() {
        let lines = told(["classCatalog"], |run, tables| {
            let [club, jvm, new, league] = ["Club", "jvm", "Club.new", "league"].map(|name| run.texts.keep(name));
            let entry = |constructor| ClassEntry {
                file: run.files()[0].file_path,
                project: league,
                line: 4,
                constructor,
                count: 1,
                parts_apart: constructor.is_none(),
            };
            tables.class_catalog.set(club, ByFamily { all: entry(None), families: vec![(jvm, entry(Some((new, 7))))] });
        });
        let family = r#"{"classLine":4,"count":1,"ctorLine":7,"ctorSymbol":"Club.new","file":"club.go","projectId":"league"}"#;
        let all = r#""classLine":4,"count":1,"file":"club.go","partsApart":true,"projectId":"league"}"#;
        assert_eq!(lines, [format!("[\"Club\",{{\"byFamily\":{{\"$map\":[[\"jvm\",{family}]]}},{all}]\n")]);
    }

    #[test]
    fn a_verdict_is_told_by_its_site_and_nothing_where_no_value_flows() {
        assert_eq!(told(["invokeSites", "invokeFiles", "libraryTypes"], |_, tables| tables.invoke_sites = None), ["null"; 3]);
        let lines = told(["invokeSites", "invokeFiles", "libraryTypes"], |run, tables| {
            let [club, mow, kit] = ["Club", "mow", "kit"].map(|name| run.texts.keep(name));
            let file = run.files()[0].file_path;
            let mut sites = InvokeSites::default();
            sites.files.set(file, ());
            let site = |line| CallSite { file, symbol: mow, line, call: kit };
            sites.sites.set(site(3), InvokeVerdict::SameFile);
            sites.sites.set(site(5), InvokeVerdict::Field { field: kit, of: TypeRef { name: club, file } });
            tables.invoke_sites = Some(sites);
            tables.library_types = Some(vec![LibraryTypes { file, names: vec![(kit, LibraryNameReason::Imported)] }]);
        });
        let sites = [
            r#"["club.go\u0000mow\u00003\u0000kit","same-file"]"#,
            r#"["club.go\u0000mow\u00005\u0000kit",{"field":"kit","of":{"file":"club.go","name":"Club"}}]"#,
        ];
        assert_eq!(lines[0].lines().collect::<Vec<_>>(), sites);
        assert_eq!(lines[1..], ["\"club.go\"\n", "{\"file\":\"club.go\",\"names\":[[\"kit\",\"imported\"]]}\n"]);
    }
}
