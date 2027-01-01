//! Listeners on the events of a component that the code opens.
//!
//! `const modal = this.modals.open(ConfirmDialog)` and `modal.componentInstance.confirmed.subscribe(…)` say in code what
//! `(confirmed)="…"` says in a template. What the reference itself tells is one too: that the dialog is closed, or put aside.

use file_tree::Node;
use js_regex::js_regex;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::reactive_cells::parts::arguments_of;
use crate::records::{ComponentSubscription, Text};
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/component-subscriptions.ts#componentSubscriptions@e4b85d1e216c
pub fn component_subscriptions<'t>(index: &Index<'t>) -> Vec<ComponentSubscription<'t>> {
    if !js_regex!(r"componentInstance|\.(?:closed|dismissed|result|afterClosed)\b").test(index.text) {
        return Vec::new();
    }
    index.of(kinds().call_expression).filter_map(|call| subscription_of(index, call)).collect()
}

/// What a call listens to: `ref.result.then(…)`, `ref.closed.subscribe(…)`, or an output of the component behind
/// `ref.componentInstance`, through `pipe` too.
///
// port: src/extractors/plugins/javascript/component-subscriptions.ts#subscriptionOf@7b6463d32822
pub fn subscription_of<'t>(index: &Index<'t>, call: Node<'t>) -> Option<ComponentSubscription<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child_of(f.function, k.member_expression)?;
    let object = callee.child(f.object);
    match callee.text_of(f.property)? {
        "then" => return outcome_of(index, object?, call),
        "subscribe" => {}
        _ => return None,
    }
    let mut source = object?;
    while source.is(k.call_expression) {
        let inner = source.child_of(f.function, k.member_expression)?;
        match inner.text_of(f.property)? {
            "afterClosed" => return outcome_of(index, source, call),
            "pipe" => source = inner.child(f.object)?,
            _ => return None,
        }
    }
    let event = source.text_of(f.property).filter(|_| source.is(k.member_expression))?;
    if outcome(event).is_some() {
        return outcome_of(index, source, call);
    }
    let mut instance = source.child(f.object)?;
    let mut component = None;
    // `(ref.componentInstance as EditDialog)` names the component itself.
    if let Some(cast) = instance.named_child(0).filter(|cast| instance.is(k.parenthesized_expression) && cast.is(k.as_expression)) {
        component = cast.named_child(1).map(Node::text).filter(|of| of.starts_with(|first: char| first.is_ascii_uppercase()) && is_name(of));
        instance = cast.named_child(0)?;
    }
    if event.is_empty() || !instance.is(k.member_expression) || instance.text_of(f.property) != Some("componentInstance") {
        return None;
    }
    let component = component.or_else(|| opened_component(index, instance.child(f.object)?, call))?;
    Some(ComponentSubscription { component: component.into(), event: event.into(), line: index.line(call), ..ComponentSubscription::default() })
}

/// What a reference to a dialog tells of its end, and whether that is that it was closed or put aside.
///
// port: src/extractors/plugins/javascript/component-subscriptions.ts#OUTCOMES@5feb881749e3
fn outcome(event: &str) -> Option<&'static str> {
    match event {
        "closed" | "result" | "afterClosed" => Some("close"),
        "dismissed" => Some("dismiss"),
        _ => None,
    }
}

/// `ref.closed`, `ref.dismissed`, `ref.result` and `ref.afterClosed()` of a reference to a dialog that this function opens.
///
// port: src/extractors/plugins/javascript/component-subscriptions.ts#outcomeOf@d1104b86aeae
fn outcome_of<'t>(index: &Index<'t>, source: Node<'t>, call: Node<'t>) -> Option<ComponentSubscription<'t>> {
    let (k, f) = (kinds(), fields());
    let member = if source.is(k.call_expression) { source.child(f.function)? } else { source };
    let event: Text = member.text_of(f.property).filter(|_| member.is(k.member_expression))?.into();
    let result = outcome(&event)?;
    let component = opened_component(index, member.child(f.object)?, call)?.into();
    // A callback with a parameter takes what the dialog was closed with.
    let callback = arguments_of(call).next().filter(|callback| callback.is_one_of(&[k.arrow_function, k.function_expression]));
    let params = callback.and_then(|callback| callback.child(f.parameters).or_else(|| callback.child(f.parameter)));
    let takes_result = params.is_some_and(|params| params.is(k.identifier) || params.named_child(0).is_some());
    Some(ComponentSubscription { component, event, line: index.line(call), result: Some(result), takes_result })
}

/// The class that the dialog of a reference is opened with in the function around: `ref = this.modals.open(ConfirmDialog)`, or
/// the member that holds the class (`this.editDialog`). Nothing where the reference is given anything else too.
///
// port: src/extractors/plugins/javascript/component-subscriptions.ts#openedComponent@d5367ee3ad08
fn opened_component<'t>(index: &Index<'t>, reference: Node<'t>, at: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    if !reference.is_one_of(&[k.identifier, k.member_expression]) {
        return None;
    }
    let name = Some(reference.text());
    let functions = [k.function_declaration, k.function_expression, k.arrow_function, k.method_definition];
    let scope = at.around().find(|around| around.is_one_of(&functions))?;
    let declared = index.below(scope, k.variable_declarator).filter(|given| given.text_of(f.name) == name).filter_map(|given| given.child(f.value));
    let assigned = index.below(scope, k.assignment_expression).filter(|given| given.text_of(f.left) == name).filter_map(|given| given.child(f.right));
    let mut opened = declared.chain(assigned).map(opened_by);
    let first = opened.next()??;
    opened.all(|other| other == Some(first)).then_some(first)
}

/// The class that a call opens, by its name or by the member of `this` that holds it.
fn opened_by(value: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let callee = value.child_of(f.function, k.member_expression).filter(|_| value.is(k.call_expression))?;
    let first = arguments_of(value).next().filter(|_| callee.text_of(f.property) == Some("open"))?;
    let text = first.text();
    let is_class = first.is(k.identifier) && text.starts_with(|first: char| first.is_ascii_uppercase());
    let is_held = first.is(k.member_expression) && text.strip_prefix("this.").is_some_and(is_name);
    (is_class || is_held).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{with_grammar, with_tree};
    use crate::Grammar;

    fn read(body: &str) -> Vec<String> {
        with_tree(&["class Club { edit() { ", body, " } }"].concat(), |index| {
            let told = |of: ComponentSubscription| format!("{} {} {} {}", of.component, of.event, of.result.unwrap_or("-"), of.takes_result);
            component_subscriptions(index).into_iter().map(told).collect()
        })
    }

    #[test]
    fn an_output_of_an_opened_component_is_listened_to() {
        let open = "const ref = this.modals.open(/* one */ EditDialog, { size: 1 }); ";
        assert_eq!(read(&[open, "ref.componentInstance.saved.pipe(first()).subscribe(() => 1)"].concat()), ["EditDialog saved - false"]);
        assert_eq!(read("(ref.componentInstance as EditDialog).saved.subscribe(go)"), ["EditDialog saved - false"]);
        assert_eq!(read(&[open, "(ref.componentInstance as any).saved.subscribe(go)"].concat()), ["EditDialog saved - false"]);
        assert_eq!(read(&[open, "ref.componentInstance.saved.map(x).subscribe(go); ref.saved.subscribe(go); ref.componentInstance.then()"].concat()), [""; 0]);
    }

    #[test]
    fn the_end_of_a_dialog_is_told() {
        let open = "this.ref = this.modals.open(this.editDialog); ";
        let told = [
            "this.ref.result.then((club) => 1)",
            "this.ref.closed.subscribe(club => 1)",
            "this.ref.afterClosed().pipe(take(1)).subscribe(function () {})",
            "this.ref.dismissed.pipe(x).subscribe(go)",
        ];
        assert_eq!(
            read(&[open, &told.join("; ")].concat()),
            [
                "this.editDialog result close true",
                "this.editDialog closed close true",
                "this.editDialog afterClosed close false",
                "this.editDialog dismissed dismiss false"
            ]
        );
    }

    /// It is no comment to what reads the arguments of a call.
    #[test]
    fn a_comment_of_a_page_is_an_argument() {
        let read = |text| with_grammar(Grammar::JavaScript, text, |index| component_subscriptions(index).len());
        assert_eq!(read("class Club { edit() { const ref = this.modals.open(/* one */ EditDialog); ref.closed.subscribe(go) } }"), 1);
        assert_eq!(read("class Club { edit() { const ref = this.modals.open(<!-- one\n EditDialog); ref.closed.subscribe(go) } }"), 0);
    }

    #[test]
    fn a_reference_that_is_given_anything_else_says_nothing() {
        for other in ["ref = null;", "ref = this.modals.open(CarDialog);", "ref = this.modals.show(EditDialog);", "ref = this.modals.open(dialog);"] {
            assert_eq!(read(&["let ref = this.modals.open(EditDialog); ", other, " ref.closed.subscribe(go)"].concat()), [""; 0], "{other}");
        }
    }

    #[test]
    fn a_comment_of_html_is_the_first_argument() {
        let texts = ["open(EditDialog, <!-- one\n); ref.closed.subscribe(<!-- two\n(club) => 1)", "open(<!-- one\nEditDialog); ref.closed.subscribe(go)"];
        let read = |text: &str| {
            let text = ["function edit() { const ref = this.modals.", text, " }"].concat();
            with_grammar(Grammar::JavaScript, &text, |index| component_subscriptions(index).iter().map(|of| of.takes_result).collect::<Vec<_>>())
        };
        assert_eq!(texts.map(read), [vec![false], vec![]]);
    }
}
