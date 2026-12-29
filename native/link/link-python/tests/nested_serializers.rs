//! Serializers that are fields of each other, as deep as they are followed and one deeper.

use link_api::Stop;
use link_python::dispatch::drf_serializer;
use link_shared::dispatch::without_linker;
use model::Language;

/// The bases of every serializer here: each hands `to_representation` on to the next, which takes the most of the stack.
const BASES: usize = 7;

fn class(name: &str, base: &str, line: usize, method: &str, calls: &str) -> String {
    format!(
        r#"{{"name":"{name}","extends":"{base}","line":{line},"endLine":{},"methods":[{{"name":"{method}","line":{},"calls":[{calls}]}}]}}"#,
        line + 9,
        line + 1
    )
}

/// How many links the reading of a serializer has that holds as many others, each of them a field of the one before it. `last` is
/// the field of the last one.
fn read_with(inside: usize, last: &str) -> Result<usize, Stop> {
    let hands_on = r#"{"name":"super().to_representation","kind":"internal","line":3}"#;
    let bases = (0..BASES).map(|n| {
        let above = if n + 1 < BASES { format!("Base{}Serializer", n + 1) } else { "Serializer".to_owned() };
        class(&format!("Base{n}Serializer"), &above, 10 * n + 1, "to_representation", hands_on)
    });
    let cups = (0..=inside).map(|n| class(&format!("Cup{n}Serializer"), "Base0Serializer", 10 * (n + BASES) + 1, "get_name", ""));
    let fields = (0..=inside).map(|n| {
        let nested = if n < inside { format!(r#""Cup{}Serializer""#, n + 1) } else { last.to_owned() };
        format!(
            r#"{{"kind":"drf:serializer-fields","line":1,"owner":"Cup{n}Serializer","data":{{"methodFields":[{{"field":"name","method":"get_name"}}],"nested":[{nested}],"fields":[],"validators":[]}}}}"#
        )
    });
    let fields_of_file = format!(
        r#""functions":[{{"name":"show","line":90001,"endLine":90009,"calls":[{{"name":"Cup0Serializer","kind":"internal","line":90002,"key":"drf-serializer:data"}}]}}],"classes":[{}],"routeFacts":[{}]"#,
        bases.chain(cups).collect::<Vec<_>>().join(","),
        fields.collect::<Vec<_>>().join(",")
    );
    without_linker(&[["league/cups.py", "python", &fields_of_file]], &[Language::Python], |cx| drf_serializer::resolve(cx).map(|links| links.len()))
}

#[test]
fn serializers_inside_each_other() {
    assert_eq!(read_with(0, ""), Ok(2), "its own method and that of the first base: the linker links what `super()` calls");
    assert_eq!(read_with(200, ""), Ok(202));
    assert_eq!(read_with(200, r#""Cup0Serializer""#), Ok(202), "one that is read already is no deeper one");
    assert_eq!(read_with(201, ""), Err(Stop::Outside(("extractors/plugins/python/django/drf", 467))));
}
