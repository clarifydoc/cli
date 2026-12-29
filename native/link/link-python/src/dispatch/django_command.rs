//! The management commands of Django, which run by their name: `call_command("close_season")` runs `Command` of
//! `<app>/management/commands/close_season.py`, first its `add_arguments` and then its `handle`.

use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use link_shared::only;
use model::{said, ClassInfo, Confidence, FileAnalysis, FileId, SymbolLinkRelation};

type ClassAt<'m> = (FileId, &'m ClassInfo);

/// The links of `django-command`. A command of the caller's own project goes before those of others, and a name that several
/// of them have leads nowhere.
// port: src/extractors/plugins/python/django/commands.ts#DjangoCommandResolver.resolve@3f4ca8980ae2
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut commands: NumberMap<Text, Vec<(&FileAnalysis, &ClassInfo)>> = NumberMap::default();
    for file in cx.files() {
        let Some(name) = js_regex!(r"(?:^|\/)management\/commands\/([^/]+)\.py$").first_group(run.path(file.file_path)).filter(|name| *name != "__init__")
        else {
            continue;
        };
        if let Some(class) = file.classes.of(model).iter().find(|class| run.texts.get(run.class_name(class)) == "Command") {
            commands.entry(run.texts.keep(name)).or_default().push((file, class));
        }
    }
    if commands.is_empty() {
        return Ok(links);
    }
    let mut classes: NumberMap<Text, Vec<ClassAt>> = NumberMap::default();
    for file in cx.files() {
        for class in file.classes.of(model) {
            classes.entry(run.class_name(class)).or_default().push((file.file_path, class));
        }
    }
    let mut seen = NumberSet::default();
    for file in cx.files() {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                let Some(name) = call.key(model).and_then(|key| run.text(key).strip_prefix("django-command:")) else { continue };
                let all = run.texts.find(name).and_then(|name| commands.get(&name)).map_or(&[][..], Vec::as_slice);
                let own = || all.iter().filter(|(command, _)| command.project_id == file.project_id);
                let picked = if own().next().is_some() { only(own()) } else { only(all) };
                let Some((command, command_class)) = picked else { continue };
                for name in ["add_arguments", "handle"] {
                    let Some(target) = method_of(run, &classes, (command.file_path, command_class), name) else { continue };
                    let symbol = symbol_of(run, class, function);
                    if seen.insert(((file.file_path, symbol), (target.file, target.symbol))) {
                        let source = Spot { file: file.file_path, symbol, line: call.line };
                        links.push(DispatchLink {
                            by_text: true,
                            relation: Some(SymbolLinkRelation::Dispatch),
                            ..DispatchLink::between(source, call.name.into(), target, Confidence::Inferred)
                        });
                    }
                }
            }
        }
    }
    Ok(links)
}

/// The method of a command: its own, else that of the nearest class above it. A base is one that the project has once.
fn method_of(run: &Run, classes: &NumberMap<Text, Vec<ClassAt>>, command: ClassAt, name: &str) -> Option<Spot> {
    let (mut file, mut class) = command;
    for _ in 0..6 {
        if let Some(method) = class.methods.of(run.model()).iter().find(|method| run.text(method.name) == name) {
            return Some(Spot { file, symbol: run.texts.member(run.class_name(class), method.name), line: method.line });
        }
        let base = js_regex!(r"^.*\.").replace(run.text(said(class.extends)?), "");
        (file, class) = *only(classes.get(&run.texts.find(&base)?)?)?;
    }
    None
}
