//! The sub-projects that a file has something from by the name of a package.

use crate::name_set::NameSet;
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use model::FileId;

/// Whether the import is written as a path of files (`./helper`, `/kits`, `C:\kits`) and not as a package.
// port: src/core/symbol-linker.ts#pathShapedImport@85a0dd39db58
fn is_path_shaped(source: &str) -> bool {
    source.starts_with(['.', '/']) || matches!(source.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

impl<'r> Cx<'r, '_> {
    /// The sub-projects that the imports of the file name by their package or lead into. An import that is a path of files says
    /// nothing of this.
    // port: src/core/symbol-linker.ts#importedCrateProjectsOf@c0b9ee0abcd1
    pub(crate) fn imported_crate_projects_of(self, file: FileId) -> Res<&'r NameSet> {
        let run = self.run;
        self.caches.rules.modules.crate_projects.of_or_try(self.run, file, || {
            let mut projects: Vec<Text> = Vec::new();
            for import in run.imports_of(file) {
                let source = run.text(import.source);
                if is_path_shaped(source) {
                    continue;
                }
                projects.extend(self.imported_project(import.source.into(), run.language_of(file))?.and_then(Text::said));
                projects.extend(self.files_of(import, file)?.into_iter().map(|file| project_of(run, file)));
            }
            Ok(projects.into_iter().collect())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_of_files_begins_with_a_point_a_slash_or_a_drive() {
        assert_eq!(["./kit", "../kit", "/kit", "C:\\kit", "c:/kit"].map(is_path_shaped), [true; 5]);
        assert_eq!(["kit", "@club/kit", "C:kit", "1:/kit", "crate::kit", ""].map(is_path_shaped), [false; 6]);
    }
}
