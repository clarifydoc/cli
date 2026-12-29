//! What the handlers of a template run, whose text no function holds: the links leave the `<component>` of the file.

use super::Tail;
use crate::calls::Site;
use crate::classes::Hit;
use crate::rules::BY_RECEIVER_TYPE;
use crate::{Cx, Link, Res, TypeRef};
use js_regex::js_regex;
use link_api::{NumberSet, Text};
use link_shared::dispatch::COMPONENT;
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
                if let Some(target) = cx.inherited_from_another(class, analysis.file_path, name)? {
                    let link = Link::between((analysis.file_path, run.texts.keep(COMPONENT), element.line), name, target);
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
                    tail.links.add(Link { source_symbol: run.texts.keep(COMPONENT), call_name: chain, ..link });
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
    fn inherited_from_another(self, class: &ClassInfo, file: FileId, method: Text) -> Res<Option<Hit>> {
        let name = self.run.class_name(class);
        let found = self.instance_member(TypeRef { name, file }, method, None)?;
        Ok(found.filter(|found| found.file != file || !self.is_member_of(found.symbol, name)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Links;
    use crate::tests::{
        class, classes, fields, function, functions, import, imports, link_shown, list, method, object, param, params, with_run, Given, BY_PATH, PATH_HOOKS,
    };

    fn element(line: u32, handler: &str, more: &str) -> String {
        object(&[&format!(r#""element":"button","event":"click","line":{line},"handler":"{handler}""#), more])
    }

    /// The links of both steps: `line call > file symbol:line`.
    fn links(step: fn(&mut Tail) -> Res<()>, elements: &[String], own: &[&str]) -> Vec<String> {
        let base = classes(&[class("Dialog", [1, 9], &[method("cancel", 2), method("close", 3)], ""), class("Queue", [11, 19], &[method("resume", 12)], "")]);
        let more = imports(&[import("dialog.ts", r#""specifiers":["Dialog","Queue"]"#)]);
        let file = fields(&[&more, &list("interactiveElements", elements), &fields(own)]);
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("dialog.ts", &base), ("transfer.ts", &file)]), |cx| {
            let mut tail = Tail::new(cx, Links::default());
            step(&mut tail).unwrap();
            let text = |text| cx.run.texts.get(text);
            let shown = |link: &Link| {
                assert_eq!(text(link.source_symbol), "<component>");
                format!("{} {} > {}", link.source_line, text(link.call_name), link_shown(cx.run, link))
            };
            tail.links.iter().map(|(_, link)| shown(link)).collect()
        })
    }

    const IS_DIALOG: &str = r#""extends":"Dialog""#;

    #[test]
    fn a_handler_runs_the_method_that_the_component_inherits() {
        let component = classes(&[class("Transfer", [1, 9], &[method("sign", 2)], IS_DIALOG)]);
        let of = |elements: &[String]| links(inherited_handler_links, elements, &[&component]);
        assert_eq!(of(&[element(20, "cancel()", "")]), ["20 cancel > dialog.ts Dialog.cancel:2"]);
        for handler in ["cancel", " this.cancel ( ) ", "this.cancel"] {
            assert_eq!(of(&[element(20, handler, "")]), ["20 cancel > dialog.ts Dialog.cancel:2"], "{handler}");
        }
        for handler in ["sign()", "gone()", "queue.cancel()", "cancel + 1", "!cancel()", ""] {
            assert_eq!(of(&[element(20, handler, "")]), [""; 0], "{handler}");
        }
        assert_eq!(of(&[element(20, "cancel()", ""), element(21, "cancel()", "")]).len(), 1, "one link for a name");
        let several = element(20, "sign()", r#""calls":["cancel","close"]"#);
        assert_eq!(of(&[several]), ["20 cancel > dialog.ts Dialog.cancel:2", "20 close > dialog.ts Dialog.close:3"], "it has more statements");
        let without = object(&[r#""element":"button","event":"click","line":20,"handler":null,"calls":["cancel"]"#]);
        assert_eq!(of(&[without]), [""; 0]);
    }

    #[test]
    fn what_the_file_declares_itself_needs_no_link() {
        let of = |own: &[&str]| links(inherited_handler_links, &[element(20, "cancel()", "")], own).len();
        let component = |more: &str| classes(&[class("Transfer", [1, 9], &[], &fields(&[IS_DIALOG, more]))]);
        assert_eq!(of(&[&component("")]), 1);
        assert_eq!(of(&[&component(""), &functions(&[method("cancel", 12)])]), 0, "a function");
        assert_eq!(of(&[&component(r#""properties":[{"name":"cancel"}]"#)]), 0, "a property");
        assert_eq!(of(&[&classes(&[class("Transfer", [1, 9], &[], "")])]), 0, "no class has a base");
        let base = class("Side", [1, 9], &[method("rest", 2)], "");
        let below = class("Transfer", [11, 19], &[], r#""extends":"Side""#);
        assert_eq!(links(inherited_handler_links, &[element(20, "rest()", "")], &[&classes(&[base, below])]), [""; 0], "the base stands in the file");
    }

    #[test]
    fn a_handler_runs_the_method_of_a_field_whose_type_is_known() {
        let takes = |more: &str| function("constructor", [2, 2], &params(&[more]));
        let field = r#""properties":[{"name":"queue","type":"Queue"},{"name":"other","type":null}]"#;
        let of = |handler: &str, class: String| links(field_handler_links, &[element(20, handler, "")], &[&classes(&[class])]);
        let transfer = |methods: &[String], more: &str| class("Transfer", [1, 9], methods, more);
        assert_eq!(of("queue.resume()", transfer(&[], field)), ["20 queue.resume > dialog.ts Queue.resume:12"]);
        assert_eq!(of(" this.queue.resume ()", transfer(&[], field)), ["20 queue.resume > dialog.ts Queue.resume:12"]);
        for handler in ["other.resume()", "gone.resume()", "queue.gone()", "resume()", "queue?.resume()", "queue.resume + 1"] {
            assert_eq!(of(handler, transfer(&[], field)), [""; 0], "{handler}");
        }
        assert_eq!(of("queue.resume()", transfer(&[], "")), [""; 0]);
        assert_eq!(of("queue.resume()", transfer(&[takes(&param("queue", ""))], "")), [""; 0], "nothing types it");
        let twice = [element(20, "queue.resume()", ""), element(21, "this.queue.resume()", "")];
        assert_eq!(links(field_handler_links, &twice, &[&classes(&[transfer(&[], field)])]).len(), 1);
        assert_eq!(links(field_handler_links, &twice, &[]), [""; 0], "the file has no class");
    }

    #[test]
    fn a_field_is_a_property_or_what_the_constructor_takes() {
        let constructor = function("constructor", [2, 2], &params(&[param("queue", "")]));
        let other = function("sign", [3, 3], &params(&[param("player", "")]));
        let file = classes(&[class("Transfer", [1, 9], &[constructor, other], r#""properties":[{"name":"league"}]"#)]);
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("transfer.ts", &file)]), |cx| {
            let class = &cx.run.analysis(cx.file_of("transfer.ts")).classes.of(cx.run.model())[0];
            assert_eq!(["league", "queue", "player", "gone"].map(|name| has_field(cx, class, name)), [true, true, false, false]);
        });
    }
}
