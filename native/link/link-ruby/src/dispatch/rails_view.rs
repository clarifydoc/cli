//! The view that Rails renders for an action by its name: `Api::V1::ClubsController#index` without a `render` of its own answers with
//! `app/views/api/v1/clubs/index.json.jbuilder`. Such a view is code that reads the records it lists, so the action links
//! to its statements, and a view to those of its partials. A view of no action is not linked.

use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::inflection::underscored;
use link_shared::written::before_last;
use model::{CallInfo, ClassInfo, Confidence, FunctionInfo, SymbolLinkRelation};

/// A view: its name below `app/views/`, and its statements.
#[derive(Clone, Copy)]
struct View<'m> {
    name: &'m str,
    setup: &'m FunctionInfo,
    target: Spot,
}

/// The views by their names, in the order in which a name is first met.
#[derive(Default)]
struct Views<'m> {
    lists: Vec<Vec<View<'m>>>,
    by_name: NumberMap<Text, usize>,
}

impl<'m> Views<'m> {
    fn of(&self, run: &Run, name: &str) -> &[View<'m>] {
        run.texts.find(name).and_then(|name| self.by_name.get(&name)).map_or(&[], |at| &self.lists[*at])
    }

    /// Those that a call renders by name: of the folder `dir` unless the name is a path. The file of a partial begins with `_`.
    fn rendered(&self, run: &Run, call: &CallInfo, dir: &str) -> &[View<'m>] {
        let found = call.key(run.model()).and_then(|key| js_regex!(r"^rails-view:(template|partial):(.+)$").exec(run.text(key), 0));
        let Some((kind, path)) = found.and_then(|found| Some((found.get(1)?, found.get(2)?))) else { return &[] };
        let (base, leaf) = path.rsplit_once('/').unwrap_or((dir, path));
        self.of(run, &format!("{base}/{}{leaf}", if kind == "partial" { "_" } else { "" }))
    }
}

/// The links of `rails-view` in Ruby.
// port: src/extractors/plugins/ruby/rails-views.ts#RailsViewResolver.resolve@8a047be468d6
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut views = Views::default();
    for file in cx.files() {
        let Some(name) = view_name(run.path(file.file_path)) else { continue };
        let Some(setup) = file.functions.of(model).iter().find(|function| run.text(function.name) == "<setup>") else { continue };
        let at = *views.by_name.entry(run.texts.keep(name)).or_insert(views.lists.len());
        if at == views.lists.len() {
            views.lists.push(Vec::new());
        }
        let target = Spot { file: file.file_path, symbol: setup.name.into(), line: setup.line };
        views.lists[at].push(View { name, setup, target });
    }
    let mut links = Vec::new();
    if views.lists.is_empty() {
        return Ok(links);
    }
    let mut seen = NumberSet::default();
    let mut link = |source: Spot, call_name: Text, view: &View| {
        if seen.insert(((source.file, source.symbol), view.target.file)) {
            links.push(DispatchLink {
                by_text: true,
                relation: Some(SymbolLinkRelation::Dispatch),
                ..DispatchLink::between(source, call_name, view.target, Confidence::Inferred)
            });
        }
    };
    for view in views.lists.iter().flatten() {
        for call in view.setup.calls.of(model) {
            for partial in views.rendered(run, call, before_last(view.name, "/")) {
                if partial.target.file != view.target.file {
                    link(Spot { line: call.line, ..view.target }, call.name.into(), partial);
                }
            }
        }
    }
    let render = run.texts.keep("render");
    for file in cx.files().filter(|file| view_name(run.path(file.file_path)).is_none()) {
        let classes = file.classes.of(model);
        for class in classes {
            let name = run.class_name(class);
            if !run.texts.get(name).ends_with("Controller") {
                continue;
            }
            let dir = views_folder(run, class, classes);
            for method in class.methods.of(model) {
                let source = |line| Spot { file: file.file_path, symbol: run.texts.member(name, method.name), line };
                for view in views.of(run, &format!("{dir}/{}", run.text(method.name))) {
                    link(source(method.line), render, view);
                }
                for call in method.calls.of(model) {
                    for view in views.rendered(run, call, &dir) {
                        link(source(call.line), render, view);
                    }
                }
            }
        }
    }
    Ok(links)
}

/// `app/views/api/v1/clubs/index.json.jbuilder` is `api/v1/clubs/index`.
fn view_name(path: &str) -> Option<&str> {
    js_regex!(r"(?:^|\/)app\/views\/(.+?)(?:\.json)?\.jbuilder$").first_group(path)
}

/// The folder of the views of a controller: `api/v1/clubs` for `Api::V1::ClubsController`.
fn views_folder(run: &Run, class: &ClassInfo, classes: &[ClassInfo]) -> String {
    let leaf = run.texts.get(run.class_name(class)).split("::").last();
    let path = enclosing_modules(run, class, classes).into_iter().chain(leaf).map(underscored).collect::<Vec<_>>().join("/");
    path.strip_suffix("_controller").unwrap_or(&path).to_owned()
}

/// The modules that a controller is declared in, the outermost first: those whose lines hold it, and those of its own name.
// port: src/extractors/plugins/ruby/index.ts#enclosingModules@046f005d1476
fn enclosing_modules<'r>(run: &'r Run, class: &ClassInfo, classes: &[ClassInfo]) -> Vec<&'r str> {
    let name_of = |class: &ClassInfo| run.texts.get(run.class_name(class));
    let is_around = |around: &&ClassInfo| {
        !std::ptr::eq(*around, class) && around.line < class.line && around.end_line >= class.end_line && !name_of(around).ends_with("Controller")
    };
    let mut around: Vec<&ClassInfo> = classes.iter().filter(is_around).collect();
    around.sort_by_key(|around| around.line);
    let mut parts: Vec<&str> = around.into_iter().chain([class]).flat_map(|class| name_of(class).split("::")).collect();
    parts.pop();
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_view_is_named_below_its_folder() {
        for (path, name) in [
            ("app/views/api/clubs/index.json.jbuilder", Some("api/clubs/index")),
            ("engines/league/app/views/clubs/_club.jbuilder", Some("clubs/_club")),
            ("app/views/clubs/index.xml.jbuilder", Some("clubs/index.xml")),
            ("webapp/views/index.jbuilder", None),
            ("app/views/index.erb", None),
            ("app/views/.jbuilder", None),
            ("old\nclubs/app/views/a.jbuilder", Some("a")),
            ("app/views/old\u{2028}clubs/a.jbuilder", None),
        ] {
            assert_eq!(view_name(path), name);
        }
    }
}
