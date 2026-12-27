//! The questions of this part on files of a few classes. `club.x` is a file, and an import of `club` leads to it.

mod bases;
mod changes;
mod find;
mod imports;
mod namespaces;
mod nested;
mod paths;

use crate::context::Told;
use crate::tables::TypeRef;
use crate::tests::{with_shared, Given};
use crate::Cx;
use link_api::{Hooks, ImportedFile, Run, Text};
use model::{ClassInfo, FileId, Id};

/// The path in front of the ending that a source leads to: `crate::spare::kit` to `spare/kit`.
fn path_of(source: &str) -> String {
    source.trim_start_matches("crate::").trim_start_matches("./").replace("::", "/")
}

/// A name is a file of its own in the directory of the source, else the source is the file. `std` is a library.
static HOOKS: Hooks = Hooks {
    resolve_import: Some(|_, source, name, cx| {
        let path = path_of(source);
        name.and_then(|name| cx.file(&format!("{path}/{name}.x"))).or_else(|| cx.file(&format!("{path}.x")))
    }),
    imported_file: Some(|_, source, cx| match source {
        "std" => ImportedFile::Outside,
        _ => cx.file(&format!("{}.x", path_of(source))).map_or(ImportedFile::Unknown, ImportedFile::At),
    }),
    // A module is seen in the files of its directory.
    sees_restricted_member: Some(|_, module, from, imports| imports.path(from).starts_with(module)),
    // An import of the kits stays in their directory.
    import_confinement: Some(|_, source, _| source.starts_with("kits/").then(|| "kits".to_string())),
    ..Hooks::NONE
};

/// Two libraries, and the endings of source files.
const SHARED: &str = r#""externalModulePrefixes":["std","vendor"],"sourceExtension":{"source":"\\.(?:x|cs|d\\.[cm]?ts|tsx?)$","flags":""}"#;

/// Asks about files of a language that states this.
fn with<T>(stated: &str, files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
    with_shared(SHARED, Given { language: "java", hooks: &HOOKS, stated, files, ..Given::default() }, |_, _| (), ask)
}

fn classes(rows: &[&str]) -> String {
    format!(r#""classes":[{}]"#, rows.join(","))
}

/// The class `name` that the file of the path declares.
fn at(cx: Cx, path: &str, name: &str) -> TypeRef {
    TypeRef { name: cx.name(name), file: cx.file_of(path) }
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

fn paths<'m>(cx: Cx<'_, 'm>, files: &[FileId]) -> Vec<&'m str> {
    files.iter().map(|file| cx.run.path(*file)).collect()
}

fn lines(cx: Cx, classes: &[Id<ClassInfo>]) -> Vec<u32> {
    classes.iter().map(|class| class.of(cx.run.model()).line).collect()
}

/// The file of the type that a file names.
fn file_for<'m>(cx: Cx<'_, 'm>, name: &str, from: &str) -> Option<&'m str> {
    written_for(cx, name, name, from)
}

/// The same where the file writes another name for it.
fn written_for<'m>(cx: Cx<'_, 'm>, name: &str, written: &str, from: &str) -> Option<&'m str> {
    let from = cx.file_of(from);
    let project = crate::visible::project_of(cx.run, from);
    cx.type_file_for(cx.name(name), from, project, cx.name(written)).unwrap().map(|file| cx.run.path(file))
}
