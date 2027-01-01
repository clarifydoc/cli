//! What a handler answers with.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;

use crate::index::Index;
use crate::records::{Param, Response, Text};
use crate::shared::node_helpers::{first_given, given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// The answers that a handler gives in its body, each of them once:
///
/// ```text
/// res.status(201).json({ id, name })      201, the keys id and name
/// res.sendStatus(204)                     204
/// reply.code(404).end()                   404
/// return c.json({ id }, 201)              201, the key id
/// ```
///
/// The answer is the second parameter (Express, Koa, Fastify), or the first one where that is the context of Hono. What a
/// function or a class that is declared in the body does is not read.
///
// port: src/extractors/plugins/javascript/responses.ts#responsesOf@51ce49103de7
// port: src/extractors/plugins/javascript/responses.ts#RESPONSE_PARAM@3db27d3861c0
// port: src/extractors/plugins/javascript/responses.ts#CONTEXT_PARAM@c8a2b47f922d
// port: src/extractors/plugins/javascript/responses.ts#NESTED_FUNCTIONS@0d2dafd253aa
pub fn responses_of<'t>(index: &Index<'t>, params: &[Param<'t>], body: Option<Node<'t>>) -> Vec<Response<'t>> {
    let k = kinds();
    let Some(body) = body else { return Vec::new() };
    let name_of = |at: usize| params.get(at).map(|param| &*param.name);
    let answer = name_of(1).filter(|name| js_regex!(r"^(?:res|response|reply|resp|rep)$").test(*name));
    let context = name_of(0).filter(|name| js_regex!(r"^(?:c|ctx|context)$").test(*name) && body.text().contains(&format!("{name}.json(")));
    if answer.is_none() && context.is_none() {
        return Vec::new();
    }
    let is_own = |call: &Node<'t>| {
        *call == body || !call.around().take_while(|around| *around != body).any(|around| around.is_one_of(&[k.function_declaration, k.class_declaration]))
    };
    let mut answers = Vec::new();
    for call in index.below(body, k.call_expression) {
        if let Some((status, given)) = answer_of(call, answer, context).filter(|_| is_own(&call)) {
            answers.push(Response { status, keys: given.and_then(keys_of), of: None });
        }
    }
    let mut known = LookupSet::new();
    answers.retain(|answer| known.insert((answer.status, answer.keys.as_ref().map_or(String::new(), |keys| keys.join(",")))));
    answers
}

/// The status and what is given with it, where a call answers.
fn answer_of<'t>(call: Node<'t>, answer: Option<&str>, context: Option<&str>) -> Option<(Option<u32>, Option<Node<'t>>)> {
    let (k, f) = (kinds(), fields());
    // The object and the name of the method that is called.
    let method_of = |call: Node<'t>| {
        let member = call.child_of(f.function, k.member_expression)?;
        Some((member.child(f.object)?, member.text_of(f.property)?))
    };
    let (object, method) = method_of(call)?;
    let is_named = |object: Node, name: Option<&str>| object.is(k.identifier) && Some(object.text()) == name;
    if is_named(object, answer) {
        // `res.status(201)` alone waits for what is called on it.
        return match method {
            "json" | "send" => Some((None, first_given(call))),
            "sendStatus" => Some((status_of(first_given(call)), None)),
            _ => None,
        };
    }
    if answer.is_some() && object.is(k.call_expression) && matches!(method, "json" | "send" | "end") {
        let (of, setter) = method_of(object)?;
        let is_answer = Some(of.text()) == answer && matches!(setter, "status" | "code");
        return is_answer.then(|| (status_of(first_given(object)), first_given(call).filter(|_| method != "end")));
    }
    (is_named(object, context) && method == "json").then(|| (status_of(given(call).nth(1)), first_given(call)))
}

/// The keys of an object as it is written, in the order of their letters. Nothing where not all of them are written.
///
// port: src/extractors/plugins/javascript/responses.ts#keysOf@d6444a4d1b6d
fn keys_of<'t>(given: Node<'t>) -> Option<Vec<Text<'t>>> {
    let (k, f) = (kinds(), fields());
    let mut keys = Vec::new();
    for member in Some(given).filter(|given| given.is(k.object))?.named_children() {
        let key = if member.is(k.spread_element) {
            return None;
        } else if member.is(k.pair) {
            member.child(f.key)
        } else if member.is(k.method_definition) {
            member.child(f.name)
        } else {
            Some(member).filter(|member| member.is(k.shorthand_property_identifier))
        };
        let Some(key) = key else { continue };
        if key.is(k.computed_property_name) {
            return None;
        }
        keys.push(if key.is(k.string) && member.is(k.pair) { strip_quotes(key.text()) } else { key.text() });
    }
    keys.sort_by(|a, b| model::compare(a, b));
    keys.dedup();
    Some(keys.into_iter().map(Text::Borrowed).collect())
}

// port: src/extractors/plugins/javascript/responses.ts#statusOf@de0ef710900e
fn status_of(given: Option<Node<'_>>) -> Option<u32> {
    given.map(Node::text).filter(|text| js_regex!(r"^\d{3}$").test(*text))?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, json_of, with_tree};

    fn answers(params: [&'static str; 2], body: &str) -> Vec<String> {
        with_tree(&format!("function save() {{ {body} }}"), |index| {
            let params = params.map(|name| Param { name: name.into(), ..Param::default() });
            responses_of(index, &params, Some(first(index, kinds().statement_block))).iter().map(json_of).collect()
        })
    }

    #[test]
    fn the_body_of_a_handler_may_be_its_answer() {
        with_tree("function clubs(app) { app.get('/clubs', (c) => c.json({ clubs }, 201)); }", |index| {
            let params = [Param { name: "c".into(), ..Param::default() }];
            let body = index.of(kinds().call_expression).find(|call| call.text().starts_with("c.json"));
            assert_eq!(responses_of(index, &params, body).iter().map(json_of).collect::<Vec<_>>(), [r#"{"status":201,"keys":["clubs"]}"#]);
        });
    }

    #[test]
    fn a_handler_answers_with_a_status_and_keys() {
        let body = r#"
            if (!club) return res.status(404).end({ gone: true });
            if (club.sold) return res.sendStatus(204);
            res.status(201).json({ name, "kit": 4, id() {}, [4]: 1 });
            res.status(201).send({ name, "kit": 4, id() {}, name: 2, 'id'() {} });
            res.json({ ...club });
            res.send();
            res.status(code).json({});
            res.set("x", 1); res.status(500); other.json({ a }); other.status(200).json({ a });
            const later = () => res.code(202).send([club]);
            function apart() { res.json({ apart }); }
            class Apart { run() { res.json({ apart }); } }
        "#;
        assert_eq!(
            answers(["req", "res"], body),
            [
                r#"{"status":404}"#,
                r#"{"status":204}"#,
                r#"{"status":201}"#,
                r#"{"status":201,"keys":["'id'","id","kit","name"]}"#,
                r#"{"status":null}"#,
                r#"{"status":202}"#,
            ]
        );
    }

    #[test]
    fn the_context_of_hono_answers_too() {
        assert_eq!(answers(["c", "next"], "return c.json({ id }, 201);"), [r#"{"status":201,"keys":["id"]}"#]);
        assert_eq!(answers(["ctx", "reply"], "ctx.json({ id }); reply.code(20).send({ id });"), [r#"{"status":null,"keys":["id"]}"#]);
        assert!(answers(["club", "res2"], "res2.json({ id }); club.json({ id });").is_empty());
    }
}
