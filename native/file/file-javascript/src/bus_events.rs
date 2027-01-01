//! Events that a file sends and hears.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::index::Index;
use crate::reactive_cells::parts::arguments_of;
use crate::records::{BusEvent, Text};
use crate::shared::node_helpers::{is_function, param_names, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// What a call does with a bus.
///
// port: src/extractors/plugins/javascript/bus-events.ts#BUS_METHODS@92fd310a1ec7
fn bus_method(name: &str) -> Option<&'static str> {
    match name {
        "emit" | "$emit" => Some("emit"),
        "on" | "$on" | "once" | "$once" | "addListener" => Some("listen"),
        _ => None,
    }
}

/// `CMD_RELOAD`, `LEAGUE_EVENTS.CLUB_SAVED`.
///
// port: src/extractors/plugins/javascript/bus-events.ts#CONSTANT_NAME@25e4d8a5a416
fn is_constant_name(name: &str) -> bool {
    js_regex!(r"^[A-Z][A-Z0-9_]*$").test(name)
}

/// What stands in a call for an event or a listener. `within` is the function whose parameter it is.
struct Named<'t> {
    reference: Text<'t>,
    within: Option<Text<'t>>,
}

impl<'t> Named<'t> {
    fn free(reference: impl Into<Text<'t>>) -> Self {
        Named { reference: reference.into(), within: None }
    }
}

/// The names of a module.
struct Module<'i, 't> {
    index: &'i Index<'t>,
    imported: LookupSet<&'t str>,
    declared: LookupMap<&'t str, Option<Node<'t>>>,
}

/// The calls that a file makes on a bus of the whole application: `emitter.emit(CLUB_SAVED, club)`, `bus.on(CLUB_SAVED, refresh)`,
/// and the calls of what it loads that hand on an event and a function.
///
/// The bus is a name of the module that reads like one or is made as one. An event is a text, a constant of the module, or a
/// parameter of the function around the call. A listener that is written in place has no name and is left out.
///
// port: src/extractors/plugins/javascript/bus-events.ts#busEvents@e52a9d1ec7e0
pub fn bus_events<'t>(index: &Index<'t>) -> Vec<BusEvent<'t>> {
    let is_direct = || js_regex!(r"\.\$?(?:emit|on|once|addListener)\s*\(").test(index.text);
    if !is_direct() && !js_regex!(r#"\b[A-Za-z_$][\w$]*\s*\(\s*(?:['"]|[A-Z][\w$]*[.,\s])"#).test(index.text) {
        return Vec::new();
    }
    let module = Module::of(index);
    index.of(kinds().call_expression).filter_map(|call| module.event_of(call)).collect()
}

impl<'i, 't> Module<'i, 't> {
    fn of(index: &'i Index<'t>) -> Self {
        let (k, f) = (kinds(), fields());
        let mut module = Module { index, imported: LookupSet::default(), declared: LookupMap::new() };
        for statement in index.tree.root().named_children() {
            if statement.is(k.import_statement) {
                for name in index.below(statement, k.identifier) {
                    // The name that the module has for it, before `as`, is none of this file.
                    let is_foreign = name
                        .parent()
                        .is_some_and(|around| around.is(k.import_specifier) && around.child(f.alias).is_some() && around.child(f.name) == Some(name));
                    if !is_foreign {
                        module.imported.insert(name.text());
                    }
                }
                continue;
            }
            let declaration = if statement.is(k.export_statement) { statement.child(f.declaration) } else { Some(statement) };
            let declaration = declaration.filter(|declaration| declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
            for declarator in declaration.into_iter().flat_map(Node::named_children).filter(|declarator| declarator.is(k.variable_declarator)) {
                if let Some(name) = declarator.child_of(f.name, k.identifier) {
                    module.declared.insert(name.text(), declarator.child(f.value));
                }
            }
        }
        module
    }

    fn has(&self, name: &str) -> bool {
        self.imported.contains(name) || self.declared.contains_key(name)
    }

    fn value(&self, name: &str) -> Option<Node<'t>> {
        self.declared.get(name).copied().flatten()
    }

    // port: src/extractors/plugins/javascript/data-sources.ts#EMITTER_NAME_RE@b67939e90549
    // port: src/extractors/plugins/javascript/bus-events.ts#CREATES_BUS@6c3681fa7891
    fn is_bus(&self, name: &str) -> bool {
        let reads_like_one =
            || js_regex!(r"^(?:bus|emitter|events|eventBus|eventEmitter|eventHub|eventManager|hub|pubsub)$|EventBus$|Emitter$|EventManager$").test(name);
        let makes_one = |value: Node| {
            js_regex!(r"^(?:mitt|createNanoEvents|emitter)\s*\(|^new\s+(?:\w+\.)?(?:EventEmitter\d*|Vue|TinyEmitter|Emitter)\s*\(").test(value.text())
        };
        self.has(name) && (reads_like_one() || self.value(name).is_some_and(makes_one))
    }

    /// The parameter of this name of a function around a node, `#n`, where that function has a name.
    fn parameter(&self, name: &str, at: Node<'t>) -> Option<Named<'t>> {
        let functions = at.around().filter(|node| is_function(*node));
        let (function, number) =
            functions.filter_map(|function| Some((function, param_names(self.index, function).iter().position(|parameter| parameter == name)?))).next()?;
        let within = function_name(function).filter(|name| !name.is_empty())?;
        Some(Named { reference: format!("#{number}").into(), within: Some(within.into()) })
    }

    /// A text, a constant of the module, or a parameter of the function around it.
    fn event(&self, node: Node<'t>, constants_only: bool) -> Option<Named<'t>> {
        let quoted = |text| Some(Named::free(format!("'{text}'")));
        if let Some(text) = literal_text(node) {
            return quoted(text);
        }
        let text = node.text();
        if node.is(kinds().identifier) {
            let may_be = || !constants_only || is_constant_name(text);
            if let Some(held) = self.value(text).and_then(literal_text) {
                return may_be().then(|| quoted(held)).flatten();
            }
            if self.has(text) {
                return may_be().then(|| Named::free(text));
            }
            return if constants_only { None } else { self.parameter(text, node) };
        }
        if node.is(kinds().member_expression) && js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$").test(text) {
            let (first, last) = (text.split('.').next().unwrap_or_default(), text.rsplit('.').next().unwrap_or_default());
            return (self.has(first) && (!constants_only || is_constant_name(last))).then(|| Named::free(text));
        }
        None
    }

    /// A function by its name, `this.kick` too, or a parameter of the function around it.
    fn handler(&self, node: Node<'t>) -> Option<Named<'t>> {
        let text = node.text();
        if node.is(kinds().member_expression) && js_regex!(r"^this\.[A-Za-z_$][\w$]*$").test(text) {
            return Some(Named::free(text));
        }
        node.is(kinds().identifier).then(|| self.parameter(text, node).unwrap_or_else(|| Named::free(text)))
    }

    fn event_of(&self, call: Node<'t>) -> Option<BusEvent<'t>> {
        let (k, f) = (kinds(), fields());
        let callee = call.child(f.function)?;
        let args = || -> Vec<Node<'t>> { arguments_of(call).collect() };
        let line = self.index.line(call);
        if callee.is(k.member_expression) {
            let kind = callee.text_of(f.property).and_then(bus_method)?;
            let bus = callee.child_of(f.object, k.identifier).map(Node::text).filter(|name| self.is_bus(name))?;
            let args = args();
            let listens = kind == "listen";
            if args.len() < if listens { 2 } else { 1 } {
                return None;
            }
            let event = self.event(args[0], false)?;
            let handler = if listens { Some(self.handler(args[1])?) } else { None };
            let of_handler = handler.as_ref().and_then(|handler| handler.within.clone());
            // One function supplies all that it hands on.
            if event.within.is_some() && of_handler.is_some() && event.within != of_handler {
                return None;
            }
            let handler = handler.map(|handler| handler.reference);
            return Some(BusEvent { kind, bus: bus.into(), args: None, event: Some(event.reference), handler, within: event.within.or(of_handler), line });
        }
        if !callee.is(k.identifier) || !self.imported.contains(callee.text()) {
            return None;
        }
        // A function that may hand its parameters on: the name of an event beside a function.
        let args = args();
        if !(2..=4).contains(&args.len()) {
            return None;
        }
        let events: Vec<_> = args.iter().map(|arg| self.event(*arg, true)).collect();
        let handlers: Vec<_> = args.iter().map(|arg| self.handler(*arg).filter(|handler| handler.within.is_none())).collect();
        if !events.iter().any(Option::is_some) || !events.iter().zip(&handlers).any(|(event, handler)| event.is_none() && handler.is_some()) {
            return None;
        }
        let args = events.into_iter().zip(handlers).map(|(event, handler)| event.or(handler).map_or("".into(), |named| named.reference));
        Some(BusEvent { kind: "call", bus: callee.text().into(), args: Some(args.collect()), line, ..BusEvent::default() })
    }
}

/// What a text says that reads like the name of an event.
///
// port: src/extractors/plugins/javascript/bus-events.ts#literalText@5543981616e0
fn literal_text(node: Node<'_>) -> Option<&str> {
    let is_text = node.is(kinds().string) || node.is(kinds().template_string) && !node.text().contains("${");
    Some(unquoted(node.text())).filter(|text| is_text && js_regex!(r"^[\w:./-]{1,80}$").test(*text))
}

/// The name of a function, or of what it is assigned to.
///
// port: src/extractors/plugins/javascript/bus-events.ts#functionName@5d6a1b67e38d
fn function_name(function: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let own = function.text_of(f.name);
    if own.is_some() && !function.is(k.function_expression) {
        return own;
    }
    match function.parent() {
        Some(around) if around.is(k.variable_declarator) => around.child_of(f.name, k.identifier).map(Node::text),
        Some(around) if around.is(k.pair) => around.text_of(f.key),
        _ => own,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn what_a_file_sends_and_hears() {
        let text = r#"import mitt from "mitt";
import { CLUB_SAVED as SAVED, LEAGUE, relay, matchBus as board } from "./league";
const table = mitt();
const lost = "club:lost";
export const eventBus = make();
eventBus.emit(SAVED, 1);
eventBus.$on(LEAGUE.CLUB_LOST, refresh);
table.once(lost, this.reload);
eventBus.on("goal", () => 1);
eventBus.on("goal");
board.emit("x");
matchBus.emit("x");
function hear(name, run) { eventBus.on(name, run); }
const send = (name) => { eventBus.emit(name); };
const both = (name) => function (run) { eventBus.on(name, run); };
const kit = { tell: function (a, b) { eventBus.addListener(b, a); } };
(function (name) { eventBus.emit(name); })();
relay(LEAGUE.GOAL, refresh, 3);
relay("goal", refresh);
relay(lost, refresh);
relay(refresh, "goal", 1, 2, 3);
relay("goal", LEAGUE.GOAL);
emitter.emit("x");
eventBus.emit(`goal-${1}`);
eventBus.emit(`goal`);
"#;
        with_tree(text, |index| {
            let line = |event: &BusEvent| {
                let of = |text: &Option<Text>| text.as_deref().unwrap_or("-").to_owned();
                let args = event.args.as_ref().map(|args| format!(" {args:?}")).unwrap_or_default();
                format!("{} {} {} {} {} {}{args}", event.line, event.kind, event.bus, of(&event.event), of(&event.handler), of(&event.within))
            };
            let expected = [
                "6 emit eventBus SAVED - -",
                "7 listen eventBus LEAGUE.CLUB_LOST refresh -",
                "8 listen table 'club:lost' this.reload -",
                "13 listen eventBus #0 #1 hear",
                "14 emit eventBus #0 - send",
                "15 listen eventBus #0 run both",
                "16 listen eventBus #1 #0 tell",
                r#"18 call relay - - - ["LEAGUE.GOAL", "refresh", ""]"#,
                r#"19 call relay - - - ["'goal'", "refresh"]"#,
                "25 emit eventBus 'goal' - -",
            ];
            assert_eq!(bus_events(index).iter().map(line).collect::<Vec<_>>(), expected);
        });
    }
}
