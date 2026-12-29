//! `job-event`: a job that is queued or an event that is emitted by its name (`emit('ClubUpdate', club)`) runs each method that
//! is decorated for that name (`@OnEvent({ name: 'ClubUpdate' })`).

use js_regex::js_regex;
use link_api::{NumberMap, Res, Text};
use link_shared::dispatch::{functions_of, DispatchCx, DispatchLink, Spot};
use model::{said, Confidence};

/// The links of `job-event`. A call that queues several jobs has their keys with `|` between them, and each of its links is
/// named by the one that it is for.
// port: src/extractors/plugins/javascript/job-events.ts#JobEventResolver.resolve@a0852a0220a1
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut handlers: NumberMap<Text, Vec<Spot>> = NumberMap::default();
    for file in cx.files() {
        for class in file.classes.of(model) {
            for method in class.methods.of(model) {
                for key in method.decorators.of(model).iter().filter_map(|decorator| handler_key(run.text(*decorator))) {
                    handlers.entry(run.texts.keep(&key)).or_default().push(Spot::of_method(run, file.file_path, Some(class), method));
                }
            }
        }
    }
    let mut links = Vec::new();
    if handlers.is_empty() {
        return Ok(links);
    }
    for file in cx.files() {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                let Some(keys) = said(call.key(model)) else { continue };
                for key in run.text(keys).split('|').filter_map(|key| run.texts.find(key)) {
                    for handler in handlers.get(&key).into_iter().flatten() {
                        let source = Spot::of_method(run, file.file_path, class, function).at(call.line);
                        links.push(DispatchLink::between(source, key, *handler, Confidence::Inferred));
                    }
                }
            }
        }
    }
    Ok(links)
}

/// What a decorator registers its method for: `OnJob({ name: JobName.Thumbnail })` is `job:JobName.Thumbnail`,
/// `OnEvent('ClubUpdate')` is `event:ClubUpdate`.
// port: src/extractors/plugins/javascript/job-events.ts#handlerKey@32e164e517d6
fn handler_key(decorator: &str) -> Option<String> {
    let job = js_regex!(r#"^OnJob\s*\(\s*\{[^}]*?\bname\s*:\s*(?:'([^']+)'|"([^"]+)"|([\w$]+\.[\w$]+))"#).exec(decorator, 0);
    if let Some(name) = job.and_then(|job| job.get(1).or(job.get(2)).or(job.get(3))) {
        return Some(["job:", name].concat());
    }
    let event = js_regex!(r#"^OnEvent\s*\(\s*(?:\{[^}]*?\bname\s*:\s*)?(?:'([^']+)'|"([^"]+)")"#).exec(decorator, 0)?;
    Some(["event:", event.get(1).or(event.get(2))?].concat())
}
