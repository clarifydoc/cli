//! The parts of a component file, and the text that its scripts are parsed as.

use std::ops::Range;

use js_regex::js_regex;
use model::is_space;

use crate::records::TemplateNode;
use crate::shared::text_scan::LineStarts;
use crate::template_tree::{build_html_template_tree, extract_script_blocks, Dialect, ScriptBlock};

/// What a file of Vue is made of.
pub struct VueSfc<'t> {
    pub scripts: Vec<ScriptBlock<'t>>,
    /// The language of its scripts, `typescript` or `javascript`.
    pub language: &'static str,
    /// What stands in its template.
    pub template: Option<&'t str>,
}

impl<'t> VueSfc<'t> {
    // port: src/parsers/vue-sfc.ts#parseVueSfc@1d17d6c3c557
    pub fn of(source: &'t str) -> Self {
        let scripts = extract_script_blocks(source);
        let language = script_language(&scripts);
        VueSfc { scripts, language, template: extract_template_block(source) }
    }

    /// The texts of all scripts, one below the other.
    pub fn script(&self) -> Option<String> {
        script_of(&self.scripts)
    }

    /// The elements of the template that are components, or that something is bound to.
    pub fn tree(&self, source: &str) -> Vec<TemplateNode<'t>> {
        match self.template {
            Some(template) if !template.is_empty() => build_html_template_tree(template, source.find(template).unwrap_or(0), &LineStarts::of(source), &VUE),
            _ => Vec::new(),
        }
    }
}

/// A script says that it is one in TypeScript.
pub fn script_language(scripts: &[ScriptBlock]) -> &'static str {
    let says = |script: &ScriptBlock| js_regex!(r#"\blang\s*=\s*["'](ts|typescript)["']"#, "i").test(script.attributes);
    if scripts.iter().any(says) {
        "typescript"
    } else {
        "javascript"
    }
}

pub fn script_of(scripts: &[ScriptBlock]) -> Option<String> {
    let texts: Vec<&str> = scripts.iter().map(|script| script.text).collect();
    (!texts.is_empty()).then(|| texts.join("\n"))
}

/// Up to the last end of a template: one can hold others, for the slots of a component.
// port: src/parsers/vue-sfc.ts#extractTemplateBlock@0ee1bd12b980
fn extract_template_block(source: &str) -> Option<&str> {
    js_regex!(r"<template\b[^>]*>([\s\S]*)<\/template>", "i").exec(source, 0)?.get(1)
}

const VUE: Dialect = Dialect {
    // port: src/parsers/vue-sfc.ts#VUE_DIALECT.isLoopAttr@117d24660221
    is_loop: |attributes| js_regex!(r"\bv-for\b").test(attributes),
    // port: src/parsers/vue-sfc.ts#VUE_DIALECT.hasBinding@d28edc9405dc
    has_binding: |attributes| js_regex!(r"@[a-zA-Z]").test(attributes) || js_regex!(r"\bv-on:").test(attributes) || js_regex!(r"\bv-model\b").test(attributes),
    props: extract_vue_props,
    listeners: Some(extract_vue_listeners),
    has_blocks: false,
};

/// The events that a tag listens to, each once.
// port: src/parsers/vue-sfc.ts#extractVueListeners@eaa995ace41c
fn extract_vue_listeners(attributes: &str) -> Vec<String> {
    let mut events: Vec<String> = Vec::new();
    for listener in js_regex!(r"(?:^|\s)(?:@|v-on:)([a-zA-Z][\w:-]*)(?:\.[\w.-]+)?\s*=", "g").match_all(attributes) {
        let event = listener.get(1).unwrap_or_default();
        if !events.iter().any(|known| known == event) {
            events.push(event.to_string());
        }
    }
    events
}

// port: src/parsers/vue-sfc.ts#extractVueProps@6fcce8490dfb
fn extract_vue_props(attributes: &str) -> Vec<String> {
    // The `a = b` of a value is no attribute.
    let attributes = &*js_regex!(r#""[^"]*"|'[^']*'"#, "g").replace(attributes, "\"\"");
    let names = js_regex!(r"(?<![@\w:.-])(?::|v-bind:)?([a-zA-Z][a-zA-Z0-9-]*)\s*=", "g").match_all(attributes);
    let mut props: Vec<String> =
        names.filter_map(|name| Some(name.get(1)?.to_string())).filter(|name| !name.starts_with("v-") && name != "class" && name != "style").collect();
    if attributes.contains("v-model") {
        props.push("v-model".to_string());
    }
    if js_regex!(r"(?<![\w:.-])v-(?:bind|on)\s*=").test(attributes) {
        props.push("...spread".to_string());
    }
    props
}

/// The text that a component file is parsed as: some parts of it as they are, others that were put in their place, and white
/// space for all the rest. Each line stays the one it was, and before what was put in each column too.
pub struct Blanked<'t> {
    raw: &'t str,
    /// The parts that stay, in order, none over another.
    kept: Vec<Range<usize>>,
    /// What stands in the place of a part.
    placed: Vec<(Range<usize>, String)>,
}

impl<'t> Blanked<'t> {
    /// Only the scripts stay.
    // port: src/parsers/vue-sfc.ts#blankExceptScripts@97a17c1dd690
    pub fn except_scripts(raw: &'t str, scripts: &[ScriptBlock]) -> Self {
        Blanked { raw, kept: scripts.iter().map(|script| script.at.clone()).collect(), placed: Vec::new() }
    }

    /// Whether nothing but white space stands there.
    pub fn is_blank(&self, part: &Range<usize>) -> bool {
        let kept = self.kept.iter().filter_map(|kept| common(kept, part));
        self.placed.iter().all(|(placed, _)| common(placed, part).is_none()) && kept.into_iter().all(|kept| self.raw[kept].chars().all(is_space))
    }

    /// Puts a text in the place of a part that is blank.
    pub fn place(&mut self, part: Range<usize>, text: String) {
        self.placed.push((part, text));
    }

    /// Keeps a further part, over all that was put there.
    pub fn keep(&mut self, part: Range<usize>) {
        self.placed.retain(|(placed, _)| common(placed, &part).is_none());
        self.kept.push(part);
        self.kept.sort_by_key(|kept| kept.start);
        self.kept.dedup_by(|next, last| {
            let joined = next.start <= last.end;
            if joined {
                last.end = last.end.max(next.end);
            }
            joined
        });
    }

    pub fn written(&self) -> String {
        let mut placed: Vec<_> = self.placed.iter().collect();
        placed.sort_by_key(|(part, _)| part.start);
        let mut out = String::with_capacity(self.raw.len());
        let mut from = 0;
        for (part, text) in placed {
            self.write_rest(from..part.start, &mut out);
            out.push_str(text);
            from = part.end;
        }
        self.write_rest(from..self.raw.len(), &mut out);
        out
    }

    /// A part in which nothing was put.
    fn write_rest(&self, part: Range<usize>, out: &mut String) {
        let mut from = part.start;
        let first = self.kept.partition_point(|kept| kept.end <= part.start);
        for kept in self.kept[first..].iter().take_while(|kept| kept.start < part.end).filter_map(|kept| common(kept, &part)) {
            blank_units(&self.raw[from..kept.start], out);
            out.push_str(&self.raw[kept.clone()]);
            from = kept.end;
        }
        blank_units(&self.raw[from..part.end], out);
    }
}

/// `text.replace(/[^\n\r]/g, " ")`: one space for each unit.
fn blank_units(text: &str, out: &mut String) {
    for c in text.chars() {
        match c {
            '\n' | '\r' => out.push(c),
            _ => out.push_str(&"  "[..c.len_utf16()]),
        }
    }
}

/// What two parts have in common, if there is something.
fn common(one: &Range<usize>, other: &Range<usize>) -> Option<Range<usize>> {
    let both = one.start.max(other.start)..one.end.min(other.end);
    (both.start < both.end).then_some(both)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script_text(source: &str) -> String {
        Blanked::except_scripts(source, &extract_script_blocks(source)).written()
    }

    #[test]
    fn only_the_scripts_of_a_file_stay_and_each_at_its_place() {
        assert_eq!(
            script_text("<p>é🏆</p>\r\n<script>a</script >b<SCRIPT setup>c\n</SCRIPT>"),
            format!("{}\r\n        a{}c\n         ", " ".repeat(10), " ".repeat(25))
        );
        assert_eq!(script_text("<script>open"), " ".repeat(12));
        assert_eq!(script_text("<script></script><script>a</script>").trim(), "a");
    }

    #[test]
    fn what_is_put_in_a_place_stands_between_the_rest() {
        let source = "{{ club }}🏆<script>  goal</script>{{ x }}";
        let mut text = Blanked::except_scripts(source, &extract_script_blocks(source));
        assert!(text.is_blank(&(0..24)) && !text.is_blank(&(0..25)));
        text.place(0..10, ";(club);".to_string());
        assert!(!text.is_blank(&(9..12)) && text.is_blank(&(10..12)));
        text.keep(3..5);
        assert_eq!(text.written(), format!("   cl{}  goal{}", " ".repeat(5 + 2 + 8), " ".repeat(9 + 7)));
        text.keep(4..7);
        assert_eq!(text.kept, [3..7, 22..28]);
    }

    #[test]
    fn a_script_says_its_language() {
        let of = |source| VueSfc::of(source).language;
        assert_eq!(
            [of("<script lang=\"ts\">"), of("<script lang='ts'></script>"), of("<script></script><script LANG = 'TypeScript' setup></script>")],
            ["javascript", "typescript", "typescript"]
        );
        // A script with elements in it is read as one that says no language.
        assert_eq!(of("<script lang=\"tsx\"></script>"), "javascript");
    }

    #[test]
    fn a_template_ends_where_the_last_one_does() {
        let parts = VueSfc::of("<script>a</script><template><template #kit></template>b</template><script setup>c</script>");
        assert_eq!((parts.template, parts.script().as_deref()), (Some("<template #kit></template>b"), Some("a\nc")));
        assert_eq!((VueSfc::of("<p>").template, VueSfc::of("<p>").script()), (None, None));
    }

    #[test]
    fn a_tag_of_vue_says_props_and_events() {
        assert_eq!(extract_vue_props(":club=\"a = b\" v-bind:kit='x' name = \"y\" class=\"z\" v-if=\"q\" @save=\"s\""), ["club", "kit", "name"]);
        assert_eq!(extract_vue_props("v-model=\"kit\" v-bind=\"$attrs\""), ["v-model", "...spread"]);
        assert_eq!(extract_vue_listeners(" @save=\"a\" v-on:close.once=\"b\" @save.stop=\"c\" @away"), ["save", "close"]);
    }

    #[test]
    fn the_tree_of_a_template_has_components_and_what_is_bound() {
        let source = "\n<template>\n<div v-for=\"c in clubs\"><club-card :club=\"c\" @save=\"s\"><button @click=\"go\"/></club-card></div><input v-model=\"q\"><a>x</a></template>";
        let tree = VueSfc::of(source).tree(source);
        assert_eq!((tree.len(), &*tree[0].name, tree[0].line, tree[0].repeated), (2, "ClubCard", 3, true));
        assert_eq!((tree[0].listeners.len(), tree[0].children[0].element, tree[0].children[0].repeated), (1, Some("button"), true));
        assert_eq!((tree[1].element, tree[1].repeated), (Some("input"), false));
    }
}
