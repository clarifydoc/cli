use crate::json::structure;
use crate::names::{pattern_call_name, Id, Named, Seg};
use crate::records::{Cell, Fact, Span};

fn id(name: &str) -> Seg {
    Seg::Id(Id { name: name.to_string(), line: 3, col: 4 })
}

fn name_of(segs: &[Seg], depth: usize) -> Option<String> {
    pattern_call_name(segs, depth).map(|named| named.name)
}

#[test]
fn a_call_is_named_by_its_last_two_steps() {
    assert_eq!(name_of(&[id("league"), id("club"), id("sign")], 0).as_deref(), Some("club.sign"));
    assert_eq!(name_of(&[id("sign")], 0).as_deref(), Some("sign"));
}

#[test]
fn a_chain_is_named_down_to_the_depth_asked_for() {
    let chain = [id("club"), Seg::Call, id("player"), Seg::Call, id("transfer")];
    assert_eq!(name_of(&chain, 2).as_deref(), Some("club().player().transfer"));
    assert_eq!(name_of(&chain, 1), None);
    assert_eq!(name_of(&[id("club"), Seg::Other, id("transfer")], 2), None);
}

#[test]
fn a_reading_is_valid_json_whatever_a_name_holds() {
    let call = Named { name: "say".to_string(), leaf: "say".to_string(), line: 2, col: 1, ..Default::default() };
    let kickoff = Span {
        name: "kick\"off\\\n".to_string(),
        line: 1,
        end_line: 3,
        found: vec![call],
        passed: Vec::new(),
        flow: vec![Fact::Copy(Cell::name("goal"), Cell::member("match", "score"), 2)],
    };
    let json = structure(&[kickoff], &[], &[], 0);
    assert!(json.starts_with(r#"{"e":0,"f":[{"n":"kick\"off\\\u000a","l":1,"el":3,"c":[{"name":"say","leafName":"say","line":2,"column":1"#), "{json}");
    assert!(json.ends_with(r#""t":[],"m":[]}"#), "{json}");
}
