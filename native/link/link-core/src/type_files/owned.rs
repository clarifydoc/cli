//! A type that is written behind its owner (`Right.Builder`).

use crate::languages::{namespaced_owner_path, same_type_space};
use crate::members::owner_path::{owner_qualifier, OwnerPathEnv};
use crate::tables::TypeRef;
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use model::FileId;

/// The file whose scope names the owners of a path, and the sub-project that is asked for.
struct Scope<'r, 'm> {
    cx: Cx<'r, 'm>,
    from: FileId,
    project: Text,
}

impl OwnerPathEnv for Scope<'_, '_> {
    fn file_of(&self, name: Text) -> Res<Option<FileId>> {
        self.cx.type_file_for(name, self.from, self.project, name)
    }

    fn files_named(&self, name: Text) -> Res<Vec<FileId>> {
        let files = self.cx.tables.class_files.of(name).iter().copied();
        Ok(files.filter(|file| same_type_space(self.cx.run, self.from, *file)).collect())
    }

    fn type_of(&self, written: &str, file: FileId) -> Res<Option<TypeRef>> {
        never!(self.cx.scoped_type_name(Some(written), self.cx.run.language_of(file))?.is_some(), 21918);
        Ok(None)
    }
}

impl Cx<'_, '_> {
    /// The class that is declared inside the body of the class that the owner names, found through the owner's own file, then
    /// each next segment's class within the lines of the one before (or the class that a generated file states so), and never a
    /// namesake that is nested in another owner or declared at the top level. `None` where no owner bears the path out, and
    /// where the file holds two classes of the leaf's name. `project` is that of the file where nobody says another.
    // port: src/core/symbol-linker.ts#ownerPathType@2abf5a2ca2a0
    pub(crate) fn owner_path_type(self, written: &str, from: FileId, project: Option<Text>, as_written: Option<&str>) -> Res<Option<TypeRef>> {
        let run = self.run;
        let qualifier = owner_qualifier(as_written, written)?;
        let whole = if qualifier.is_empty() { written.to_string() } else { [&qualifier, ".", written].concat() };
        let key = (from, project, run.texts.keep(&whole));
        let caches = &self.caches.type_files;
        let answer = || {
            let head = self.owner_head(from, written, &qualifier)?;
            let env = Scope { cx: self, from, project: project.unwrap_or_else(|| project_of(run, from)) };
            self.owner_path(&head.written, &env, namespaced_owner_path(run, run.language_of(from)), head.path.as_ref())
        };
        // An alias that leads back to this path (`object Types { type Player = Types.Player }`) finds nothing.
        if caches.owner_paths_open.asks(&key) {
            return Ok(None);
        }
        caches.owner_paths.get_or_try(key, || caches.owner_paths_open.ask(key, answer).unwrap_or(Ok(None)))
    }

    /// The name as the file means it: a type behind namespaces that no class bears out as its owner (`Vendor.Lib.Widget`) by its
    /// leaf, any other name as it is written.
    // port: src/core/symbol-linker.ts#unownedPathLeaf@ab5c1bdec2b5
    #[cfg_attr(not(test), expect(dead_code, reason = "asked by the types of receivers, which are not ported"))]
    pub(crate) fn unowned_path_leaf(self, name: Text, file: FileId, project: Option<Text>) -> Res<Text> {
        let run = self.run;
        let written = run.texts.get(name);
        let Some((_, leaf)) = written.rsplit_once('.') else { return Ok(name) };
        if !namespaced_owner_path(run, run.language_of(file)) || self.owner_path_type(written, file, project, None)?.is_some() {
            return Ok(name);
        }
        Ok(run.texts.keep(leaf))
    }
}
