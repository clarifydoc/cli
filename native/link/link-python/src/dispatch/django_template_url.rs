//! The forms, links and requests of a template that name a route: `{% url 'clubs:detail' %}` of Django and `{{ url_for('clubs.detail') }}`
//! of Flask. The link goes from the handler of the element to the symbol of the route, which the linker joins to its view.

use super::route_symbol;
use link_api::{NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{said, Confidence, FileAnalysis, Language, RouteInfo, RouteInfoKind};

/// The links of `django-template-url`. A form or a request that writes joins the route of its verb, and a name with none for the
/// verb joins all of its routes: a view that is a class answers several.
// port: src/extractors/plugins/python/django/template-links.ts#DjangoTemplateUrlResolver.resolve@bac3994a3ca2
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut by_name: NumberMap<Text, Vec<(&FileAnalysis, &RouteInfo)>> = NumberMap::default();
    for file in cx.files_of(Language::Python) {
        for route in cx.routes_of(file.file_path).filter(|route| route.kind == RouteInfoKind::Api) {
            if let Some(name) = said(route.name) {
                by_name.entry(name.into()).or_default().push((file, route));
            }
        }
    }
    if by_name.is_empty() {
        return Ok(links);
    }
    let mut seen = NumberSet::default();
    for page in cx.files_of(Language::Html) {
        for element in page.interactive_elements.of(model) {
            let Some(request) = element.request.map(|request| request.of(model)) else { continue };
            let Some(name) = run.text(request.target).strip_prefix("route:") else { continue };
            let Some(handler) = said(element.handler).map(Text::from) else { continue };
            let all = run.texts.find(name).and_then(|name| by_name.get(&name)).into_iter().flatten();
            let rows: Vec<_> = all.filter(|(file, _)| file.project_id == page.project_id).collect();
            let answers = |route: &RouteInfo| route.http_method.is_none_or(|method| method == request.method);
            let is_any = !rows.iter().any(|(_, route)| answers(route));
            for (file, route) in rows.into_iter().filter(|(_, route)| is_any || answers(route)) {
                let target = Spot { file: file.file_path, symbol: route_symbol(run, route.http_method, route.path), line: route.line };
                if seen.insert(((page.file_path, handler), (target.file, target.symbol))) {
                    let source = Spot { file: page.file_path, symbol: handler, line: element.line };
                    links.push(DispatchLink::between(source, handler, target, Confidence::Inferred));
                }
            }
        }
    }
    Ok(links)
}
