//! The forms and links of an ERB template: `<%= link_to "Edit", edit_club_path(club) %>` names a route by its helper, others have its
//! path. The link goes from the handler of the element to the action of the controller that serves the route.

use link_api::{NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{is_marked, is_served, same_verb, DispatchCx, DispatchLink, Spot};
use link_shared::inflection::{singularize, underscored};
use model::{said, Confidence, Language, Str};
use std::borrow::Cow;

/// The verb of a route and the action that serves it, `ClubsController#edit`.
#[derive(Clone, Copy)]
struct Served {
    verb: Option<Str>,
    handler: Str,
}

/// The links of `rails-view` in ERB.
// port: src/extractors/plugins/erb/rails-view-resolver.ts#RailsViewResolver.resolve@9d3cc86dd2f0
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    if !cx.files_of(Language::Erb).any(|view| view.interactive_elements.of(model).iter().any(|element| element.request.is_some())) {
        return Ok(links);
    }
    let (by_helper, by_path) = routes_of(cx);
    // Of a handler, since many elements ask for one route.
    let mut actions: NumberMap<Str, Option<Spot>> = NumberMap::default();
    let mut seen = NumberSet::default();
    for view in cx.files_of(Language::Erb) {
        for element in view.interactive_elements.of(model) {
            let Some(request) = element.request.map(|request| request.of(model)) else { continue };
            let Some(handler) = said(element.handler).map(Text::from) else { continue };
            let target = run.text(request.target);
            let asked: Vec<Served> = if target.starts_with('/') {
                let path = target.strip_suffix('/').filter(|path| !path.is_empty()).unwrap_or(target);
                by_path.iter().filter(|(route, _)| is_served(route, path, is_marked)).map(|(_, served)| *served).collect()
            } else {
                let name = target.strip_prefix("route:").unwrap_or(target);
                let helper = name.strip_suffix("_path").or_else(|| name.strip_suffix("_url")).unwrap_or(name);
                run.texts.find(helper).and_then(|helper| by_helper.get(&helper)).cloned().unwrap_or_default()
            };
            for served in asked {
                if !same_verb(served.verb.map(|verb| run.text(verb)), run.text(request.method)) {
                    continue;
                }
                let Some(action) = *actions.entry(served.handler).or_insert_with(|| action_of(cx, run.text(served.handler))) else { continue };
                if seen.insert(((view.file_path, handler), (action.file, action.symbol))) {
                    let source = Spot { file: view.file_path, symbol: handler, line: element.line };
                    links.push(DispatchLink::between(source, handler, action, Confidence::Inferred));
                }
            }
        }
    }
    Ok(links)
}

type ByHelper = NumberMap<Text, Vec<Served>>;

/// The routes of controllers by the names of their helpers, and all of them with their paths. A name that a route states belongs to
/// it alone: one that a path would give another is left out.
fn routes_of<'m>(cx: &DispatchCx<'_, 'm>) -> (ByHelper, Vec<(&'m str, Served)>) {
    let run = cx.run;
    let (mut by_helper, mut by_path) = (ByHelper::default(), Vec::new());
    let routes = || {
        let all = cx.files_of(Language::Ruby).flat_map(|file| cx.routes_of(file.file_path));
        all.filter_map(|route| Some((route, route.handler?, run.text(route.handler?).split('#').nth(1)?)))
    };
    let named: NumberSet<Str> = routes().filter_map(|(route, ..)| said(route.name)).collect();
    let mut seen = NumberSet::default();
    for (route, handler, action) in routes() {
        if !seen.insert((route.http_method, route.path, handler)) {
            continue;
        }
        let served = Served { verb: route.http_method, handler };
        let path = run.text(route.path);
        let mut add = |helper: &str| by_helper.entry(run.texts.keep(helper)).or_default().push(served);
        if let Some(name) = said(route.name) {
            add(run.text(name));
        } else {
            let helper = if route.name.is_some() { String::new() } else { helper_of(path, action) };
            let is_taken = run.texts.find(&helper).and_then(|helper| run.texts.in_model(helper)).is_some_and(|helper| named.contains(&helper));
            if !is_taken {
                add(&helper);
                // `root to:` in a namespace is named for it.
                if action == "index" && route.http_method.is_some_and(|verb| run.text(verb) == "GET") {
                    add(&if helper.is_empty() { "root".to_owned() } else { format!("{helper}_root") });
                }
            }
        }
        by_path.push((path.strip_suffix("(.:format)").unwrap_or(path), served));
    }
    (by_helper, by_path)
}

/// The method of an action, in the file where Rails loads its controller from.
fn action_of(cx: &DispatchCx, handler: &str) -> Option<Spot> {
    let run = cx.run;
    let model = run.model();
    let mut parts = handler.split('#');
    let (controller, action) = (parts.next()?, parts.next()?);
    if controller.is_empty() || action.is_empty() {
        return None;
    }
    let ending = format!("controllers/{}.rb", controller.split("::").map(underscored).collect::<Vec<_>>().join("/"));
    // As `split` cuts: the last part of `League:::Club` is `:Club`.
    let leaf = controller.split("::").last();
    for file in cx.files_of(Language::Ruby).filter(|file| run.path(file.file_path).ends_with(&ending)) {
        for class in file.classes.of(model) {
            let name = run.class_name(class);
            if run.texts.get(name).split("::").last() != leaf {
                continue;
            }
            if let Some(method) = class.methods.of(model).iter().find(|method| run.text(method.name) == action) {
                return Some(Spot { file: file.file_path, symbol: run.texts.member(name, method.name), line: method.line });
            }
        }
    }
    None
}

/// The name that Rails gives to a route by its path and its action: `/clubs/:id/edit` is `edit_club` and
/// `/clubs/:club_id/players` is `club_players`. A step before a parameter is one of many, so its word is the singular; an action
/// that is none of the seven of a resource, `/clubs/:id/sell`, stands before the name.
// port: src/extractors/plugins/erb/rails-view-resolver.ts#railsRouteHelper@3b309b4fc6be
fn helper_of(path: &str, action: &str) -> String {
    let path = path.strip_suffix("(.:format)").unwrap_or(path);
    let mut steps: Vec<&str> = path.split('/').filter(|step| !step.is_empty()).collect();
    let is_resource = matches!(action, "index" | "create" | "show" | "update" | "destroy" | "new" | "edit");
    let prefix = steps.pop_if(|last| matches!(*last, "new" | "edit") || !is_marked(last) && *last == action && !is_resource);
    let mut parts: Vec<Cow<str>> = prefix.map(Cow::from).into_iter().collect();
    for (at, step) in steps.iter().enumerate().filter(|(_, step)| !is_marked(step)) {
        let is_one = steps.get(at + 1).map_or(prefix == Some("new"), |next| next.starts_with(':'));
        parts.push(if is_one { singularize(step) } else { Cow::from(*step) });
    }
    parts.join("_").replace('-', "_")
}

#[cfg(test)]
mod tests {
    use super::helper_of;

    #[test]
    fn a_route_is_named_by_its_path_and_action() {
        for (path, action, name) in [
            ("/clubs", "index", "clubs"),
            ("/clubs/:id", "show", "club"),
            ("/clubs/:id/edit(.:format)", "edit", "edit_club"),
            ("/clubs/new", "new", "new_club"),
            ("/clubs/:club_id/players/new", "new", "new_club_player"),
            ("/clubs/:club_id/players", "index", "club_players"),
            ("/league/clubs/:id/sell", "sell", "sell_league_club"),
            ("/clubs/search", "search", "search_clubs"),
            ("/clubs/search", "find", "clubs_search"),
            ("/clubs/show", "show", "clubs_show"),
            ("/match-days/*path", "show", "match_days"),
            ("/:sell", ":sell", ""),
            ("/", "index", ""),
            ("/new", "new", "new"),
            ("/edit", "index", "edit"),
        ] {
            assert_eq!(helper_of(path, action), name, "{path} {action}");
        }
    }
}
