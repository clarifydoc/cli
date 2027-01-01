//! Objects that answer for the methods of a contract (Thrift, gRPC).
//!
//! `thrift.createServer(ClubService, { getClub(id, done) { … }, ping: pingHandler })` and
//! `server.addService(league.MatchService.service, { getMatch: (call, answer) => … })`. Each member that is a function is a function
//! of its own, `createServer.getClub`. One that names a function (`getClub: clubs.getClub`, `list`, `kick.bind(this)`) hands the name on.
//! The result of a call, a spread and an accessor are no handlers. The object can stand in a variable of the file, `const handlers = { … }`,
//! and its members are named for that one then.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;
use model::without_space;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, kinds_where, Steps};

/// A member that answers for a method of the contract.
#[derive(Clone)]
pub struct ContractMember<'t> {
    pub name: Text<'t>,
    pub line: u32,
    pub handler: Text<'t>,
}
#[derive(Clone)]
pub struct ContractObject<'t> {
    /// `thrift` or `grpc`.
    pub kind: &'static str,
    pub service: Text<'t>,
    pub object: Node<'t>,
    pub holder: Option<Text<'t>>,
    pub line: u32,
    pub members: Vec<ContractMember<'t>>,
}

/// What a member is made of.
pub struct Handler<'t> {
    key: &'t str,
    pub does: Does<'t>,
    pub at: Node<'t>,
    line: u32,
}

/// What a handler does: what the function in its place does, or a function that is named.
pub enum Does<'t> {
    Function(Node<'t>),
    Named(Text<'t>),
}

/// Whether the text can hold such an object.
///
// port: src/extractors/plugins/javascript/contract-handlers.ts#mayHoldContractHandlers@1724928aec13
fn may_hold(text: &str) -> bool {
    text.contains("addService") || (js_regex!(r"createServer|createMultiplexedServer").test(text) && names_thrift(text))
}

fn names_thrift(text: &str) -> bool {
    js_regex!(r"thrift", "i").test(text)
}

// port: src/extractors/plugins/javascript/contract-handlers.ts#contractHandlerObjects@b664a8b8fea5
// port: src/extractors/plugins/javascript/contract-handlers.ts#SERVER_CALLEE@fc5f321b669d
pub fn contract_handler_objects<'t>(index: &Index<'t>) -> Vec<ContractObject<'t>> {
    let (k, f) = (kinds(), fields());
    if !may_hold(index.text) {
        return Vec::new();
    }
    let names_thrift = names_thrift(index.text);
    let mut taken: LookupSet<Text> = LookupSet::new();
    let mut objects = Vec::new();
    for call in index.of(k.call_expression) {
        // The end is asked for first: a chain can be long.
        let Some(callee) = call.text_of(f.function).filter(|callee| callee.ends_with("Server") || callee.ends_with("addService")) else { continue };
        let callee = without_space(callee);
        let mut arguments = call.child(f.arguments).into_iter().flat_map(Node::named_children).filter(|argument| !argument.is(k.comment));
        let (Some(service), Some(argument)) = (arguments.next(), arguments.next()) else { continue };
        let service = without_space(service.text());
        let (kind, prefix, service) = if names_thrift && js_regex!(r"(?:^|\.)create(?:Multiplexed)?Server$").test(&*callee) {
            ("thrift", "createServer", js_regex!(r"^(?:[\w$]+\.)*([A-Z][\w$]*)$").first_group(&*service))
        } else if callee.ends_with(".addService") {
            ("grpc", "addService", js_regex!(r"^(?:[\w$]+\.)*([A-Z][\w$]*)\.service$").first_group(&*service))
        } else {
            continue;
        };
        let Some(service) = service else { continue };
        let argument = unwrapped(argument);
        let holder = argument.is(k.identifier).then(|| argument.text());
        let object = match holder {
            Some(name) => held_object(index, name, call),
            None => Some(argument).filter(|argument| argument.is(k.object)),
        };
        let Some(object) = object else { continue };
        let members = handlers_of(object).map(|handler| {
            let mut name = [holder.unwrap_or(prefix), ".", handler.key].concat();
            // The same key in a second call is another function.
            if holder.is_none() && taken.contains(name.as_str()) {
                name = format!("{name}@{}", handler.line);
            }
            taken.insert(name.clone().into());
            ContractMember { name: handler.key.into(), line: handler.line, handler: name.into() }
        });
        objects.push(ContractObject {
            kind,
            service: service.to_string().into(),
            object,
            line: index.line(call),
            members: members.collect(),
            holder: holder.map(Text::Borrowed),
        });
    }
    objects
}

/// The members of an object that are handlers, in its order: one for each of `ContractObject::members`.
///
// port: src/extractors/plugins/javascript/contract-handlers.ts#membersOf@1e1ae965000c
// port: src/extractors/plugins/javascript/contract-handlers.ts#ID_PATH@cbf1de3bffd7
pub fn handlers_of<'t>(object: Node<'t>) -> impl Iterator<Item = Handler<'t>> {
    let (k, f) = (kinds(), fields());
    object.named_children().filter_map(move |child| {
        let line = child.row() as u32 + 1;
        let handler = |key, does, at| Some(Handler { key, does, at, line });
        if child.is(k.method_definition) {
            if child.children().any(|word| word.is_word("get") || word.is_word("set")) {
                return None;
            }
            return handler(key_of(child.child(f.name)?)?, Does::Function(child), child);
        }
        if child.is(k.shorthand_property_identifier) {
            return handler(child.text(), Does::Named(child.text().into()), child);
        }
        if !child.is(k.pair) {
            return None;
        }
        let key = key_of(child.child(f.key)?)?;
        let mut value = unwrapped(child.child(f.value)?);
        if value.is_one_of(&[k.arrow_function, k.function_expression]) {
            return handler(key, Does::Function(value), value);
        }
        // `kick.bind(this)` is `kick`.
        if value.is(k.call_expression) {
            let callee = value.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("bind"))?;
            value = unwrapped(callee.child(f.object)?);
        }
        let written = without_space(value.text());
        // `this.getClub.bind(this)` is the method of the class that the object is written in.
        if let Some(own) = written.strip_prefix("this.").filter(|own| value.is(k.member_expression) && is_name(own)) {
            return handler(key, Does::Named([enclosing_class_name(value)?, ".", own].concat().into()), value);
        }
        let is_path = value.is_one_of(&[k.identifier, k.member_expression]) && js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(&*written);
        (is_path && !js_regex!(r"^this\b").test(&*written)).then_some(())?;
        handler(key, Does::Named(written.into_owned().into()), value)
    })
}

/// An expression without parentheses, a type that is asserted, and `!`.
///
// port: src/extractors/plugins/javascript/contract-handlers.ts#unwrap@4d9f6b065dd7
fn unwrapped(mut node: Node) -> Node {
    let k = kinds();
    loop {
        let inner = if node.is(k.type_assertion) {
            // `<Club>value` has the type first.
            node.named_children().last()
        } else if node.is_one_of(&[k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression]) {
            node.named_child(0)
        } else {
            None
        };
        match inner {
            Some(inner) => node = inner,
            None => return node,
        }
    }
}

/// The object that the one variable of this name in the file is declared with.
///
// port: src/extractors/plugins/javascript/contract-handlers.ts#heldObject@7796db8b8554
fn held_object<'t>(index: &Index<'t>, name: &str, call: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    // A parameter of a function around the call is what the name means there.
    let functions = kinds_where(|kind| js_regex!(r"function|arrow|method").test(kind));
    for function in call.around().filter(|node| node.is_one_of(&functions)) {
        let Some(params) = function.child(f.parameters).or_else(|| function.child(f.parameter)) else { continue };
        let mut names = params.and_below().filter(|node| node.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern]));
        if params.text() == name || names.any(|known| known.text() == name) {
            return None;
        }
    }
    let declarator = model::only(index.of(k.variable_declarator).filter(|declarator| declarator.text_of(f.name) == Some(name)))?;
    declarator.child(f.value).map(unwrapped).filter(|value| value.is(k.object))
}

/// The class whose `this` stands at a node. A function in between that is no arrow has its own.
///
// port: src/extractors/plugins/javascript/contract-handlers.ts#enclosingClassName@77d8578cd6a4
fn enclosing_class_name<'t>(node: Node<'t>) -> Option<&'t str> {
    let k = kinds();
    let classes = [k.class_declaration, k.abstract_class_declaration, k.class];
    let functions = [k.function_expression, k.function_declaration, k.generator_function, k.generator_function_declaration];
    let nearest = node.around().find(|node| node.is_one_of(&classes) || node.is_one_of(&functions))?;
    nearest.text_of(fields().name).filter(|_| nearest.is_one_of(&classes))
}

// port: src/extractors/plugins/javascript/contract-handlers.ts#keyOf@8678ef21f4e4
fn key_of<'t>(key: Node<'t>) -> Option<&'t str> {
    let k = kinds();
    if key.is_one_of(&[k.property_identifier, k.identifier]) {
        // The parser may have put a name where none is written.
        return Some(key.text()).filter(|name| !name.is_empty());
    }
    Some(unquoted(key.text())).filter(|name| key.is(k.string) && is_name(name))
}

/// The name of a function that is a handler in the place where it is written.
///
// port: src/extractors/plugins/javascript/contract-handlers.ts#contractFunction@f9cd058a15f8
pub fn contract_function<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    let k = kinds();
    if !node.is_one_of(&[k.arrow_function, k.function_expression, k.method_definition]) {
        return None;
    }
    let holding = index.contract_objects().iter().filter(|held| held.object.start() <= node.start() && node.end() <= held.object.end());
    let mut members = holding.flat_map(|held| handlers_of(held.object).zip(&held.members));
    members.find(|(handler, _)| matches!(handler.does, Does::Function(function) if function == node)).map(|(_, member)| member.handler.clone())
}

/// The handlers of the Thrift object that begins at this byte. An object that a variable holds is not among them.
///
// port: src/extractors/plugins/javascript/contract-handlers.ts#contractMembersAt@897a694a96b0
pub fn contract_members_at<'t>(index: &Index<'t>, offset: usize) -> Option<Vec<ContractMember<'t>>> {
    let mut objects = index.contract_objects().iter();
    objects.find(|held| held.kind == "thrift" && held.holder.is_none() && held.object.start() == offset).map(|held| held.members.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{with_grammar, with_tree};
    use crate::Grammar;

    fn told(text: &str) -> Vec<String> {
        with_grammar(Grammar::TypeScript, text, |index| {
            let objects = index.contract_objects().iter();
            let told = objects.map(|held| {
                let members = handlers_of(held.object).zip(&held.members).map(|(handler, member)| match handler.does {
                    Does::Function(function) => {
                        assert_eq!(contract_function(index, function), Some(member.handler.clone()));
                        format!("{}:{}", member.handler, member.line)
                    }
                    Does::Named(name) => format!("{}:{}={name}", member.handler, member.line),
                });
                format!("{} {}@{}: {}", held.kind, held.service, held.line, members.collect::<Vec<_>>().join(", "))
            });
            told.collect()
        })
    }

    #[test]
    fn the_members_of_an_object_in_a_call_are_handlers() {
        let text = "import thrift from 'thrift';
thrift.createServer(/* c */ gen.ClubService, {
  getClub(id, done) {}, 'list': async () => 1, 'not-one': kick, get size() { return 1 }, ping: (kick as Handler).bind(this),
  pong: clubs . pong, made: make(), sum: 1 + 2, away, ...rest, [name]: kick, own: this.kick, deep: this.a.b,
  last: <Handler>last!,
});
server.addService(league.MatchService.service, { getMatch: function () {} } as const);
server.addService(MatchService.service, { getMatch: kick });
server.addService(matchService, { no: kick }); server.addService(MatchService.service); http.createServer(clubService, { no: kick });";
        let club = "createServer.getClub:3, createServer.list:3, createServer.ping:3=kick, createServer.pong:4=clubs.pong, createServer.away:4=away, createServer.last:5=last";
        assert_eq!(
            told(text),
            [
                format!("thrift ClubService@2: {club}"),
                "grpc MatchService@7: addService.getMatch:7".into(),
                "grpc MatchService@8: addService.getMatch@8:8=kick".into()
            ]
        );
        assert!(told("http.createServer(Club, { kick() {} })").is_empty());
        let without_name = "require('thrift').createServer(ClubService, {\n  ,(id) { kick(id); },\n  list: async () => 1\n});";
        assert_eq!(told(without_name), ["thrift ClubService@1: createServer.list:3"]);
    }

    #[test]
    fn an_object_can_stand_in_the_one_variable_of_its_name() {
        let object = "const handlers = ({ getClub: () => 1, kick } satisfies Kit);\n";
        let call = "server.addService(ClubService.service, handlers);";
        assert_eq!(told(&[object, call].concat()), ["grpc ClubService@2: handlers.getClub:1, handlers.kick:1=kick"]);
        assert!(told(&[object, object, call].concat()).is_empty());
        assert!(told(&["const handlers = make();", call].concat()).is_empty());
        for around in ["(handlers) => {", "handlers => {", "function f({ handlers }) {", "(a = (handlers) => 1) => {"] {
            assert!(told(&format!("{object}const f = {around} {call} }};")).is_empty(), "{around}");
        }
        assert_eq!(told(&format!("{object}const f = (club) => {{ {call} }};")).len(), 1);
    }

    #[test]
    fn this_is_the_class_that_the_object_is_written_in() {
        let class = |start: &str, end: &str| {
            format!("class League {{ start() {{ {start} server.addService(Club.service, {{ kick: this.kick.bind(this) }}); {end} }} }}")
        };
        assert_eq!(told(&class("", "")), ["grpc Club@1: addService.kick:1=League.kick"]);
        assert_eq!(told(&class("(() => {", "})()")), ["grpc Club@1: addService.kick:1=League.kick"]);
        assert_eq!(told(&class("(function () {", "})()")), ["grpc Club@1: "]);
    }

    #[test]
    fn the_handlers_of_a_literal_are_found_by_its_place() {
        let text = "const thrift = 1, kit = { a() {} }; createServer(Club, { kick() {} }); createServer(Club, kit); s.addService(Club.service, { kick() {} })";
        with_tree(text, |index| {
            let at = |object: &str, from: usize| contract_members_at(index, from + text[from..].find(object).unwrap()).map(|members| members.len());
            assert_eq!(at("{ kick", 0), Some(1));
            assert_eq!(at("{ a", 0), None);
            assert_eq!(at("{ kick", text.find("s.add").unwrap()), None);
        });
    }
}
