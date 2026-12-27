use super::*;
use crate::calls::AttributeWrite;

/// What `name` on line 3 of `Club.run` writes where writes are wanted: `<class> <member> at <lines>`.
fn written(name: &str, more: &str, local: &str) -> String {
    let run = function("run", [2, 4], &fields(&[&calls(name, 3, &fields(&[r#""syntax":true"#, more])), local]));
    let holds = holding(&[], &[&class("Club", [1, 9], &[run], ""), &class("Match", [11, 19], &[], "")], "");
    with_run(Given { files: &[(CLUB, &holds)], ..Given::default() }, |cx| {
        cx.caches.calls.attribute_writes.replace(Some(Vec::new()));
        assert_eq!(told(cx, asked(cx, "Club.run", 3)), Ok(None), "a write has no link");
        let writes = cx.caches.calls.attribute_writes.take().unwrap();
        let text = |text| cx.run.texts.get(text);
        let of = |write: &AttributeWrite| format!("{} {} at {}", text(write.type_name), text(write.member), write.line);
        assert!(writes.iter().all(|write| text(write.function) == "Club.run" && cx.run.path(write.type_file) == CLUB));
        writes.iter().map(of).collect::<Vec<_>>().join(", ")
    })
}

const NEXT: &str = r#""localTypes":[{"name":"next","type":"Match"},{"name":"door","type":"Door"}]"#;

#[test]
fn a_write_is_of_the_class_of_its_receiver() {
    assert_eq!(written("this.title=", "", ""), "Club title at 3");
    assert_eq!(written("next.title=", "", NEXT), "Match title at 3");
    assert_eq!(written("next.title=", r#""siteLines":[4]"#, NEXT), "Match title at 3, Match title at 4", "every line that writes it");
}

#[test]
fn what_is_no_write_of_a_known_class_is_not_kept() {
    assert_eq!(written("door.title=", "", NEXT), "", "no class of the project");
    assert_eq!(written("other.title=", "", NEXT), "", "nothing says what it is");
    assert_eq!(written("next.title", "", NEXT), "", "a read");
    assert_eq!(written("next.title==", "", NEXT), "", "an operator");
    assert_eq!(written("title=", "", NEXT), "", "no receiver");
}

#[test]
fn nobody_is_told_of_a_write_that_is_not_wanted() {
    let run = function("run", [2, 4], &calls("this.title=", 3, r#""syntax":true"#));
    let holds = holding(&[], &[&class("Club", [1, 9], &[run], "")], "");
    with_run(Given { files: &[(CLUB, &holds)], ..Given::default() }, |cx| {
        assert_eq!(told(cx, asked(cx, "Club.run", 3)), Ok(None));
        assert!(cx.caches.calls.attribute_writes.borrow().is_none());
    });
}
