//! What the resolvers share that join the page of a server and the scripts that it loads.

use js_regex::js_regex;
use link_api::{NotAnswered, NumberTable, Run, Text};
use link_shared::dispatch::DispatchCx;
use link_shared::file_name;
use model::{FileAnalysis, FileId, Language};
use std::rc::Rc;

pub fn is_script(language: Language) -> bool {
    matches!(language, Language::Javascript | Language::Typescript)
}

/// A path as a page writes it, without what is asked of it and without where it begins: `~/js/clubs.js?v=2` is `js/clubs.js`.
// port: src/extractors/plugins/javascript/scoped-handlers.ts#normalizeTemplate@d47e5644ce8e
pub fn path_within(written: &str) -> &str {
    let path = &written[..js_regex!(r"[?#].*$").exec(written, 0).map_or(written.len(), |asked| asked.start())];
    &path[js_regex!(r"^(?:\.{0,2}\/|~\/)+").exec(path, 0).map_or(0, |start| start.end())..]
}

/// Whether a path is the other one, or ends with it behind a slash.
pub fn ends_with_path(path: &str, end: &str) -> bool {
    path.strip_suffix(end).is_some_and(|before| before.is_empty() || before.ends_with('/'))
}

/// Files by the last name of their path.
#[derive(Default)]
pub struct FilesByName(NumberTable<Text, Vec<FileId>>);

impl FilesByName {
    pub fn of<'m>(run: &Run<'m>, files: impl Iterator<Item = &'m FileAnalysis>) -> Self {
        let mut named = NumberTable::default();
        files.for_each(|file| named.push(run.texts.keep(file_name(run.path(file.file_path))), file.file_path));
        FilesByName(named)
    }

    /// The file that a written path means: the only one that ends with it, or else the only one of its last name, if that `counts`.
    pub fn named(&self, run: &Run, written: &str, counts: impl Fn(FileId) -> bool) -> Option<FileId> {
        let path = path_within(written);
        let named = self.0.get(run.texts.find(file_name(path))?)?;
        let mut ending = named.iter().filter(|file| ends_with_path(run.path(**file), path));
        match (ending.next(), ending.next(), named.as_slice()) {
            (Some(only), None, _) => Some(*only),
            (_, _, [only]) => Some(*only).filter(|only| counts(*only)),
            _ => None,
        }
    }
}

/// The files that the pages and scripts import, one table for all resolvers that see the same ones.
pub struct Imported<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    named: Rc<FilesByName>,
}

impl<'c, 'r, 'm> Imported<'c, 'r, 'm> {
    // port: src/extractors/plugins/javascript/dom-binding-resolver.ts#sharedImportResolver@5b482b79da79
    pub fn of(cx: &'c DispatchCx<'r, 'm>) -> Result<Self, NotAnswered> {
        Ok(Imported { cx, named: cx.seen.once(|| Ok(FilesByName::of(cx.run, cx.files())))? })
    }

    /// The file that an import names: that of a script from its own folder, any other by the end of the path. Where only the last
    /// name fits, it has to be a script.
    // port: src/extractors/plugins/javascript/dom-binding-resolver.ts#importResolver@b7987497ac36
    pub fn file(&self, source: &str, from: FileId) -> Result<Option<FileId>, NotAnswered> {
        let run = self.cx.run;
        if source.starts_with('.') && is_script(run.language_of(from)) {
            return self.cx.resolve_target(source, from);
        }
        Ok(self.named.named(run, source, |file| is_script(run.language_of(file))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_as_a_page_writes_it() {
        let written = ["~/js/clubs.js?v=2", "/js/clubs.js", "../../js/clubs.js#top", ".././/~/js/clubs.js", "js/clubs.js", "js/clubs.js?a\nb"];
        assert_eq!(written.map(path_within), ["js/clubs.js", "js/clubs.js", "js/clubs.js", "js/clubs.js", "js/clubs.js", "js/clubs.js?a\nb"]);
        assert_eq!(["", "?v", ".../a.js", "~a/b.js"].map(path_within), ["", "", ".../a.js", "~a/b.js"]);
    }

    #[test]
    fn the_end_of_a_path() {
        assert!(ends_with_path("web/js/clubs.js", "js/clubs.js") && ends_with_path("clubs.js", "clubs.js"));
        assert!(!ends_with_path("web/js/myclubs.js", "clubs.js") && !ends_with_path("clubs.js", "js/clubs.js"));
    }
}
