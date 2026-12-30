//! The types that a file registers as gRPC services: the part of `src/extractors/plugins/shared/grpc-register.ts` that reads
//! one file, for Go.

use file_core::without_comments_and_strings;
use file_program::RouteFact;
use js_regex::js_regex;
use model::{is_word_byte, trim, Writer};

use crate::scan::arguments_at;
use crate::text::Text;

/// `pb.RegisterMatchServiceServer(s, &referee{})`, read from the lines without samples (`Text::served`).
///
// port: src/extractors/plugins/shared/grpc-register.ts#grpcRegisterFacts@55e91d4afea7
pub fn facts<'t>(text: &Text<'t>) -> Vec<RouteFact<'t>> {
    let source = text.served.text;
    if !js_regex!(r"Register\w+Server\(").test(source) {
        return Vec::new();
    }
    // A comment is blanked with white space as wide as what it held (`blanked_text`), where the TypeScript writes spaces.
    let code = without_comments_and_strings(source, b"\"'`");
    let facts = js_regex!(r"\bRegister([A-Za-z_]\w*)Server[ \t\u00a0\u2000]*\(", "g").match_all(&*code).filter_map(|call| {
        if is_declared(&code[..call.start()]) {
            return None;
        }
        let of = class(arguments_at(&code, call.end() - 1).get(1)?.0, &code)?;
        let mut out = Writer::default();
        out.object(|out| {
            out.key("service").text(call.get(1).unwrap_or_default());
            out.key("class").text(of);
        });
        // port: src/extractors/plugins/shared/grpc-register.ts#GRPC_REGISTER@3753b8e27cc0
        Some(RouteFact { kind: "grpc-register", line: text.served.row_of(call.start()) as u32 + 1, owner: None, data: out.finish() })
    });
    facts.collect()
}

/// Whether a function is declared behind a code: `func` stands at its end.
///
// port: src/extractors/plugins/shared/grpc-register.ts#isDefinition@f7114187c649
fn is_declared(before: &str) -> bool {
    let before = before.trim_end_matches([' ', '\t', '\u{a0}', '\u{2000}']).strip_suffix("func");
    before.is_some_and(|before| !before.bytes().next_back().is_some_and(is_word_byte))
}

/// The type of what is registered: a composite literal, `new(T)`, or a variable that holds one of them.
///
// port: src/extractors/plugins/shared/grpc-register.ts#classOf@90b7ddca9477
fn class<'c>(argument: &'c str, code: &'c str) -> Option<&'c str> {
    let argument = trim(argument);
    let literal = js_regex!(r"^&?(?:[\w]+\.)?(\w+)[ \t\u00a0\u2000]*\{").first_group(argument);
    if let Some(of) = literal.or_else(|| js_regex!(r"^new\(\s*(?:\*(?:[\w]+\.)?)?(\w+)\s*\)").first_group(argument)) {
        return Some(of);
    }
    if !js_regex!(r"^\w+$").test(argument) {
        return None;
    }
    // port: src/extractors/plugins/shared/grpc-register.ts#typeOfVariable@e2c63da65933
    let pattern = [r"\b", argument, r"\s*(?::=|=(?!=))\s*(?:&?(?:[\w]+\.)?(\w+)\s*\{|new\(\s*(?:\*(?:[\w]+\.)?)?(\w+)\s*\))"].concat();
    let held = js_regex::dynamic(&pattern, "g").expect("a name is a pattern");
    let mut types = held.match_all(code).filter_map(|found| found.first_of(1..=2));
    let first = types.next()?;
    types.all(|of| of == first).then_some(first)
}

#[cfg(test)]
mod tests {
    use super::facts;
    use crate::testkit::with_text;

    fn read(source: &str) -> Vec<(u32, String)> {
        with_text(source, |text| facts(text).into_iter().map(|fact| (fact.line, fact.data)).collect())
    }

    #[test]
    fn a_type_is_registered() {
        let row = |line, service, class| (line, format!(r#"{{"service":"{service}","class":"{class}"}}"#));
        assert_eq!(
            read("pb.RegisterMatchServer(s, &referee{})\npb.RegisterClubServer(s,\n\tnew(hall))\nh := &a.Coach{\"x\"}\nRegisterCarServer(s, h)"),
            [row(1, "Match", "referee"), row(2, "Club", "hall"), row(5, "Car", "Coach")]
        );
        let wide = "pb.RegisterClubServer /* é */ (s, &Hall /* 漢 */ {})\nfunc /* é */ RegisterCarServer(s Server, x{})";
        assert_eq!(read(wide), [row(1, "Club", "Hall")]);
        assert_eq!(read("h := &Coach{}\nh = new(Car)\nRegisterCarServer(s, h)"), []);
        assert_eq!(read("func RegisterCarServer(s Server, x{})\n// RegisterCarServer(s, x{})\nRegisterCarServer(s)\nRegisterCarServer(s, a.b)"), []);
    }
}
