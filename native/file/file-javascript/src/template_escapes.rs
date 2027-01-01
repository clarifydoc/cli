//! Escapes that a template may hold and a string may not, in the text of a tagged template: `` String.raw`C:\users\club` ``.

use std::ops::Range;

use file_core::File;
use js_regex::{js_regex, mask};

use crate::prepare::{Outcome, Prepared};

/// The grammar takes no `\u` and no `\x` without its digits, and then reads nothing of the file. A space stands for the stroke of
/// each, so all else stays in its place.
///
// port: src/extractors/plugins/javascript/template-escapes.ts#templateEscapePreprocess@9223cdb743c3
pub fn template_escape_preprocess<'t>(file: &File<'t>, language: &'static str) -> Option<Outcome<'t>> {
    let text = file.text;
    if !text.contains('`') || !js_regex!(r"\\[ux]").test(text) {
        return None;
    }
    let strokes = broken_escapes(text.as_bytes());
    (!strokes.is_empty()).then(|| Outcome::Read(Prepared::new(mask(text, strokes), language)))
}

/// What is read, the innermost last. Below all of it is the code of the file.
enum Open {
    Template,
    /// The code of a hole, and how many braces are open in it.
    Hole(usize),
}

fn broken_escapes(text: &[u8]) -> Vec<Range<usize>> {
    let find = |sign: &[u8], from: usize| text.get(from..)?.windows(sign.len()).position(|part| part == sign).map(|at| from + at);
    let mut found = Vec::new();
    let mut open: Vec<Open> = Vec::new();
    let mut at = 0;
    while let Some(byte) = text.get(at) {
        let next = text.get(at + 1);
        if let Some(Open::Template) = open.last() {
            match (byte, next) {
                (b'\\', _) => {
                    if is_broken(&text[at + 1..]) {
                        found.push(at..at + 1);
                    }
                    at += 1;
                }
                (b'`', _) => _ = open.pop(),
                (b'$', Some(b'{')) => {
                    open.push(Open::Hole(0));
                    at += 1;
                }
                _ => {}
            }
            at += 1;
            continue;
        }
        match (byte, next) {
            (b'/', Some(b'/')) => {
                at = find(b"\n", at).unwrap_or(text.len());
                continue;
            }
            (b'/', Some(b'*')) => {
                at = find(b"*/", at + 2).map_or(text.len(), |end| end + 2);
                continue;
            }
            (b'\'' | b'"', _) => {
                at += 1;
                while let Some(inside) = text.get(at).filter(|inside| *inside != byte && **inside != b'\n') {
                    at += if *inside == b'\\' { 2 } else { 1 };
                }
            }
            (b'`', _) => open.push(Open::Template),
            (b'{', _) => {
                if let Some(Open::Hole(braces)) = open.last_mut() {
                    *braces += 1;
                }
            }
            (b'}', _) => match open.last_mut() {
                Some(Open::Hole(0)) => _ = open.pop(),
                Some(Open::Hole(braces)) => *braces -= 1,
                _ => {}
            },
            _ => {}
        }
        at += 1;
    }
    found
}

/// Whether what stands behind a stroke is a `u` or an `x` without its digits. No more than nine signs are read behind `u{`.
fn is_broken(text: &[u8]) -> bool {
    let digits = |part: Option<&[u8]>| part.is_some_and(|part| part.iter().all(u8::is_ascii_hexdigit));
    match text.first() {
        Some(b'x') => !digits(text.get(1..3)),
        Some(b'u') if text.get(1) == Some(&b'{') => {
            let written = text[2..].iter().take(9).take_while(|byte| byte.is_ascii_hexdigit()).count();
            written == 0 || written == 9 || text.get(2 + written) != Some(&b'}')
        }
        Some(b'u') => !digits(text.get(1..5)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> String {
        mask(text, broken_escapes(text.as_bytes()))
    }

    #[test]
    fn only_a_template_loses_its_strokes() {
        assert_eq!(read(r"raw`C:\users\club`"), r"raw`C: users\club`");
        assert_eq!(read(r"raw`\xg \x41 \u0041 \u{41} \u{} \u004`"), r"raw` xg \x41 \u0041 \u{41}  u{}  u004`");
        assert_eq!(read("'\\user' + \"\\xx\" // `\\user`\n/* `\\user` */"), "'\\user' + \"\\xx\" // `\\user`\n/* `\\user` */");
        assert_eq!(read(r"raw`\u{000000041}`"), r"raw` u{000000041}`");
        assert_eq!(read(r"raw`\u{00000041}`"), r"raw`\u{00000041}`");
    }

    #[test]
    fn the_code_of_a_hole_is_code() {
        assert_eq!(read(r"a`${ { club: '\user' }.club + b`\user` }\user`; '\user'"), r"a`${ { club: '\user' }.club + b` user` } user`; '\user'");
    }

    #[test]
    fn templates_can_stand_in_each_other_as_deep_as_they_will() {
        let deep = "`${".repeat(20_000);
        assert_eq!(read(&[&deep, r"`\user`"].concat()), [&deep, "` user`"].concat());
    }
}
