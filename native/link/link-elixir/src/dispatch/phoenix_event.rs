//! The markup of Phoenix: `phx-click="release"` runs `handle_event("release")` of the LiveView that renders it, and a link or a form
//! comes to the action of the controller that serves its path. The link goes from the handler of the element to that function.

use link_api::{NumberMap, NumberSet, Res, Run};
use link_shared::dispatch::{is_marked, is_served, same_verb, DispatchCx, DispatchLink, Spot};
use link_shared::only;
use link_shared::written::is_word;
use model::{said, ClassInfo, Confidence, FileAnalysis, Language, RouteInfo, RouteInfoKind, Str};
use std::cmp::Reverse;

/// The links of `phoenix-event`. An event that names no target, in a component without a clause for it, comes to the process of the
/// view: to the clause of each module that renders the component.
// port: src/extractors/plugins/elixir/phoenix-event-resolver.ts#PhoenixEventResolver.resolve@9c7cb547f112
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut routes: Option<Vec<(&RouteInfo, Str)>> = None;
    // Of the handler of a route, since many elements ask for one route.
    let mut actions: NumberMap<Str, Option<Spot>> = NumberMap::default();
    let mut seen = NumberSet::default();
    for file in cx.files() {
        let own = Some(file).filter(|file| file.language == Language::Elixir);
        for element in file.interactive_elements.of(model) {
            let Some(handler) = said(element.handler) else { continue };
            let mut link = |target: Spot| {
                if seen.insert(((file.file_path, handler), (target.file, target.symbol))) {
                    let source = Spot { file: file.file_path, symbol: handler.into(), line: element.line };
                    links.push(DispatchLink::between(source, handler.into(), target, Confidence::Inferred));
                }
            };
            if run.text(element.event).starts_with("phx-") {
                let clause = format!("handle_event(\"{}\")", run.text(handler));
                let owner = own.or_else(|| module_of_template(cx, file));
                if let Some(target) = owner.and_then(|owner| clause_at(run, owner, own.map(|_| element.line), &clause)) {
                    link(target);
                } else if let Some(component) = own.filter(|_| element.targeted.is_none()).and_then(|own| innermost_at(run, own, element.line).first().copied())
                {
                    for (view, line) in renderers_of(cx, component) {
                        if let Some(target) = clause_at(run, view, Some(line), &clause) {
                            link(target);
                        }
                    }
                }
            } else if let Some(request) = element.request.map(|request| request.of(model)) {
                let target = run.text(request.target);
                let path = target.strip_suffix('/').unwrap_or(target);
                let path = if path.is_empty() { "/" } else { path };
                for (route, handler) in routes.get_or_insert_with(|| routes_of(cx)) {
                    let is_asked =
                        same_verb(route.http_method.map(|verb| run.text(verb)), run.text(request.method)) && is_served(run.text(route.path), path, is_marked);
                    if !is_asked {
                        continue;
                    }
                    if let Some(action) = *actions.entry(*handler).or_insert_with(|| action_of(cx, run.text(*handler))) {
                        link(action);
                    }
                }
            }
        }
    }
    Ok(links)
}

/// The module of a template that lies beside it: `settings_live.ex` of `settings_live.html.heex`.
fn module_of_template<'m>(cx: &DispatchCx<'_, 'm>, template: &FileAnalysis) -> Option<&'m FileAnalysis> {
    let path = cx.run.path(template.file_path);
    let name = path.strip_suffix(".heex").or_else(|| path.strip_suffix(".leex"))?;
    let name = name.strip_suffix(".html").unwrap_or(name);
    let file = cx.file(&format!("{name}.ex"))?;
    Some(cx.run.analysis(file)).filter(|file| file.language == Language::Elixir)
}

/// The modules whose lines hold this one, the innermost first.
fn innermost_at<'m>(run: &Run<'m>, file: &'m FileAnalysis, line: u32) -> Vec<&'m ClassInfo> {
    let mut around: Vec<_> = file.classes.of(run.model()).iter().filter(|class| class.line <= line && line <= class.end_line).collect();
    around.sort_by_key(|class| Reverse(class.line));
    around
}

/// The clause of an event in the innermost module that has one, around a line or in all of the file: a component in the file of a view
/// answers its own events.
fn clause_at<'m>(run: &Run<'m>, file: &'m FileAnalysis, line: Option<u32>, clause: &str) -> Option<Spot> {
    let classes = line.map_or_else(
        || {
            let mut all: Vec<_> = file.classes.of(run.model()).iter().collect();
            all.sort_by_key(|class| Reverse(class.line));
            all
        },
        |line| innermost_at(run, file, line),
    );
    classes.into_iter().find_map(|class| method_of(run, file, class, clause))
}

fn method_of(run: &Run, file: &FileAnalysis, class: &ClassInfo, name: &str) -> Option<Spot> {
    let method = class.methods.of(run.model()).iter().find(|method| run.text(method.name) == name)?;
    Some(Spot { file: file.file_path, symbol: run.texts.member(run.class_name(class), method.name), line: method.line })
}

/// Where a module is rendered (`<.live_component module={Squad}>`): by its whole name, or by the last parts of it where the file has an
/// `alias` of the module.
fn renderers_of<'m>(cx: &DispatchCx<'_, 'm>, component: &ClassInfo) -> Vec<(&'m FileAnalysis, u32)> {
    let run = cx.run;
    let model = run.model();
    let name = run.texts.get(run.class_name(component));
    let mut sites = Vec::new();
    for file in cx.files_of(Language::Elixir) {
        for rendered in file.sub_components.of(model) {
            let written = run.text(rendered.name);
            let is_short = || {
                name.strip_suffix(written).is_some_and(|module| module.ends_with('.'))
                    && file.imports.of(model).iter().any(|import| run.text(import.source) == name)
            };
            if written == name || is_short() {
                sites.push((file, rendered.line));
            }
        }
    }
    sites
}

/// The routes that name an action of a controller, `SiteController.settings`.
fn routes_of<'m>(cx: &DispatchCx<'_, 'm>) -> Vec<(&'m RouteInfo, Str)> {
    let routes = cx.files_of(Language::Elixir).flat_map(|file| cx.routes_of(file.file_path)).filter(|route| route.kind == RouteInfoKind::Api);
    routes.filter_map(|route| Some((route, route.handler.filter(|handler| action_parts(cx.run.text(*handler)).is_some())?))).collect()
}

/// `/^([A-Z][\w.]*)\.([a-z_]\w*[?!]?)$/`: the controller and the action of a handler.
fn action_parts(handler: &str) -> Option<(&str, &str)> {
    let (controller, action) = handler.rsplit_once('.')?;
    let is_controller = controller.starts_with(|first: char| first.is_ascii_uppercase()) && controller.chars().all(|c| is_word(c) || c == '.');
    let name = action.strip_suffix(['?', '!']).unwrap_or(action);
    let is_action = name.starts_with(|first: char| first.is_ascii_lowercase() || first == '_') && name.chars().all(is_word);
    (is_controller && is_action).then_some((controller, action))
}

/// The action of the one module whose name ends so: a route names its controller below the alias of its scope.
fn action_of(cx: &DispatchCx, handler: &str) -> Option<Spot> {
    let run = cx.run;
    let (controller, action) = action_parts(handler)?;
    only(cx.files_of(Language::Elixir).flat_map(|file| {
        let is_meant =
            |class: &&ClassInfo| run.texts.get(run.class_name(class)).strip_suffix(controller).is_some_and(|module| module.is_empty() || module.ends_with('.'));
        file.classes.of(run.model()).iter().filter(is_meant).filter_map(move |class| method_of(run, file, class, action))
    }))
}

#[cfg(test)]
mod tests {
    use super::action_parts;

    #[test]
    fn a_handler_names_a_controller_and_an_action() {
        for (handler, parts) in [
            ("ClubController.index", Some(("ClubController", "index"))),
            ("League.ClubController.is_open?", Some(("League.ClubController", "is_open?"))),
            ("Club.save!", Some(("Club", "save!"))),
            ("Club._own", Some(("Club", "_own"))),
            ("Club..own", Some(("Club.", "own"))),
            ("Club.Index", None),
            ("Club.", None),
            ("Club.?", None),
            ("Club.a?!", None),
            ("club.index", None),
            ("Club-A.index", None),
            ("index", None),
            (".index", None),
        ] {
            assert_eq!(action_parts(handler), parts, "{handler}");
        }
    }
}
