//! The Blade view of a Livewire component, whose `wire:click="releasePlayer(…)"` runs a method of the component on the server. The
//! view is the one that `render()` of the class names, else that of Livewire's naming rule: `App\Livewire\Squad\PlayerList` has
//! `livewire/squad/player-list.blade.php`. What a view shows is what `mount` and `render` load, so it links to them too.

use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::{after_last, first_part, upper_first};
use model::{said, ClassInfo, Confidence, FileAnalysis};

const COMPONENT: &str = "<component>";

/// The links of `livewire-view`.
// port: src/extractors/plugins/php/livewire.ts#LivewireViewResolver.resolve@788bdb5631ec
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut views = NumberMap::default();
    for file in cx.files().filter(|file| !file.interactive_elements.is_empty()) {
        if let Some(name) = blade_view_name(run.path(file.file_path)) {
            views.insert((file.project_id, run.texts.keep(name)), file);
        }
    }
    if views.is_empty() {
        return Ok(links);
    }
    let mut seen = NumberSet::default();
    for file in cx.files() {
        for class in file.classes.of(model).iter().filter(|class| is_component(run, file, class)) {
            for name in views_of(run, file, class) {
                let Some(view) = run.texts.find(&name).and_then(|name| views.get(&(file.project_id, name))) else { continue };
                let mut link = |line: u32, call_name: Text, name: &str| {
                    let Some(method) = class.methods.of(model).iter().rfind(|method| run.text(method.name) == name) else { return };
                    let target = Spot { file: file.file_path, symbol: run.texts.member(run.class_name(class), method.name), line: method.line };
                    if seen.insert(((view.file_path, line), (target.file, target.symbol))) {
                        let source = Spot { file: view.file_path, symbol: run.texts.keep(COMPONENT), line };
                        links.push(DispatchLink::between(source, call_name, target, Confidence::Inferred));
                    }
                };
                for element in view.interactive_elements.of(model) {
                    let Some(handler) = said(element.handler) else { continue };
                    let written = run.text(handler);
                    // A bound field runs its hook: `search` has `updatedSearch`.
                    if run.text(element.event) == "bind" {
                        link(element.line, handler.into(), &format!("updated{}", upper_first(first_part(written, '.'))));
                    } else {
                        link(element.line, handler.into(), written);
                    }
                }
                for hook in ["mount", "render"] {
                    link(1, run.texts.keep(hook), hook);
                }
            }
        }
    }
    Ok(links)
}

/// The name of a Blade view: its path below `views/`.
// port: src/extractors/plugins/php/livewire.ts#bladeViewName@de51a7e85f7b
fn blade_view_name(path: &str) -> Option<&str> {
    js_regex!(r"(?:^|\/)views\/(.+)\.blade\.php$", "i").first_group(path)
}

/// `SquadList` as Laravel writes it in a path, `squad-list`.
// port: src/extractors/plugins/php/livewire.ts#kebab@2df894f6a9a9
fn kebab(name: &str) -> String {
    js_regex!(r"(.)(?=[A-Z])", "g").replace(name, "$1-").to_lowercase()
}

/// Whether a class is a component of Livewire: the file imports Livewire or is in a namespace of it, and the class is a
/// `Component` or lies in a folder `Livewire`.
// port: src/extractors/plugins/php/livewire.ts#isLivewireComponent@6ecb132929b3
fn is_component(run: &Run, file: &FileAnalysis, class: &ClassInfo) -> bool {
    let Some(base) = said(class.extends) else { return false };
    if after_last(run.text(base), "\\") != "Component" && !run.path(file.file_path).contains("/Livewire/") {
        return false;
    }
    let imports = || file.imports.of(run.model()).iter().any(|import| js_regex!(r"^\\?Livewire\\", "i").test(run.text(import.source)));
    file.declared_namespace.is_some_and(|name| run.text(name).split('\\').any(|part| part == "Livewire")) || imports()
}

/// The views that a component renders: those that its `render()` names, else that of its own name.
// port: src/extractors/plugins/php/livewire.ts#componentViews@bbbd14c18d0d
fn views_of(run: &Run, file: &FileAnalysis, class: &ClassInfo) -> Vec<String> {
    let model = run.model();
    let render = class.methods.of(model).iter().find(|method| run.text(method.name) == "render");
    let view_of = |key: &str| key.strip_prefix("laravel-view:").map(|name| name.replace('.', "/")).or_else(|| key.strip_prefix("ci-view:").map(str::to_owned));
    let calls = render.into_iter().flat_map(|render| render.calls.of(model));
    let named: Vec<String> = calls.filter_map(|call| view_of(run.text(call.key(model)?))).filter(|name| !name.is_empty()).collect();
    if !named.is_empty() {
        return named;
    }
    let namespace = file.declared_namespace.map_or("", |name| run.text(name));
    let mut parts = namespace.strip_prefix('\\').unwrap_or(namespace).split('\\');
    if !parts.any(|part| part == "Livewire") {
        return named;
    }
    let below = parts.chain([run.texts.get(run.class_name(class))]).map(kebab);
    vec![["livewire".to_owned()].into_iter().chain(below).collect::<Vec<_>>().join("/")]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_written_as_in_a_path() {
        for (name, written) in [
            ("SquadList", "squad-list"),
            ("VARCheck", "v-a-r-check"),
            ("squad", "squad"),
            ("", ""),
            ("A", "a"),
            ("Kit2Shirt", "kit2-shirt"),
            ("Tor\nWart", "tor\nwart"),
            ("ÖlWechsel", "öl-wechsel"),
        ] {
            assert_eq!(kebab(name), written);
        }
    }

    #[test]
    fn a_blade_view_is_named_below_its_folder() {
        for (path, name) in [
            ("resources/views/livewire/squad.blade.php", Some("livewire/squad")),
            ("views/a/views/b.BLADE.php", Some("a/views/b")),
            ("reviews/a.blade.php", None),
            ("views/a.php", None),
            ("views/.blade.php", None),
            ("old\nclubs/views/a.blade.php", Some("a")),
            ("views/old\u{2028}clubs/a.blade.php", None),
        ] {
            assert_eq!(blade_view_name(path), name);
        }
    }
}
