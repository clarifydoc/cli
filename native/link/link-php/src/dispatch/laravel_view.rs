//! The forms and links of a Blade template: `<form action="{{ route('clubs.update', $club) }}">` names a route, `href="/clubs"`
//! has its path. The link goes from the handler of the element to the method of the controller that serves the route.

use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{is_served, DispatchCx, DispatchLink, Spot};
use link_shared::only;
use link_shared::written::before_last;
use model::{said, ClassInfo, Confidence, FileAnalysis, RouteInfo, RouteInfoKind, Str, LINE_ENDS};

type ClassAt<'m> = (&'m FileAnalysis, &'m ClassInfo);
type RouteAt<'m> = (&'m FileAnalysis, &'m RouteInfo);

/// The links of `laravel-view`. A name finds its routes whatever their verb is, since a form states that of `@method` elsewhere; a
/// path finds those of the verb, and the POST of a form stands for all that write.
// port: src/extractors/plugins/php/laravel-view-resolver.ts#LaravelViewResolver.resolve@4efebb324e1c
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut classes: NumberMap<Text, Vec<ClassAt>> = NumberMap::default();
    let mut routes: Vec<RouteAt> = Vec::new();
    let mut by_name: NumberMap<Text, Vec<RouteAt>> = NumberMap::default();
    for file in cx.files() {
        for class in file.classes.of(model) {
            classes.entry(run.class_name(class)).or_default().push((file, class));
        }
        let is_action = |route: &&RouteInfo| route.kind == RouteInfoKind::Api && route.handler.is_some_and(|handler| run.text(handler).contains('#'));
        for route in cx.routes_of(file.file_path).filter(is_action) {
            routes.push((file, route));
            if let Some(name) = said(route.name) {
                by_name.entry(name.into()).or_default().push((file, route));
            }
        }
    }
    if routes.is_empty() {
        return Ok(links);
    }
    let mut seen = NumberSet::default();
    for view in cx.files() {
        for element in view.interactive_elements.of(model) {
            let Some(request) = element.request.map(|request| request.of(model)) else { continue };
            let Some(handler) = said(element.handler).map(Text::from) else { continue };
            let target = run.text(request.target);
            let is_own = |(file, _): &&RouteAt| file.project_id == view.project_id;
            let served: Vec<RouteAt> = if let Some(name) = target.strip_prefix("route:") {
                let named = run.texts.find(name).and_then(|name| by_name.get(&name));
                named.into_iter().flatten().filter(is_own).copied().collect()
            } else if target.starts_with('/') {
                let path = target.replace(":param", "x");
                let path = path.strip_suffix('/').filter(|path| !path.is_empty()).unwrap_or(&path);
                let answers = |(_, route): &&RouteAt| {
                    let is_write = |verb| run.text(request.method) == "POST" && matches!(run.text(verb), "POST" | "PUT" | "PATCH" | "DELETE");
                    route.http_method.is_none_or(|verb| verb == request.method || is_write(verb)) && is_served(run.text(route.path), path, is_braced)
                };
                routes.iter().filter(is_own).filter(answers).copied().collect()
            } else {
                continue;
            };
            for (_, route) in served {
                let Some(action) = action_of(run, &classes, route, view.project_id) else { continue };
                if seen.insert(((view.file_path, handler), (action.file, action.symbol))) {
                    let source = Spot { file: view.file_path, symbol: handler, line: element.line };
                    links.push(DispatchLink::between(source, handler, action, Confidence::Inferred));
                }
            }
        }
    }
    Ok(links)
}

/// A step of a route that stands for any: `{club}`, `{club?}`.
fn is_braced(step: &str) -> bool {
    step.len() > 1 && step.starts_with('{') && step.ends_with('}') && !step.contains(LINE_ENDS)
}

/// The method that a route names (`ClubController#update`), where one class of the project has it. Of several controllers of one
/// name it is the one in the namespace that the route states.
fn action_of<'m>(run: &Run<'m>, classes: &NumberMap<Text, Vec<ClassAt<'m>>>, route: &RouteInfo, project: Str) -> Option<Spot> {
    let mut parts = run.text(route.handler?).split('#');
    let (controller, action) = (parts.next()?, parts.next()?);
    let method_of = |&(file, class): &ClassAt<'m>| {
        let method = class.methods.of(run.model()).iter().rfind(|method| run.text(method.name) == action)?;
        Some((file, Spot { file: file.file_path, symbol: run.texts.member(run.class_name(class), method.name), line: method.line }))
    };
    let all = classes.get(&run.texts.find(controller)?)?.iter().filter(|(file, _)| file.project_id == project);
    let mut owners: Vec<(&FileAnalysis, Spot)> = all.filter_map(method_of).collect();
    let namespace = route.owner.map_or("", |owner| before_last(run.text(owner), "\\")).to_lowercase();
    if owners.len() > 1 && !namespace.is_empty() {
        owners.retain(|(file, _)| {
            let own = file.declared_namespace.map(|own| run.text(own));
            own.is_some_and(|own| own.strip_prefix('\\').unwrap_or(own).to_lowercase() == namespace)
        });
    }
    only(owners).map(|(_, method)| method)
}

#[cfg(test)]
mod tests {
    use super::is_braced;
    use js_regex::js_regex;

    #[test]
    fn a_step_in_braces_is_what_the_pattern_says() {
        for step in ["{a}", "{}", "{", "}", "", "{a", "a}", "{a}b", "{a\nb}", "{a\u{2028}}", "{{a}}"] {
            assert_eq!(is_braced(step), js_regex!(r"^\{.*\}$").test(step), "{step:?}");
        }
    }
}
