//! Types that are written behind their package, their namespace or an alias (`squad.Lineup`, `League.Scouting.Scout`).

use crate::languages::package_scoped;
use crate::lookup::evidence::declared_package_at;
use crate::tables::ClassAt;
use crate::{Cx, Res, Told};
use link_api::Text;
use model::{ClassInfo, FileId, ImportInfo, Language, Str};

/// The files that declare a class of the name, as who asks sees them.
type FilesOf<'a> = &'a dyn Fn(Text) -> Vec<FileId>;

impl<'m> Cx<'_, 'm> {
    /// The one file with the class that a type means which is written through its package or namespace
    /// (`League.Scouting.Scout`): of the files that `files_of` gives for the name, the one whose package is the written
    /// qualifier or ends in it. [`Told::Nothing`] where the qualifier is no namespace of the project, no class around the type
    /// and no alias: a namespace of a library takes no namesake of the project through the bare name. [`Told::Unsaid`] for a
    /// type that is written bare, for a qualifier that may still be a class or an alias, and for a package with several of the
    /// files. `from` is the file that writes the type.
    // port: src/core/symbol-linker.ts#packageQualifiedFile@11389a55d1d2
    pub(super) fn package_qualified_file(self, written: &str, name: Text, files_of: FilesOf, from: FileId) -> Res<Told<FileId>> {
        let (run, model) = (self.run, self.run.model());
        if !written.contains('.') {
            return Ok(Told::Unsaid);
        }
        let Some(qualifier) = qualifiers_of(written, run.texts.get(name)).next() else { return Ok(Told::Unsaid) };
        let files = files_of(name);
        let home = files.first().map(|file| run.language_of(*file));
        let package = |file: FileId| {
            let line = || run.analysis(file).classes.of(model).iter().find(|class| run.class_name(class) == name).map(|class| class.line);
            declared_package_at(run, run.analysis(file), line)
        };
        let at_home = files.iter().filter(|file| Some(run.language_of(**file)) == home).map(|file| (*file, package(*file)));
        let packages: Vec<(FileId, &str)> = at_home.filter(|(_, package)| !package.is_empty()).collect();
        let source = run.analysis(from);
        // Where types are in nested packages, the head of the qualifier is looked up as the compiler does it: a namespace of the
        // name in those around the file, the innermost first (`Model.Club` in `namespace League` is `League.Model.Club`), then an
        // alias for a package. The class at the top of that package is the one; a package with the name inside another class only
        // names nothing that the bare name may stand for.
        if run.states(source.language, |stated| stated.nested_package_lookup) {
            let in_package = |path: &str| -> Res<Option<Told<FileId>>> {
                let mut hits = packages.iter().filter(|(_, package)| *package == path).map(|(file, _)| *file).peekable();
                if hits.peek().is_none() {
                    return Ok(None);
                }
                for file in hits {
                    if self.top_level_class(file, name)? {
                        return Ok(Some(Told::Is(file)));
                    }
                }
                Ok(Some(Told::Nothing))
            };
            let mut around = source.package_name(model).map_or("", |package| run.text(package));
            while !around.is_empty() {
                if let Some(said) = in_package(&[around, ".", qualifier].concat())? {
                    return Ok(said);
                }
                around = around.rsplit_once('.').map_or("", |(around, _)| around);
            }
            let head = qualifier.split('.').next().unwrap_or_default();
            let alias = source.type_aliases(model).iter().flat_map(|aliases| aliases.of(model)).find(|alias| run.text(alias.name) == head);
            if let Some(alias) = alias {
                if let Some(said) = in_package(&[run.text(alias.r#type), &qualifier[head.len()..]].concat())? {
                    return Ok(said);
                }
            }
        }
        let ends = |package: &str| package.strip_suffix(qualifier).is_some_and(|around| around.is_empty() || around.ends_with('.'));
        let mut named = packages.iter().filter(|(_, package)| ends(package));
        Ok(match (named.next(), named.next()) {
            (Some((file, _)), None) => Told::Is(*file),
            (None, _) if !self.may_be_nested_or_alias(qualifier, name, files_of, from) => Told::Nothing,
            _ => Told::Unsaid,
        })
    }

    /// Whether the qualifier may still be a class around the type or an alias of an import, so that the rules of the bare name
    /// hold.
    // port: src/core/symbol-linker.ts#qualifierMayBeNestedOrAlias@7920710dbc05
    fn may_be_nested_or_alias(self, qualifier: &str, name: Text, files_of: FilesOf, from: FileId) -> bool {
        let (run, model) = (self.run, self.run.model());
        let written = [qualifier, ".", run.texts.get(name)].concat();
        let owner = qualifier.rsplit('.').next().unwrap_or_default();
        let nested = |file: FileId| {
            let around = |class: &ClassInfo, outer: &ClassInfo| !std::ptr::eq(outer, class) && outer.line <= class.line && class.end_line <= outer.end_line;
            let classes = run.analysis(file).classes.of(model);
            let outers = || classes.iter().filter(|class| run.texts.get(run.class_name(class)) == owner);
            self.nested_class_by_path(file, &written).is_some()
                || outers().any(|outer| classes.iter().any(|class| run.class_name(class) == name && around(class, outer)))
        };
        let asked = [run.texts.find(qualifier), run.texts.find(owner), Some(name)];
        if asked.into_iter().flatten().any(|name| files_of(name).into_iter().any(nested)) {
            return true;
        }
        let source = run.analysis(from);
        let is_alias = |name: Str| [qualifier, &written].contains(&run.text(name));
        source.type_aliases(model).is_some_and(|aliases| aliases.of(model).iter().any(|alias| is_alias(alias.name)))
            || asked[0].is_some_and(|qualifier| run.imports_of(from).iter().any(|import| self.own_value(import.aliases(model), qualifier).is_some()))
    }

    /// The files with a type that is written through the package an import binds (`*squadRepo.Repository`, `[]league.Club`),
    /// where a package is the scope: those of that package, whatever namesake another one has, and never of the package of
    /// `consumer` itself. `None` where the type is written otherwise, where no import binds the qualifier, or where the folder of
    /// the import has no such type: the rules of the bare name decide. Test files only where no other file declares it.
    // port: src/core/symbol-linker.ts#packageQualifiedType@aef0508ffcc6
    pub(super) fn package_qualified_type(self, consumer: FileId, written: &str, name: Text, class_at: &ClassAt) -> Res<Option<Vec<FileId>>> {
        let run = self.run;
        if !package_scoped(run, run.language_of(consumer)) || !written.contains('.') {
            return Ok(None);
        }
        let qualifier = qualifiers_of(written, run.texts.get(name)).find(|qualifier| !qualifier.contains('.'));
        let Some(qualifier) = qualifier.and_then(|qualifier| run.texts.find(qualifier)) else { return Ok(None) };
        let binds = |import: &&ImportInfo| !import.is_type && run.specifiers(import).has(qualifier);
        let Some(import) = run.imports_of(consumer).iter().find(binds) else { return Ok(None) };
        let Told::Is(folder) = self.tables.import_directory.exact(self, run.text(import.source), consumer)? else { return Ok(None) };
        let folder = if folder == Text::EMPTY { Some(folder) } else { run.texts.find(&[run.texts.get(folder), "/"].concat()) };
        let files = match folder {
            Some(folder) => self.files_by_directory()?.get(folder).map_or(&[][..], Vec::as_slice),
            None => &[],
        };
        let files: Vec<FileId> = files.iter().copied().filter(|file| *file != consumer && class_at.has(*file, name)).collect();
        let mut production = Vec::new();
        for file in &files {
            // The patterns are those of the language of `consumer`.
            if !link_shared::is_test_file(run.path(*file), run.language_of(consumer), run) {
                production.push(*file);
            }
        }
        let found = if production.is_empty() { files } else { production };
        Ok((!found.is_empty()).then_some(found))
    }

    /// Whether the class that the look-up by name found for a type written with the path of a namespace (`other::Valve`) is one
    /// that its file keeps to itself in another namespace.
    // port: src/core/symbol-linker.ts#declaredInOtherNamespace@862f0a0a45a4
    pub(super) fn declared_in_other_namespace(
        self,
        class: Option<&ClassInfo>,
        written: &str,
        name: &str,
        language: Language,
        has_class: impl Fn(&str) -> bool,
    ) -> Res<bool> {
        let Some(path) = self.written_type_path(Some(written), name, language)? else { return Ok(false) };
        let Some((qualifier, _)) = path.rsplit_once("::") else { return Ok(false) };
        let lower = |name: &str| name.starts_with(|c: char| c.is_ascii_lowercase() || c == '_');
        if has_class(&path) || !qualifier.split("::").all(lower) {
            return Ok(false);
        }
        let Some(class) = class.filter(|class| class.file_local(self.run.model()).is_some()) else { return Ok(false) };
        let space = self.run.class_namespace(class).map(|space| self.run.texts.get(space));
        let ends = |space: &str| space.strip_suffix(qualifier).is_some_and(|around| around.is_empty() || around.ends_with("::"));
        Ok(!space.is_some_and(ends))
    }
}

/// The path of names in front of each place that writes `name` whole, from left to right: `(?:^|[^\w.])(path)\.name(?![\w.])`
/// in the TypeScript, which takes the first. A path ends where the names and dots before it end, so each place has one.
fn qualifiers_of<'w>(written: &'w str, name: &str) -> impl Iterator<Item = &'w str> {
    let in_path = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.';
    let is_name = |name: &str| !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit());
    let tail = [".", name].concat();
    let mut from = 0;
    std::iter::from_fn(move || loop {
        let at = from + written.get(from..)?.find(&tail)?;
        from = at + 1;
        let path = &written[written[..at].rfind(|c| !in_path(c)).map_or(0, |before| before + written[before..].chars().next().map_or(0, char::len_utf8))..at];
        if !written[at + tail.len()..].starts_with(in_path) && path.split('.').all(is_name) {
            return Some(path);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, fields, list, with_run, Given};

    /// The regular expressions of the TypeScript, whose first match is the first of ours.
    #[test]
    fn a_qualifier_is_what_the_regular_expressions_find() {
        let written = [
            "squad.Lineup",
            "*squad.Lineup",
            "[]league.squad.Lineup",
            "map[string]squad.Lineup",
            "Lineup",
            "a.Lineup.Lineup",
            "a.Lineup.b, c.Lineup",
            "9a.Lineup<b.c.Lineup>",
            ".Lineup",
            "a..Lineup",
            "a.Lineups | b.Lineup_ | c.d.Lineup",
            "é.Lineup | éa.Lineup",
            "squad.Lineup é",
            "a.b.Lineup, c.Lineup",
            "a.1.Lineup",
            "",
        ];
        let name = js_regex::escape("Lineup");
        let path = js_regex::dynamic(&format!(r"(?:^|[^\w.])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.{name}(?![\w.])"), "").unwrap();
        let one = js_regex::dynamic(&format!(r"(?:^|[^\w.])([A-Za-z_]\w*)\.{name}(?![\w.])"), "").unwrap();
        for text in written {
            assert_eq!(qualifiers_of(text, "Lineup").next(), path.first_group(text), "{text}");
            assert_eq!(qualifiers_of(text, "Lineup").find(|path| !path.contains('.')), one.first_group(text), "{text}");
        }
    }

    /// The file that the type means, asked over all files with a class of the name.
    fn qualified<'m>(cx: Cx<'_, 'm>, written: &str, name: &str, from: &str) -> Res<Told<&'m str>> {
        let files_of = |name: Text| -> Vec<FileId> {
            let declares = |file: &&model::FileAnalysis| file.classes.of(cx.run.model()).iter().any(|class| cx.run.class_name(class) == name);
            cx.run.files().iter().filter(declares).map(|file| file.file_path).collect()
        };
        Ok(match cx.package_qualified_file(written, cx.name(name), &files_of, cx.file_of(from))? {
            Told::Is(file) => Told::Is(cx.run.path(file)),
            Told::Nothing => Told::Nothing,
            Told::Unsaid => Told::Unsaid,
        })
    }

    #[test]
    fn a_type_behind_its_package_is_the_class_of_that_package() {
        let scout = || list("classes", &[class("Scout", [2, 5], &[], "")]);
        let nested = list("classes", &[class("Table", [1, 9], &[], ""), class("Entry", [2, 3], &[], "")]);
        let files = [
            ("a.cs", &*fields(&[r#""packageName":"League.Scouting""#, &scout()])),
            ("b.cs", &*fields(&[r#""packageName":"Cup.Kits""#, &scout()])),
            ("c.cs", &*fields(&[r#""packageName":"Away.Kits""#, &scout()])),
            ("d.cs", &*fields(&[r#""packageName":"League""#, &nested])),
            ("e.cs", r#""typeAliases":[{"name":"Other","type":"Car.Parts"}],"imports":[{"source":"x","specifiers":["Lib"],"aliases":{"Lib":"Library"}}]"#),
        ];
        with_run(Given { language: "csharp", files: &files, ..Given::default() }, |cx| {
            let asked = |written, name| qualified(cx, written, name, "e.cs").unwrap();
            assert_eq!([asked("Scouting.Scout", "Scout"), asked("League.Scouting.Scout?", "Scout")], [Told::Is("a.cs"); 2]);
            assert_eq!([asked("Scout", "Scout"), asked("Kits.Scout", "Scout")], [Told::Unsaid; 2]);
            assert_eq!(asked("System.Scout", "Scout"), Told::Nothing);
            // The qualifier is a class around the type, an alias of the file or one of an import.
            assert_eq!([asked("Table.Entry", "Entry"), asked("Other.Scout", "Scout"), asked("Lib.Scout", "Scout")], [Told::Unsaid; 3]);
        });
    }

    #[test]
    fn a_type_written_behind_an_import_is_of_the_folder_it_names() {
        with_run(Given { files: &[("club.go", "")], ..Given::default() }, |cx| {
            let at = ClassAt::default();
            let asked = |written| cx.package_qualified_type(cx.file_of("club.go"), written, cx.name("Lineup"), &at).unwrap();
            assert_eq!([asked("squad.Lineup"), asked("Lineup")], [None, None]);
        });
    }

    #[test]
    fn a_class_that_a_file_keeps_to_itself_is_not_that_of_another_namespace() {
        let classes = [
            class("Valve", [1, 2], &[], r#""fileLocal":true"#),
            class("Pump", [3, 4], &[], r#""fileLocal":true,"namespace":"car::parts""#),
            class("Tap", [5, 6], &[], ""),
        ];
        with_run(Given { language: "cpp", files: &[("a.cc", &list("classes", &classes))], ..Given::default() }, |cx| {
            let classes = cx.run.files()[0].classes.of(cx.run.model());
            let asked = |class: usize, written, name| {
                cx.declared_in_other_namespace(classes.get(class), written, name, Language::Cpp, |name| name == "other::Known").unwrap()
            };
            assert!(asked(0, "other::Valve*", "Valve") && asked(1, "other::Pump", "Pump"));
            assert!(!asked(1, "parts::Pump", "Pump") && !asked(1, "car::parts::Pump", "Pump") && asked(1, "s::Pump", "Pump"));
            // Another file may hold it, a class of the path is known, the path is one of classes, and no path is written.
            assert!(!asked(2, "other::Tap", "Tap") && !asked(0, "other::Known", "Known") && !asked(0, "Other::Valve", "Valve"));
            assert!(!asked(0, "Valve", "Valve") && !asked(9, "other::Valve", "Valve"));
        });
    }
}
