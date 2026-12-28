//! The decorators, annotations and attributes of the project's own.

use super::Tail;
use crate::basics::cut_text::shortened;
use crate::classes::Hit;
use crate::{Link, Res};
use js_regex::js_regex;
use link_api::{NumberMap, Text};
use model::{trim, FileAnalysis, List, Str, SymbolLinkRelation};
use std::borrow::Cow;

/// How many characters the text of a decorator has at most in a link: an argument can be a page long.
const MAX_TEXT: usize = 200;

/// Adds the links from what is decorated, a class, a method or a function, to the definitions that its decorators name. An
/// import leads to one by its link, which has followed what hands the name on, so this reads the links that stand in the
/// list. Else a function or a class of the same file has the name. A name of several parts (`app.route`) makes no link, nor
/// does one that the project does not declare.
// port: src/core/decorator-links.ts#buildDecoratorLinks@593234383b40
pub(super) fn decorator_links(tail: &mut Tail) -> Res<()> {
    let mut imported = NumberMap::default();
    for (_, link) in tail.links.iter().filter(|(_, link)| link.relation == SymbolLinkRelation::Reference) {
        let target = Hit { file: link.target_file, symbol: link.target_symbol, line: link.target_line };
        imported.entry((link.source_file, link.call_name)).or_insert(target);
    }
    for analysis in tail.cx.run.files() {
        for link in links_of(tail, analysis, |name| imported.get(&(analysis.file_path, name)).copied()) {
            tail.links.add(link);
        }
    }
    Ok(())
}

/// The links of one file. `imported` says what an import of the name means there.
fn links_of(tail: &Tail, analysis: &FileAnalysis, imported: impl Fn(Text) -> Option<Hit>) -> Vec<Link> {
    let (run, model, file) = (tail.cx.run, tail.cx.run.model(), analysis.file_path);
    let (functions, classes) = (analysis.functions.of(model), analysis.classes.of(model));
    let mut applied: Vec<(Text, u32, List<Str>)> = Vec::new();
    let mut apply = |symbol: Text, line: u32, decorators: List<Str>| applied.extend((!decorators.is_empty()).then_some((symbol, line, decorators)));
    for function in functions {
        apply(function.name.into(), function.line, function.decorators);
    }
    for class in classes {
        let name = run.class_name(class);
        apply(name, class.line, class.decorators);
        for method in class.methods.of(model).iter().filter(|method| !method.decorators.is_empty()) {
            apply(run.texts.member(name, method.name), method.line, method.decorators);
        }
    }
    if applied.is_empty() {
        return Vec::new();
    }
    let mut local = NumberMap::<Text, u32>::default();
    let declared = functions.iter().map(|function| (function.name.into(), function.line));
    for (name, line) in declared.chain(classes.iter().map(|class| (run.class_name(class), class.line))) {
        local.entry(name).or_insert(line);
    }
    let mut links = Vec::new();
    for (symbol, line, decorators) in applied {
        for text in decorators.of(model).iter().map(|text| run.text(*text)) {
            // A name that no text of the run has is one that nothing declares.
            let Some(name) = name_of(text).and_then(|name| run.texts.find(name)) else { continue };
            let own = || local.get(&name).filter(|_| name != symbol).map(|line| Hit { file, symbol: name, line: *line });
            let Some(target) = imported(name).or_else(own) else { continue };
            let decorator = Some(run.texts.keep(&capped(trim(text.strip_prefix('@').unwrap_or(text)))));
            links.push(Link { relation: SymbolLinkRelation::Decorates, decorator, ..Link::between((file, symbol, line), name, target) });
        }
    }
    links
}

// port: src/core/decorator-links.ts#capped@e99eed9f1911
fn capped(text: &str) -> Cow<'_, str> {
    shortened(text, MAX_TEXT, MAX_TEXT - 1)
}

/// The name of a decorator: `Cron` of `@Cron("0 * * * *")`.
fn name_of(text: &str) -> Option<&str> {
    js_regex!(r"^@?\s*([\p{ID_Start}_$][\p{ID_Continue}$]*)(?![\p{ID_Continue}$:.-])", "u").first_group(text)
}
