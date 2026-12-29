//! A file whose template has the tag of a component that hands something back to its users. Such a file is one of the users, also where
//! it binds nothing on the tag: nobody comes through it to what another page binds.

use crate::components::tag_key;
use crate::dispatch::children::Children;
use crate::dispatch::tags::prop_callback::is_prop;
use crate::dispatch::targets::{spans_of, Span};
use link_api::{NotAnswered, NumberSet, PerFile, Res};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{said, Confidence, FileId, InteractiveElementInfoElement, SymbolLinkRelation, LINE_ENDS};

/// The links of `renders`: of the tags that say all that they bind.
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    links_of(cx, false)
}

/// The links of `renders-open`: of the tags that hand over whatever they have themselves (`{...props}`, `v-bind="$attrs"`), so that
/// nobody can say what they bind.
pub fn resolve_open(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    links_of(cx, true)
}

// port: src/extractors/plugins/javascript/dispatch.ts#JsComponentRenderResolver.resolve@a850f5b43928
fn links_of(cx: &DispatchCx, is_open: bool) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let children = Children::of(cx)?;
    // Both resolvers ask the same.
    let bound = cx.seen.once(|| Bound::of(cx, &children))?;
    let spans: PerFile<Vec<Span>> = PerFile::default();
    let mut links = Vec::new();
    for parent in cx.files() {
        for tag in children.components(parent).filter(|tag| tag.info.global.is_none()) {
            let Some(child) = children.child(parent, tag)?.filter(|child| cx.sees(*child)) else { continue };
            if child == parent.file_path || !bound.0.contains(&child) {
                continue;
            }
            let name = run.text(tag.info.name);
            let spans = spans.of(run, child, || spans_of(run, run.analysis(child)));
            let of_name = |name: &str| {
                let key = tag_key(name);
                spans.iter().find(|span| tag_key(run.texts.get(span.symbol)) == key)
            };
            let Some(span) = of_name(stem(run.path(child))).or_else(|| of_name(name)).or_else(|| spans.first()) else { continue };
            if tag.info.props.of(model).iter().any(|prop| run.text(*prop) == "...spread") != is_open {
                continue;
            }
            let source = Spot { file: parent.file_path, symbol: run.texts.keep("(reference)"), line: tag.info.line };
            let link = DispatchLink::between(source, run.texts.keep(&["render:", name].concat()), span.at(child), Confidence::Extracted);
            links.push(DispatchLink { relation: Some(SymbolLinkRelation::Reference), ..link });
        }
    }
    Ok(links)
}

/// The name of a file without its folders and its last ending. The folders end before the first line break, which TypeScript reads no
/// path across: from there on all of it is the name.
fn stem(path: &str) -> &str {
    let folders = path[..path.find(LINE_ENDS).unwrap_or(path.len())].rfind('/');
    let name = folders.map_or(path, |slash| &path[slash + 1..]);
    name.rsplit_once('.').filter(|(_, ending)| !ending.is_empty()).map_or(name, |(stem, _)| stem)
}

/// The components on whose tags anybody binds an event or a function. Only their users have to be told apart.
struct Bound(NumberSet<FileId>);

impl Bound {
    fn of<'m>(cx: &DispatchCx<'_, 'm>, children: &Children<'_, '_, 'm>) -> Result<Self, NotAnswered> {
        let (run, model) = (cx.run, cx.run.model());
        let mut bound = NumberSet::default();
        for parent in cx.files() {
            let elements = parent.interactive_elements.of(model).iter().filter_map(|element| {
                let tag = said(element.component).filter(|_| element.element == InteractiveElementInfoElement::Custom && said(element.handler).is_some())?;
                let event = run.text(element.event);
                (event.starts_with('@') || is_prop(event)).then_some((tag, element.component_candidates))
            });
            let handed = parent.function_props(model).unwrap_or_default().of(model);
            let mut elements = elements.peekable();
            if elements.peek().is_none() && handed.is_empty() {
                continue;
            }
            let tags = children.tags_of(parent);
            let mut bind = |tag: model::Str| -> Result<(), NotAnswered> {
                if let Some(child) = tags.child(run.text(tag))? {
                    bound.insert(child);
                }
                Ok(())
            };
            for (tag, candidates) in elements {
                match candidates {
                    Some(candidates) => candidates.of(model).iter().try_for_each(|tag| bind(*tag))?,
                    None => bind(tag)?,
                }
            }
            handed.iter().try_for_each(|handed| bind(handed.component))?;
        }
        Ok(Bound(bound))
    }
}
