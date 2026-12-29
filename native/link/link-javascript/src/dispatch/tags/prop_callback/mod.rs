//! A function that a component gets in a prop: `<ClubDialog onSave={saveClub} />`, and in the dialog `props.onSave(club)`. What the
//! dialog calls is the function of whoever writes the tag.

mod bindings;
mod calls;
mod maps;
mod targets;

use crate::dispatch::tags::scripts::Scripts;
use bindings::Bindings;
use calls::PropCalls;
use js_regex::js_regex;
use link_api::{Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink};
use link_shared::written::after_last;
use model::{Confidence, FileId};

/// A component: that of a file, or with a name one that stands beside its user in the same file.
type Component = (FileId, Option<Text>);

/// The links of `prop-callback`: from every call of a prop to each function that a user of the component binds the prop to.
// port: src/extractors/plugins/javascript/dispatch.ts#JsPropCallbackResolver.resolve@441dda0b23a5
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let scripts = Scripts::of(cx)?;
    let bindings = Bindings::of(&scripts)?;
    let mut links = Vec::new();
    for (component, by_prop) in bindings.rows() {
        let child = scripts.read(component.0);
        for (prop, _) in by_prop.rows() {
            let name = cx.run.texts.get(*prop);
            // The function of that name is then the component's own.
            if child.spans.iter().any(|span| !child.is_signature(span.symbol) && after_last(cx.run.texts.get(span.symbol), ".") == name) {
                continue;
            }
            let targets = targets::targets_of(&scripts, &bindings, *component, *prop)?;
            if targets.is_empty() {
                continue;
            }
            for (source, call_name) in PropCalls::of(&scripts, *component, name).callers() {
                links.extend(targets.iter().map(|target| DispatchLink {
                    via_usage: target.usage.clone(),
                    ..DispatchLink::between(source, call_name, target.at, Confidence::Inferred)
                }));
            }
        }
    }
    Ok(links)
}

/// Whether an attribute of a tag stands for a prop that a function may be bound to.
pub fn is_prop(event: &str) -> bool {
    bindings::PropOf::event(event).is_some()
}

/// Whether React's convention makes a name that of a callback: `onPress`, `onModalClose`.
fn is_callback_name(name: &str) -> bool {
    js_regex!(r"^on[A-Z]\w*$").test(name)
}
