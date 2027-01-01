//! Translations in a file that looks like code: Qt keeps the texts of a program and their translations as XML in a `.ts`.

use file_core::File;
use js_regex::js_regex;

use crate::prepare::Outcome;

/// Why such a file is not read. A `.tsx` may begin with an element.
///
// port: src/extractors/plugins/javascript/translation-files.ts#translationFilePreprocess@bf4dc6107ffa
// port: src/extractors/plugins/javascript/translation-files.ts#XML_HEAD_RE@2347d79e18c4
pub fn translation_file_preprocess<'t>(file: &File<'t>) -> Option<Outcome<'t>> {
    let is_xml = |text: &str| js_regex!(r#"^\s*<(?:\?xml\b|!DOCTYPE\s+TS\b|TS\s+\w+\s*=\s*["'])"#).test(text);
    let is_one = js_regex!(r"\.ts$", "i").test(file.path) && is_xml(file.text);
    is_one.then(|| Outcome::Skip("XML saved as .ts (as Qt translation files are), not TypeScript".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_left_out(path: &str, text: &str) -> bool {
        translation_file_preprocess(&File { path, text, ..File::default() }).is_some()
    }

    #[test]
    fn a_file_of_translations_is_no_code() {
        for text in ["<?xml version=\"1.0\"?>", "\u{feff}\n <!DOCTYPE TS>\n<TS>", "<TS version = '2.1'>"] {
            assert_eq!(["club_de.ts", "CLUB.TS", "club.tsx", "club.vue"].map(|path| is_left_out(path, text)), [true, true, false, false], "{text}");
        }
        for text in ["<TS>club", "<TS extends Club>(club: TS) => club", "const club = `<?xml ?>`", ""] {
            assert!(!is_left_out("club.ts", text), "{text}");
        }
    }
}
