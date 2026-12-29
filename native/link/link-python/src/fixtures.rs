//! What pytest hands to the parameters of a test.

/// Whether the function is a fixture that the caller sees: one of its own file, or of a `conftest.py` above it.
pub(crate) fn parameter_injector(decorators: &[&str], declaring: &str, caller: &str) -> bool {
    if !decorators.iter().any(|decorator| is_fixture(decorator)) {
        return false;
    }
    let (directory, name) = declaring.split_at(declaring.rfind('/').map_or(0, |slash| slash + 1));
    declaring == caller || (name == "conftest.py" && caller.starts_with(directory))
}

/// `/^(?:pytest\.)?fixture\b/`
pub(crate) fn is_fixture(decorator: &str) -> bool {
    let behind = decorator.strip_prefix("pytest.").unwrap_or(decorator).strip_prefix("fixture");
    behind.is_some_and(|behind| !behind.starts_with(|next: char| next.is_ascii_alphanumeric() || next == '_'))
}

#[cfg(test)]
mod tests {
    use super::parameter_injector;

    #[test]
    fn a_fixture_reaches_its_own_file_and_what_lies_below_a_conftest() {
        let reaches = |decorator, declaring, caller| parameter_injector(&["autouse", decorator], declaring, caller);
        assert!(reaches("fixture", "cup/test_match.py", "cup/test_match.py"));
        assert!(reaches("pytest.fixture(scope=\"module\")", "cup/conftest.py", "cup/away/test_match.py"));
        assert!(reaches("fixture", "conftest.py", "cup/test_match.py"));
        assert!(!reaches("fixture", "cup/conftest.py", "league/test_match.py"));
        assert!(!reaches("fixture", "cup/helpers.py", "cup/test_match.py"));
        assert!(!reaches("fixtures", "cup/test_match.py", "cup/test_match.py"));
        assert!(!reaches("club.fixture", "cup/test_match.py", "cup/test_match.py"));
    }
}
