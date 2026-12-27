//! Facts that only the whole project tells, put beside the records before the first table (`src/core/analysis-patches.ts`).

use link_api::{Patch, Patches, Run};

/// The patches, whatever finds them. Of two for one record the later one holds.
// port: src/core/analysis-patches.ts#withPatches@de72e0fecf5a
pub fn with_patches(run: &Run, patches: &[Patch]) {
    run.patch(Patches::new(run, patches));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    #[test]
    fn a_patched_record_is_read_with_its_patch_and_the_others_as_they_are() {
        with_facts(
            r#"[{"filePath":"club.go","language":"go","imports":[{"source":"kit","specifiers":["kit"]},{"source":"cup/v2","specifiers":["cup","v2"]}]}]"#,
            NO_FACTS,
            |run| {
                let file = &run.files()[0];
                with_patches(run, &[Patch::Import { file: file.file_path, import: 1, specifiers: vec![run.texts.keep("cup")] }]);
                let named = file.imports.of(run.model()).iter().map(|import| run.specifiers(import).iter().map(|name| run.texts.get(name)).collect::<Vec<_>>());
                assert_eq!(named.collect::<Vec<_>>(), [["kit"], ["cup"]]);
            },
        );
    }
}
