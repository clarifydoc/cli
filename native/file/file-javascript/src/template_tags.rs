//! Templates that hand their values over apart from their text. A tag is given both, so ``sql`… ${id}` `` sends `id` as a value
//! that is bound, and it cannot break out. A few tags put the text together again (`String.raw`, `dedent`): those bind nothing.

use std::cell::RefCell;
use std::ops::Range;

use js_regex::{built, js_regex, JsRegex};
use lookup::{LookupMap, LookupSet};
use model::{is_space, last_units, trim_end};

use crate::literal_spans::{read_templates, Part, TemplateSpans};
use crate::mentions::is_name_sign;
use crate::own_names::{read_own_names, NameRead, OwnNames, ValueKind};

/// The parts of a text that such a template is, in the order of the text.
#[derive(Default)]
pub struct BoundTemplates(pub Vec<Range<usize>>);

impl BoundTemplates {
    /// Whether the byte at `at` is in one.
    pub fn holds(&self, at: usize) -> bool {
        let behind = self.0.partition_point(|part| part.end <= at);
        self.0.get(behind).is_some_and(|part| part.start <= at)
    }
}

/// Whether the result of a tag, or of a helper, is the text with the values in it.
// port: src/extractors/plugins/javascript/template-tags.ts#JOINS_TEXT@8b4cd2807362
fn joins_text(name: &str) -> bool {
    js_regex!(r"^(?:raw|(?:de|out|en|un|re)dent|stripIndents?|oneLine\w*|(?:comma|inline)Lists\w*|codeBlock|\$(?:query|execute)RawUnsafe)$").test(name)
}

/// The packages of such tags: those that care for the indentation, those that only please an editor, and those that build the text
/// of a query.
// port: src/extractors/plugins/javascript/template-tags.ts#JOINS_TEXT_PACKAGES@522eff57d208
const JOINS_TEXT_PACKAGES: [&str; 10] =
    ["dedent", "ts-dedent", "string-dedent", "outdent", "endent", "common-tags", "noop-tag", "fake-tag", "@uwdata/mosaic-sql", "@uwdata/vgplot"];

/// How far before the name of a package the names stand that it is bound to.
// port: src/extractors/plugins/javascript/template-tags.ts#MAX_IMPORT_CHARS@b5bf018c8e07
const MAX_IMPORT_CHARS: usize = 2_000;

/// How far back the `<` is looked for that opens the type arguments of a tag. A group in brackets is one step.
// port: src/extractors/plugins/javascript/template-tags.ts#MAX_TYPE_ARGUMENT_STEPS@81afd4ea827c
const MAX_TYPE_ARGUMENT_STEPS: usize = 1_000;

/// How many names are followed from one to the next.
// port: src/extractors/plugins/javascript/template-tags.ts#MAX_NAME_STEPS@c748f86e5655
const MAX_NAME_STEPS: usize = 50;

/// Words of the language that stand before a template and are no tag.
// port: src/extractors/plugins/javascript/template-tags.ts#NOT_A_TAG@b40c1328e92a
const NOT_A_TAG: [&str; 24] = [
    "return",
    "await",
    "yield",
    "typeof",
    "void",
    "delete",
    "throw",
    "new",
    "case",
    "default",
    "in",
    "of",
    "instanceof",
    "do",
    "else",
    "extends",
    "if",
    "while",
    "for",
    "switch",
    "with",
    "catch",
    "as",
    "satisfies",
];

/// One name of a tag: `sql` and `db` of `db.sql`.
#[derive(Clone, Copy)]
struct TagName<'t> {
    name: &'t str,
    /// The tag is what a call gives: `getSql()`.
    is_called: bool,
}

// port: src/extractors/plugins/javascript/template-tags.ts#jsBoundTemplateAt@1e39680e0bbc
// port: src/extractors/plugins/javascript/template-tags.ts#templateAt@8020a1f02a46
// port: src/extractors/plugins/javascript/template-tags.ts#readHoles@d07dab921890
pub fn js_bound_templates(source: &str) -> BoundTemplates {
    let spans = read_templates(source);
    // By the quote that opens a template: the holes of it, each between two runs of its text.
    let mut holes: LookupMap<usize, Vec<Range<usize>>> = LookupMap::default();
    let mut last_end: LookupMap<usize, usize> = LookupMap::default();
    for text in &spans.texts {
        let of_template = holes.entry(text.open).or_default();
        if let Some(end) = last_end.insert(text.open, text.to) {
            of_template.push(end..text.from - 1);
        }
    }
    let mut own: Option<TemplateNames> = None;
    let mut is_bound = |open: usize| {
        let Some(before) = spans.code_before.get(&open) else { return false };
        let names = tag_names(&source[..before + 1], &spans.opener_of);
        if names.is_empty() || names.iter().any(|tag| joins_text(tag.name)) {
            return false;
        }
        let file = own.get_or_insert_with(|| TemplateNames::of(source, &spans));
        !names.iter().any(|tag| file.joins(*tag, 0)) && !holes.get(&open).into_iter().flatten().any(|hole| file.splices(hole.clone()))
    };
    let mut judged: LookupMap<usize, bool> = LookupMap::default();
    let texts = spans.texts.iter().filter(|text| *judged.entry(text.open).or_insert_with(|| is_bound(text.open)));
    BoundTemplates(texts.map(|text| text.from..text.to).collect())
}

/// The names of the tag at the end of a text, the last one first. None where no tag stands: an operator, a word of the language,
/// a bracket that opens.
// port: src/extractors/plugins/javascript/template-tags.ts#tagNames@bad9b954f13c
fn tag_names<'t>(mut text: &'t str, opener_of: &LookupMap<usize, usize>) -> Vec<TagName<'t>> {
    let mut names = Vec::new();
    let mut is_called = false;
    while let Some(sign) = text.chars().next_back() {
        let (before, at) = (&text[..text.len() - sign.len_utf8()], text.len() - 1);
        match sign {
            sign if is_space(sign) => text = before,
            // `sql!` is still the tag, where a sign alone negates.
            '!' if before.ends_with(|sign| is_name_sign(sign) || ")]>".contains(sign)) => text = before,
            '>' => match type_arguments_open(text.as_bytes(), at, opener_of) {
                Some(open) if text[..open].ends_with(|sign| is_name_sign(sign) || sign == ')') => text = &text[..open],
                _ => break,
            },
            ')' => {
                let Some(open) = opener_of.get(&at) else { break };
                let before = trim_end(&text[..*open]);
                if !before.ends_with(|sign| is_name_sign(sign) || ")>]!".contains(sign)) {
                    // Any name in `(String.raw as Tag)` may be the tag.
                    let written = js_regex!(r"([\w$]+)\s*(\(?)", "g").match_all(&text[*open..at]);
                    names.extend(written.map(|name| TagName { name: name.get(1).unwrap_or_default(), is_called: name.get(2) != Some("") }));
                    break;
                }
                text = before;
                is_called = true;
            }
            sign if is_name_sign(sign) => {
                let name = &text[text.trim_end_matches(is_name_sign).len()..];
                text = &text[..text.len() - name.len()];
                text = trim_end(text.strip_suffix('#').unwrap_or(text));
                let owner = text.strip_suffix('.');
                if owner.is_none() && (NOT_A_TAG.contains(&name) || name.starts_with(|sign: char| sign.is_ascii_digit())) {
                    break;
                }
                names.push(TagName { name, is_called });
                is_called = false;
                let Some(owner) = owner else { break };
                text = owner.strip_suffix('?').unwrap_or(owner);
            }
            _ => break,
        }
    }
    names
}

/// The `<` of the type arguments that close at `close`. None for a comparison, an arrow and the tag of an element.
// port: src/extractors/plugins/javascript/template-tags.ts#typeArgumentsOpen@d2cc261aae75
fn type_arguments_open(text: &[u8], close: usize, opener_of: &LookupMap<usize, usize>) -> Option<usize> {
    if close > 0 && matches!(text[close - 1], b'=' | b'/') {
        return None;
    }
    let (mut depth, mut at, mut steps) = (1, close.checked_sub(1)?, 0);
    while steps < MAX_TYPE_ARGUMENT_STEPS {
        // A character is one step however many bytes it has, and two where it is two units.
        steps += match text[at] {
            0x80..=0xBF => 0,
            0xF0.. => 2,
            _ => 1,
        };
        match text[at] {
            b')' | b']' | b'}' => at = *opener_of.get(&at)?,
            quote @ (b'"' | b'\'') => at = text[..at].iter().rposition(|byte| *byte == quote)?,
            b'>' if at > 0 && text[at - 1] == b'=' => at -= 1,
            b'>' => depth += 1,
            b'<' => {
                depth -= 1;
                if depth == 0 {
                    return (text[at + 1] != b'/').then_some(at);
                }
            }
            b'(' | b'[' | b'{' | b';' | b'=' | b'`' => return None,
            _ => {}
        }
        at = at.checked_sub(1)?;
    }
    None
}

/// Whether any of `places`, which ascend, stands in a part of the text.
// port: src/extractors/plugins/javascript/template-tags.ts#anyWithin@c3cefdcdca43
fn any_within(places: &[usize], part: Range<usize>) -> bool {
    places.get(places.partition_point(|place| *place < part.start)).is_some_and(|place| *place < part.end)
}

/// A name, whether it is read off something and off `this`, and whether something is read off it.
type Read<'t> = (&'t str, bool, bool, bool);

/// What the names of a file say of its templates.
struct TemplateNames<'t> {
    source: &'t str,
    spans: &'t TemplateSpans,
    own: OwnNames<'t>,
    /// Where a value goes into the text whatever the tag is.
    spliced: Vec<usize>,
    tag_functions: Vec<usize>,
    /// Other names of tags that put the text together.
    joining: LookupSet<&'t str>,
    /// What is known by now. A name that is given its own value says nothing.
    joins: RefCell<LookupMap<(&'t str, bool), bool>>,
    splices: RefCell<LookupMap<Read<'t>, bool>>,
}

impl<'t> TemplateNames<'t> {
    // port: src/extractors/plugins/javascript/template-tags.ts#readTemplateNames@b62874614513
    // port: src/extractors/plugins/javascript/template-tags.ts#SPLICED_VALUE@acfd80c549b4
    // port: src/extractors/plugins/javascript/template-tags.ts#TAG_FUNCTION@df4f6f428e19
    // port: src/extractors/plugins/javascript/template-tags.ts#JOINS_TEXT_IMPORT@c498d410f358
    fn of(source: &'t str, spans: &'t TemplateSpans) -> Self {
        let in_code = |pattern: &JsRegex| -> Vec<usize> {
            pattern.match_all(source).map(|found| found.start()).filter(|at| spans.kinds.get(*at) == Some(&Part::Code)).collect()
        };
        let mut joining: LookupSet<&str> = LookupSet::default();
        let imports = built!(JsRegex::new(
            &[r#"(?:\bfrom\s*|\(\s*)(["'])(?:"#, &JOINS_TEXT_PACKAGES.map(js_regex::escape).join("|"), r#")(?:/[^"'\n]*)?\1"#].concat(),
            "g"
        ));
        for at in in_code(imports) {
            let head = last_units(&source[..at], MAX_IMPORT_CHARS);
            let words: &[&str] = if source[at..].starts_with('(') { &["const", "let", "var"] } else { &["import", "export"] };
            if let Some(from) = words.iter().filter_map(|word| head.rfind(word)).max() {
                for name in js_regex!(r"[\w$]+", "g").match_all(&head[from..]) {
                    joining.insert(name.as_str());
                }
            }
        }
        for renamed in js_regex!(r"(?<![\w$])([\w$]+)(?:\s+as\s+|\s*:\s*)([\w$]+)", "g").match_all(source) {
            if renamed.get(1).is_some_and(joins_text) && spans.kinds[renamed.start()] == Part::Code {
                joining.insert(renamed.get(2).unwrap_or_default());
            }
        }
        TemplateNames {
            source,
            spans,
            own: read_own_names(source, spans),
            spliced: in_code(js_regex!(
                r#"(?<![\w$])(?:(?:raw|unsafe|lit)\s*(?:<[^<>()]*>\s*)?\((?!\s*(["'`])[^"'`$\n]*\1\s*\))|(?:sql|SQL|Prisma)\s*\.\s*(?:raw|unsafe)\s*[),])"#,
                "g"
            )),
            tag_functions: in_code(js_regex!(r"\bTemplateStringsArray\b|\bString\s*\.\s*raw\b|\(\s*[\w$]+\s*(?::[^(),]*)?,\s*\.\.\.", "g")),
            joining,
            joins: RefCell::default(),
            splices: RefCell::default(),
        }
    }

    /// Whether a tag may put its values into its text: another name for one that does (`const sql = String.raw`), or a function of
    /// the file that is a tag, whatever its body does. A name that is called is one where that function gives out such a tag.
    fn joins(&self, tag: TagName<'t>, step: usize) -> bool {
        let TagName { name, is_called } = tag;
        if self.is_joining(name) || step > MAX_NAME_STEPS {
            return true;
        }
        if let Some(known) = self.joins.borrow().get(&(name, is_called)) {
            return *known;
        }
        self.joins.borrow_mut().insert((name, is_called), false);
        let found = self.own.values_of(name).iter().any(|value| {
            if any_within(&self.tag_functions, value.from..value.to) {
                return true;
            }
            match value.kind {
                ValueKind::Function => return !is_called,
                ValueKind::Getter => return false,
                _ => {}
            }
            let at = self.own.start_of(value);
            if self.spans.kinds.get(at) != Some(&Part::Code) {
                return false;
            }
            // `String.raw`, `postgres(url)`, `await getSql()`.
            // port: src/extractors/plugins/javascript/template-tags.ts#VALUE_PATH@d7978e0fce88
            let path = js_regex!(r"(?:(?:await|new)\s+)*([\w$]+(?:\s*(?:\?\s*)?\.\s*[\w$]+)*)\s*(?:<[^<>()]*>\s*)?(\(?)", "y").exec(self.source, at);
            let Some(path) = path else { return false };
            let parts = || path.get(1).unwrap_or_default().split(|sign| is_space(sign) || sign == '?' || sign == '.').filter(|part| !part.is_empty());
            let last = TagName { name: parts().next_back().unwrap_or_default(), is_called: path.get(2) != Some("") };
            parts().any(|part| self.is_joining(part)) || self.joins(last, step + 1)
        });
        self.joins.borrow_mut().insert((name, is_called), found);
        found
    }

    fn is_joining(&self, name: &str) -> bool {
        joins_text(name) || self.joining.contains(name)
    }

    /// Whether the code of a hole puts text in as it is: `sql.raw(order)`, or a name that may hold or give one.
    fn splices(&self, hole: Range<usize>) -> bool {
        any_within(&self.spliced, hole.clone())
            || (!self.spliced.is_empty() && self.own.names_in(hole.start, hole.end, false).into_iter().any(|name| self.holds_spliced(name, 0)))
    }

    fn holds_spliced(&self, read: NameRead<'t>, step: usize) -> bool {
        if step > MAX_NAME_STEPS {
            return true;
        }
        let key = (read.name, read.is_member, read.is_own, read.is_opened);
        if let Some(known) = self.splices.borrow().get(&key) {
            return *known;
        }
        self.splices.borrow_mut().insert(key, false);
        let found = self.own.values_of(read.name).iter().any(|value| {
            let holds_one = || any_within(&self.spliced, value.from..value.to);
            match value.kind {
                ValueKind::Function => return !read.is_opened && holds_one(),
                ValueKind::Getter => return holds_one(),
                // A property is read through the object that holds it.
                ValueKind::Property => return false,
                ValueKind::Value => {}
            }
            let is_elsewhere = if value.is_dotted { !read.is_member } else { read.is_member && !read.is_own };
            // What a query gives that is waited for is rows, and no text.
            let is_awaited = || {
                let written = &self.source[self.own.start_of(value)..];
                written.strip_prefix("await").is_some_and(|rest| !rest.starts_with(model::is_word))
            };
            if is_elsewhere || is_awaited() {
                return false;
            }
            holds_one() || self.own.names_in(value.from, value.to, true).into_iter().any(|name| self.holds_spliced(name, step + 1))
        });
        self.splices.borrow_mut().insert(key, found);
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The texts of the templates that are bound.
    fn bound(source: &str) -> Vec<&str> {
        js_bound_templates(source).0.into_iter().map(|part| &source[part]).collect()
    }

    #[test]
    fn a_tag_binds_the_values() {
        assert_eq!(bound("sql`a ${id} b`; db.$queryRaw<Array<Club>>`c`; getSql()`d`; (sql)`e`; this.#sql!`f`"), ["a ${", " b`", "c`", "d`", "e`", "f`"]);
        assert!(bound("`a`; return `b`; x > `c`; String.raw`d`; (String.raw as Tag)`e`; f(`g`); a => `h`").is_empty());
    }

    #[test]
    fn another_name_of_a_tag_that_puts_the_text_together_binds_nothing() {
        assert!(bound("const sql = String.raw; sql`a ${id}`").is_empty());
        assert!(bound("import { stripIndent as sql } from 'cars'; sql`a`").is_empty());
        assert!(bound("import sql from 'dedent'; sql`a`").is_empty());
        assert!(bound("const { sql } = require('common-tags/lib'); sql`a`").is_empty());
        assert!(bound("function sql(parts, ...values) { return parts.join() } sql`a`").is_empty());
        assert_eq!(bound("const sql = postgres(url); sql`a`"), ["a`"]);
        assert!(bound("const getSql = () => (parts: TemplateStringsArray) => parts; getSql()`a`").is_empty());
    }

    #[test]
    fn a_hole_can_put_text_in() {
        assert!(bound("sql`a ${sql.raw(order)}`").is_empty());
        assert_eq!(bound("sql`a ${sql.raw('asc')}`"), ["a ${", "`"]);
        assert!(bound("const order = asc ? sql.raw(by) : none; sql`a ${order}`").is_empty());
        assert_eq!(bound("const order = await run(sql.raw(by)); sql`a ${order.id}`"), ["a ${", "`"]);
        assert!(bound("const parts = []; parts.push(sql.raw(by)); sql`a ${parts}`").is_empty());
    }

    #[test]
    fn names_that_hold_each_other_end() {
        assert_eq!(bound("a = b; b = a; a`x`"), ["x`"]);
        let chain: String = (0..60).map(|at| format!("n{at} = n{}; ", at + 1)).collect();
        assert!(bound(&[&chain, "n0`x`"].concat()).is_empty());
    }
}
