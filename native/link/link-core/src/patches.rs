//! Facts that only the whole project tells, put beside the records before the first table (`src/core/analysis-patches.ts`).

use crate::Res;
use link_api::{Patch, Patches, Run};

/// Only a run without patches is taken so far: what finds them is not ported.
// port: src/core/analysis-patches.ts#withPatches@de72e0fecf5a
pub fn with_patches(run: &Run, patches: &[Patch]) -> Res<()> {
    never!(!patches.is_empty(), "analysis-patches", 30);
    run.patch(Patches::default());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};
    use crate::Stop;

    #[test]
    fn a_run_without_patches_stays_as_it_is_and_a_patch_is_not_put_in() {
        with_facts(r#"[{"filePath":"club.go","language":"go","imports":[{"source":"kit","specifiers":[]}]}]"#, NO_FACTS, |run| {
            assert_eq!(with_patches(run, &[]), Ok(()));
            let patch = Patch::Import { file: run.files()[0].file_path, import: 0, specifiers: vec![run.texts.keep("Kit")] };
            assert_eq!(with_patches(run, &[patch]), Err(Stop::Outside(("analysis-patches", 30))));
        });
    }
}
