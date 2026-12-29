//! The views that a controller of CodeIgniter renders by their names, `$this->load->view('clubs/edit', $data)`, and those that a view
//! is put together of. Each such call links its function to what the view runs, so a route comes to its page and the page to
//! its pieces.

use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use model::{Confidence, SymbolLinkRelation};

/// The links of `codeigniter-view`. A view is one of the caller's project, and case does not tell two of them apart.
// port: src/extractors/plugins/php/view-resolver.ts#CodeIgniterViewResolver.resolve@8444215d8313
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut views = NumberMap::default();
    for file in cx.files() {
        let Some(name) = php_view_key(run.path(file.file_path)) else { continue };
        if let Some(setup) = file.functions.of(model).iter().find(|function| run.text(function.name) == "<setup>") {
            views.insert((file.project_id, run.texts.keep(&name.to_lowercase())), Spot { file: file.file_path, symbol: setup.name.into(), line: setup.line });
        }
    }
    if views.is_empty() {
        return Ok(links);
    }
    let mut seen = NumberSet::default();
    for file in cx.files() {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                let Some(name) = call.key(model).and_then(|key| run.text(key).strip_prefix("ci-view:")) else { continue };
                let name = run.texts.find(&name.to_lowercase());
                let Some(view) = name.and_then(|name| views.get(&(file.project_id, name))).filter(|view| view.file != file.file_path) else { continue };
                let source = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: call.line };
                if seen.insert(((source.file, source.symbol), view.file)) {
                    links.push(DispatchLink {
                        by_text: true,
                        relation: Some(SymbolLinkRelation::Dispatch),
                        ..DispatchLink::between(source, call.name.into(), *view, Confidence::Inferred)
                    });
                }
            }
        }
    }
    Ok(links)
}

/// The name of a view that is plain PHP: its path below `views/`.
// port: src/extractors/plugins/php/views.ts#phpViewKey@3d57fde9eb65
fn php_view_key(path: &str) -> Option<&str> {
    if js_regex!(r"\.blade\.php$", "i").test(path) {
        return None;
    }
    js_regex!(r"(?:^|\/)views\/(.+)\.php$", "i").first_group(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_view_is_named_below_its_folder() {
        for (path, name) in [
            ("application/views/clubs/edit.php", Some("clubs/edit")),
            ("Views/Squad.PHP", Some("Squad")),
            ("views/a.Blade.php", None),
            ("reviews/a.php", None),
            ("views/.php", None),
            ("views/a.phtml", None),
            ("old\nclubs/views/a.php", Some("a")),
            ("views/old\u{2028}clubs/a.php", None),
        ] {
            assert_eq!(php_view_key(path), name);
        }
    }
}
