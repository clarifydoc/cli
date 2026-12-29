//! What the path alone says of a file being test code. `/` and `\` both separate folders here.

/// The folders of Playwright's harness, whose fixtures and page objects drive the app. `playwright` alone is the name of a
/// package in the library's own repository.
const HARNESS_FOLDERS: [&str; 13] =
    ["fixture", "fixtures", "factories", "test", "tests", "spec", "specs", "e2e", "support", "pages", "page-objects", "utils", "helpers"];

/// Whether the path is that of a test, or lies in one of the folders that the project declares test code. What a language
/// adds: `named` says yes to the names of its own tests, and `in_repository` whether a path with a folder of tests has it
/// above the roots of the packages and routes too. Below such a root a folder is a part of a package, whatever its name.
// port: src/core/test-file-detector.ts#isTestFile@f0061b50171a
pub fn is_test_path<'t>(
    path: &str,
    declared: impl IntoIterator<Item = &'t str>,
    named: impl FnOnce(&str) -> bool,
    in_repository: impl FnOnce(&str) -> bool,
) -> bool {
    declared.into_iter().any(|folder| lies_in(path, folder))
        || is_test_by_name(path)
        || named(path)
        || (has_folder(path, is_test_folder) && in_repository(path))
}

/// Whether the path lies in the folder, which is written with `/`.
// port: src/core/test-file-detector.ts#inProjectTestDirectory@090d9a27f048
fn lies_in(path: &str, folder: &str) -> bool {
    let slashed = |byte: u8| if byte == b'\\' { b'/' } else { byte };
    let end = folder.len();
    path.len() > end && path.bytes().map(slashed).zip(folder.bytes()).all(|(own, other)| own == other) && slashed(path.as_bytes()[end]) == b'/'
}

/// Whether a folder of the path is one that `is` says yes to, given the name of the folder before it (empty for the first)
/// and its own.
pub fn has_folder(path: &str, is: impl Fn(&str, &str) -> bool) -> bool {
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

// port: src/core/test-file-detector.ts#FOLDER_TEST_PATTERN@a7ca3d80a600
pub fn is_test_folder(_: &str, name: &str) -> bool {
    is_one_of(name, &["test", "tests", "spec", "specs"])
}

/// What names a test in every language: a folder of Jest or of a harness that drives a browser, and `club.test.ts`.
// port: src/core/test-file-detector.ts#GENERIC_TEST_PATTERNS@c01a9d949a16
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

/// Whether the name is one of these, in whatever case.
fn is_one_of(name: &str, names: &[&str]) -> bool {
    names.iter().any(|one| name.eq_ignore_ascii_case(one))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_test(path: &str, declared: &[&str]) -> bool {
        is_test_path(path, declared.iter().copied(), |_| false, |_| true)
    }

    #[test]
    fn a_path_is_judged_by_its_folders_and_its_name() {
        for path in [
            "test/club.scss",
            "src\\Specs\\club.scss",
            "src/__tests__/club.scss",
            "Cypress/club.scss",
            "playwright/Page-Objects/club.scss",
            "src/club.test.scss",
            "src/.spec.scss",
            "club.SPEC.x",
        ] {
            assert!(is_test(path, &[]), "{path}");
        }
        for path in [
            "src/test",
            "src/tests.scss",
            "src/__TESTS__/club.scss",
            "playwright/league/club.scss",
            "test.scss",
            "a.test/club.scss",
            "club.test.",
            "contest/club.scss",
            "",
        ] {
            assert!(!is_test(path, &[]), "{path}");
        }
    }

    #[test]
    fn a_folder_that_the_run_declares_holds_test_code() {
        let declared = ["stadium/drills"];
        assert!(is_test("stadium/drills/club.scss", &declared) && is_test("stadium\\drills\\club.scss", &declared));
        for path in ["stadium/drills", "stadium/drills2/club.scss", "a/stadium/drills/club.scss"] {
            assert!(!is_test(path, &declared), "{path}");
        }
        assert!(!is_test("stadium\\drills\\club.scss", &["stadium\\drills"]));
    }

    #[test]
    fn a_language_has_names_of_its_own_and_folders_that_are_packages() {
        let of = |path: &str, in_repository: bool| is_test_path(path, [], |path| path.ends_with("_drill.scss"), |_| in_repository);
        assert!(of("src/club_drill.scss", false) && of("test/club.scss", true) && of("cypress/club.scss", false));
        assert!(!of("test/club.scss", false) && !of("src/club.scss", true));
    }
}
