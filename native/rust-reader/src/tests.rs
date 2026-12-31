use super::{file, GRAMMAR};

fn read(source: &str) -> String {
    reader_core::abi::read(source.as_bytes(), &GRAMMAR, file).expect("a tree")
}

#[test]
fn reads_a_function_and_its_call() {
    let json = read("fn kickoff(m: &Match) {\n    m.start();\n}\n");
    assert!(json.starts_with(r#"{"e":0,"f":[{"n":"kickoff","l":1,"el":3,"c":[{"name":"m.start","leafName":"start","line":2,"column":4"#), "{json}");
}

#[test]
fn reads_a_foreign_block_that_is_marked_unsafe() {
    let plain = read("extern \"C\" { pub fn kick(); static mut GOALS: u8; }\nfn safe(safe: Kit) { safe.wash(); kick() }\n");
    let marked = read("unsafe extern \"C\" { pub safe fn kick(); unsafe static mut GOALS: u8; }\nfn safe(safe: Kit) { safe.wash(); kick() }\n");
    assert!(plain.contains(r#""name":"safe.wash""#), "{plain}");
    assert_eq!(plain, marked);
}

#[test]
fn reports_a_syntax_error_and_nothing_else() {
    assert_eq!(read("fn kickoff( {\n"), r#"{"e":1}"#);
}
