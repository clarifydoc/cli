//! Whether a private key stands behind its header.

use js_regex::js_regex;

/// Whether a long run of base64 is in the rest of the line behind the header or in the four lines after it. A header
/// alone is a placeholder of a form, or a parser's mark. Escaped line ends, quotes and the fields of the header are read
/// over.
// port: src/core/security-scanner.ts#pemBodyFollows@c058a26abeac
pub(super) fn body_follows(lines: &[&str], row: usize, column: usize) -> bool {
    let mut after = lines[row][column..].to_string();
    for line in lines.iter().skip(row + 1).take(4) {
        after.push('\n');
        after.push_str(line);
    }
    let after = js_regex!(r"\\[nr]", "g").replace(&*after, "\n");
    let after = js_regex!(r"^[A-Za-z-]+:.*$", "gm").replace(&*after, "");
    let after = js_regex!(r#"["'`+,\s]"#, "g").replace(&*after, "");
    js_regex!(r"[A-Za-z0-9+/]{40,}").test(&*after)
}
