//! What a click on an item of a list runs. The script writes the items down with their functions (`{ label: "Sell", action: sell }`),
//! and the markup calls the one of whichever item was clicked (`@click="item.action()"`).

use crate::dispatch::tags::markup::members_read;
use crate::dispatch::tags::scripts::{Script, Scripts};
use crate::dispatch::targets::Span;
use crate::prop_values::at_key;
use link_api::{NumberSet, Res};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{said, Confidence};

/// The links of `loop-item-callback`: to the function of each item, for nobody can say which one is clicked.
// port: src/extractors/plugins/javascript/dispatch.ts#JsLoopItemCallbackResolver.resolve@b5c39912eff8
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let scripts = Scripts::of(cx)?;
    let mut links = Vec::new();
    for parent in cx.files() {
        let mut seen = NumberSet::default();
        for element in parent.interactive_elements.of(model) {
            let Some(handler) = said(element.handler) else { continue };
            for variable in element.scope.unwrap_or_default().of(model).iter().filter(|variable| variable.callbacks.is_some()) {
                let name = run.text(variable.name);
                for member in members_read(run.text(handler), name) {
                    let Some(functions) = run.texts.find(member).and_then(|member| at_key(run, variable.callbacks, member)) else { continue };
                    let call_name = run.texts.keep(&[name, ".", member].concat());
                    for span in functions.of(model).iter().flat_map(|function| named(scripts.read(parent.file_path), run.text(*function))) {
                        if seen.insert((element.line, call_name, span.symbol)) {
                            let source = Spot { file: parent.file_path, symbol: run.texts.keep("<setup>"), line: element.line };
                            links.push(DispatchLink::between(source, call_name, span.at(parent.file_path), Confidence::Inferred));
                        }
                    }
                }
            }
        }
    }
    Ok(links)
}

/// The function of a name. One that stands in the list itself has only the name of its place up to the line (`<items[].action@`), and
/// all of those are meant.
fn named(script: &Script, name: &str) -> Vec<Span> {
    if name.ends_with('@') {
        script.spans_from(name)
    } else {
        script.function_named(name).into_iter().collect()
    }
}
