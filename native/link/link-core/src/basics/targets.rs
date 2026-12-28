//! Which file a rule may reach by the name of a thing alone.

use super::names::after_last;
use crate::languages::family_of;
use crate::{ByFamily, ClassEntry, Cx, Entry, Res};
use js_regex::js_regex;
use link_api::Text;
use link_shared::{family_name, in_fixture_folder, language_of_ending, with_slashes};
use model::{FileId, Language};

impl Cx<'_, '_> {
    /// The language that the name of the file says: the name itself, its ending, or its ending below a folder that a
    /// language claims it in. A file can be read in another one, which its first line names.
    // port: src/parsers/language-map.ts#getLanguageForFile@a0ae62145bd8
    pub(crate) fn language_for_file(self, file: FileId) -> Res<Option<Language>> {
        Ok(*self.caches.basics.named_languages.of(self.run, file, || self.language_of_name(self.run.path(file))))
    }

    fn language_of_name(self, path: &str) -> Option<Language> {
        let (run, model) = (self.run, self.run.model());
        let path = with_slashes(path);
        let base = after_last(&path, "/").to_lowercase();
        let named = run.shared_facts().language_of_named_file.rows(model).iter().find(|row| run.text(row.key) == base);
        if let Some(row) = named {
            return Some(row.value);
        }
        language_of_ending(&path, run).or_else(|| {
            let ending = path[path.rfind('.')?..].to_lowercase();
            let below = |folder: &str| path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/')) || path.contains(&format!("/{folder}/"));
            let rules = run.shared_facts().path_scoped_extensions.of(model);
            rules.iter().find(|rule| run.text(rule.extension) == ending && below(run.text(rule.under))).map(|rule| rule.language)
        })
    }

    /// Whether a rule may take the entry for the name alone: the only one of the project that has it, in another file of the
    /// caller's family and sub-project. No code reaches into test data or into a test so, unless it is of one itself.
    ///
    /// `allow_cross_project` lets a name of another sub-project count: parts of one system name each other's types.
    // port: src/core/symbol-linker.ts#isSafeHeuristicTarget@36790b53adc3
    pub(crate) fn is_safe_heuristic_target(self, entry: Entry, from: FileId, project: Text, allow_cross_project: bool) -> Res<bool> {
        let run = self.run;
        let Some(file) = entry.file else { return Ok(false) };
        if entry.count != 1 || file == from || !(allow_cross_project || entry.project == project) {
            return Ok(false);
        }
        let [source, target] = [from, file].map(|file| self.language_for_file(file).map(|language| (file, language)));
        let (source, target) = (source?, target?);
        let family = |(file, language): (FileId, Option<Language>)| match language {
            Some(language) => family_of(run, language),
            None => family_name(run, file).unwrap_or(Text::EMPTY),
        };
        if family(source) == Text::EMPTY || family(source) != family(target) {
            return Ok(false);
        }
        let holds_test_data = |file: FileId| in_fixture_folder(run.path(file), None, run);
        if holds_test_data(file) && !holds_test_data(from) {
            return Ok(false);
        }
        let is_test = |(file, language): (FileId, Option<Language>)| {
            if language == Some(run.language_of(file)) {
                self.is_test_file(file)
            } else {
                link_shared::is_test_file(run.path(file), language, run)
            }
        };
        Ok(!is_test(target) || is_test(source))
    }

    /// What the catalog says of the name for the family of the file: a class of another family is none of the name.
    // port: src/core/symbol-linker.ts#classEntryFor@15fa768b6a62
    pub(crate) fn class_entry_for(self, entry: Option<&ByFamily<ClassEntry>>, file: FileId, language: Option<Language>) -> Res<Option<ClassEntry>> {
        self.entry_of_family(entry, file, language)
    }

    /// The entry of a name for a file of the language's family (`classEntryFor`, `leafEntryFor`).
    pub(crate) fn entry_of_family<T: Copy>(self, entry: Option<&ByFamily<T>>, file: FileId, language: Option<Language>) -> Res<Option<T>> {
        let run = self.run;
        let Some(entry) = entry else { return Ok(None) };
        if entry.families.is_empty() {
            return Ok(Some(entry.all));
        }
        let language = language.map_or_else(|| self.language_for_file(file), |language| Ok(Some(language)))?;
        let family = language.map(|language| family_of(run, language)).or_else(|| family_name(run, file));
        match family.filter(|family| *family != Text::EMPTY) {
            None => Ok(Some(entry.all)),
            Some(family) => Ok(entry.family(family).copied()),
        }
    }

    /// Whether the file has the name of the class: by its own name, or by the end of its path where the class names the
    /// folders too (`league/table.go` for `League_Table`). Letters and digits alone count, and no case.
    // port: src/core/symbol-linker.ts#fileNamedAfter@e4a63b8ba818
    pub(crate) fn file_named_after(self, file: FileId, class: Text) -> Res<bool> {
        let run = self.run;
        Ok(self.caches.basics.named_after.get_or((class, file), || is_named(run.path(file), run.texts.get(class))))
    }
}

/// Whether the end of the path spells the name, a whole folder at a time.
fn is_named(path: &str, name: &str) -> bool {
    let units = |text: &str| text.encode_utf16().count();
    let name = letters_and_digits(name);
    let stem = path.rfind('.').filter(|dot| *dot + 1 < path.len() && !path[*dot..].contains('/')).map_or(path, |dot| &path[..dot]);
    let mut tail = String::new();
    for folder in stem.rsplit('/') {
        if units(&tail) >= units(&name) {
            break;
        }
        tail.insert_str(0, &letters_and_digits(folder));
    }
    !tail.is_empty() && tail == name
}

fn letters_and_digits(text: &str) -> String {
    if text.is_ascii() {
        return text.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect();
    }
    js_regex!(r"[^\p{L}\p{N}]+", "gu").replace(text, "").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_shared, Given};

    const SHARED: &str = r#""languageOfExtension":{".go":"go",".kt":"kotlin"},"languageOfNamedFile":{"routes":"scala"},"pathScopedExtensions":[{"language":"kotlin","extension":".md","under":"pages"}],"familyOfExtension":{"kit":"garage","go":"go"}"#;

    fn over(paths: &[&str], ask: impl FnOnce(Cx)) {
        let files: Vec<(&str, &str)> = paths.iter().map(|path| (*path, "")).collect();
        with_shared(SHARED, Given { files: &files, ..Given::default() }, |_, _| (), ask);
    }

    #[test]
    fn a_file_has_the_language_of_its_name() {
        let paths = ["conf/ROUTES", "a.b/Club.GO", "pages/club.md", "docs/pages/x/club.md", "docs/club.md", "mypages/club.md", "Makefile", "routes.go"];
        over(&paths, |cx| {
            let named = paths.map(|path| cx.language_for_file(cx.file_of(path)).unwrap());
            let below = Some(Language::Kotlin);
            assert_eq!(named, [Some(Language::Scala), Some(Language::Go), below, below, None, None, None, Some(Language::Go)]);
        });
    }

    #[test]
    fn a_name_alone_reaches_the_one_definition_of_the_family_and_the_sub_project() {
        let paths = [
            "a.go",
            "b.go",
            "c.kt",
            "d.kit",
            "e.kit",
            "tests/e.kit",
            "f.none",
            "g_test/__tests__/a.go",
            "tests/fixtures/a.go",
            "__tests__/b.go",
            "testdata/b.go",
        ];
        over(&paths, |cx| {
            let safe = |from: &str, file: &str, count, project: &str, across| {
                let entry = Entry { file: Some(cx.file_of(file)), project: cx.name(project), count };
                cx.is_safe_heuristic_target(entry, cx.file_of(from), cx.name("club"), across)
            };
            assert_eq!(safe("a.go", "b.go", 1, "club", false), Ok(true));
            let others = [safe("a.go", "b.go", 2, "club", false), safe("a.go", "a.go", 1, "club", false), safe("a.go", "b.go", 1, "league", false)];
            assert_eq!(others, [Ok(false); 3]);
            assert_eq!(safe("a.go", "b.go", 1, "league", true), Ok(true));
            assert_eq!([safe("a.go", "c.kt", 1, "club", false), safe("f.none", "f.none", 1, "club", false)], [Ok(false); 2]);
            // Production code reaches neither a test nor test data. Each of them reaches the other.
            assert_eq!(["g_test/__tests__/a.go", "tests/fixtures/a.go", "testdata/b.go"].map(|file| safe("a.go", file, 1, "club", false)), [Ok(false); 3]);
            assert_eq!(safe("__tests__/b.go", "g_test/__tests__/a.go", 1, "club", false), Ok(true));
            assert_eq!(safe("testdata/b.go", "tests/fixtures/a.go", 1, "club", false), Ok(false));
            // A file of a family that no language of the run reads is a test by the names that all languages have.
            assert_eq!([safe("d.kit", "e.kit", 1, "club", false), safe("d.kit", "tests/e.kit", 1, "club", false)], [Ok(true), Ok(false)]);
            let nowhere = Entry { file: None, project: cx.name("club"), count: 1 };
            assert_eq!(cx.is_safe_heuristic_target(nowhere, cx.file_of("a.go"), cx.name("club"), false), Ok(false));
        });
    }

    #[test]
    fn a_class_entry_is_that_of_the_family() {
        over(&["a.go", "c.kt", "d.kit", "f.none"], |cx| {
            let entry = |file| ClassEntry { file: cx.file_of(file), project: Text::EMPTY, line: 1, constructor: None, count: 1, parts_apart: false };
            let families = vec![(cx.name("go"), entry("a.go")), (cx.name("garage"), entry("d.kit"))];
            let (all, several) = (ByFamily { all: entry("c.kt"), families: vec![] }, ByFamily { all: entry("c.kt"), families });
            let of = |held, file, language| cx.class_entry_for(held, cx.file_of(file), language).unwrap().map(|entry| cx.run.path(entry.file));
            assert_eq!([of(None, "a.go", None), of(Some(&all), "a.go", None)], [None, Some("c.kt")]);
            let asked = [("a.go", None), ("c.kt", None), ("d.kit", None), ("f.none", None), ("c.kt", Some(Language::Go))];
            let found = asked.map(|(file, language)| of(Some(&several), file, language));
            assert_eq!(found, [Some("a.go"), None, Some("d.kit"), Some("c.kt"), Some("a.go")]);
        });
    }

    #[test]
    fn a_file_is_named_after_a_class_by_the_end_of_its_path() {
        over(&["league/table.go"], |cx| {
            let table = cx.file_of("league/table.go");
            assert_eq!(["League_Table", "Table", "Cup"].map(|class| cx.file_named_after(table, cx.name(class))), [Ok(true), Ok(true), Ok(false)]);
        });
        let named = [
            ("lab_test.rb", "LabTest"),
            ("league/club.ex", "League.Club"),
            ("a/Ärger-1.go", "ÄRGER1"),
            ("x/.club", "Club"),
            ("a/club.", "Club"),
            ("🏆/cup.go", "Cup"),
        ];
        assert_eq!(named.map(|(path, class)| is_named(path, class)), [true, true, true, false, true, true]);
        let others = [("table - Copy.php", "Table"), ("league/table.php", "gue.Table"), ("a.go", ""), ("league.b/table", "League_Table")];
        assert_eq!(others.map(|(path, class)| is_named(path, class)), [false; 4]);
    }

    #[test]
    fn letters_and_digits_of_every_script_stay() {
        assert_eq!(["League_Table-2", "Ärger №5 · Ⅷ", "Кубок!"].map(letters_and_digits), ["leaguetable2", "ärger5ⅷ", "кубок"]);
    }
}
