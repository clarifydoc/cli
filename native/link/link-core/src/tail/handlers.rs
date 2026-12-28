//! What the handlers of a template run, whose text no function holds: the links leave the `<component>` of the file.

use super::Tail;
use crate::calls::Site;
use crate::classes::Hit;
use crate::rules::BY_RECEIVER_TYPE;
use crate::{Cx, Link, Res, TypeRef};
use js_regex::js_regex;
use link_api::{NumberSet, Text};
use model::{says, ClassInfo, FileId, InteractiveElementInfo, SymbolLinkStrategy};

/// Adds the links of handlers that name a method which the class of the component inherits (`(click)="cancel()"` in a dialog
/// whose base declares `cancel`). A name that the file declares itself needs none: the handler names it in place.
// port: src/core/symbol-linker.ts#inheritedHandlerLinks@3b7487a5c291
pub(super) fn inherited_handler_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let (run, model) = (cx.run, cx.run.model());
    for analysis in run.files() {
        let (elements, classes) = (analysis.interactive_elements.of(model), analysis.classes.of(model));
        if elements.is_empty() || !classes.iter().any(|class| says(class.extends)) {
            continue;
        }
        let mut own: NumberSet<Text> = analysis.functions.of(model).iter().map(|function| function.name.into()).collect();
        for class in classes {
            let methods = class.methods.of(model).iter().map(|method| method.name);
            for name in methods.chain(class.properties.of(model).iter().map(|property| property.name)) {
                own.insert(name.into());
            }
        }
        for (element, handler) in handlers(cx, elements) {
            let Some(name) = js_regex!(r"^\s*(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:\(|$)").first_group(handler) else { continue };
            let name = run.texts.keep(name);
            // `own` holds what is done too.
            if !own.insert(name) {
                continue;
            }
            for class in classes.iter().filter(|class| says(class.extends)) {
                if let Some(target) = cx.from_another_class(class, analysis.file_path, name)? {
                    let link = Link::between((analysis.file_path, run.texts.keep("<component>"), element.line), name, target);
                    tail.links.add(link.by(SymbolLinkStrategy::Inheritance));
                    break;
                }
            }
        }
    }
    Ok(())
}

/// Adds the links of handlers that call a member of a field of the component (`(click)="downloads.resumeQueue()"`). The markup
/// closes over the instance, so the click is the call that the body of the class would write, `this.downloads.resumeQueue()`.
/// Only a receiver of a known type links: a field that nothing types is no evidence.
// port: src/core/symbol-linker.ts#fieldHandlerLinks@dc5a25acdb21
pub(super) fn field_handler_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let (run, model) = (cx.run, cx.run.model());
    for analysis in run.files() {
        let (elements, classes) = (analysis.interactive_elements.of(model), analysis.classes.of(model));
        if elements.is_empty() || classes.is_empty() {
            continue;
        }
        let mut done = NumberSet::default();
        for (element, handler) in handlers(cx, elements) {
            let read = js_regex!(r"^\s*(?:this\.)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*(?:\(|$)").first_group(handler);
            let Some((chain, (head, _))) = read.and_then(|chain| Some((run.texts.keep(chain), chain.split_once('.')?))) else { continue };
            if !done.insert(chain) {
                continue;
            }
            let called = run.texts.keep(&format!("this.{}", run.texts.get(chain)));
            for class in classes.iter().filter(|class| has_field(cx, class, head)) {
                let symbol = run.texts.member(run.class_name(class), run.texts.keep("<template>"));
                let found = cx.resolve_call_to_definition(Site::unwritten(analysis.file_path, symbol, called, element.line))?;
                if let Some(link) = found.filter(|link| BY_RECEIVER_TYPE.contains(&link.strategy)) {
                    tail.links.add(Link { source_symbol: run.texts.keep("<component>"), call_name: chain, ..link });
                    break;
                }
            }
        }
    }
    Ok(())
}

/// What the handlers of the elements call, each with its element: the function that it names, and each further one that a
/// handler of several statements calls.
// port: src/core/symbol-linker.ts#handlersOf@cf737dd0b9e4
fn handlers<'r, 'm>(cx: Cx<'r, 'm>, elements: &'m [InteractiveElementInfo]) -> impl Iterator<Item = (&'m InteractiveElementInfo, &'m str)> + use<'r, 'm> {
    let (run, model) = (cx.run, cx.run.model());
    elements.iter().filter(|element| says(element.handler)).flat_map(move |element| {
        let further = element.calls.map_or(&[][..], |calls| calls.of(model));
        element.handler.iter().chain(further).map(move |handler| (element, run.text(*handler)))
    })
}

/// Whether the class has the field, or takes it as a parameter of its constructor.
fn has_field(cx: Cx, class: &ClassInfo, field: &str) -> bool {
    let (run, model) = (cx.run, cx.run.model());
    let takes = || {
        let mut constructors = class.methods.of(model).iter().filter(|method| run.text(method.name) == "constructor");
        constructors.any(|method| method.params.of(model).iter().any(|param| run.text(param.name) == field))
    };
    class.properties.of(model).iter().any(|property| run.text(property.name) == field) || takes()
}

impl Cx<'_, '_> {
    /// The method of the name that the class has from another one.
    fn from_another_class(self, class: &ClassInfo, file: FileId, method: Text) -> Res<Option<Hit>> {
        let name = self.run.class_name(class);
        let found = self.instance_member(TypeRef { name, file }, method, None)?;
        Ok(found.filter(|found| found.file != file || !self.is_member_of(found.symbol, name)))
    }
}
