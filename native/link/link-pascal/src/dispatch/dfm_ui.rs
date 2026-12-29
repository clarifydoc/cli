//! What the events of a Delphi or Lazarus form run. The form's file names a method alone (`OnClick = CloseClick`); it is one of
//! the class that the file says it is a form of (`object MatchForm: TMatchForm`), in the unit beside it, or of a form above that
//! class. Pascal does not tell capital letters from small ones.

use js_regex::js_regex;
use link_api::{NumberSet, Res, Run, Text};
use link_shared::dispatch::{Classes, DispatchCx, DispatchLink, Spot, COMPONENT};
use link_shared::written::is_name;
use link_shared::{common_prefix_length, cut};
use model::{said, Confidence, FileId, Language, Str};

/// The links of `dfm-ui`.
// port: src/extractors/plugins/pascal/ui-bridge.ts#PascalUiBridgeResolver.resolve@373acadc737b
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let classes = Classes::by(cx, |file, class| (file.language == Language::Pascal).then(|| lowered(run, run.class_name(class))));
    let (mut links, mut seen) = (Vec::new(), NumberSet::default());
    for form in cx.files_of(Language::Dfm) {
        let Some(class) = form.classes.of(model).first().and_then(|class| run.class_name(class).said()) else { continue };
        for element in form.interactive_elements.of(model) {
            let Some(handler) = element.handler.filter(|handler| is_name(run.text(*handler))) else { continue };
            let Some(target) = find_handler(run, &classes, class, handler, form.file_path) else { continue };
            if seen.insert((form.file_path, element.line, target.file, target.symbol)) {
                let source = Spot { file: form.file_path, symbol: run.texts.keep(COMPONENT), line: element.line };
                links.push(DispatchLink::between(source, handler.into(), target, Confidence::Inferred));
            }
        }
    }
    Ok(links)
}

fn lowered(run: &Run, name: Text) -> Text {
    run.texts.keep(&run.texts.get(name).to_lowercase())
}

/// The method of the form's class, or of the nearest class above it that has it. Of several classes of a name the one in the
/// unit beside the form counts, else the one whose path is most like that of the form.
// port: src/extractors/plugins/pascal/ui-bridge.ts#PascalUiBridgeResolver.findHandler@62bc91593d7b
fn find_handler(run: &Run, classes: &Classes, form_class: Text, handler: Str, form: FileId) -> Option<Spot> {
    let model = run.model();
    let (handler, unit) = (run.text(handler).to_lowercase(), companion_stem(run.path(form)));
    let (mut name, mut visited) = (lowered(run, form_class), Vec::new());
    while !visited.contains(&name) {
        visited.push(name);
        let named = classes.named(name);
        let mut best: Option<(usize, Spot)> = None;
        for at in named {
            let class = at.class(run);
            let Some(method) = class.methods.of(model).iter().find(|method| run.text(method.name).to_lowercase() == handler) else { continue };
            let path = run.path(at.file);
            let score = if companion_stem(path) == unit { usize::MAX } else { common_prefix_length(path, run.path(form)) };
            if best.is_none_or(|(most, _)| score > most) {
                best = Some((score, Spot::of_method(run, at.file, Some(class), method)));
            }
        }
        if let Some((_, method)) = best {
            return Some(method);
        }
        name = lowered(run, named.iter().find_map(|at| at.class(run).extends).and_then(said)?.into());
    }
    None
}

/// The path of a form or a unit without its ending. The two that belong together have the same: `Match.dfm` and `match.pas`.
// port: src/extractors/plugins/pascal/companion.ts#companionStem@345e6b200a87
fn companion_stem(path: &str) -> String {
    cut(path, js_regex!(r"\.(?:dfm|lfm|fmx|pas|pp|dpr)$", "i")).to_lowercase()
}
