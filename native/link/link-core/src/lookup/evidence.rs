//! Classes looked up by their namespace, and the package a declaration belongs to (`src/core/class-evidence.ts`).

use crate::Cx;
use link_api::{Run, Text};
use model::{FileAnalysis, FileId};

/// The full name, in lower case, of the class that `written` means at the line of the file: as it is written behind a
/// leading separator, else through the import that binds its first part, else in the namespace of the file. In a file with
/// several namespaces it is the one of the class around the line.
// port: src/core/class-evidence.ts#evidenceFullName@341d10b4d461
pub(crate) fn evidence_full_name(run: &Run, file: &FileAnalysis, separator: &str, written: &str, line: u32) -> String {
    if let Some(whole) = written.strip_prefix(separator) {
        return whole.to_lowercase();
    }
    let model = run.model();
    let (first, rest) = written.split_once(separator).map_or((written, None), |(first, rest)| (first, Some(rest)));
    let binds = |name: Text| file.imports.of(model).iter().find(|import| import.is_type && run.specifiers(import).has(name));
    if let Some(import) = run.texts.find(first).and_then(binds) {
        let source = run.text(import.source);
        return rest.map_or_else(|| source.to_lowercase(), |rest| [source, separator, rest].concat().to_lowercase());
    }
    let classes = file.classes.of(model);
    let several = classes.iter().any(|class| run.class_namespace(class).and_then(Text::said).is_some());
    let around = classes.iter().filter(|_| several).find(|class| class.line <= line && line <= class.end_line);
    let namespace = around.map_or(file.declared_namespace.map(Text::from), |class| run.class_namespace(class));
    match namespace.and_then(Text::said) {
        Some(namespace) => [run.texts.get(namespace), separator, written].concat().to_lowercase(),
        None => written.to_lowercase(),
    }
}

/// Whether the file declares a class of the simple name, in lower case, whose namespace makes `full` of it
/// ([`evidence_full_name`]). A file that states no namespace of a class of the name has that of the file.
// port: src/core/class-evidence.ts#declaresEvidenceName@dcfd92df8fb1
pub(super) fn declares_evidence_name(run: &Run, file: &FileAnalysis, separator: &str, simple: &str, full: &str) -> bool {
    let is_full = |namespace: Option<Text>| match namespace.and_then(Text::said) {
        Some(namespace) => [run.texts.get(namespace), separator, simple].concat().to_lowercase() == full,
        None => simple.to_lowercase() == full,
    };
    let classes = file.classes.of(run.model());
    let several = classes.iter().any(|class| run.class_namespace(class).and_then(Text::said).is_some());
    let mut named = classes.iter().filter(|class| several && run.texts.get(run.class_name(class)).to_lowercase() == simple).peekable();
    if named.peek().is_none() {
        return is_full(file.declared_namespace.map(Text::from));
    }
    named.any(|class| is_full(run.class_namespace(class)))
}

/// The package of the declaration on the line: of the innermost package block that holds it, else of the file. Empty for
/// none.
// port: src/core/class-evidence.ts#packageAt@b898985946ad
pub(crate) fn package_at<'m>(run: &Run<'m>, file: &FileAnalysis, line: Option<u32>) -> &'m str {
    let blocks = file.package_blocks(run.model()).unwrap_or_default().of(run.model());
    let holding = blocks.iter().filter(|block| line.is_some_and(|line| block.line <= line && line <= block.end_line));
    // Of blocks that begin on one line it is the last one.
    let innermost = holding.max_by_key(|block| block.line);
    innermost.map(|block| block.name).or(file.package_name(run.model())).map_or("", |name| run.text(name))
}

/// The package or the namespace of a declaration, empty for none. `line` is asked only in a file with several.
// port: src/core/class-evidence.ts#declaredPackageAt@a55ea0f64f04
pub(crate) fn declared_package_at<'m>(run: &Run<'m>, file: &FileAnalysis, line: impl FnOnce() -> Option<u32>) -> &'m str {
    let model = run.model();
    if file.package_blocks(model).is_some() {
        return package_at(run, file, line());
    }
    file.package_name(model).or(file.declared_namespace).map_or("", |name| run.text(name))
}

impl<'m> Cx<'_, 'm> {
    /// The package or the namespace of the first class of the name in the file, empty for none.
    pub(crate) fn package_of_class(self, file: FileId, name: Text) -> &'m str {
        declared_package_at(self.run, self.run.analysis(file), || self.first_class(file, name).map(|class| class.line))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    #[test]
    fn a_written_name_is_read_against_its_imports_and_its_namespace() {
        let files = r#"[{"filePath":"cup.php","language":"php","declaredNamespace":"Cup","imports":[{"source":"League\\Model","specifiers":["Model"],"isType":true},{"source":"run","specifiers":["Kit"]}]},
            {"filePath":"two.php","language":"php","declaredNamespace":"Cup","classes":[{"name":"Home","namespace":"Cup\\Home","line":2,"endLine":9},{"name":"Bare","line":12,"endLine":14}]},
            {"filePath":"none.php","language":"php"}]"#;
        with_facts(files, NO_FACTS, |run| {
            let name = |path: &str, written: &str, line| evidence_full_name(run, run.analysis(run.file(path).unwrap()), "\\", written, line);
            assert_eq!(name("cup.php", "\\League\\Club", 0), "league\\club");
            assert_eq!(name("cup.php", "Model\\Club", 0), "league\\model\\club");
            assert_eq!(name("cup.php", "Model", 0), "league\\model");
            assert_eq!(name("cup.php", "Kit\\Club", 0), "cup\\kit\\club");
            assert_eq!([4, 13, 20].map(|line| name("two.php", "Club", line)), ["cup\\home\\club", "club", "cup\\club"]);
            assert_eq!(name("none.php", "Club", 0), "club");
        });
    }

    #[test]
    fn a_file_declares_a_name_by_the_namespace_of_its_class_else_by_its_own() {
        let files = r#"[{"filePath":"one.php","language":"php","declaredNamespace":"Cup","classes":[{"name":"Club"}]},
            {"filePath":"two.php","language":"php","declaredNamespace":"Cup","classes":[{"name":"Club","namespace":"Home"},{"name":"CLUB"}]},
            {"filePath":"bare.php","language":"php"}]"#;
        with_facts(files, NO_FACTS, |run| {
            let declares = |path: &str, simple: &str, full: &str| declares_evidence_name(run, run.analysis(run.file(path).unwrap()), "\\", simple, full);
            assert_eq!([declares("one.php", "club", "cup\\club"), declares("one.php", "club", "club")], [true, false]);
            assert_eq!(["home\\club", "club", "cup\\club"].map(|full| declares("two.php", "club", full)), [true, true, false]);
            assert!(declares("two.php", "kit", "cup\\kit"), "no class of the name, so the namespace of the file stands");
            assert!(declares("bare.php", "club", "club"));
        });
    }

    #[test]
    fn a_declaration_belongs_to_the_innermost_package_around_it() {
        let files = r#"[{"filePath":"cup.scala","language":"scala","packageName":"cup","packageBlocks":[{"name":"cup.home","line":2,"endLine":20},{"name":"cup.home.kit","line":5,"endLine":9},{"name":"cup.away","line":5,"endLine":5}]},
            {"filePath":"a.cs","language":"csharp","declaredNamespace":"League"},{"filePath":"none.go","language":"go"}]"#;
        with_facts(files, NO_FACTS, |run| {
            let file = |path: &str| run.analysis(run.file(path).unwrap());
            let at = |line| package_at(run, file("cup.scala"), line);
            assert_eq!([Some(1), Some(3), Some(5), Some(7), None].map(at), ["cup", "cup.home", "cup.away", "cup.home.kit", "cup"]);
            assert_eq!(declared_package_at(run, file("cup.scala"), || Some(3)), "cup.home");
            assert_eq!([package_at(run, file("a.cs"), None), declared_package_at(run, file("a.cs"), || unreachable!())], ["", "League"]);
            assert_eq!(declared_package_at(run, file("none.go"), || unreachable!()), "");
        });
    }
}
