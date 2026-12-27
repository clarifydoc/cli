//! The questions of this part on files of a few lines. An import names the file of its path.

mod aliases;
mod bindings;
mod fields;
mod initializer;
mod qualified;
mod scope;
mod scoped;
mod types;

use crate::tests::{fields, import, imports, Given, BY_PATH, PATH_HOOKS};
use crate::{Cx, Place, Point, Res, Stop, Told, TypeRef};
use link_api::{Hooks, ImportedDirectory, Run};

/// Asks about files of a language that states this and that an import names the file.
fn with<T>(stated: &str, files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
    let stated = fields(&[BY_PATH, stated]);
    crate::tests::with_run(Given { language: "java", hooks: &PATH_HOOKS, stated: &stated, files, ..Given::default() }, ask)
}

/// A package is the directory of its path.
static BY_FOLDER: Hooks = Hooks {
    package_directory: Some(|_, source, _, _| if source == "std" { ImportedDirectory::Outside } else { ImportedDirectory::At(source.to_string()) }),
    ..Hooks::NONE
};

/// Asks about files of a language where an import binds the package of a folder.
fn with_packages<T>(files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
    let stated = r#""importsNameDirectories":true,"directoryScope":true,"typesSpanFiles":true,"typePartsInDirectory":true,"packageEcosystems":["go"],
        "testFilePatterns":[{"source":"_test\\.go$","flags":""}],"has":{"packageDirectory":true}"#;
    crate::tests::with_run(Given { hooks: &BY_FOLDER, stated, files, ..Given::default() }, ask)
}

fn importing_names(sources: &[&str]) -> String {
    imports(&sources.iter().map(|source| import(source, &format!(r#""specifiers":["{source}"]"#))).collect::<Vec<_>>())
}

/// A list of classes of these names, two lines each.
fn classes(names: &[&str]) -> String {
    let rows = names.iter().zip(1..).map(|(name, at)| crate::tests::class(name, [2 * at - 1, 2 * at], &[], ""));
    crate::tests::classes(&rows.collect::<Vec<_>>())
}

fn alias(name: &str, target: &str) -> String {
    format!(r#""typeAliases":[{{"name":"{name}","type":"{target}","line":1}}]"#)
}

fn shown(run: &Run, class: TypeRef) -> String {
    format!("{} {}", run.path(class.file), run.texts.get(class.name))
}

fn told(run: &Run, class: Told<TypeRef>) -> String {
    match class {
        Told::Is(class) => shown(run, class),
        Told::Nothing => "nothing".to_string(),
        Told::Unsaid => "unsaid".to_string(),
    }
}

/// Sets the line of the row that is asked for.
fn at_line(cx: Cx, path: &str, line: u32) {
    let at = crate::calls::CallAt { file: cx.file_of(path), symbol: cx.name("play"), line, column: None };
    cx.caches.calls.call_at.set(Some(at));
}

/// The function `symbol` of `user.x`, in the class before its last dot.
fn place(cx: Cx, symbol: &str) -> Place {
    let consumer = symbol.rsplit_once('.').map_or("", |(class, _)| class);
    Place { file: cx.file_of("user.x"), symbol: cx.name(symbol), consumer: cx.name(consumer) }
}

/// The type of a point behind its file, or why there is none.
fn typed(cx: Cx, point: Res<Option<Point>>) -> String {
    match point {
        Ok(Some(point)) => format!("{} {}", point.type_file.map_or("-", |file| cx.run.path(file)), cx.run.texts.get(point.type_name)),
        Ok(None) => "nothing".to_string(),
        Err(Stop::Outside((_, line))) => format!("stops at {line}"),
        Err(other) => format!("{other:?}"),
    }
}

/// A local, a parameter, a property or a variable of a file; `more` holds a type, a line and the like.
fn named(name: &str, more: &str) -> String {
    crate::tests::object(&[&format!(r#""name":"{name}""#), more])
}

fn of_type(name: &str, written: &str) -> String {
    named(name, &format!(r#""type":"{written}""#))
}
