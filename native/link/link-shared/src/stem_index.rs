//! Files by the name that a language's code gives them: that of the file without its folders and its ending.

use crate::{file_name, only};
use js_regex::JsRegex;
use link_api::Run;
use lookup::LookupMap;
use model::FileId;

/// Every file of the run that `claim` finds an ending of, by its name without that ending, in capitals. A language keeps it
/// for the run ([`Run::memo`]).
// port: src/extractors/plugins/shared/stem-index.ts#stemIndex@0e7ff075971e
pub fn stem_index(run: &Run, claim: &JsRegex) -> LookupMap<String, Vec<FileId>> {
    let mut index: LookupMap<String, Vec<FileId>> = LookupMap::new();
    for file in run.files() {
        let path = run.path(file.file_path);
        if claim.test(path) {
            index.entry(claim.replace(file_name(path), "").to_uppercase()).or_default().push(file.file_path);
        }
    }
    index
}

/// The one file that is not `own`. Of several none is chosen.
// port: src/extractors/plugins/shared/stem-index.ts#uniqueOther@97ce46955d42
pub fn unique_other(candidates: &[FileId], own: FileId) -> Option<FileId> {
    only(candidates.iter().copied().filter(|file| *file != own))
}
