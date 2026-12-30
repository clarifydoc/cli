//! The types that a file gives to a Thrift processor: the part of `src/extractors/plugins/shared/thrift-handlers.ts` that
//! reads one file, for Go.

use file_program::RouteFact;
use js_regex::{js_regex, mask, masked};
use model::{trim, Writer};

use crate::text::Text;

/// `league.NewClubServiceProcessor(&clubHandler{})`, read from the lines without samples (`Text::served`).
///
// port: src/extractors/plugins/shared/thrift-handlers.ts#thriftHandlerFacts@8883e4780a71
pub fn facts<'t>(text: &Text<'t>) -> Vec<RouteFact<'t>> {
    let source = text.served.text;
    if !source.contains("Processor") {
        return Vec::new();
    }
    let without_lines = js_regex!(r"^\s*\/\/.*$", "gm").replace_with(source, |comment| masked(comment.as_str()));
    let blocks = js_regex!(r"\/\*[\s\S]*?\*\/", "g").match_all(&*without_lines).map(|comment| comment.range());
    let code = mask(&without_lines, blocks);
    // port: src/extractors/plugins/shared/thrift-handlers.ts#ARG@bc88217ead4d
    let processor = js_regex!(r"\bNew([A-Z]\w*)Processor(?:WithOptions)?\(\s*((?:[^(),]|\((?:[^()]|\([^()]*\))*\))+)", "g");
    let facts = processor.match_all(&*code).filter_map(|call| {
        let (service, argument) = (call.get(1)?, call.get(2)?);
        let handler = handler(argument, &code)?;
        let mut out = Writer::default();
        out.object(|out| {
            out.key("service").text(service);
            out.key("handler").text(&handler);
        });
        // port: src/extractors/plugins/shared/thrift-handlers.ts#THRIFT_HANDLER@58b0ed5e0a27
        Some(RouteFact { kind: "thrift-handler", line: text.served.row_of(call.start()) as u32 + 1, owner: None, data: out.finish() })
    });
    facts.collect()
}

/// The type of what a processor is given: a composite literal, what a constructor makes, or a variable that holds one.
///
// port: src/extractors/plugins/shared/thrift-handlers.ts#handlerOf@7fbc552463d2
fn handler(argument: &str, code: &str) -> Option<String> {
    let argument = trim(argument);
    let made = js_regex!(r"^&?(?:[\w]+\.)?(?:New(?=[A-Z]\w*\s*\()|(?!New[A-Z]\w*\s*\())(\w+)\s*[({]").first_group(argument);
    if let Some(of) = made {
        return Some(of.to_owned());
    }
    if !js_regex!(r"^[\w$]+$").test(argument) {
        return None;
    }
    // port: src/extractors/plugins/shared/thrift-handlers.ts#typeOfVariable@8b6cef1885a8
    let pattern = [r"\b", &js_regex::escape(argument), r"\s*(?::=|=(?!=))\s*&?(?:[\w]+\.)?(?:New(?=[A-Z]\w*\s*\()|(?!New[A-Z]\w*\s*\())(\w+)\s*[({]"].concat();
    let held = js_regex::dynamic(&pattern, "g").expect("a name is a pattern");
    let mut types = held.match_all(code).filter_map(|found| found.get(1));
    let first = types.next()?;
    types.all(|of| of == first).then(|| first.to_owned())
}

#[cfg(test)]
mod tests {
    use super::facts;
    use crate::testkit::with_text;

    fn read(source: &str) -> Vec<(u32, String)> {
        with_text(source, |text| facts(text).into_iter().map(|fact| (fact.line, fact.data)).collect())
    }

    #[test]
    fn a_processor_is_given_a_handler() {
        let row = |line, service, handler| (line, format!(r#"{{"service":"{service}","handler":"{handler}"}}"#));
        assert_eq!(
            read("p := league.NewClubServiceProcessor(&clubHandler{})\nq := NewCarProcessorWithOptions(\n\tNewCarHandler(a(b)), c)"),
            [row(1, "ClubService", "clubHandler"), row(2, "Car", "CarHandler")]
        );
        assert_eq!(read("h := NewHall()\nh = &Hall{}\np := NewClubProcessor(h)"), [row(3, "Club", "Hall")]);
        assert_eq!(read("h := NewHall()\nh = &Car{}\np := NewClubProcessor(h)"), []);
        assert_eq!(read("p := NewClubProcessor(h)\nq := NewClubProcessor(h.a)\nr := Processor"), []);
    }
}
