use super::{Declared, DispatchCx, Members, SeenFiles};
use link_api::{no_plugin_facts, Res, Run, RunFacts, Text};
use model::{FileId, FunctionInfo, Language, Model};
use std::rc::Rc;

/// A linker that finds no member.
struct NoLinker;

impl<'m> Members<'m> for NoLinker {
    fn declared(&self, _: Text, _: FileId, _: Text) -> Res<Vec<Declared<'m>>> {
        Ok(Vec::new())
    }

    fn fitting(&self, _: &[&'m FunctionInfo], _: u32) -> Vec<usize> {
        Vec::new()
    }
}

/// What `ask` says to a run of these files that no linker stands behind, for tests. A file is its path, its language and the other
/// fields of its record: `["club.js", "javascript", r#""functions":[]"#]`. `languages` are those that the resolver sees.
pub fn without_linker<T>(files: &[[&str; 3]], languages: &'static [Language], ask: impl FnOnce(&DispatchCx) -> T) -> T {
    let mut model = Model::default();
    let table = no_plugin_facts(&mut model);
    model.list_files(files.iter().map(|[path, ..]| *path));
    let mut read = |[path, language, fields]: &[&str; 3]| {
        let comma = if fields.is_empty() { "" } else { "," };
        model::read(&mut model, &format!(r#"{{"filePath":"{path}","language":"{language}"{comma}{fields}}}"#)).unwrap()
    };
    let files: Vec<_> = files.iter().map(&mut read).collect();
    let run = Run::new(RunFacts::over(&model, &files, &table), &[]);
    let seen = Rc::new(SeenFiles::new(&run, languages));
    let cx = DispatchCx { run: &run, seen, members: Rc::new(NoLinker), dropped_routes: Rc::default() };
    ask(&cx)
}
