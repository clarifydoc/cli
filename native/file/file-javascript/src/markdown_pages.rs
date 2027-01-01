//! Pages in Markdown with components in them.

use file_core::File;
use js_regex::js_regex;

use crate::prepare::{Outcome, Prepared};

/// A module without a member in the place of the page: only where it lies says something, which is its route.
///
// port: src/extractors/plugins/javascript/markdown-pages.ts#markdownPagesPreprocess@1703c49a2fe9
pub fn markdown_pages_preprocess<'t>(file: &File<'t>) -> Option<Outcome<'t>> {
    let is_page = js_regex!(r"\.mdx?$", "i").test(file.path);
    is_page.then(|| Outcome::Read(Prepared::new("export {}\n".to_string(), "typescript")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_read_as_an_empty_module() {
        let read = |path| match markdown_pages_preprocess(&File { path, text: "# Club", ..File::default() }) {
            Some(Outcome::Read(prepared)) => Some((prepared.text, prepared.language, prepared.embedded)),
            _ => None,
        };
        let page = Some(("export {}\n".to_string(), "typescript", false));
        assert_eq!(["pages/club.md", "pages/club.MDX", "pages/club.ts", "pages/md"].map(read), [page.clone(), page, None, None]);
    }
}
