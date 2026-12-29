use super::scoped_handler::{has_handler, ScopedHandlers};
use super::{is_script, FilesByName, ImportedFiles};
use js_regex::js_regex;
use link_api::{Cached, NotAnswered, NumberSet, NumberTable, Res, Text};
use link_shared::dispatch::{function_named, DispatchCx, DispatchLink, Spot, COMPONENT};
use link_shared::is_identifier;
use link_shared::written::ends_with_part;
use model::{said, trim, Confidence, FileAnalysis, FileId, FunctionInfo, InteractiveElementInfo, Str};
use std::rc::Rc;

/// How many files a page may lie in that lies in another, and how far the scripts of a page are followed.
const MAX_INCLUDES: usize = 4;
const MAX_IMPORTS: usize = 2;

/// The links of `dom-binding`: from an element of a page to the function that a script of the page binds to it by a selector
/// (`document.querySelector("button[data-drop]").addEventListener("click", dropClub)`), and to the one that the page itself names
/// (`onclick="saveClub()"`).
// port: src/extractors/plugins/javascript/dom-binding-resolver.ts#DomBindingResolver.resolve@319d86931a41
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let scripts = cx.files().filter(|file| is_script(file.language));
    if scripts.clone().next().is_none() {
        return Ok(Vec::new());
    }
    let scripts = FilesByName::of(run, scripts);
    let mut links = named_handler_links(cx, &ScopedHandlers::of(cx)?.handled)?;
    for page in cx.files().filter(|file| !is_script(file.language)) {
        let mut bindable = page.interactive_elements.of(model).iter().filter_map(|element| Some((element.line, said(element.selector)?))).peekable();
        if bindable.peek().is_none() {
            continue;
        }
        let loaded = distinct(page.imports.of(model).iter().filter_map(|import| scripts.named(run, run.text(import.source), |_| true)));
        let bindings_of = |script: FileId| run.analysis(script).dom_bindings(model).unwrap_or_default().of(model);
        if loaded.iter().all(|script| bindings_of(*script).is_empty()) {
            continue;
        }
        let elements: Vec<(u32, Compound)> = bindable.map(|(line, selector)| (line, Compound::of(run.text(selector)))).collect();
        for script in &loaded {
            for binding in bindings_of(*script) {
                let Some(target) = handler_in(cx, binding.handler, binding.line, *script, &loaded) else { continue };
                let wanted = run.text(binding.selector).split(',').map(|selector| Compound::of(last_compound(selector)));
                let wanted: Vec<Compound> =
                    wanted.filter(|wanted| !wanted.id.is_empty() || !wanted.classes.is_empty() || !wanted.attributes.is_empty()).collect();
                let bound = elements.iter().filter(|(_, element)| wanted.iter().any(|wanted| wanted.matches(element)));
                links.extend(bound.map(|(line, _)| link_from(cx, page.file_path, *line, target.symbol, target)));
            }
        }
    }
    Ok(links)
}

fn link_from(cx: &DispatchCx, page: FileId, line: u32, call_name: Text, target: Spot) -> DispatchLink {
    let source = Spot { file: page, symbol: cx.run.texts.keep(COMPONENT), line };
    DispatchLink::between(source, call_name, target, Confidence::Inferred)
}

/// Each file once, in the order in which they come.
fn distinct(files: impl Iterator<Item = FileId>) -> Vec<FileId> {
    let mut seen = NumberSet::default();
    files.filter(|file| seen.insert(*file)).collect()
}

/// The files that the pages and scripts load.
struct Loads<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    imported: ImportedFiles<'c, 'r, 'm>,
    of_file: Cached<FileId, Rc<Vec<FileId>>>,
    levels: Cached<FileId, Rc<Vec<Vec<FileId>>>>,
}

impl Loads<'_, '_, '_> {
    fn of(&self, file: FileId) -> Result<Rc<Vec<FileId>>, NotAnswered> {
        self.of_file.get_or_try(file, || {
            let run = self.cx.run;
            let imports = run.analysis(file).imports.of(run.model()).iter();
            let loaded = imports.map(|import| self.imported.file(run.text(import.source), file)).collect::<Result<Vec<_>, _>>()?;
            Ok(Rc::new(distinct(loaded.into_iter().flatten().filter(|loaded| *loaded != file))))
        })
    }

    /// The scripts that a page loads, then those that these import, and again those that these do.
    fn levels(&self, page: FileId) -> Result<Rc<Vec<Vec<FileId>>>, NotAnswered> {
        self.levels.get_or_try(page, || {
            let is_script = |file: &FileId| is_script(self.cx.run.language_of(*file));
            let mut seen = NumberSet::default();
            let mut levels = Vec::new();
            let mut level: Vec<FileId> = self.of(page)?.iter().copied().filter(is_script).collect();
            while !level.is_empty() {
                level.iter().for_each(|script| {
                    seen.insert(*script);
                });
                let mut next = Vec::new();
                if levels.len() < MAX_IMPORTS {
                    for script in &level {
                        next.extend(self.of(*script)?.iter().copied().filter(|loaded| !seen.contains(loaded) && is_script(loaded)));
                    }
                }
                levels.push(std::mem::replace(&mut level, distinct(next.into_iter())));
            }
            Ok(Rc::new(levels))
        })
    }

    /// The only function of the name at the nearest level that has one. A member of an object is one too (`dates.changeRange`).
    fn function_named(&self, page: FileId, name: &str) -> Result<Option<Spot>, NotAnswered> {
        let run = self.cx.run;
        let is_named = |function: &&FunctionInfo| ends_with_part(run.text(function.name), name, ".");
        for level in self.levels(page)?.iter() {
            let mut named = level
                .iter()
                .flat_map(|script| run.analysis(*script).functions.of(run.model()).iter().filter(is_named).map(|function| Spot::of(*script, function)));
            if let Some(first) = named.next() {
                return Ok(named.next().is_none().then_some(first));
            }
        }
        Ok(None)
    }
}

/// The links of the elements that name their function. A page that loads no script with such a function is part of others: then it is
/// looked for in each page that includes it, the nearest first, and each of them can have its own.
// port: src/extractors/plugins/javascript/dom-binding-resolver.ts#namedHandlerLinks@e00fbfba5a47
fn named_handler_links(cx: &DispatchCx, handled: &NumberSet<(FileId, u32)>) -> Result<Vec<DispatchLink>, NotAnswered> {
    let (run, model) = (cx.run, cx.run.model());
    let names_function = |element: &InteractiveElementInfo| {
        element.request.is_none() && has_handler(run, element) && element.handler.is_some_and(|name| is_identifier(run.text(name)))
    };
    let pages = || cx.files().filter(|file| !is_script(file.language));
    let named = |page: &FileAnalysis| {
        let elements = page.interactive_elements.of(model).iter().enumerate();
        let named = elements.filter(|(number, element)| names_function(element) && !handled.contains(&(page.file_path, *number as u32)));
        named.filter_map(|(_, element)| Some((element.line, element.handler?))).collect::<Vec<_>>()
    };
    let wanted: Vec<(&FileAnalysis, Vec<(u32, Str)>)> = pages().map(|page| (page, named(page))).filter(|(_, named)| !named.is_empty()).collect();
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let loads = Loads { cx, imported: ImportedFiles::of(cx)?, of_file: Cached::default(), levels: Cached::default() };
    let mut includers: NumberTable<FileId, Vec<FileId>> = NumberTable::default();
    for page in pages() {
        for loaded in loads.of(page.file_path)?.iter().filter(|loaded| !is_script(run.language_of(**loaded))) {
            includers.push(*loaded, page.file_path);
        }
    }
    let mut links = Vec::new();
    for (page, named) in wanted {
        let mut done: NumberSet<Str> = page.functions.of(model).iter().map(|function| function.name).collect();
        for (line, handler) in named {
            if !done.insert(handler) {
                continue;
            }
            let name = run.text(handler);
            let mut targets: NumberTable<(FileId, Text), u32> = NumberTable::default();
            let mut seen = NumberSet::default();
            seen.insert(page.file_path);
            let mut level = vec![page.file_path];
            for _ in 0..=MAX_INCLUDES {
                for part_of in &level {
                    if let Some(found) = loads.function_named(*part_of, name)? {
                        targets.set((found.file, found.symbol), found.line);
                    }
                }
                if !targets.rows().is_empty() {
                    break;
                }
                let above = level.iter().flat_map(|page| includers.get(*page).into_iter().flatten()).copied();
                level = above.filter(|page| seen.insert(*page)).collect();
            }
            links.extend(
                targets
                    .rows()
                    .iter()
                    .map(|((file, symbol), found)| link_from(cx, page.file_path, line, handler.into(), Spot { file: *file, symbol: *symbol, line: *found })),
            );
        }
    }
    Ok(links)
}

/// The function that a binding runs: the one that it names, in its own script or else in another one of the page, or the one that it stands in
/// where it is written in place.
// port: src/extractors/plugins/javascript/dom-binding-resolver.ts#handlerIn@935783037e13
fn handler_in(cx: &DispatchCx, name: Option<Str>, line: u32, script: FileId, loaded: &[FileId]) -> Option<Spot> {
    let run = cx.run;
    match said(name) {
        Some(name) => {
            let others = loaded.iter().copied().filter(|other| *other != script);
            std::iter::once(script)
                .chain(others)
                .find_map(|script| function_named(run, run.analysis(script), name.into()).map(|function| Spot::of(script, function)))
        }
        // Of two that begin on one line the last.
        None => {
            let functions = run.analysis(script).functions.of(run.model()).iter();
            let around = functions.filter(|function| (function.line..=function.end_line).contains(&line));
            around.max_by_key(|function| function.line).map(|function| Spot::of(script, function))
        }
    }
}

/// What a selector asks of one element, or what an element has: `button.save[data-drop]`.
#[derive(Debug, PartialEq)]
struct Compound {
    tag: String,
    id: String,
    classes: Vec<String>,
    attributes: Vec<(String, Option<String>)>,
}

/// The element that a selector ends on: `div.list > button[data-drop]` is `button[data-drop]`.
// port: src/extractors/plugins/javascript/dom-binding-resolver.ts#lastCompound@0d54ca1e9a2a
fn last_compound(selector: &str) -> &str {
    js_regex!(r"\s*[>+~]\s*|\s+").split(trim(selector), None).pop().flatten().unwrap_or_default()
}

impl Compound {
    // port: src/extractors/plugins/javascript/dom-binding-resolver.ts#parseCompound@c9c65449268a
    fn of(text: &str) -> Self {
        let attribute = js_regex!(r#"\[\s*([\w:-]+)\s*(?:[~|^$*]?=\s*["']?([^"'\]]*)["']?)?\s*\]"#, "g");
        let attributes = attribute.match_all(text).map(|held| (held.get(1).unwrap_or_default().to_lowercase(), held.get(2).map(str::to_owned))).collect();
        let rest = attribute.replace(text, "");
        let rest = js_regex!(r":[\w-]+(?:\([^)]*\))?", "g").replace(&*rest, "");
        let tag = js_regex!(r"^[a-z][\w-]*", "i").exec(&*rest, 0).map_or_else(String::new, |tag| rest[tag.range()].to_lowercase());
        let mut compound = Compound { tag, id: String::new(), classes: Vec::new(), attributes };
        for named in js_regex!(r"([#.])([\w-]+)", "g").match_all(&*rest) {
            let name = named.get(2).unwrap_or_default().to_owned();
            if named.get(1) == Some("#") {
                compound.id = name;
            } else {
                compound.classes.push(name);
            }
        }
        compound
    }

    /// Whether the element has everything that is asked for.
    // port: src/extractors/plugins/javascript/dom-binding-resolver.ts#matches@5321932e90a0
    fn matches(&self, element: &Compound) -> bool {
        (self.tag.is_empty() || self.tag == element.tag)
            && (self.id.is_empty() || self.id == element.id)
            && self.classes.iter().all(|class| element.classes.contains(class))
            && self.attributes.iter().all(|(name, value)| element.attributes.iter().any(|(own, held)| own == name && (value.is_none() || held == value)))
    }
}
