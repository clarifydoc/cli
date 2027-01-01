//! Files of Svelte.

use crate::node_utils::each_once;
use file_core::File;
use js_regex::js_regex;
use lookup::LookupSet;

use crate::dispatch_map_props::written_imported_bindings;
use crate::markup_expressions::{mark_template_calls, template_lines, with_svelte_expressions};
use crate::prepare::{Outcome, Prepared};
use crate::records::{Analysis, Export, FunctionProp, Keyed, SubComponent, TemplateNode, Text};
use crate::routes::file_routes::route_from_segments;
use crate::shared::destructuring::destructured_props;
use crate::svelte_sfc::SvelteMarkup;
use crate::template_tree::{extract_script_blocks, flatten_template_components, ScriptBlock};
use crate::vue_sfc::{script_language, Blanked};

/// A file of Svelte is parsed as its scripts and what its markup works out. What the markup says of the component is added to
/// the analysis.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#sveltePreprocess@93394312dfd6
pub fn svelte_preprocess<'t>(file: &File<'t>) -> Option<Outcome<'t>> {
    let (raw, path) = (file.text, file.path);
    if !path.ends_with(".svelte") {
        return None;
    }
    let scripts = extract_script_blocks(raw);
    let mut text = Blanked::except_scripts(raw, &scripts);
    let scripts_only = text.written();
    with_awaited_expressions(raw, &scripts, &mut text);
    with_svelte_expressions(raw, &mut text);
    let mut prepared = Prepared::new(text.written(), script_language(&scripts));
    prepared.embedded = true;
    let lines = template_lines(&scripts_only, &prepared.text);
    prepared.finish.push(Box::new(move |analysis, _| {
        mark_template_calls(&mut analysis.functions, &lines);
        with_default_export(analysis);
        let markup = SvelteMarkup::of(raw);
        // JSX in the script is no part of the tree.
        analysis.template = markup.as_ref().map(SvelteMarkup::tree).unwrap_or_default();
        if let Some(markup) = &markup {
            analysis.elements.extend(markup.interactive_elements(svelte_kit_page_path(path).as_deref()));
        }
        let props = svelte_script_props(&scripts);
        analysis.declared_props = Some(props.names).filter(|names| !names.is_empty());
        analysis.prop_locals = props.locals;
        if let Some(markup) = markup.filter(SvelteMarkup::has_components) {
            let own = analysis.functions.iter().filter(|function| function.name != file_core::SETUP && !function.name.contains('.'));
            let own: LookupSet<&str> = own.map(|function| &*function.name).collect();
            let imported = written_imported_bindings(&analysis.imports);
            let handed = markup.function_props(|name| own.contains(name) || imported.contains_key(name));
            add_function_props(analysis, handed, "propLocals");
        }
        add_template_components(analysis);
    }));
    Some(Outcome::Read(prepared))
}

/// A component file exports its component, and does not write it.
pub fn with_default_export(analysis: &mut Analysis) {
    if !analysis.exports.iter().any(|export| export.name == "default") {
        analysis.exports.push(Export { name: "default".into(), kind: "default", line: 1, ..Default::default() });
    }
}

/// `behind` is the key that stands before those of the first.
pub fn add_function_props<'t>(analysis: &mut Analysis<'t>, props: Vec<FunctionProp<'t>>, behind: &'static str) {
    if analysis.function_props.is_empty() && !props.is_empty() {
        analysis.order.push(("functionProps", behind));
    }
    analysis.function_props.extend(props);
}

/// The components of the template, each once, with the module that it is loaded from.
pub fn add_template_components(analysis: &mut Analysis) {
    let mut added = Vec::new();
    for TemplateNode { name, props, listeners, line, .. } in flatten_template_components(&analysis.template) {
        if analysis.components.iter().any(|known| known.name == *name) {
            continue;
        }
        let import = analysis.imports.iter().find(|import| import.specifiers.contains(name));
        let import_source = import.map(|import| import.source.clone());
        added.push(SubComponent { name: name.clone(), import_source, props: props.clone(), listeners: listeners.clone(), line: *line, ..Default::default() });
    }
    analysis.components.extend(added);
}

/// `{#await getClub({ id })}` calls its function while the component is shown: it stays where it is, as a statement.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#withAwaitedExpressions@63ff0304637c
fn with_awaited_expressions(raw: &str, scripts: &[ScriptBlock], text: &mut Blanked) {
    if !raw.contains("{#await") {
        return;
    }
    for block in js_regex!(r"\{#await\s+", "g").match_all(raw) {
        if scripts.iter().any(|script| script.at.contains(&block.start())) {
            continue;
        }
        let start = block.end();
        let Some(end) = awaited_end(raw, start) else { continue };
        // What stands behind `then` and `catch` is a name for what comes of it.
        let end = js_regex!(r"\s(?:then|catch)\b[^]*$").exec(&raw[start..end], 0).map_or(end, |tail| start + tail.start());
        let expression = &raw[start..end];
        if model::trim(expression).is_empty() || expression.contains("\n\n") {
            continue;
        }
        let behind = end + raw[end..].chars().next().map_or(0, char::len_utf8);
        text.keep(start..behind);
        text.place(end..behind, ";".to_string());
    }
}

/// Where the brace is that closes a block, from behind its word on.
fn awaited_end(raw: &str, start: usize) -> Option<usize> {
    let bytes = raw.as_bytes();
    let (mut depth, mut at) = (0, start);
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'"' | b'\'' | b'`' => {
                at += 1;
                while bytes.get(at).is_some_and(|next| *next != byte) {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
            }
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' => depth -= 1,
            b'}' if depth == 0 => return Some(at),
            b'}' => depth -= 1,
            _ => {}
        }
        at += 1;
    }
    None
}

/// The path that a page of SvelteKit is served at.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#svelteKitPagePath@e70a595d546a
fn svelte_kit_page_path(path: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    js_regex!(r"^(?:src\/)?routes\/(.*)\+page\.svelte$").first_group(&*path).map(route_from_segments)
}

/// What is still open around a place of a script.
enum Open {
    Braces(usize),
    /// A text in backticks.
    Template,
}

/// Reads on from `at` until what is open is closed, texts and comments left out, and says where that is.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#matchBrace@f59a3148e4cc
fn end_of(script: &str, mut at: usize, first: Open) -> Option<usize> {
    let bytes = script.as_bytes();
    let mut open = vec![first];
    while let (Some(&byte), Some(innermost)) = (bytes.get(at), open.last_mut()) {
        let closed = match innermost {
            Open::Template => {
                if byte == b'$' && bytes.get(at + 1) == Some(&b'{') {
                    open.push(Open::Braces(0));
                    at += 1;
                    continue;
                }
                at += usize::from(byte == b'\\');
                byte == b'`'
            }
            Open::Braces(depth) => match byte {
                b'`' => {
                    open.push(Open::Template);
                    false
                }
                b'{' => {
                    *depth += 1;
                    false
                }
                b'}' => {
                    *depth = depth.saturating_sub(1);
                    *depth == 0
                }
                _ => {
                    if let Some(end) = plain_literal_end(script, at) {
                        at = end;
                        continue;
                    }
                    false
                }
            },
        };
        if closed {
            open.pop();
            if open.is_empty() {
                return Some(at);
            }
        }
        at += 1;
    }
    None
}

/// Behind the text in quotes or the comment that starts there.
fn plain_literal_end(script: &str, at: usize) -> Option<usize> {
    let bytes = script.as_bytes();
    let end = match (bytes[at], bytes.get(at + 1)) {
        (quote @ (b'\'' | b'"'), _) => {
            let mut end = at + 1;
            while bytes.get(end).is_some_and(|byte| *byte != quote && *byte != b'\n') {
                end += if bytes[end] == b'\\' { 2 } else { 1 };
            }
            end + 1
        }
        (b'/', Some(b'/')) => script[at..].find('\n').map_or(script.len(), |end| at + end),
        (b'/', Some(b'*')) => script[at + 2..].find("*/").map_or(script.len(), |end| at + 2 + end + 2),
        _ => return None,
    };
    Some(end.min(script.len()))
}

/// Behind the text or the comment that starts there.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#skipLiteral@f04a01b6c7d5
fn literal_end(script: &str, at: usize) -> Option<usize> {
    if script.as_bytes()[at] == b'`' {
        return Some(end_of(script, at + 1, Open::Template).map_or(script.len(), |end| end + 1));
    }
    plain_literal_end(script, at)
}

/// With a space for each comment.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#withoutComments@09b3e080b349
fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(first) = text[at..].chars().next() {
        let end = literal_end(text, at);
        if end.is_some() && first == '/' {
            out.push(' ');
        } else {
            out.push_str(&text[at..end.unwrap_or(at + first.len_utf8())]);
        }
        at = end.unwrap_or(at + first.len_utf8());
    }
    out
}

/// Where the `=` is behind the type that the colon starts.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#annotationEnd@f287334ae603
fn annotation_end(script: &str, colon: usize) -> Option<usize> {
    let bytes = script.as_bytes();
    let (mut depth, mut at) = (0, colon + 1);
    while let Some(&byte) = bytes.get(at) {
        if let Some(end) = literal_end(script, at) {
            at = end;
            continue;
        }
        match byte {
            b'=' if bytes.get(at + 1) == Some(&b'>') => at += 1,
            b'(' | b'[' | b'{' | b'<' => depth += 1,
            b')' | b']' | b'}' | b'>' => depth -= 1,
            b'=' if depth <= 0 => return Some(at),
            b';' if depth <= 0 => return None,
            _ => {}
        }
        at += 1;
    }
    None
}

/// What a component is given, and what its script calls it where that is another name.
struct ScriptProps<'t> {
    names: Vec<Text<'t>>,
    locals: Keyed<'t, Text<'t>>,
}

/// `let { club, kit: own = "home", ...rest } = $props()` and `export let club`, in every script but that of the module.
// port: src/extractors/plugins/javascript/svelte-hooks.ts#svelteScriptProps@5812dc40b5ed
fn svelte_script_props<'t>(scripts: &[ScriptBlock]) -> ScriptProps<'t> {
    let of_module = js_regex!(r#"\bcontext\s*=\s*["']module["']|(?:^|\s)module(?:\s|=|$)"#);
    let texts: Vec<&str> = scripts.iter().filter(|script| !of_module.test(script.attributes)).map(|script| script.text).collect();
    let script = &*texts.join("\n");
    let mut props = ScriptProps { names: Vec::new(), locals: Keyed::default() };
    for declared in js_regex!(r"\b(?:let|const)\s*\{", "g").match_all(script) {
        let open = declared.end() - 1;
        let Some(close) = end_of(script, open, Open::Braces(0)) else { continue };
        let mut at = script.len() - model::trim_start(&script[close + 1..]).len();
        if script[at..].starts_with(':') {
            let Some(end) = annotation_end(script, at) else { continue };
            at = end;
        }
        if !js_regex!(r"^=\s*\$props\s*\(\s*\)").test(model::first_units(&script[at..], 40)) {
            continue;
        }
        for (prop, local) in destructured_props(&without_comments(&script[open..=close])) {
            if let Some(local) = local.filter(|local| !local.is_empty() && *local != prop) {
                props.locals.set(prop.clone(), local);
            }
            props.names.push(prop);
        }
    }
    let exported = js_regex!(r"^[ \t]*export\s+let\s+([A-Za-z_$][\w$]*)", "gm").match_all(script);
    props.names.extend(exported.filter_map(|found| Some(found.get(1)?.to_string().into())));
    props.names = each_once(props.names);
    props
}

#[cfg(test)]
mod tests {
    use super::*;

    fn awaited(raw: &str) -> String {
        let scripts = extract_script_blocks(raw);
        let mut text = Blanked::except_scripts(raw, &scripts);
        with_awaited_expressions(raw, &scripts, &mut text);
        text.written().trim().to_string()
    }

    #[test]
    fn what_a_block_waits_for_is_a_statement() {
        assert_eq!(awaited("<p>{#await load({ id: '}' })}x{/await}</p>"), "load({ id: '}' });");
        assert_eq!(awaited("{#await load(é) then club}{#await two\n}"), format!("load(é);{}two\n;", " ".repeat(18)));
        assert_eq!(awaited("{#await a {#await b then c} then d}"), "a {#await b;");
        assert_eq!(awaited("<script>`{#await a}`</script>{#await }{#await a\n\nb}{#await open"), "`{#await a}`");
    }

    fn props(raw: &str) -> Vec<String> {
        svelte_script_props(&extract_script_blocks(raw)).names.into_iter().map(Text::into_owned).collect()
    }

    #[test]
    fn a_script_says_what_the_component_is_given() {
        assert_eq!(props("<script module>export let kit;</script><script>\n export let club;\n export let club, b;</script>"), ["club"]);
    }

    #[test]
    fn braces_are_closed_outside_of_texts_and_comments() {
        let end = |text: &str| end_of(text, 0, Open::Braces(0));
        assert_eq!(end("{ '}' /* } */ `}${ {a: `}`} }}` // }\n}"), Some(37));
        assert_eq!([end("{ '}\n'}"), end("{ `"), end("{ '\\"), end("{ /* }")], [None; 4]);
        assert_eq!(end(&"{`$".repeat(20_000)), None);
    }

    #[test]
    fn a_type_ends_before_the_value() {
        assert_eq!(annotation_end(": { a: () => void; b: '=' } = x", 0), Some(28));
        assert_eq!((annotation_end(": A<B>; c = 1", 0), annotation_end(": A", 0)), (None, None));
        assert_eq!(without_comments("{ a, // b\n c: '//' /* é */, d é }"), "{ a,  \n c: '//'  , d é }");
    }
}
