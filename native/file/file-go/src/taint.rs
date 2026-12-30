//! What Go's handlers read of a request and which calls must not have it: `src/extractors/plugins/go/taint.ts`. The walk is
//! the one of the crate `file-taint`. Not written yet: nothing is found.

use file_program::Taint;
use file_taint::{followed, TaintSpec};
use js_regex::js_regex;
use reader_core::abi::parse;

/// Where the values of requests go in a text with `\n` at the end of each line. None: no type of it stands for a request.
pub fn taint(text: &str) -> Option<Taint<'_>> {
    // port: src/extractors/plugins/go/meta.ts#goMeta@c649a7926108
    if !js_regex!(r"\b(?:gin\.Context|echo\.Context|fiber\.Ctx|buffalo\.Context|http\.Request)\b").test(text) {
        return None;
    }
    let tree = parse(text.as_bytes()).filter(|tree| !tree.root_node().has_error())?;
    Some(followed(&tree, text, &TaintSpec {}))
}
