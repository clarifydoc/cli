//! What the attributes of a template say of events, and the tags of Angular.

use crate::components::{has_tag_key, tag_key, ByTag};
use js_regex::{dynamic, escape, js_regex};
use link_api::Run;
use link_shared::dispatch::DispatchCx;
use model::{FileAnalysis, FileId};

/// Every event that a piece of Vue emits: `delete` of `editing = false; $emit('delete')`.
pub fn emitted_names(code: &str) -> Vec<&str> {
    js_regex!(r#"(?:^|[^\w$.])\$?emit\s*\(\s*['"]([\w:-]+)['"]"#, "g").match_all(code).filter_map(|emitted| emitted.get(1)).collect()
}

/// Whether a handler of Vue does nothing but to pass the event on: `(car) => $emit('save', car)`.
pub fn only_emits(handler: &str) -> bool {
    js_regex!(r#"^(?:(?:\([^()]*\)|[\w$]+)\s*=>\s*)?\$?emit\s*\(\s*['"]([\w:-]+)['"][^;]*\)$"#).test(handler)
}

/// The output that a handler of Angular emits: `(reload)="reload.emit()"`, which is kept as `reload.emit`.
pub fn output_emitted(handler: &str) -> Option<&str> {
    js_regex!(r"^(?:this\.)?([\w$]+)\.emit\b").exec(handler, 0)?.get(1)
}

/// The first place where the markup of a component emits an event itself (`@click="$emit('delete', club.id)"`), and how it spells it.
// port: src/extractors/plugins/javascript/dispatch.ts#markupEmit@cd34f6b2cdb9
pub fn markup_emit<'m>(run: &Run<'m>, component: &FileAnalysis, event: &str) -> Option<(&'m str, u32)> {
    component.interactive_elements.of(run.model()).iter().find_map(|element| {
        let handler = run.text(element.handler?);
        let output = output_emitted(handler).filter(|_| run.text(element.event).starts_with('('));
        let name = emitted_names(handler).into_iter().chain(output).find(|name| has_tag_key(name, event))?;
        Some((name, element.line))
    })
}

/// The components of Angular by the tag that their selector gives them. One that two files declare has none.
pub struct Selectors(ByTag);

impl Selectors {
    // port: src/extractors/plugins/javascript/dispatch.ts#angularSelectors@4fd31b8db795
    pub fn of(cx: &DispatchCx) -> Self {
        let (run, model) = (cx.run, cx.run.model());
        let mut selectors = ByTag::default();
        for file in cx.files() {
            for decorator in file.classes.of(model).iter().flat_map(|class| class.decorators.of(model)) {
                let selector = js_regex!(r#"^Component\s*\(\s*\{[\s\S]*?\bselector\s*:\s*['"`]([\w-]+)['"`]"#).exec(run.text(*decorator), 0);
                if let Some(selector) = selector.and_then(|found| found.get(1)) {
                    selectors.claim(run.texts.keep(&tag_key(selector)), file.file_path);
                }
            }
        }
        Selectors(selectors)
    }

    pub fn file(&self, run: &Run, tag: &str) -> Option<FileId> {
        self.0.file(run.texts.find(&tag_key(tag))?)
    }
}

/// The members that a piece of a template reads of a variable, each time it does: `save` and `id` of `club.save(club?.id)`.
pub fn members_read<'t>(code: &'t str, variable: &str) -> Vec<&'t str> {
    let read = dynamic(&[r"(?<![\w$.])", &escape(variable), r"\??\.([A-Za-z_$][\w$]*)"].concat(), "g").expect("an escaped name is a pattern");
    read.match_all(code).filter_map(|member| member.get(1)).collect()
}
