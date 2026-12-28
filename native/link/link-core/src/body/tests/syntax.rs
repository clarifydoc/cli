//! An operator, an index and a member that is read.

use super::*;
use link_api::{Hooks, Lexical};

/// A class goes by its name as it is written, and the names of the classes around a line are open there.
static LEXICAL: Hooks = Hooks {
    lexical_constants: &Lexical {
        path_of: Some(|class, _, run| run.texts.get(run.class_name(class)).to_string()),
        nesting: Some(|classes, line, run| {
            let open = classes.iter().filter(|class| class.line <= line && line <= class.end_line);
            open.map(|class| run.texts.get(run.class_name(class)).to_string()).collect()
        }),
    },
    ..Hooks::NONE
};

#[test]
fn the_type_of_a_receiver_is_the_constant_that_it_names_there() {
    let of = |member: &str, receiver_type: &str| {
        let call = calls(&["side.", member].concat(), 3, &format!(r#""syntax":true,"receiverType":"{receiver_type}""#));
        let cup = class("Cup", [1, 9], &[function("play", [2, 4], &call)], "");
        let inner = class("Cup::Side", [11, 14], &[function(member, [12, 13], "")], "");
        let top = class("Side", [21, 24], &[function(member, [22, 23], "")], "");
        let (holds, beside) = (holding(&[], &[&cup, &inner], ""), holding(&[], &[&top], ""));
        let has = r#""has":{"lexicalConstants":true}"#;
        answer_of(Given { language: "ruby", hooks: &LEXICAL, stated: has, files: &[(CLUB, &holds), (MATCH, &beside)], ..Given::default() }, "Cup.play", 3)
    };
    assert_eq!(of("[]", "Side"), found("Cup::Side.[]", 12), "the one of the class around the call");
    assert_eq!(of("[]", "::Side"), found("Side.[]", 22), "from the top");
    assert_eq!(of("[]", "Seat"), Ok(None), "no class of the project");
    assert_eq!(of("size", "Side"), found("Cup::Side.size", 12), "a member that is read is of that class too");
    assert_eq!(of("size", "::Side"), found("Side.size", 22));
}
