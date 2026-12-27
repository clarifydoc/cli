//! What a call says in Python alone.

use js_regex::js_regex;

/// The class that `super(Club, self)` looks a member up above.
pub(crate) fn super_start_class(head: &str) -> Option<&str> {
    let found = js_regex!(r"^super\(\s*([\p{XID_Start}_]\p{XID_Continue}*)\s*,", "u").exec(head, 0)?;
    found.get(1)
}

#[cfg(test)]
mod tests {
    use super::super_start_class;

    #[test]
    fn super_names_the_class_that_it_starts_above() {
        assert_eq!(super_start_class("super(Club, self)"), Some("Club"));
        assert_eq!(super_start_class("super( _Müller , self)"), Some("_Müller"));
        assert_eq!(super_start_class("super()"), None);
        assert_eq!(super_start_class("super(Club)"), None);
        assert_eq!(super_start_class("super(league.Club, self)"), None, "a path is no name");
        assert_eq!(super_start_class("super(2Club, self)"), None);
    }
}
