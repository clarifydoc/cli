//! A statement whose value goes on over the lines behind it.

use std::ops::Range;

use file_core::{Blanked, Line};
use js_regex::js_regex;
use model::{depth_of, outside, trim_end, trim_start};

use crate::element_types::collection;
use crate::syntax::STRINGS;
use crate::text::Text;

/// Whether a statement declares names by a value.
///
// port: src/extractors/plugins/go/locals.ts#VALUE_DECL_RE@05fb03d5a06f
pub fn declares_by_value(statement: &str) -> bool {
    js_regex!(r"^\s*(?:(?:(?:else\s+)?(?:if|switch|for)\s+)?[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*:=|var\s[^=(]*=)").test(statement)
}

/// A statement with what the lines behind its own hold of it: a call or a literal of a collection that is not closed there
/// (`club, err := league.Find(` … `)`), a chain that goes on behind a `.` at the end of a line. It ends where its line does
/// or at a `;`, and before the `{` of the block that it heads. One that ends on its line, or never, is given as it is.
///
// port: src/extractors/plugins/go/code-lines.ts#wholeStatement@3524344f74de
pub fn whole_statement<'t>(text: &Text<'t>, statement: &'t str, behind: Range<usize>) -> &'t str {
    let mut whole = String::new();
    let mut depth = 0;
    let mut form = Blanked::default();
    for row in std::iter::once(None).chain(behind.map(Some)) {
        let kept = row.map(|row| Line::new(text.forms.kept(row)));
        let line = kept.as_ref().map_or(statement, |kept| form.strings(kept));
        let mut end = before_open_raw(line).len();
        let mut is_ended = false;
        for (at, byte) in outside(&line[..end], 0, STRINGS) {
            let is_block = byte == b'{' && depth == 0 && !(row.is_none() && opens_collection(&line[..at]));
            depth += depth_of(byte);
            if is_block || depth < 0 || byte == b';' && depth == 0 {
                (end, is_ended) = (at, true);
                break;
            }
        }
        let read = trim_end(&line[..end]);
        is_ended |= depth == 0 && !read.ends_with('.');
        if row.is_none() {
            if is_ended {
                return statement;
            }
            whole.push_str(read);
        } else {
            whole.push_str(trim_start(read));
            if is_ended {
                return text.forms.hold(whole);
            }
        }
    }
    statement
}

/// A line up to the raw string that it leaves open: what that holds is no code.
fn before_open_raw(line: &str) -> &str {
    let Some(last) = line.rfind('`') else { return line };
    // Behind a string that a backtick closes, the next sign is seen.
    let is_open = outside(&[&line[..=last], "("].concat(), 0, STRINGS).all(|(at, _)| at < last);
    if is_open {
        &line[..last]
    } else {
        line
    }
}

/// Whether a value begins with the type of a collection of elements with a name, up to the brace that follows.
///
// port: src/extractors/plugins/go/code-lines.ts#opensCollection@d95d370a2e6b
fn opens_collection(before: &str) -> bool {
    js_regex!(r"(?:=|\brange\s)\s*&?\s*((?:\[|map\s*\[)[^={(]*)$").first_group(before).is_some_and(|of| collection(of).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_statement_goes_on_over_lines() {
        for (source, whole) in [
            ("a := f(\n\tb, // )\n\t\"c)\",\n) // d", "a := f(b,\"  \",)"),
            ("a := f(`(\n)`, b)", "a := f(, b)"),
            ("a := f(`(`,\nb)", "a := f(`(`,b)"),
            ("a := b.\n  c(). /* d */\n e()\nf", "a := b.c().e()"),
            ("if a := f(\nb); a {", "if a := f(b)"),
            ("for a := range f(\nb) {", "for a := range f(b)"),
            ("a := []Club{\n{}, {},\n}", "a := []Club{{}, {},}"),
            ("for a := range map[int]*Club{\n} {", "for a := range map[int]*Club{}"),
            // These end on their line, or never.
            ("a := []string{\n}", "a := []string{"),
            ("a := Club{\n}", "a := Club{"),
            ("for a := range f(b) {\n}", "for a := range f(b) {"),
            ("a := f(b)\n.c()", "a := f(b)"),
            ("a := f(\nb", "a := f("),
        ] {
            let read = with_text(source, |text| whole_statement(text, text.blanked(0), 1..text.count()).to_string());
            assert_eq!(read, whole, "{source}");
        }
    }

    #[test]
    fn a_raw_string_is_open() {
        for (line, before) in [("a(`b(", "a("), ("a(`b`, `c", "a(`b`, "), ("a(`b`)", "a(`b`)"), ("a(`b`", "a(`b`"), ("a(b", "a(b"), ("`", "")] {
            assert_eq!(before_open_raw(line), before, "{line}");
        }
    }
}
