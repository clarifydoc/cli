//! What a handler reads of a request and which calls must not have it (`src/extractors/plugins/rust/taint.ts`).

use file_program::Taint;
use js_regex::js_regex;

/// Where the values of requests go in a text with `\n` at the end of each line. None: it names no framework.
pub fn taint(text: &str) -> Option<Taint<'_>> {
    // port: src/extractors/plugins/rust/meta.ts#rustMeta@8ec1e62055e3
    if !js_regex!(r"\b(?:axum|actix_web|rocket|poem)\b").test(text) {
        return None;
    }
    None
}
