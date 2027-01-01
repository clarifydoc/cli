//! Servers of Thrift and what answers for each method: the part of `src/extractors/plugins/shared/thrift-handlers.ts` that reads
//! one file.
//!
//! `thrift.createServer(ClubService, new ClubHandler())`, `createServer(ClubService, { getClub() { … } })` and
//! `const handlers = { … }; createServer(ClubService, handlers)`. A text that names Thrift nowhere can have a server of another
//! kind, and only the first of them says something there.

use js_regex::{js_regex, mask, masked};
use model::{trim, trim_start, Kind, Writer};

use crate::contract_handlers::ContractMember;
use crate::records::{Json, RouteFact, Text};
use crate::shared::text_scan::LineStarts;

/// The handlers that the text gives to servers. `members_at` has the members of the object that begins at a byte, where the tree
/// has such an object of a server there.
///
// port: src/extractors/plugins/shared/thrift-handlers.ts#thriftHandlerFacts@8883e4780a71
pub fn thrift_handler_facts<'t>(text: &'t str, members_at: &dyn Fn(usize) -> Option<Vec<ContractMember<'t>>>) -> Vec<RouteFact<'t>> {
    if !js_regex!(r"createServer|createMultiplexedServer").test(text) {
        return Vec::new();
    }
    let without_lines = js_regex!(r"^\s*\/\/.*$", "gm").replace_with(text, |comment| masked(comment.as_str()));
    let blocks = js_regex!(r"\/\*[\s\S]*?\*\/", "g").match_all(&*without_lines).map(|comment| comment.range());
    let code = &*mask(&without_lines, blocks);
    let lines = LineStarts::of(code);
    let names_thrift = js_regex!(r"thrift", "i").test(text);
    let mut facts = Vec::new();
    // port: src/extractors/plugins/shared/thrift-handlers.ts#ARG@bc88217ead4d
    let server = js_regex!(r"\bcreate(?:Multiplexed)?Server\(\s*(?:[\w$]+\.)*([A-Z]\w*)\s*,\s*((?:[^(),]|\((?:[^()]|\([^()]*\))*\))+)", "g");
    for call in server.match_all(code) {
        let (Some(service), Some(argument)) = (call.get(1), call.span(2)) else { continue };
        let argument = &code[argument.start..argument.end];
        let mut tell = |handler: &str, rest: &dyn Fn(&mut Writer)| {
            let data = Writer::text_of(|out| {
                out.open(Kind::Object);
                out.key("service").text(service);
                out.key("handler").text(handler);
                rest(out);
                out.close(Kind::Object);
            });
            // port: src/extractors/plugins/shared/thrift-handlers.ts#THRIFT_HANDLER@58b0ed5e0a27
            facts.push(RouteFact { kind: "thrift-handler", line: lines.line(call.start()), data: Json(data), ..RouteFact::default() });
        };
        if names_thrift && trim_start(argument).starts_with('{') {
            let at = call.end() - trim_start(argument).len();
            let Some(literal) = balanced_braces(&code[at..]) else { continue };
            let members = members_at(at).map(|members| members.into_iter().map(Member::from).collect());
            let members = members.unwrap_or_else(|| literal_methods(literal, lines.line(at)));
            if !members.is_empty() {
                tell("", &|out| write_members(&members, out));
            }
            continue;
        }
        let name = Some(trim(argument)).filter(|name| js_regex!(r"^[\w$]+$").test(*name));
        if let Some(name) = name.filter(|name| names_thrift && holds_object(code, name)) {
            tell("", &|out| {
                out.key("holder").text(name);
            });
        } else if let Some(handler) = handler_of(trim(argument), code) {
            tell(handler, &|_| ());
        }
    }
    facts
}

/// A method of an object that a server is given.
struct Member<'t> {
    name: Text<'t>,
    line: u32,
    handler: Option<Text<'t>>,
}

impl<'t> From<ContractMember<'t>> for Member<'t> {
    fn from(member: ContractMember<'t>) -> Self {
        Member { name: member.name, line: member.line, handler: Some(member.handler) }
    }
}

fn write_members(members: &[Member], out: &mut Writer) {
    out.key("methods").open(Kind::List);
    for member in members {
        out.item();
        out.object(|out| {
            out.key("name").text(&member.name);
            out.key("line").whole(member.line.into());
            if let Some(handler) = &member.handler {
                out.key("handler").text(handler);
            }
        });
    }
    out.close(Kind::List);
}

/// Whether a variable of this name is declared with an object.
fn holds_object(code: &str, name: &str) -> bool {
    let pattern = [r"\b(?:const|let|var)\s+", &js_regex::escape(name), r"\s*(?::[^=]+)?=\s*\{"].concat();
    js_regex::dynamic(&pattern, "").expect("a name is a pattern").test(code)
}

/// The class of a handler: the one that is made in its place, or the only one of which the variable is made.
///
// port: src/extractors/plugins/shared/thrift-handlers.ts#handlerOf@7fbc552463d2
fn handler_of<'c>(argument: &'c str, code: &'c str) -> Option<&'c str> {
    let made = js_regex!(r"^new\s+(?:[\w$]+\.)*([\w$]+)\s*\(").first_group(argument);
    if made.is_some() || !js_regex!(r"^[\w$]+$").test(argument) {
        return made;
    }
    // port: src/extractors/plugins/shared/thrift-handlers.ts#typeOfVariable@8b6cef1885a8
    let pattern = [r"\b", &js_regex::escape(argument), r"\s*=(?!=)\s*new\s+(?:[\w$]+\.)*([\w$]+)\s*\("].concat();
    let held = js_regex::dynamic(&pattern, "g").expect("a name is a pattern");
    let mut classes = held.match_all(code).filter_map(|found| found.get(1));
    let first = classes.next()?;
    classes.all(|class| class == first).then_some(first)
}

/// Where the text of a string or of a comment that begins at this byte ends, or the byte itself.
fn behind_text(code: &[u8], at: usize) -> usize {
    match code[at] {
        quote @ (b'"' | b'\'' | b'`') => {
            let mut end = at + 1;
            while end < code.len() && code[end] != quote {
                end += if code[end] == b'\\' { 2 } else { 1 };
            }
            end
        }
        b'/' if code.get(at + 1) == Some(&b'/') => code[at..].iter().position(|byte| *byte == b'\n').map_or(code.len(), |end| at + end),
        _ => at,
    }
}

/// The object that the text begins with, from brace to brace.
///
// port: src/extractors/plugins/shared/thrift-handlers.ts#balancedBraces@f89955249904
fn balanced_braces(code: &str) -> Option<&str> {
    let bytes = code.as_bytes();
    let (mut at, mut depth) = (0, 0);
    while at < bytes.len() {
        at = behind_text(bytes, at);
        match bytes.get(at) {
            Some(b'{') => depth += 1,
            Some(b'}') => {
                depth -= 1;
                if depth == 0 {
                    return Some(&code[..=at]);
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// The members of an object that are functions, read from its text.
///
// port: src/extractors/plugins/shared/thrift-handlers.ts#literalMethods@cb93e54d3d3e
fn literal_methods(literal: &str, first_line: u32) -> Vec<Member<'static>> {
    let (mut members, lines) = (Vec::new(), LineStarts::of(literal));
    let mut read = |from: usize, end: usize| {
        let method = js_regex!(
            r#"^\s*(?:async\s+)?\*?\s*(?:["']?)([A-Za-z_$][\w$]*)(?:["']?)\s*(?:\(|:\s*(?:async\b\s*)?(?:function\b|\((?:[^()]|\([^()]*\))*\)\s*(?::[^=]*)?=>|[A-Za-z_$][\w$]*\s*=>))"#
        );
        let written = &literal[from..end];
        if let Some(name) = method.first_group(written) {
            let line = first_line + lines.line(end - trim_start(written).len()) - 1;
            members.push(Member { name: name.to_string().into(), line, handler: None });
        }
    };
    let bytes = literal.as_bytes();
    let (mut at, mut depth, mut from) = (0, 0, 1);
    while at < bytes.len() {
        at = behind_text(bytes, at);
        match bytes.get(at) {
            Some(b'{' | b'(' | b'[') => depth += 1,
            Some(b'}' | b')' | b']') => {
                depth -= 1;
                if depth == 0 {
                    read(from, at);
                }
            }
            Some(b',') if depth == 1 => {
                read(from, at);
                from = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    members
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract_handlers::contract_members_at;
    use crate::testkit::with_tree;

    fn told(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let facts = thrift_handler_facts(index.text, &|at| contract_members_at(index, at));
            facts.into_iter().map(|fact| format!("{} {}", fact.line, fact.data.0)).collect()
        })
    }

    #[test]
    fn a_server_is_given_an_object_of_a_class() {
        let text = "const match = new league.MatchHandler();\n/* é */ createServer(gen.ClubService, new kit.ClubHandler(1), {});
createMultiplexedServer(MatchService, match); createServer(CarService, car); createServer(Car); createServer(CarService, car.of);
// createServer(ClubService, new ClubHandler())\n/* createServer(ClubService, new ClubHandler()) */";
        let handler = |line, service, class| format!(r#"{line} {{"service":"{service}","handler":"{class}"}}"#);
        let both = [handler(2, "ClubService", "ClubHandler"), handler(3, "MatchService", "MatchHandler")];
        assert_eq!(told(text), both);
        assert_eq!(told(&format!("{text}\nother.match = new Kit()")), both[..1]);
        assert_eq!(told(&format!("{text}\nother.match = new MatchHandler()")), both);
    }

    #[test]
    fn a_server_is_given_an_object_as_it_is_written() {
        let object = "{ getClub() {}, kick }";
        let methods = r#"[{"name":"getClub","line":2,"handler":"createServer.getClub"},{"name":"kick","line":2,"handler":"createServer.kick"}]"#;
        let written = format!("import t from 'thrift';\nt.createServer(ClubService, {object});");
        assert_eq!(told(&written), [format!(r#"2 {{"service":"ClubService","handler":"","methods":{methods}}}"#)]);
        assert!(told(&written.replace("thrift", "http")).is_empty());
        let held = format!("import t from 'thrift';\nconst kit: Kit = {object};\nt.createServer(ClubService, kit);");
        assert_eq!(told(&held), [r#"3 {"service":"ClubService","handler":"","holder":"kit"}"#]);
        assert!(told("// thrift\ncreateServer(ClubService, { getClub: 1 }); createServer(ClubService, {").is_empty());
    }

    #[test]
    fn an_object_that_the_tree_does_not_have_is_read_from_its_text() {
        let text =
            "`thrift ${1}\n createServer(ClubService, {\n getClub(id, done) { return ')}'; // }\n }, async 'list': async (a, b) => 1,\n kick: car => ({}),
 pong: function () {}, ping, made: make(), size: 3 })`";
        let rows = [("getClub", 3), ("list", 4), ("kick", 5), ("pong", 6)];
        let methods = rows.map(|(name, line)| format!(r#"{{"name":"{name}","line":{line}}}"#)).join(",");
        assert_eq!(told(text), [format!(r#"2 {{"service":"ClubService","handler":"","methods":[{methods}]}}"#)]);
    }
}
