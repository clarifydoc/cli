use super::{Reader, GRAMMAR};

fn read(source: &str) -> String {
    reader_core::abi::read(source.as_bytes(), &GRAMMAR, |src, root| Reader { src }.file(root)).expect("a tree")
}

#[test]
fn reads_a_function_and_its_call() {
    let json = read("package league\n\nfunc Kickoff(m *Match) {\n\tm.Start()\n}\n");
    assert!(json.starts_with(r#"{"e":0,"f":[{"n":"Kickoff","l":3,"el":5,"c":[{"name":"m.Start","leafName":"Start","line":4,"column":1"#), "{json}");
}

#[test]
fn reports_a_syntax_error_and_nothing_else() {
    assert_eq!(read("package league\n\nfunc Kickoff( {\n"), r#"{"e":1}"#);
}
