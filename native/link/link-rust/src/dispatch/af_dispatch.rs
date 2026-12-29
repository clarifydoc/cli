//! The events that a client in Dart sends to a plugin in Rust. The plugin registers a handler for each, `.event(ClubEvent::SignPlayer,
//! sign_player_handler)`, and the client calls a class that is generated of the same enum and lies in no repository:
//! `ClubEventSignPlayer(payload).send()`.

use js_regex::js_regex;
use link_api::{NumberMap, Res, Text};
use link_shared::dir_with_slash;
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use model::{Confidence, Language, Str};

/// The links of `af-dispatch`. A handler that its crate declares twice, and an event that two crates register, are not guessed.
// port: src/extractors/plugins/rust/event-dispatch.ts#AfDispatchResolver.resolve@25698056a740
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let registering = || cx.files_of(Language::Rust).filter(|file| file.message_handlers(model).is_some_and(|handlers| !handlers.is_empty()));
    if registering().next().is_none() {
        return Ok(links);
    }
    let mut functions: NumberMap<(Text, Str), Vec<Spot>> = NumberMap::default();
    for file in cx.files_of(Language::Rust) {
        let crate_name = run.texts.keep(crate_of(run.path(file.file_path)));
        for function in file.functions.of(model) {
            functions.entry((crate_name, function.name)).or_default().push(Spot { file: file.file_path, symbol: function.name.into(), line: function.line });
        }
    }
    let mut handlers: NumberMap<Text, Option<Spot>> = NumberMap::default();
    for file in registering() {
        let crate_name = run.texts.keep(crate_of(run.path(file.file_path)));
        for registered in file.message_handlers(model).unwrap_or_default().of(model) {
            let handler = match functions.get(&(crate_name, registered.handler)).map(Vec::as_slice) {
                Some([one]) => Some(*one),
                _ => None,
            };
            let class = run.texts.keep(&run.text(registered.message).replacen("::", "", 1));
            let is_other = handlers.get(&class).is_some_and(|known| known.map(|known| known.file) != handler.map(|handler| handler.file));
            handlers.insert(class, handler.filter(|_| !is_other));
        }
    }
    for file in cx.files_of(Language::Dart) {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                let sent = js_regex!(r"^([A-Z]\w*Event[A-Z]\w*)(?:\b|$)").first_group(run.text(call.name));
                let Some(handler) = sent.and_then(|sent| *handlers.get(&run.texts.find(sent)?)?) else { continue };
                let source = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: call.line };
                links.push(DispatchLink::between(source, call.name.into(), handler, Confidence::Inferred));
            }
        }
    }
    Ok(links)
}

/// The folder of the crate that a file belongs to: what stands before its `src/`, else the folder of the file.
fn crate_of(path: &str) -> &str {
    path.rfind("/src/").map_or_else(|| dir_with_slash(path), |at| &path[..=at])
}

#[cfg(test)]
mod tests {
    use super::crate_of;

    #[test]
    fn a_crate_is_the_folder_above_its_sources() {
        for (path, name) in [
            ("league/club/src/events/map.rs", "league/club/"),
            ("a/src/b/src/c.rs", "a/src/b/"),
            ("league/map.rs", "league/"),
            ("src/map.rs", "src/"),
            ("map.rs", ""),
            ("/src/map.rs", "/"),
        ] {
            assert_eq!(crate_of(path), name);
        }
    }
}
