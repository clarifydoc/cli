//! The hooks of a view that the library runs for a route, where the project overrides them. Nothing in the source calls them:
//! `router.register("clubs", ClubViewSet)` serves `PATCH` with `partial_update` of the library, and that calls `get_object`,
//! `get_queryset` and `perform_update` of the view, and `is_valid()` and `save()` of its serializer. The same holds for a view that
//! hands the request to such an action by name, and for a generic view that has no method for the verb.

use super::drf::{actions_called, follow, is_generic_view, serializer_runs, verb_action, view_calls, Chain, ClassAt, ClassIndex, Follows, SerializerRun};
use super::route_symbol;
use link_api::{NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::{after_last, first_part, is_capitalized};
use model::{said, Confidence, DataSourceInfoKind, FileAnalysis, FileId, FunctionInfo, RouteInfo, RouteInfoKind};

/// Whether a handler is a class or a method of one (`ClubList`, `views.get`), as `/\.|^_*[A-Z]/` says.
fn names_class(handler: &str) -> bool {
    handler.contains('.') || is_capitalized(handler.trim_start_matches('_'))
}

/// The links of `drf-action`.
// port: src/extractors/plugins/python/django/viewset-actions.ts#DrfViewSetActionResolver.resolve@9c6017782e37
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let mut links = Vec::new();
    let mut index = None;
    for file in cx.files() {
        for route in cx.routes_of(file.file_path).filter(|route| route.kind == RouteInfoKind::Api) {
            let Some(handler) = said(route.handler).map(|handler| cx.run.text(handler)).filter(|handler| names_class(handler)) else { continue };
            if index.is_none() {
                index = Some(ClassIndex::new(cx)?);
            }
            let index = index.as_ref().expect("it was made above");
            links_of(index, file, route, handler, &mut links)?;
        }
    }
    Ok(links)
}

fn links_of<'m>(index: &ClassIndex<'_, '_, 'm>, file: &'m FileAnalysis, route: &'m RouteInfo, handler: &'m str, links: &mut Vec<DispatchLink>) -> Res<()> {
    let run = index.cx.run;
    let verb = route.http_method.map_or(String::new(), |method| run.text(method).to_lowercase());
    // `ClubViewSet.create`. A view that is named by its class alone serves the verb with the method of the library.
    let is_own = handler.contains('.');
    let action = if is_own { after_last(handler, ".") } else { &verb };
    let class_name = first_part(handler, '.');
    let registered = said(route.owner).is_some() && !view_calls(action).is_empty();
    let Some(owner) = index.class_named(route.owner.map_or(class_name, |owner| run.text(owner)), file)? else { return Ok(()) };
    let chain = index.chain_of(owner)?;
    let external: Vec<&str> = chain.external.iter().map(|base| run.texts.get(*base)).collect();
    if !external.iter().any(|base| is_generic_view(base)) {
        return Ok(());
    }
    let called = actions_called(index, &chain, &external, action);
    let served = if action == verb { verb_action(&external, &verb) } else { None };
    if !registered && served.is_none() && called.is_empty() {
        return Ok(());
    }
    let source = Spot { file: file.file_path, symbol: route_symbol(run, route.http_method, route.path), line: route.line };
    let serializer = index.view_serializer(&chain)?;
    let mut visitor = OfRoute { index, chain: &chain, owner, serializer, source, seen: NumberSet::default(), links };
    // The action itself is what the route names: only what runs behind it is new.
    let start = chain.classes.iter().position(|class| run.texts.get(run.class_name(class.class)) == class_name).unwrap_or(0);
    if registered {
        follow(index, &chain, (action, start), &view_calls, &mut visitor, false, 0)?;
    }
    if let Some(served) = served {
        let steps = |name: &str| if name == action { served } else { view_calls(name) };
        follow(index, &chain, (action, start), &steps, &mut visitor, !is_own, 0)?;
    }
    for called in called {
        follow(index, &chain, (called.action, called.from), &view_calls, &mut visitor, false, 0)?;
    }
    Ok(())
}

/// What the library runs for one route.
struct OfRoute<'e, 'c, 'r, 'm> {
    index: &'e ClassIndex<'c, 'r, 'm>,
    chain: &'e Chain<'m>,
    owner: ClassAt<'m>,
    serializer: Option<ClassAt<'m>>,
    source: Spot,
    seen: NumberSet<(FileId, Text)>,
    links: &'e mut Vec<DispatchLink>,
}

impl<'m> OfRoute<'_, '_, '_, 'm> {
    fn link(&mut self, target: Spot, call_name: Text) {
        if self.seen.insert((target.file, target.symbol)) {
            self.links.push(DispatchLink { by_text: true, ..DispatchLink::between(self.source, call_name, target, Confidence::Inferred) });
        }
    }

    /// The class of the chain that reads the database in its body outside its methods, as `queryset = Club.objects.all()` does.
    fn stating(&self) -> Option<ClassAt<'m>> {
        let model = self.index.cx.run.model();
        let states = |at: &&ClassAt| {
            let (class, methods) = (at.class, at.class.methods.of(model));
            at.file.data_sources.of(model).iter().any(|read| {
                let line = read.line;
                read.kind == DataSourceInfoKind::Database
                    && line > class.line
                    && line <= class.end_line
                    && !methods.iter().any(|method| line >= method.line && line <= method.end_line)
            })
        };
        self.chain.classes.iter().find(states).copied()
    }
}

impl<'m> Follows<'m> for OfRoute<'_, '_, '_, 'm> {
    fn declared(&mut self, class: ClassAt<'m>, method: &'m FunctionInfo) -> Res<()> {
        let run = self.index.cx.run;
        let symbol = run.texts.member(run.class_name(class.class), method.name);
        let call_name = run.texts.keep(&format!("self.{}", run.text(method.name)));
        self.link(Spot { file: class.file.file_path, symbol, line: method.line }, call_name);
        Ok(())
    }

    fn library(&mut self, name: &str) -> Res<bool> {
        let run = self.index.cx.run;
        if name == "get_queryset" {
            let target = self.stating().unwrap_or(self.owner);
            let spot = Spot { file: target.file.file_path, symbol: run.class_name(target.class), line: target.class.line };
            self.link(spot, run.class_name(self.owner.class));
            return Ok(true);
        }
        let Some(used) = name.strip_prefix("serializer.").and_then(SerializerRun::of_step) else { return Ok(false) };
        if let Some(serializer) = self.serializer {
            let (index, call_name) = (self.index, run.texts.keep(&format!("serializer.{}", used.called())));
            serializer_runs(index, serializer, used, &mut |file, symbol, line| self.link(Spot { file, symbol, line }, call_name))?;
        }
        Ok(true)
    }
}
