//! Signals of Angular that a call reads its receiver from.

use file_tree::Node;
use js_regex::js_regex;
use model::trim;

use crate::di::{container_lookup, names_receiver_type, InjectedType};
use crate::index::Index;
use crate::syntax::{fields, kinds, Steps};

/// The type of what a call is made on where that is what a signal holds: `ClubService` for `this.clubs().rename(…)` with
/// `clubs = input.required<ClubService>()`. A field that states no type, and one that is no signal, says nothing.
///
// port: src/extractors/plugins/javascript/signal-receivers.ts#signalReceiverTypeOfCall@c8ffdf7d9aa7
pub fn signal_receiver_type_of_call<'t>(index: &Index<'t>, call: Node<'t>) -> Option<InjectedType<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child_of(f.function, k.member_expression).filter(|_| call.is(k.call_expression))?;
    signal_receiver_type(index, callee.child_of(f.object, k.call_expression)?)
}

/// The type that the field of `this.clubs()` holds. A plain `clubs()` calls a function.
///
// port: src/extractors/plugins/javascript/signal-receivers.ts#signalReceiverType@11a587b059b6
fn signal_receiver_type<'t>(index: &Index<'t>, read: Node<'t>) -> Option<InjectedType<'t>> {
    let (k, f) = (kinds(), fields());
    if read.child(f.arguments).is_some_and(|arguments| arguments.named_child_count() > 0) {
        return None;
    }
    let field = read.child_of(f.function, k.member_expression)?;
    field.child_of(f.object, k.this)?;
    let name = field.text_of(f.property).filter(|name| !name.is_empty())?;
    let body = read.around().find(|around| around.is(k.class_body))?;
    let is_named = |member: &Node<'t>| member.child(f.name).or_else(|| member.child(f.property)).is_some_and(|word| word.text() == name);
    let member = body.named_children().find(|member| member.is_one_of(&[k.public_field_definition, k.field_definition]) && is_named(member))?;
    annotated_signal(member.child(f.type_name)).or_else(|| created_signal(index, member.child(f.value)))
}

/// The type in the annotation of a field: `clubs: Signal<ClubService>`.
///
// port: src/extractors/plugins/javascript/signal-receivers.ts#annotatedSignal@d808fa108180
// port: src/extractors/plugins/javascript/signal-receivers.ts#SIGNAL_TYPES@6a50bdf48375
fn annotated_signal(annotation: Option<Node<'_>>) -> Option<InjectedType<'_>> {
    let k = kinds();
    let of = annotation?.named_child(0).filter(|of| of.is(k.generic_type))?;
    let signal = of.child(fields().name).or_else(|| of.named_child(0))?.text();
    if !matches!(signal, "Signal" | "WritableSignal" | "InputSignal" | "InputSignalWithTransform" | "ModelSignal") {
        return None;
    }
    held(of.named_children().find(|child| child.is(k.type_arguments))?.named_child(0)?.text())
}

/// The type of a signal that a field makes: `signal<ClubService>(…)`, `computed(() => inject(ClubService))`.
///
// port: src/extractors/plugins/javascript/signal-receivers.ts#createdSignal@36027124f89f
// port: src/extractors/plugins/javascript/signal-receivers.ts#SIGNAL_FACTORIES@95ad0c6c445f
fn created_signal<'t>(index: &Index<'t>, value: Option<Node<'t>>) -> Option<InjectedType<'t>> {
    let (k, f) = (kinds(), fields());
    let call = value?.under(&[k.parenthesized_expression, k.as_expression, k.non_null_expression]).filter(|call| call.is(k.call_expression))?;
    if !js_regex!(r"^(?:signal|input|input\.required|model|model\.required|computed|linkedSignal)$").test(call.text_of(f.function)?) {
        return None;
    }
    let stated = call.child(f.type_arguments).and_then(|list| list.named_child(0)).and_then(|of| held(of.text()));
    if stated.is_some() {
        return stated;
    }
    let first = call.child(f.arguments)?.named_child(0)?;
    if first.is(k.call_expression) {
        return container_lookup(index, first);
    }
    let mut result = first.child(f.body).filter(|_| first.is(k.arrow_function))?;
    if result.is(k.statement_block) {
        result = model::only(result.named_children().filter(|statement| statement.is(k.return_statement)))?.named_child(0)?;
    }
    container_lookup(index, result).filter(|_| result.is(k.call_expression))
}

/// The one class that a type names, without `null` and `undefined`.
///
// port: src/extractors/plugins/javascript/signal-receivers.ts#held@a8c7ac9c7920
fn held(text: &str) -> Option<InjectedType<'_>> {
    let member = text.split('|').map(trim).find(|member| !matches!(*member, "" | "null" | "undefined")).filter(|_| names_receiver_type(text))?;
    Some(InjectedType { of: member.into(), qualifier: None })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, with_tree};

    /// The type of what `rename` is called on in a class with this field.
    fn holds(field: &str, call: &str) -> Option<String> {
        with_tree(&format!("class Page {{ {field}; save() {{ {call}; }} }}"), |index| {
            signal_receiver_type_of_call(index, at(index, call)).map(|found| found.of.into_owned())
        })
    }

    #[test]
    fn a_signal_holds_what_its_field_states() {
        for field in [
            "clubs = input.required<ClubService>()",
            "clubs = signal<null | ClubService>(null)",
            "clubs: Signal<ClubService> = make()",
            "clubs = (computed(() => inject(ClubService)) as any)",
            "clubs = computed(() => { log(); return inject(ClubService) })",
            "clubs = model(inject(ClubService))",
        ] {
            assert_eq!(holds(field, "this.clubs().rename()").as_deref(), Some("ClubService"), "{field}");
        }
        for field in ["clubs = signal(0)", "clubs = load<ClubService>()", "clubs: List<ClubService>", "clubs = signal<string>('')", "players = signal<Club>()"]
        {
            assert_eq!(holds(field, "this.clubs().rename()"), None, "{field}");
        }
        for call in ["clubs().rename()", "this.clubs(1).rename()", "this.clubs.rename()", "other.clubs().rename()"] {
            assert_eq!(holds("clubs = signal<Club>()", call), None, "{call}");
        }
    }
}
