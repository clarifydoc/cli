//! What a template runs while it is shown, put as statements in the text of the scripts.
//!
//! `{{ label(club) }}`, `:kit="badge(club)"` and `{#if ready()}` call functions as the script does, and are read with it: each
//! stands where it did, as `;(label(club));`. The handlers of its elements are read by `markup_calls`, but for one that sends a
//! request in a single statement.

use std::borrow::Cow;
use std::ops::Range;

use file_core::{one_space_a_unit, SETUP};
use js_regex::{js_regex, mask};
use lookup::LookupSet;

use crate::astro_sfc::markup_start;
use crate::markup_calls::{has_project_callee, sends_request};
use crate::records::Function;
use crate::template_scopes::template_scopes;
use crate::template_targets::{encode_targets, template_targets};
use crate::vue_sfc::Blanked;

/// What is put in the place of a part of the template.
struct Span {
    at: Range<usize>,
    /// The expression, or with `is_mark` the comment that says what a statement writes.
    text: String,
    is_mark: bool,
}

/// Puts the expressions of a template of Vue in the text.
// port: src/extractors/plugins/javascript/markup-expressions.ts#withMarkupExpressions@e7a221da7c82
pub fn with_vue_expressions(raw: &str, text: &mut Blanked) {
    let template = &*vue_template_text(raw);
    let mut spans = vue_expressions(raw, template);
    spans.extend(vue_handler_requests(raw, template));
    spans.extend(vue_template_writes(template));
    put(raw, spans, text);
}

/// The same of Svelte.
pub fn with_svelte_expressions(raw: &str, text: &mut Blanked) {
    put(raw, svelte_expressions(raw), text);
}

/// The same of a page of Astro.
pub fn with_astro_expressions(raw: &str, text: &mut Blanked) {
    put(raw, astro_expressions(raw), text);
}

fn put(raw: &str, mut spans: Vec<Span>, text: &mut Blanked) {
    spans.sort_by_key(|span| std::cmp::Reverse(span.at.start));
    for Span { at, text: written, is_mark } in spans {
        // A script keeps its own text.
        if !is_mark && !has_project_callee(&written) || !text.is_blank(&at) {
            continue;
        }
        let written = if is_mark {
            // The lines below stay the ones that they are.
            written + &raw[at.clone()].chars().filter(|c| matches!(c, '\n' | '\r')).collect::<String>()
        } else {
            format!(";({});", decode_entities(&written))
        };
        text.place(at, written);
    }
}

/// Marks the calls that a template has written: those on a line on which the text that was read is another one than that of the
/// scripts alone.
// port: src/extractors/plugins/javascript/markup-expressions.ts#markTemplateCalls@923912bc5ebd
pub fn mark_template_calls(functions: &mut [Function], lines: &LookupSet<u32>) {
    if let Some(setup) = functions.iter_mut().find(|function| function.name == SETUP).filter(|_| !lines.is_empty()) {
        setup.calls.iter_mut().filter(|call| lines.contains(&call.line)).for_each(|call| call.from_template = true);
    }
}

// port: src/extractors/plugins/javascript/markup-expressions.ts#templateLines@8288ac66917a
pub fn template_lines(scripts: &str, parsed: &str) -> LookupSet<u32> {
    let mut own = scripts.split('\n');
    (1..).zip(parsed.split('\n')).filter(|(_, line)| own.next() != Some(*line)).map(|(at, _)| at).collect()
}

/// What stands before the names in the comment that a statement leaves.
// port: src/extractors/plugins/javascript/markup-expressions.ts#TEMPLATE_WRITE_MARK@14ec6a38ff1a
pub const TEMPLATE_WRITE_MARK: &str = "/*tpl-write ";

/// The statements that write what the component holds: `@click="page = 2"`, `v-model="query"`. Only the names that one writes are
/// left, in a comment: a statement there would bind names of the script anew.
// port: src/extractors/plugins/javascript/markup-expressions.ts#vueTemplateWrites@0e71ffe64823
fn vue_template_writes(template: &str) -> Vec<Span> {
    let mut spans = Vec::new();
    let has_statements = |text: &str| text.contains('@') || text.contains("v-on:") || text.contains("v-model");
    if !has_statements(template) {
        return spans;
    }
    let scopes = template_scopes(template);
    for tag in js_regex!(r#"<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>"#, "g").match_all(template) {
        let Some(attributes) = tag.span(2).filter(|part| has_statements(&template[part.clone()])) else { continue };
        let bound: LookupSet<&str> = scopes.at.get(&tag.start()).iter().flat_map(|scopes| scopes.iter()).flat_map(|scope| &scope.names).copied().collect();
        let statements = js_regex!(r#"(?:^|\s)(@[\w:.-]+|v-on:[\w:.-]+|v-model(?::[\w-]+)?(?:\.\w+)*)\s*=\s*("([^"]*)"|'([^']*)')"#, "g");
        for statement in statements.match_all(&template[attributes.clone()]) {
            let is_model = statement.get(1).is_some_and(|name| name.starts_with("v-model"));
            let written = js_regex!(r"\s+", "g").replace(statement.first_of(3..=4).unwrap_or_default(), " ");
            let mut expression = decode_entities(model::trim(&written));
            if is_model && !expression.is_empty() {
                expression.push_str(" = $event");
            }
            if expression.is_empty() || !is_model && !writes(&expression) {
                continue;
            }
            let targets = encode_targets(&template_targets(&expression, &bound));
            if let Some(quoted) = statement.span(2).filter(|_| !targets.is_empty()) {
                let at = attributes.start + quoted.start..attributes.start + quoted.end;
                spans.push(Span { at, text: format!("{TEMPLATE_WRITE_MARK}{targets} */"), is_mark: true });
            }
        }
    }
    spans
}

/// Whether an expression may change a value.
// port: src/extractors/plugins/javascript/markup-expressions.ts#WRITES@64cd2a10d8e2
fn writes(expression: &str) -> bool {
    js_regex!(r"(?<![=!<>])(?:[-+*\/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)?=(?![=>])|\+\+|--|\.\s*(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear)\s*\(").test(expression)
}

/// In one pass: `&amp;lt;` is `&lt;`.
// port: src/extractors/plugins/javascript/markup-expressions.ts#decodeEntities@a04f36cd7d5e
// port: src/extractors/plugins/javascript/markup-expressions.ts#ENTITIES@0d5ea9aebc94
fn decode_entities(text: &str) -> String {
    js_regex!(r"&(amp|lt|gt|quot|#39);", "g").replace_with(text, |entity| match entity.get(1) {
        Some("amp") => "&",
        Some("lt") => "<",
        Some("gt") => ">",
        Some("quot") => "\"",
        _ => "'",
    })
}

/// A file with a space for each byte of its scripts, its styles and its comments.
///
// port: src/extractors/plugins/javascript/markup-expressions.ts#templateText@f897ccb38085
// port: src/extractors/plugins/javascript/markup-expressions.ts#blankOf@a8c2c7ddd0e0
fn template_text(raw: &str) -> String {
    let parts = js_regex!(r"<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>|<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>|<!--[\s\S]*?--!?>", "gi").match_all(raw);
    blank(raw, parts.map(|part| part.range()))
}

/// The text with these parts blank. What ends their lines stays.
fn blank(text: &str, parts: impl IntoIterator<Item = Range<usize>>) -> String {
    let mut blank = mask(text, parts);
    text.match_indices('\r').for_each(|(at, end)| blank.replace_range(at..=at, end));
    blank
}

/// The same of Vue, where only the template stays. One in another language than HTML gives nothing.
fn vue_template_text(raw: &str) -> String {
    let text = template_text(raw);
    let found = js_regex!(r"<template\b([^>]*)>([\s\S]*)<\/template>", "i").exec(&*text, 0);
    let inner = found.filter(|found| !js_regex!(r"\blang\s*=").test(found.get(1).unwrap_or_default())).and_then(|found| found.span(2));
    inner.map(|inner| blank(&text, [0..inner.start, inner.end..text.len()])).unwrap_or_default()
}

/// A part of the text of a template, where each space that stands for a sign is as wide as it is in the file.
fn part<'x>(raw: &str, template: &'x str, at: Range<usize>) -> Cow<'x, str> {
    one_space_a_unit(&raw[at.clone()], &template[at])
}

// port: src/extractors/plugins/javascript/markup-expressions.ts#vueExpressions@4f25e88c6943
fn vue_expressions(raw: &str, template: &str) -> Vec<Span> {
    let shown = js_regex!(r"\{\{([\s\S]*?)\}\}", "g").match_all(template);
    let mut spans: Vec<Span> =
        shown.filter_map(|found| Some(Span { at: found.range(), text: part(raw, template, found.span(1)?).into_owned(), is_mark: false })).collect();
    // What is bound: never an event, a `v-model` or what a slot gives.
    let bound = js_regex!(r#"\s(:[^\s=]+|v-(?:bind|if|else-if|show|html|text|for|memo)[^\s=]*)\s*=\s*("([^"]*)"|'([^']*)')"#, "g").match_all(template);
    spans.extend(bound.filter_map(|found| {
        let text = part(raw, template, found.span(3).or(found.span(4))?);
        // Of a loop only its list is worked out.
        let text = if found.get(1)?.starts_with("v-for") { js_regex!(r"^[\s\S]*?\s(?:in|of)\s+").strip_start(&text).to_string() } else { text.into_owned() };
        Some(Span { at: found.span(2)?, text, is_mark: false })
    }));
    spans
}

// port: src/extractors/plugins/javascript/markup-expressions.ts#vueHandlerRequests@f52baf41931d
fn vue_handler_requests(raw: &str, template: &str) -> Vec<Span> {
    if !template.contains('@') && !template.contains("v-on:") {
        return Vec::new();
    }
    let handlers = js_regex!(r#"\s(@[\w:.-]+|v-on:[\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')"#, "g").match_all(template);
    let requests = handlers.filter_map(|found| {
        let text = decode_entities(&part(raw, template, found.span(3).or(found.span(4))?));
        sends_request(&text).then_some(Span { at: found.span(2)?, text, is_mark: false })
    });
    requests.collect()
}

// port: src/extractors/plugins/javascript/markup-expressions.ts#svelteExpressions@0d9a4d08d6c7
fn svelte_expressions(raw: &str) -> Vec<Span> {
    let template = &*template_text(raw);
    let mut spans = Vec::new();
    let mut from = 0;
    while let Some(open) = template[from..].find('{').map(|open| from + open) {
        let Some(end) = closing_brace(template, open) else {
            from = open + 1;
            continue;
        };
        from = end + 1;
        if is_no_value(raw, template, open) {
            continue;
        }
        if let Some(text) = svelte_expression(&part(raw, template, open + 1..end)).filter(|text| !text.is_empty()) {
            spans.push(Span { at: open..end + 1, text: text.to_string(), is_mark: false });
        }
    }
    spans
}

/// Whether the brace at `open` is that of an attribute that takes a function or binds a value: of those nothing is worked out.
fn is_no_value(raw: &str, template: &str, open: usize) -> bool {
    let before = model::last_units(&raw[..open], 60).len();
    js_regex!(r#"\s(?:on[\w:.|-]*|(?:bind|use|transition|in|out|animate|let):[\w.|-]+)\s*=\s*["']?$"#).test(&template[open - before..open])
}

/// What stands in braces in the markup of a page. An expression that has markup in it is read up to there, with `null` in the
/// place of the markup, and the braces in it are read by themselves.
// port: src/extractors/plugins/javascript/markup-expressions.ts#astroExpressions@4792dd8ccb23
fn astro_expressions(raw: &str) -> Vec<Span> {
    let template = &*template_text(&blank(raw, std::iter::once(0..markup_start(raw))));
    let mut spans = Vec::new();
    // Up to where the braces go that are read, the innermost last.
    let mut ends = vec![template.len()];
    let mut at = 0;
    while let Some(&end) = ends.last() {
        let open = template.get(at..end).and_then(|rest| rest.find('{')).map(|open| at + open);
        let Some(open) = open else {
            at = end + 1;
            ends.pop();
            continue;
        };
        at = open + 1;
        let Some(close) = closing_brace(template, open).filter(|close| *close < end) else { continue };
        let is_value = !is_no_value(raw, template, open);
        let inner = open + 1..close;
        if let Some(markup) = js_regex!(r"<[A-Za-z][\w.:-]*[\s/>]").exec(&template[inner.clone()], 0) {
            let head = open + 1..open + 1 + markup.start();
            if let Some(text) = head_expression(&part(raw, template, head.clone())).filter(|_| is_value) {
                spans.push(Span { at: open..head.end, text, is_mark: false });
            }
            ends.push(close);
            continue;
        }
        at = close + 1;
        let text = &*part(raw, template, inner);
        let text = js_regex!(r"^\.\.\.").strip_start(model::trim(text));
        if is_value && !text.is_empty() {
            spans.push(Span { at: open..close + 1, text: text.to_string(), is_mark: false });
        }
    }
    spans
}

/// `clubs().map((club) => ` as `clubs().map((club) => null)`: what stands before a markup, with its brackets closed. None where it
/// calls nothing.
// port: src/extractors/plugins/javascript/markup-expressions.ts#headExpression@824832d6f9a0
fn head_expression(head: &str) -> Option<String> {
    let bytes = head.as_bytes();
    let mut open = Vec::new();
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'"' | b'\'' | b'`' => at += 1 + head[at + 1..].find(byte as char)?,
            b'(' => open.push(')'),
            b'[' => open.push(']'),
            b'{' => open.push('}'),
            b')' | b']' | b'}' => {
                open.pop().filter(|closes| *closes == byte as char)?;
            }
            _ => {}
        }
        at += 1;
    }
    let calls = !open.is_empty() || head.contains('(');
    calls.then(|| head.chars().chain("null".chars()).chain(open.into_iter().rev()).collect())
}

/// Where the brace at `open` is closed, outside of strings. A quote that its line does not close is an apostrophe.
// port: src/extractors/plugins/javascript/markup-expressions.ts#closingBrace@e35749394e33
fn closing_brace(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0, open);
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'"' | b'\'' | b'`' => {
                let end = text[at + 1..].find(byte as char).map(|end| at + 1 + end);
                at = end.filter(|end| byte == b'`' || !text[at..*end].contains('\n')).unwrap_or(at);
            }
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// What a pair of braces of Svelte works out. The end of a block, a name that is bound and what `{#await}` waits for give nothing.
// port: src/extractors/plugins/javascript/markup-expressions.ts#svelteExpression@e9d2bf8164f6
fn svelte_expression(inner: &str) -> Option<&str> {
    let text = model::trim(inner);
    if text.is_empty() {
        return None;
    }
    let found = js_regex!(r"^#(?:if|key)\s+([\s\S]+)$")
        .first_group(text)
        .or_else(|| js_regex!(r"^#each\s+([\s\S]+?)\s+as\s[\s\S]*$").first_group(text))
        .or_else(|| js_regex!(r"^:else\s+if\s+([\s\S]+)$").first_group(text));
    if found.is_some() || text.starts_with(['#', ':', '/']) {
        return found;
    }
    let found = js_regex!(r"^@(?:html|render)\s+([\s\S]+)$").first_group(text).or_else(|| js_regex!(r"^@const\s+[^=]+=\s*([\s\S]+)$").first_group(text));
    if found.is_some() || text.starts_with('@') {
        return found;
    }
    Some(js_regex!(r"^\.\.\.").strip_start(text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::template_tree::extract_script_blocks;

    fn vue(raw: &str) -> String {
        let mut text = Blanked::except_scripts(raw, &extract_script_blocks(raw));
        with_vue_expressions(raw, &mut text);
        text.written().trim().to_string()
    }

    fn svelte(raw: &str) -> Vec<String> {
        svelte_expressions(raw).into_iter().map(|span| span.text).collect()
    }

    #[test]
    fn a_template_of_vue_works_out_what_it_shows_and_binds() {
        assert_eq!(
            vue("<template><p :a='tone(1)' v-for=\"p in sort(a &amp;&amp; b)\">{{ é }}{{ name(c) }}</p></template>"),
            ";(tone(1));       ;(sort(a && b));        ;( name(c) );"
        );
        assert_eq!(vue("<template lang='pug'>{{ name(c) }}</template>"), "");
        assert_eq!(vue("<template><a @click=\"fetch('/a')\" @b='save()'/></template>"), ";(fetch('/a'));");
        // A comment is as wide as it was.
        assert_eq!(vue("<template>{{ a(<!--é🏆-->) }}</template>"), format!(";( a({}) );", " ".repeat(10)));
        assert_eq!(vue("<template>{{ a(<!--\r\n-->) }}</template>"), ";( a(    \r\n   ) );");
    }

    #[test]
    fn a_statement_that_writes_leaves_the_names() {
        assert_eq!(vue("<template><a v-for='c in d' @click=\"page = 2;\nc.x = 1\" @b='go()'/></template>"), "/*tpl-write -:page */");
        assert_eq!(vue("<template><b v-model.trim='kit.name' /></template>"), "/*tpl-write -:kit.name */");
        assert_eq!(["a = 1", "a.push (1)", "a--", "a >>= 1"].map(writes), [true; 4]);
        assert_eq!(["a == 1", "() => a", "a >= 1", "a != b"].map(writes), [false; 4]);
    }

    #[test]
    fn braces_of_svelte_give_what_they_work_out() {
        let raw = "<p class={tone(1)} onclick={go} bind:value={kit}>{#if ready('}')}{:else if late()}{/if}{#each rows() as r (r.id)}{@const n = sum(r)}{@html x}{@debug x}{...rest}{ }</p>";
        assert_eq!(svelte(raw), ["tone(1)", "ready('}')", "late()", "rows()", "sum(r)", "x", "rest"]);
        assert_eq!(svelte("{don't}\n{club's}<!-- {a} -->{open"), ["don't", "club's"]);
    }

    fn astro(raw: &str) -> Vec<String> {
        astro_expressions(raw).into_iter().map(|span| span.text).collect()
    }

    #[test]
    fn braces_of_a_page_give_what_they_work_out() {
        let raw = "---\nconst a = {b};\n---\n<Kit src={crest(club)} onclick={go} {...rest(1)} a={ } /><script>{c}</script>{don't}\n{'}'}";
        assert_eq!(astro(raw), ["crest(club)", "rest(1)", "don't", "'}'"]);
        assert_eq!(astro("{a(<!--é🏆-->)}{open {b}"), [format!("a({})", " ".repeat(10)), "b".to_string()]);
    }

    #[test]
    fn an_expression_with_markup_is_read_up_to_it() {
        let raw = "{clubs({ a: [1] }).map((c) => <li class={tone(c)}>{c.kits.map((k) => (<Kit k={k} />))}</li>)}{label(b)}";
        assert_eq!(astro(raw), ["clubs({ a: [1] }).map((c) => null)", "a: [1]", "tone(c)", "c.kits.map((k) => (null))", "k", "label(b)"]);
        assert_eq!(astro("{isHome && <Kit/>}{<Kit a={b}/>}{at('<') || <b>x</b>}"), ["b", "at('<') || null"]);
        assert_eq!(astro("<a onclick={() => <b a={c}/>}>"), ["c"]);
        // A brace that is closed behind the one around it is none.
        assert_eq!(astro("{f(<a b='{'>, c)}"), ["f(null)"]);
        assert_eq!(astro(&"{<a>".repeat(3000)), [""; 0]);
    }

    #[test]
    fn a_head_is_closed_as_it_was_opened() {
        assert_eq!(head_expression("a([{b: '(' ").as_deref(), Some("a([{b: '(' null}])"));
        assert_eq!(["", "a && ", "a(]", "a)", "a('"].map(head_expression), [const { None }; 5]);
    }

    #[test]
    fn a_line_is_one_of_the_template_where_it_has_changed() {
        let lines = template_lines("a\n \nc", "a\nb\nc\nd");
        assert_eq!([1, 2, 3, 4].map(|line| lines.contains(&line)), [false, true, false, true]);
    }
}
