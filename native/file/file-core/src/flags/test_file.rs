//! Whether a file is test code, by its path.

/// The folders below `playwright/` that belong to a test harness. The folder alone can be a package.
const HARNESS: [&str; 13] =
    ["fixture", "fixtures", "factories", "test", "tests", "spec", "specs", "e2e", "support", "pages", "page-objects", "utils", "helpers"];

/// Whether the path is one of a test file as every language names them, or lies in a folder that the run has declared test
/// code. The names a language adds and the roots below which its folders are packages are not asked: whoever has them has to.
// port: src/core/test-file-detector.ts#inProjectTestDirectory@090d9a27f048
// port: src/core/test-file-detector.ts#isTestFile@f0061b50171a
pub fn is_test_file(path: &str, test_directories: &[impl AsRef<str>]) -> bool {
    test_directories.iter().any(|directory| lies_in(path, directory.as_ref())) || in_test_folder(path) || is_test_name(path)
}

fn lies_in(path: &str, directory: &str) -> bool {
    let slashed = |byte: u8| if byte == b'\\' { b'/' } else { byte };
    path.len() > directory.len()
        && path.bytes().map(slashed).zip(directory.bytes()).all(|(own, other)| own == other)
        && slashed(path.as_bytes()[directory.len()]) == b'/'
}

// port: src/core/test-file-detector.ts#GENERIC_TEST_PATTERNS@c01a9d949a16
// port: src/core/test-file-detector.ts#FOLDER_TEST_PATTERN@a7ca3d80a600
fn in_test_folder(path: &str) -> bool {
    let is = |name: &str, texts: &[&str]| texts.iter().any(|text| name.eq_ignore_ascii_case(text));
    let mut parts = path.split(['/', '\\']).peekable();
    let mut above = "";
    while let Some(folder) = parts.next().filter(|_| parts.peek().is_some()) {
        if matches!(folder, "__tests__" | "__mocks__")
            || is(folder, &["test", "tests", "spec", "specs", "cypress", "e2e"])
            || (is(above, &["playwright"]) && is(folder, &HARNESS))
        {
            return true;
        }
        above = folder;
    }
    false
}

/// `club.test.ts`, `club.spec.js`
fn is_test_name(path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let mut ends = name.rsplit('.');
    let (ending, kind, stem) = (ends.next(), ends.next(), ends.next());
    stem.is_some()
        && ending.is_some_and(|ending| !ending.is_empty())
        && kind.is_some_and(|kind| kind.eq_ignore_ascii_case("test") || kind.eq_ignore_ascii_case("spec"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_is_judged_by_its_folders_and_its_name() {
        let none: [&str; 0] = [];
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
            assert!(is_test_file(path, &none), "{path}");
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
            assert!(!is_test_file(path, &none), "{path}");
        }
    }

    #[test]
    fn a_folder_that_the_run_declares_holds_test_code() {
        let declared = ["stadium/drills"];
        assert!(is_test_file("stadium/drills/club.scss", &declared) && is_test_file("stadium\\drills\\club.scss", &declared));
        for path in ["stadium/drills", "stadium/drills2/club.scss", "a/stadium/drills/club.scss"] {
            assert!(!is_test_file(path, &declared), "{path}");
        }
        assert!(!is_test_file("stadium\\drills\\club.scss", &["stadium\\drills"]));
    }
}
