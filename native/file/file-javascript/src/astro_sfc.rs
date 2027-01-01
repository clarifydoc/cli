//! The parts of a page of Astro: its code between two lines of `---`, its markup, and the scripts in that.

use std::ops::Range;

use js_regex::js_regex;
use model::trim;

use crate::html_elements::exact_attribute;
use crate::records::TemplateNode;
use crate::shared::text_scan::LineStarts;
use crate::template_tree::{build_html_template_tree, extract_script_blocks, Dialect, ScriptBlock};

/// The code that runs on the server before a page is shown.
struct FrontMatter {
    code: Range<usize>,
    /// Behind the line that closes it.
    end: usize,
}

impl FrontMatter {
    /// The first line of the file opens it, and the next one of `---` alone closes it.
    // port: src/parsers/astro-sfc.ts#astroFrontmatter@0c625b556fc0
    fn of(source: &str) -> Option<Self> {
        let start = js_regex!(r"^(?:﻿)?[ \t]*---[ \t]*\r?\n").exec(source, 0)?.end();
        let close = js_regex!(r"(^|\n)[ \t]*---[ \t]*(?:\r?\n|$)").exec(&source[start..], 0)?;
        Some(FrontMatter { code: start..start + close.span(1)?.end, end: start + close.end() })
    }
}

/// The parts of a page that are code, in order: the one at its head, and what stands in its scripts.
// port: src/parsers/astro-sfc.ts#blankExceptAstroCode@c8228a0660a3
pub fn astro_code(source: &str) -> Vec<ScriptBlock<'_>> {
    let front = FrontMatter::of(source);
    let markup = front.as_ref().map_or(0, |front| front.end);
    let scripts = extract_script_blocks(&source[markup..]).into_iter();
    let scripts = scripts.map(|script| ScriptBlock { at: markup + script.at.start..markup + script.at.end, ..script });
    let front = front.map(|front| ScriptBlock { attributes: "", text: &source[front.code.clone()], at: front.code });
    front.into_iter().chain(scripts).collect()
}

/// Where the markup of a page begins.
pub fn markup_start(source: &str) -> usize {
    FrontMatter::of(source).map_or(0, |front| front.end)
}

/// With a space for each unit of these parts, and the ends of their lines.
// port: src/parsers/astro-sfc.ts#blank@fd33a98163b3
fn blanked(text: &str, parts: impl IntoIterator<Item = Range<usize>>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    for part in parts {
        out.push_str(&text[from..part.start]);
        from = part.end;
        text[part].chars().for_each(|c| out.push_str(if c == '\n' { "\n" } else { &"  "[..c.len_utf16()] }));
    }
    out.push_str(&text[from..]);
    out
}

/// The markup of a page, without the code, the scripts and the styles.
pub struct AstroMarkup {
    pub text: String,
}

impl AstroMarkup {
    // port: src/parsers/astro-sfc.ts#parseAstro@928ddeb10b3b
    pub fn of(source: &str) -> Self {
        let page = &*blanked(source, std::iter::once(0..markup_start(source)));
        let scripts = js_regex!(r"<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>", "gi").match_all(page);
        let page = &*blanked(page, scripts.map(|script| script.range()));
        let styles = js_regex!(r"<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>", "gi").match_all(page);
        AstroMarkup { text: blanked(page, styles.map(|style| style.range())) }
    }

    pub fn tree<'t>(&self) -> Vec<TemplateNode<'t>> {
        if !js_regex!(r"<[A-Za-z]").test(&*self.text) {
            return Vec::new();
        }
        build_html_template_tree(&self.text, 0, &LineStarts::of(&self.text), &ASTRO)
    }
}

const ASTRO: Dialect = Dialect {
    // port: src/parsers/astro-sfc.ts#ASTRO_DIALECT.isLoopAttr@0482ac348c60
    is_loop: |_| false,
    // port: src/parsers/astro-sfc.ts#ASTRO_DIALECT.hasBinding@a46ae1e87308
    has_binding: |attributes| js_regex!(r"\bclient:[a-z]+").test(attributes),
    // port: src/parsers/astro-sfc.ts#ASTRO_DIALECT.extractProps@6d49af5808b3
    props: |attributes| {
        let names = js_regex!(r"(?:^|\s)((?:client:|set:|class:)?[a-zA-Z][\w:-]*)\s*=", "g").match_all(attributes);
        names.filter_map(|name| name.get(1)).filter(|name| !matches!(*name, "class" | "style")).map(str::to_string).collect()
    },
    listeners: None,
    has_blocks: false,
};

/// A file that a page loads by an address.
#[derive(Debug, PartialEq)]
pub struct Asset {
    /// One that begins with `/` lies in `public/`.
    pub path: String,
    pub line: u32,
}

/// What a page loads through `<script src>` and `<link href>`. An address of another site, one that is worked out and a link
/// of another kind than a style or a module are none.
// port: src/parsers/astro-sfc.ts#astroAssetRefs@3d614576c9b0
pub fn astro_assets(source: &str) -> Vec<Asset> {
    let page = &*blanked(source, std::iter::once(0..markup_start(source)));
    let comments = js_regex!(r"<!--[\s\S]*?--!?>", "g").match_all(page);
    let page = &*blanked(page, comments.map(|comment| comment.range()));
    let lines = LineStarts::of(page);
    let assets = js_regex!(r"<(script|link)\b([^>]*)>", "gi").match_all(page).filter_map(|tag| {
        let attributes = tag.get(2)?;
        let value = |name| exact_attribute(attributes, name).map(trim).unwrap_or_default();
        let is_script = tag.get(1)?.eq_ignore_ascii_case("script");
        if !is_script && !js_regex!(r"^(?:stylesheet|modulepreload)$", "i").test(value("rel")) {
            return None;
        }
        let address = value(if is_script { "src" } else { "href" });
        if js_regex!(r"^(?:[a-z][\w+.-]*:|\/\/|#)", "i").test(address) || address.contains(['{', '}']) {
            return None;
        }
        let path = js_regex!(r"[?#].*$").replace(address, "");
        let folder = if path.starts_with('/') { "public" } else { "" };
        (!path.is_empty()).then(|| Asset { path: [folder, &path].concat(), line: lines.line(tag.start()) })
    });
    assets.collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(source: &str) -> Vec<&str> {
        astro_code(source).into_iter().map(|part| part.text).inspect(|text| assert!(source.contains(text))).collect()
    }

    #[test]
    fn the_first_line_opens_the_code_of_a_page() {
        assert_eq!(code("---\nconst a = '<script>';\n---\n<script>b()</script><SCRIPT is:inline>c()</script >"), ["const a = '<script>';\n", "b()", "c()"]);
        assert_eq!(code("\u{feff} ---\t\r\na\r\n --- \r\n<p>---</p>"), ["a\r\n"]);
        assert_eq!(code("---\n---"), [""]);
        // Nothing closes it, or it does not stand first.
        assert_eq!(code("---\na\n--- b\n<script>c</script>"), ["c"]);
        assert_eq!(code("\n---\na\n---\n"), [""; 0]);
    }

    #[test]
    fn a_markup_stands_where_it_did() {
        let of = |source: &str| AstroMarkup::of(source).text;
        assert_eq!(of("---\r\né\n---\n<a>🏆<style>b\n🏆</STYLE >c"), format!("    \n \n   \n<a>🏆{}\n{}c", " ".repeat(8), " ".repeat(11)));
        assert_eq!(of("<script>'<style>'</script>a<style>'</style>'"), format!("{}a{}'", " ".repeat(26), " ".repeat(16)));
    }

    #[test]
    fn a_tag_of_a_page_says_its_props() {
        let source = "---\n---\n<Club kit={a} class=\"b\" client:load set:html={c}><form client:idle><p a=1></form><Kit/></Club>";
        let tree = AstroMarkup::of(source).tree();
        assert_eq!((tree.len(), &*tree[0].name, tree[0].line), (1, "Club", 3));
        assert_eq!(tree[0].props, ["kit", "set:html"]);
        assert_eq!(tree[0].children.iter().map(|node| (&*node.name, node.element)).collect::<Vec<_>>(), [("form", Some("form")), ("Kit", None)]);
        assert!(AstroMarkup::of("a < b").tree().is_empty());
    }

    #[test]
    fn a_page_loads_what_lies_in_its_project() {
        let assets = |source: &str| astro_assets(source).into_iter().map(|asset| format!("{}:{}", asset.path, asset.line)).collect::<Vec<_>>();
        assert_eq!(assets("---\n'<script src=\"a.js\">'\n---\n<script src=\" ./club.ts?v=1\">\n<SCRIPT\nsrc='/kit.js#a'>"), ["./club.ts:4", "public/kit.js:5"]);
        assert_eq!(assets("<link rel=\"StyleSheet\" href=\"/kit.css\"><link href='../goal.js' rel='modulepreload'>"), ["public/kit.css:1", "../goal.js:1"]);
        let none = "<link rel=\"icon\" href=\"/a.ico\"><link href=\"/a.css\"><!-- <script src=\"/a.js\"> --><script src=\"https://a.b/c.js\"><script src=\"//a.b/c.js\">
            <script src=\"#a\"><script src=\"?a\"><script src=\"{a}\"><script src={a}><script src=\"\"><script data-src=\"/a.js\">";
        assert_eq!(assets(none), [""; 0]);
    }
}
