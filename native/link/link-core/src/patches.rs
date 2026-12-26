//! Facts that only the whole project tells, put into the analyses before the first table (`src/core/analysis-patches.ts`).

use crate::Res;
use model::{AnalysisPatch, FileAnalysis};

/// Only an input without patches is taken so far: what finds them is not ported.
// port: src/core/analysis-patches.ts#withPatches@de72e0fecf5a
pub fn with_patches<'a>(files: &'a [FileAnalysis], patches: &[AnalysisPatch]) -> Res<&'a [FileAnalysis]> {
    never!(!patches.is_empty(), "analysis-patches", 30);
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Stop;
    use model::Model;

    #[test]
    fn files_without_patches_stay_as_they_are_and_a_patch_is_not_put_in() {
        let mut model = Model::default();
        model.list_files(["club.go"]);
        let file: FileAnalysis = model::read(&mut model, r#"{"filePath":"club.go","language":"go"}"#).unwrap();
        let files = [file];
        let patch: AnalysisPatch = model::read(&mut model, r#"{"file":"club.go","import":0,"specifiers":["Kit"]}"#).unwrap();
        assert!(with_patches(&files, &[]).is_ok_and(|same| std::ptr::eq(same, &files[..])));
        assert!(matches!(with_patches(&files, &[patch]), Err(Stop::Outside(("analysis-patches", 30)))));
    }
}
