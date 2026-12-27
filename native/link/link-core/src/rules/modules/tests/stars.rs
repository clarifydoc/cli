use crate::tests::{list, with_run, Given};

#[test]
fn a_module_that_states_no_exports_of_its_own_hands_on_any_name() {
    let row = |name: &str, kind: &str| format!(r#"{{"name":"{name}","kind":"{kind}","line":1}}"#);
    let some = list("exports", &[row("kick", "function"), row("pass", "re-export")]);
    let none = list("exports", &[row("pass", "re-export")]);
    with_run(Given { files: &[("some.go", &some), ("none.go", &none)], ..Given::default() }, |cx| {
        let forwards = |path: Option<&str>, name: &str| cx.star_forwards(path.map(|path| cx.file_of(path)), cx.name(name)).unwrap();
        assert_eq!(["kick", "pass", "rest"].map(|name| forwards(Some("some.go"), name)), [true, false, false]);
        assert!(forwards(Some("none.go"), "rest") && forwards(None, "rest"));
    });
}
