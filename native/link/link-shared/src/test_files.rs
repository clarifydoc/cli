//! What a file is for, by its path (`src/core/test-file-detector.ts`).
//!
//! `/` and `\` both separate folders here. The patterns of the TypeScript that name folders are read off the names between
//! the separators.

use crate::{is_below, language_of_ending, with_slashes};
use link_api::Run;
use model::Language;
use std::borrow::Cow;

/// The folders of Playwright's harness, whose fixtures and page objects drive the app. `playwright` alone is the name of a
/// package in the library's own repository.
const HARNESS_FOLDERS: [&str; 13] =
    ["fixture", "fixtures", "factories", "test", "tests", "spec", "specs", "e2e", "support", "pages", "page-objects", "utils", "helpers"];

/// Whether a folder of the path is one that `is` says yes to, given the name of the folder before it (empty for the first)
/// and its own.
fn has_folder(path: &str, is: impl Fn(&str, &str) -> bool) -> bool {
    let (mut before, mut rest) = ("", path);
    while let Some(end) = rest.find(['/', '\\']) {
        let name = &rest[..end];
        if is(before, name) {
            return true;
        }
        (before, rest) = (name, &rest[end + 1..]);
    }
    false
}

fn is_one_of(name: &str, names: &[&str]) -> bool {
    names.iter().any(|one| name.eq_ignore_ascii_case(one))
}

/// What names a test in every language: a folder of Jest or of a harness that drives a browser, and `club.test.ts`.
// port: src/core/test-file-detector.ts#patternsFor@ff04fb363e7b
fn is_test_by_name(path: &str) -> bool {
    let harness = |before: &str, name: &str| before.eq_ignore_ascii_case("playwright") && is_one_of(name, &HARNESS_FOLDERS);
    if has_folder(path, |before, name| matches!(name, "__tests__" | "__mocks__") || is_one_of(name, &["cypress", "e2e"]) || harness(before, name)) {
        return true;
    }
    let file = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let Some((stem, ending)) = file.rsplit_once('.') else { return false };
    let suffix = stem.len().checked_sub(".test".len()).and_then(|at| stem.get(at..));
    !ending.is_empty() && suffix.is_some_and(|suffix| is_one_of(suffix, &[".test", ".spec"]))
}

fn is_test_folder(_: &str, name: &str) -> bool {
    is_one_of(name, &["test", "tests", "spec", "specs"])
}

fn is_double_folder(_: &str, name: &str) -> bool {
    matches!(name, "mock" | "mocks" | "fake" | "fakes" | "stub" | "stubs" | "__mocks__")
}

fn is_fixture_folder(before: &str, name: &str) -> bool {
    matches!(name, "__fixtures__" | "__mocks__" | "testdata") || name == "fixtures" && matches!(before, "test" | "tests")
}

/// The part of the path that holds folders of the repository: up to the end of the first root of packages or of routes that
/// the language states, and all of it where there is none. A folder below such a root is a part of a package or of an
/// address, whatever its name. The ending says the language where who asks does not.
// port: src/core/test-file-detector.ts#folderRolePrefix@2709afae14f2
fn folder_role_prefix<'p>(path: &'p str, language: Option<Language>, run: &Run) -> Cow<'p, str> {
    let Some(stated) = language.or_else(|| language_of_ending(path, run)).and_then(|language| run.facts_for(language)) else {
        return Cow::Borrowed(path);
    };
    let roots = [stated.package_roots, stated.folder_role_roots].into_iter().flat_map(|roots| roots.unwrap_or_default().ids());
    let mut written = with_slashes(path);
    let end = roots.filter_map(|root| run.pattern(root).exec(&*written, 0).map(|found| found.end())).min();
    match (end, &mut written) {
        (None, _) => Cow::Borrowed(path),
        (Some(end), Cow::Borrowed(path)) => Cow::Borrowed(&path[..end]),
        (Some(end), Cow::Owned(path)) => {
            path.truncate(end);
            written
        }
    }
}

/// Whether the path has such a folder above the roots of the packages and routes. Such a folder is one of the whole path
/// too, and few paths have one, so the roots are asked for last.
fn has_role_folder(path: &str, language: Option<Language>, run: &Run, is: fn(&str, &str) -> bool) -> bool {
    has_folder(path, is) && has_folder(&folder_role_prefix(path, language, run), is)
}

/// Whether a manifest of the run says that the folder of the file holds tests.
// port: src/core/test-file-detector.ts#inProjectTestDirectory@090d9a27f048
fn in_project_test_directory(path: &str, run: &Run) -> bool {
    let folders = run.facts().test_directories;
    if folders.is_empty() {
        return false;
    }
    let path = with_slashes(path);
    folders.iter().any(|folder| is_below(&path, run.text(*folder)))
}

/// Whether the path is that of a test: a unit test, one that puts parts together or one that drives a browser. Without a
/// language only the names count that every language has for one.
// port: src/core/test-file-detector.ts#isTestFile@f0061b50171a
pub fn is_test_file(path: &str, language: impl Into<Option<Language>>, run: &Run) -> bool {
    let language = language.into();
    let patterns = language.and_then(|language| run.facts_for(language)).and_then(|stated| stated.test_file_patterns).unwrap_or_default();
    in_project_test_directory(path, run)
        || is_test_by_name(path)
        || patterns.ids().any(|pattern| run.pattern(pattern).test(path))
        || has_role_folder(path, language, run, is_test_folder)
}

/// Whether the path is that of a test, of a double or of test data: code that production does not reach by its name alone. A
/// story is none of them, whatever folder it is in.
// port: src/core/test-file-detector.ts#isTestSupport@fc9b6fdf84b1
// port: src/core/test-file-detector.ts#pathRole@53041f8cf054
pub fn is_test_support(path: &str, language: Language, run: &Run) -> bool {
    let of_role = |is| has_role_folder(path, Some(language), run, is);
    !is_story(path) && (is_test_file(path, language, run) || of_role(is_double_folder) || of_role(is_fixture_folder))
}

/// A story by its file name (`club.stories.tsx`).
fn is_story(path: &str) -> bool {
    js_regex::js_regex!(r"\.(?:stories|story)\.[^.\\/]+$", "i").test(path)
}

/// Whether the path is that of a test or of a story: code that shows other code, and is no caller in production.
// port: src/core/test-file-detector.ts#isTestOrStory@d8af410d78d2
pub fn is_test_or_story(path: &str, language: Language, run: &Run) -> bool {
    is_story(path) || is_test_file(path, language, run)
}

/// Whether the path is in a folder of test data. A file there has the names of real code by design, so no production code
/// is linked to it for a name; an import that says so still is.
// port: src/core/test-file-detector.ts#inFixtureFolder@7b43f3914be7
pub fn in_fixture_folder(path: &str, language: Option<Language>, run: &Run) -> bool {
    has_role_folder(path, language, run, is_fixture_folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::type_parser::tests::with_stated;

    #[track_caller]
    fn judged(ask: impl Fn(&str) -> bool, yes: &[&str], no: &[&str]) {
        yes.iter().for_each(|path| assert!(ask(path), "{path}"));
        no.iter().for_each(|path| assert!(!ask(path), "{path}"));
    }

    #[test]
    fn a_name_says_in_every_language_that_a_file_is_a_test() {
        with_stated("", "", |run| {
            let folders = [
                "src/__tests__/club.ts",
                "__mocks__/club.ts",
                "a\\Cypress\\club.ts",
                "E2E/club.ts",
                "x/playwright/fixtures/api.ts",
                "Playwright\\Page-Objects\\x.ts",
            ];
            let files = ["src/club.test.ts", "club.Spec.js", ".test.ts", "test/club.ts", "a/Specs/club.ts", "a\\spec\\club.ts"];
            let none = [
                "src/club.ts",
                "__Tests__/a.ts",
                "playwright/src/a.ts",
                "playwright/fixtures.ts",
                "fixtures/a.ts",
                "e2e",
                "club.test.",
                "club.test",
                "clubtest.ts",
                "tést.ts",
                "src/tests",
            ];
            judged(|path| is_test_file(path, Language::Java, run), &[folders, files].concat(), &none);
        });
    }

    #[test]
    fn a_language_adds_patterns_and_the_roots_of_its_packages() {
        let pattern = |source: &str| format!(r#"[{{"source":"{source}","flags":""}}]"#);
        let roots = [pattern("(^|/)src/main/java/"), pattern("(^|/)pages/"), pattern("Test\\\\.java$")];
        let stated = format!(r#","packageRoots":{},"folderRoleRoots":{},"testFilePatterns":{}"#, roots[0], roots[1], roots[2]);
        with_stated(&stated, "", |run| {
            let yes = ["src/ClubTest.java", "test/src/main/java/a/Club.java", "a\\test\\src\\main\\java\\Club.java", "src/test/Club.java"];
            let no = [
                "src/main/java/test/Club.java",
                "pages/test/index.java",
                "a\\src\\main\\java\\test\\Club.java",
                "src/main/java/pages/test/Club.java",
                "pages/x/src/main/java/test/A.java",
            ];
            judged(|path| is_test_file(path, Language::Java, run), &yes, &no);
            judged(|path| in_fixture_folder(path, Some(Language::Java), run), &["testdata/pages/a.java"], &["pages/testdata/a.java"]);
        });
    }

    #[test]
    fn a_story_is_told_by_its_name() {
        with_stated("", "", |run| {
            let stories = ["src/Club.stories.tsx", "Club.STORY.vue", "a/b.story.mjs"];
            let none = ["stories/Club.tsx", "Club.stories", "stories.ts", "src/Club.tsx"];
            judged(is_story, &stories, &none);
            judged(|path| is_test_or_story(path, Language::Java, run), &[&stories[..], &["src/club.test.ts"]].concat(), &none);
        });
    }

    #[test]
    fn doubles_and_test_data_support_tests_and_a_story_does_not() {
        with_stated("", "", |run| {
            let data = ["test/fixtures/a.java", "x\\tests\\fixtures\\a.java", "__fixtures__/a.java", "__mocks__/a.java", "go/testdata/a.java"];
            let doubles = ["mock/a.java", "x/fakes/a.java", "stubs/a.java", "test/a.java"];
            judged(|path| in_fixture_folder(path, None, run), &data, &["fixtures/a.java", "Test/fixtures/a.java", "testdata", "mocks/a.java"]);
            judged(
                |path| is_test_support(path, Language::Java, run),
                &[&data[..], &doubles[..]].concat(),
                &["src/a.java", "Mocks/a.java", "test/club.stories.tsx", "mocks/Club.STORY.vue", "examples/a.java"],
            );
        });
    }
}
