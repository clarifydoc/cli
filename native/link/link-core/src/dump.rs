//! The tables as text, line for line as `src/core/linker-tables.ts` writes them: for the comparison with the TypeScript,
//! never for a run.

mod symbols;

use crate::tables::Held;
use crate::{Cx, Tables};
use link_api::{Package, Run, Text};
use model::{ClassInfo, FileId, Id, Key, Kind, PackageEcosystem, Writer};
use symbols::symbol_lines;

/// The table under the name a recording gives it (`classAt.twin`), `None` where there is no such one here.
// port: src/core/linker-tables.ts#tableLines@232f1b6a75af
pub fn table_lines(cx: Cx, name: &str) -> Option<String> {
    let Cx { run, tables, .. } = cx;
    Some(match name {
        "classAt" => tables.class_at.rows.iter().map(|(file, key, class)| class_line(run, *file, *key, *class)).collect(),
        "classAt.twin" => class_twins(run, tables),
        "classFiles" => tables.class_files.rows.iter().map(|(name, files)| class_files_line(run, *name, files)).collect(),
        "filePathMap" => cx.paths.rows().map(|(name, file)| pair(name, |line| line.text(run.path(file)))).collect(),
        "languageOf" => run.files().iter().map(|file| pair(run.path(file.file_path), |line| line.text(file.language.text(run.model())))).collect(),
        "packageRoots" => package_roots(run),
        "symbolIndex" => symbol_lines(run, &tables.symbols, Held::Name),
        "symbolIndex.nestedClasses" => symbol_lines(run, &tables.symbols, Held::NestedClass),
        "symbolIndex.qualified" => symbol_lines(run, &tables.symbols, Held::Path),
        "symbolIndex.several" => symbol_lines(run, &tables.symbols, Held::Several),
        "symbolIndex.twin" => symbol_lines(run, &tables.symbols, Held::Twin),
        _ => return None,
    })
}

/// A line of a Map: the key and what `value` writes.
fn pair(key: &str, value: impl FnOnce(&mut Writer)) -> String {
    let mut line = Writer::default();
    line.open(Kind::List);
    line.item();
    line.text(key);
    line.item();
    value(&mut line);
    line.close(Kind::List);
    let mut line = line.finish();
    line.push('\n');
    line
}

/// A class is told by its place in the input.
fn class_line(run: &Run, file: FileId, key: Text, class: Id<ClassInfo>) -> String {
    let place = run.analysis(file).classes.ids().position(|one| one == class).expect("a class of the file");
    pair(&format!("{}\0{}", run.path(file), run.texts.get(key)), |line| {
        line.open(Kind::Object);
        line.key("$at");
        line.text(&format!("{}.classes.{place}", file.index()));
        line.close(Kind::Object);
    })
}

/// The keys of the twins are only looked up, so the classes are gone through in the order in which their keys came.
fn class_twins(run: &Run, tables: &Tables) -> String {
    let mut lines = String::new();
    for file in run.files() {
        let mut seen: Vec<Text> = Vec::new();
        for class in file.classes.of(run.model()) {
            let key = run.texts.find(&format!("{}@L{}", run.text(class.name), class.line)).filter(|key| !seen.contains(key));
            let twin = key.and_then(|key| Some((key, tables.class_at.twin.get(&(file.file_path, key))?)));
            if let Some((key, twin)) = twin {
                seen.push(key);
                lines.push_str(&class_line(run, file.file_path, key, *twin));
            }
        }
    }
    lines
}

fn class_files_line(run: &Run, name: Text, files: &[FileId]) -> String {
    pair(run.texts.get(name), |line| {
        line.open(Kind::List);
        for file in files {
            line.item();
            line.text(run.path(*file));
        }
        line.close(Kind::List);
    })
}

/// The packages by registry, each registry where its first package came.
fn package_roots(run: &Run) -> String {
    let mut registries: Vec<PackageEcosystem> = Vec::new();
    for package in run.packages() {
        if !registries.contains(&package.ecosystem) {
            registries.push(package.ecosystem);
        }
    }
    let of = |registry| run.packages().iter().filter(move |package| package.ecosystem == registry);
    registries.into_iter().map(|registry| pair(registry.text(run.model()), |line| package_list(line, of(registry)))).collect()
}

fn package_list<'p, 'm: 'p>(line: &mut Writer, packages: impl Iterator<Item = &'p Package<'m>>) {
    line.open(Kind::List);
    for package in packages {
        line.item();
        line.open(Kind::Object);
        if package.external {
            line.key("external");
            line.boolean(true);
        }
        line.key("name");
        line.text(package.name);
        line.key("root");
        line.text(&package.root);
        line.close(Kind::Object);
    }
    line.close(Kind::List);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_tables, Given};
    use crate::{build_class_at, files_by_class_name, shared_catalog_inputs};

    fn lines(name: &'static str) -> Vec<String> {
        let mut found = Vec::new();
        let files = [
            ("kits/index.go", r#""classes":[{"name":"Kit","line":1},{"name":"Badge","line":4},{"name":"Kit","line":9}]"#),
            ("kits.go", r#""classes":[{"name":"Badge","line":2}]"#),
        ];
        let fill = |run: &Run, tables: &mut Tables| {
            tables.class_at = build_class_at(run);
            tables.class_files = files_by_class_name(&shared_catalog_inputs(run, &tables.symbols));
        };
        with_tables(Given { files: &files, stated: "" }, fill, |cx| {
            found = table_lines(cx, name).expect("a table").lines().map(String::from).collect();
        });
        found
    }

    #[test]
    fn a_class_is_told_by_its_place() {
        let rows = [r#"["kits/index.go\u0000Kit",{"$at":"0.classes.2"}]"#, r#"["kits/index.go\u0000Badge",{"$at":"0.classes.1"}]"#];
        assert_eq!(lines("classAt"), [&rows[..], &[r#"["kits.go\u0000Badge",{"$at":"1.classes.0"}]"#]].concat());
        let twins = [r#"["kits/index.go\u0000Kit@L1",{"$at":"0.classes.0"}]"#, r#"["kits/index.go\u0000Kit@L9",{"$at":"0.classes.2"}]"#];
        assert_eq!(lines("classAt.twin"), twins, "the class that is alone in its file has no key of its own");
    }

    #[test]
    fn a_name_has_its_files() {
        assert_eq!(lines("classFiles"), [r#"["Kit",["kits/index.go"]]"#, r#"["Badge",["kits/index.go","kits.go"]]"#]);
        assert_eq!(lines("languageOf"), [r#"["kits/index.go","go"]"#, r#"["kits.go","go"]"#]);
    }

    #[test]
    fn a_file_answers_to_its_path() {
        assert_eq!(lines("filePathMap"), [r#"["kits/index.go","kits/index.go"]"#, r#"["kits.go","kits.go"]"#]);
    }

    #[test]
    fn what_is_no_table_has_no_lines() {
        with_tables(
            Given::default(),
            |_, _| (),
            |cx| {
                assert_eq!(table_lines(cx, "packageRoots").as_deref(), Some(""));
                assert_eq!(table_lines(cx, "loopOrder"), None);
            },
        );
    }
}
