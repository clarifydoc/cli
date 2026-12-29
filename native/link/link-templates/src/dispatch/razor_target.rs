//! Tag helpers of Razor, which name what they lead to and not a path: `asp-controller="Club" asp-action="Edit"` is
//! `ClubController.Edit`, and `asp-page="/Club/Edit" asp-page-handler="Delete"` is `OnPostDelete` of the page model in
//! `Pages/Club/Edit.cshtml.cs`. The link goes from what the element runs to that method.

use js_regex::js_regex;
use link_api::{Res, Run};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{said, ClassInfo, Confidence, FileId, FunctionInfo, InteractiveElementInfoRequest, Language};

/// The links of `razor-target`.
// port: src/extractors/plugins/templates/razor-target-resolver.ts#RazorTargetResolver.resolve@45866386beff
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut links = Vec::new();
    for view in cx.files_of(Language::Razor) {
        for element in view.interactive_elements.of(model) {
            let (Some(request), Some(handler)) = (element.request, element.handler.and_then(said)) else { continue };
            let request = request.of(model);
            let target = run.text(request.target);
            if target.starts_with('/') {
                continue;
            }
            let methods = match target.strip_prefix("page:") {
                Some(page) => page_methods(cx, page, request, view.file_path),
                None => actions(cx, target, request),
            };
            let source = Spot { file: view.file_path, symbol: handler.into(), line: element.line };
            links.extend(methods.into_iter().map(|method| DispatchLink::between(source, handler.into(), method, Confidence::Inferred)));
        }
    }
    Ok(links)
}

fn is_get(run: &Run, request: &InteractiveElementInfoRequest) -> bool {
    run.text(request.method) == "GET"
}

/// The methods of a page model for `page#handler`. The page `.` is that of the view itself.
fn page_methods(cx: &DispatchCx, target: &str, request: &InteractiveElementInfoRequest, view: FileId) -> Vec<Spot> {
    let run = cx.run;
    let mut parts = target.split('#');
    let (page, handler) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
    let page = match page {
        "." => run.path(view).strip_suffix(".cshtml").unwrap_or(run.path(view)),
        _ => page.strip_prefix('/').unwrap_or(page),
    };
    let wanted = format!("On{}{handler}", if is_get(run, request) { "Get" } else { "Post" });
    let ending = format!("{page}.cshtml.cs");
    let of_page = methods(cx, |file: FileId, _: &ClassInfo| run.path(file).ends_with(&ending), &wanted);
    of_page.into_iter().map(|(method, _)| method).collect()
}

/// The actions of a controller for `controller#action`: those for the verb of the request, and where none is, all of them.
fn actions(cx: &DispatchCx, target: &str, request: &InteractiveElementInfoRequest) -> Vec<Spot> {
    let run = cx.run;
    let mut parts = target.split('#').map(|part| (!part.is_empty()).then_some(part));
    let (Some(controller), Some(action)) = (parts.next().flatten(), parts.next().flatten()) else { return Vec::new() };
    let is_controller =
        |_: FileId, class: &ClassInfo| run.texts.get(run.class_name(class)).strip_prefix(controller).is_some_and(|rest| matches!(rest, "" | "Controller"));
    let sends = |method: &FunctionInfo| {
        method.decorators.of(run.model()).iter().any(|decorator| js_regex!(r"^Http(?:Post|Put|Delete|Patch)\b").test(run.text(*decorator)))
    };
    let named: Vec<(Spot, bool)> = methods(cx, is_controller, action).into_iter().map(|(spot, method)| (spot, sends(method) != is_get(run, request))).collect();
    let is_any_right = named.iter().any(|(_, is_right)| *is_right);
    named.into_iter().filter(|(_, is_right)| *is_right || !is_any_right).map(|(spot, _)| spot).collect()
}

/// The methods of a name, or of that name with `Async` behind it, in the classes of C# that are asked for.
fn methods<'m>(cx: &DispatchCx<'_, 'm>, is_asked: impl Fn(FileId, &ClassInfo) -> bool, name: &str) -> Vec<(Spot, &'m FunctionInfo)> {
    let (run, model) = (cx.run, cx.run.model());
    let mut found = Vec::new();
    for file in cx.files_of(Language::Csharp) {
        for class in file.classes.of(model).iter().filter(|class| is_asked(file.file_path, class)) {
            let is_named = |method: &&FunctionInfo| run.text(method.name).strip_prefix(name).is_some_and(|rest| matches!(rest, "" | "Async"));
            for method in class.methods.of(model).iter().filter(is_named) {
                found.push((Spot { file: file.file_path, symbol: run.texts.member(run.class_name(class), method.name), line: method.line }, method));
            }
        }
    }
    found
}
