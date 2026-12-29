//! The management commands of Django, which run by their name: `call_command("close_season")` runs `Command` of
//! `<app>/management/commands/close_season.py`, first its `add_arguments` and then its `handle`.

use js_regex::js_regex;
use link_api::{NumberMap, Res, Run, Text};
use link_shared::dispatch::{class_named, functions_of, Classes, DispatchCx, DispatchLink, Spot, Ways};
use link_shared::only;
use model::{said, ClassInfo, Confidence, FileAnalysis, FileId};

/// The links of `django-command`. A command of the caller's own project goes before those of others, and a name that several
/// of them have leads nowhere.
// port: src/extractors/plugins/python/django/commands.ts#DjangoCommandResolver.resolve@3f4ca8980ae2
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let command = run.texts.keep("Command");
    let mut commands: NumberMap<Text, Vec<(&FileAnalysis, &ClassInfo)>> = NumberMap::default();
    for file in cx.files() {
        let Some(name) = js_regex!(r"(?:^|\/)management\/commands\/([^/]+)\.py$").first_group(run.path(file.file_path)).filter(|name| *name != "__init__")
        else {
            continue;
        };
        if let Some(class) = class_named(run, file, command) {
            commands.entry(run.texts.keep(name)).or_default().push((file, class));
        }
    }
    if commands.is_empty() {
        return Ok(Vec::new());
    }
    let classes = Classes::of(cx);
    let mut ways = Ways::default();
    for file in cx.files() {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                let Some(name) = call.key(model).and_then(|key| run.text(key).strip_prefix("django-command:")) else { continue };
                let all = run.texts.find(name).and_then(|name| commands.get(&name)).map_or(&[][..], Vec::as_slice);
                let own = || all.iter().filter(|(command, _)| command.project_id == file.project_id);
                let picked = if own().next().is_some() { only(own()) } else { only(all) };
                let Some((command, command_class)) = picked else { continue };
                let source = Spot::of_method(run, file.file_path, class, function).at(call.line);
                for name in ["add_arguments", "handle"] {
                    if let Some(target) = method_of(run, &classes, (command.file_path, command_class), name) {
                        ways.add(DispatchLink::between(source, call.name.into(), target, Confidence::Inferred).by_text());
                    }
                }
            }
        }
    }
    Ok(ways.into_links())
}

/// The method of a command: its own, else that of the nearest class above it. A base is one that the project has once.
fn method_of<'m>(run: &Run<'m>, classes: &Classes, (mut file, mut class): (FileId, &'m ClassInfo), name: &str) -> Option<Spot> {
    for _ in 0..6 {
        if let Some(method) = class.methods.of(run.model()).iter().find(|method| run.text(method.name) == name) {
            return Some(Spot::of_method(run, file, Some(class), method));
        }
        let base = js_regex!(r"^.*\.").replace(run.text(said(class.extends)?), "");
        let above = only(classes.written(run, &base))?;
        (file, class) = (above.file, above.class(run));
    }
    None
}
