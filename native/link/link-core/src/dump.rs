//! The tables as text, line for line as `src/core/linker-tables.ts` writes them: for the comparison with the TypeScript,
//! never for a run.
//!
//! Each part of the linker tells its own tables and answers its own questions, in a file here: `lines` and `answer` of a
//! part give `None` for a name that is not theirs. A memo is the table `memo.<name>` of the part that holds it.

mod catalogs;
mod contracts;
mod flow;
pub(crate) mod lines;
mod links;
mod members;
mod packages;
mod questions;
mod symbols;
mod type_files;

pub use questions::{question, site, Answer, Arg, Params, Question};

use crate::context::Told;
use crate::tables::Held;
use crate::{Cx, Res};
use lines::{class_at, files_by_text, in_file, list, pair, Record};
use link_api::{Package, Run, Text};
use model::{ClassInfo, FileId, Id, Key, PackageEcosystem};
use symbols::{several_lines, symbol_lines};

/// The lines of a table that TypeScript has not for this input, which is no table without rows.
const NO_TABLE: &str = "null";

/// The table under the name a recording gives it (`classAt.twin`), `None` where there is no such one here.
// port: src/core/linker-tables.ts#tableLines@232f1b6a75af
pub fn table_lines(cx: Cx, name: &str) -> Option<String> {
    let Cx { run, tables, .. } = cx;
    Some(match name {
        "classAt" => tables.class_at.own.rows().iter().map(|((file, key), class)| class_line(run, *file, *key, *class)).collect(),
        "classAt.twin" => tables.class_at.twin().rows().iter().map(|((file, key), class)| class_line(run, *file, *key, *class)).collect(),
        "classFiles" => files_by_text(run, &tables.class_files.0),
        "filePathMap" => cx.paths.rows().map(|(name, file)| pair(name, |line| line.text(run.path(file)))).collect(),
        "languageOf" => run.files().iter().map(|file| pair(run.path(file.file_path), |line| line.text(file.language.text(run.model())))).collect(),
        "packageRoots" => package_roots(run),
        "symbolIndex" => symbol_lines(run, &tables.symbols, Held::Name),
        "symbolIndex.nestedClasses" => symbol_lines(run, &tables.symbols, Held::NestedClass),
        "symbolIndex.qualified" => symbol_lines(run, &tables.symbols, Held::Path),
        "symbolIndex.several" => several_lines(run, &tables.symbols),
        "symbolIndex.twin" => symbol_lines(run, &tables.symbols, Held::Twin),
        _ => return PARTS.iter().find_map(|lines| lines(cx, name)),
    })
}

const PARTS: [fn(Cx, &str) -> Option<String>; 5] = [packages::lines, catalogs::lines, contracts::lines, members::lines, flow::lines];

/// The answer to a question that no table shows, as JSON or `undefined`; `None` where there is no such question here.
pub fn answer(cx: Cx, question: &str, asked: &[Option<&str>]) -> Option<Res<String>> {
    let asked = Asked { run: cx.run, values: asked };
    packages::answer(cx, question, asked)
        .or_else(|| catalogs::answer(cx, question, asked))
        .or_else(|| contracts::answer(cx, question, asked))
        .or_else(|| type_files::answer(cx, question, asked))
}

/// A class is told by its place in the input.
fn class_line(run: &Run, file: FileId, key: Text, class: Id<ClassInfo>) -> String {
    pair(&in_file(run, file, key), |line| class_at(run, line, file, class))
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
    let record = |package: &Package| {
        let record = Record::new(run).flag("external", package.external);
        record.with("name", |line| line.text(package.name)).with("root", |line| line.text(&package.root))
    };
    let line = |registry: PackageEcosystem| pair(registry.text(run.model()), |line| list(line, of(registry), |line, package| record(package).write(line)));
    registries.into_iter().map(line).collect()
}

/// What a question is asked about: paths and names are texts, numbers are written in digits, `None` is no value.
#[derive(Clone, Copy)]
struct Asked<'a, 'r, 'm> {
    run: &'r Run<'m>,
    values: &'a [Option<&'a str>],
}

impl<'a> Asked<'a, '_, '_> {
    fn text_or_none(self, at: usize) -> Option<&'a str> {
        self.values.get(at).copied().flatten()
    }

    fn text(self, at: usize) -> &'a str {
        self.text_or_none(at).expect("the question names a text")
    }

    fn file_or_none(self, at: usize) -> Option<FileId> {
        self.text_or_none(at).map(|path| self.run.file(path).expect("the question names a file of the run"))
    }

    fn file(self, at: usize) -> FileId {
        self.file_or_none(at).expect("the question names a file")
    }

    fn number_or_none(self, at: usize) -> Option<u32> {
        self.text_or_none(at).map(|digits| digits.parse().expect("the question names a number"))
    }

    fn number(self, at: usize) -> u32 {
        self.number_or_none(at).expect("the question names a number")
    }
}

/// `null` for what is known to be nothing and `undefined` where nothing is said.
fn told<T>(told: Told<T>, json: impl FnOnce(T) -> String) -> String {
    match told {
        Told::Is(found) => json(found),
        Told::Nothing => or_null(None, json),
        Told::Unsaid => "undefined".to_string(),
    }
}

fn or_null<T>(found: Option<T>, json: impl FnOnce(T) -> String) -> String {
    found.map_or_else(|| "null".to_string(), json)
}

/// The lines of a table that TypeScript makes for some inputs only.
fn made<T>(table: Option<T>, lines: impl FnOnce(T) -> String) -> String {
    table.map_or_else(|| NO_TABLE.to_string(), lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    fn lines(name: &'static str) -> Vec<String> {
        let files = [
            ("kits/index.go", r#""classes":[{"name":"Kit","line":1},{"name":"Badge","line":4},{"name":"Kit","line":9}]"#),
            ("kits.go", r#""classes":[{"name":"Badge","line":2}]"#),
        ];
        with_run(Given { files: &files, ..Given::default() }, |cx| table_lines(cx, name).expect("a table").lines().map(String::from).collect())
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
        with_run(Given::default(), |cx| {
            assert_eq!(table_lines(cx, "packageRoots").as_deref(), Some(""));
            assert_eq!(table_lines(cx, "loopOrder"), None);
        });
    }
}
