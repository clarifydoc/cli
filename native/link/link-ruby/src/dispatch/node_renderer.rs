//! The methods that a library for Markdown calls on the renderer it is given, one for each kind of node: `def link(node)`. No line of
//! the project calls them, so they are linked from where the project calls `render` of that class.

use link_api::{NumberSet, Res, Run, Text};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use link_shared::only;
use link_shared::written::{after_last, first_part};
use model::{said, Confidence, FunctionInfo, SymbolLinkRelation};

/// A class whose methods the library calls.
struct Renderer {
    name: Text,
    /// Its methods that take the node, with what each is called.
    handlers: Vec<(Text, Spot)>,
}

/// The links of `ruby-node-renderer`.
// port: src/extractors/plugins/ruby/renderer-dispatch.ts#RubyNodeRendererResolver.resolve@506ca59e2ecf
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let renderers = renderers_of(cx);
    if renderers.is_empty() {
        return Ok(links);
    }
    let mut seen = NumberSet::default();
    for file in cx.files() {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                let written = run.text(call.name);
                if after_last(written, ".") != "render" {
                    continue;
                }
                let typed = call.receiver_type.and_then(|written| renderer_of(run, &renderers, run.text(written)));
                let receiver = if written.contains('.') { first_part(written, '.') } else { "" };
                let local = || {
                    let local = function.local_types?.of(model).iter().find(|local| run.text(local.name) == receiver && said(local.from).is_none())?;
                    renderer_of(run, &renderers, run.text(local.r#type))
                };
                let Some(renderer) = typed.or_else(local) else { continue };
                let source = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: call.line };
                for (name, handler) in &renderer.handlers {
                    if seen.insert(((source.file, source.symbol), (handler.file, *name))) {
                        links.push(DispatchLink {
                            by_text: true,
                            relation: Some(SymbolLinkRelation::Dispatch),
                            ..DispatchLink::between(source, call.name.into(), *handler, Confidence::Inferred)
                        });
                    }
                }
            }
        }
    }
    Ok(links)
}

/// The classes below a renderer of the library that have a method for a node.
fn renderers_of(cx: &DispatchCx) -> Vec<Renderer> {
    let run = cx.run;
    let model = run.model();
    let mut renderers = Vec::new();
    for file in cx.files() {
        for class in file.classes.of(model) {
            let base = class.extends.map_or("", |base| run.text(base));
            if !is_renderer(base.strip_prefix("::").unwrap_or(base)) {
                continue;
            }
            let name = run.class_name(class);
            let methods = class.methods.of(model).iter().filter(|method| takes_node(run, method));
            let handlers: Vec<_> = methods
                .map(|method| (method.name.into(), Spot { file: file.file_path, symbol: run.texts.member(name, method.name), line: method.line }))
                .collect();
            if !handlers.is_empty() {
                renderers.push(Renderer { name, handlers });
            }
        }
    }
    renderers
}

/// The classes of the library that call a method for each node. They are names of the library, none that a project invents.
fn is_renderer(name: &str) -> bool {
    matches!(name, "CommonMarker::HtmlRenderer" | "CommonMarker::Renderer" | "Commonmarker::HtmlRenderer" | "Commonmarker::Renderer")
}

/// Whether the library calls a method with a node. Those that are named here it never calls so.
fn takes_node(run: &Run, method: &FunctionInfo) -> bool {
    let name = run.text(method.name);
    method.params.len() == 1
        && !matches!(name, "initialize" | "render" | "document" | "out" | "plain" | "code_block_in_pre")
        && !name.ends_with('=')
        && !name.starts_with('_')
}

/// The renderer that a type names: by its whole name, or by the last part where only one is called so.
fn renderer_of<'s>(run: &Run, renderers: &'s [Renderer], written: &str) -> Option<&'s Renderer> {
    let name = written.strip_prefix("::").unwrap_or(written);
    let mut exact = renderers.iter().filter(|renderer| run.texts.get(renderer.name) == name).peekable();
    if written.is_empty() || exact.peek().is_some() {
        return only(exact).filter(|_| !written.is_empty());
    }
    only(renderers.iter().filter(|renderer| after_last(run.texts.get(renderer.name), ":") == after_last(written, ":")))
}
