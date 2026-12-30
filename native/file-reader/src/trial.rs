//! The language `kit` of the feature `trial`. A file of it says in its first line what is to become of it: `kit` is a kit
//! list, `read as <language>` is for that language, and anything else is no kit list. The test beside
//! `src/core/file-reader-module.ts` has the same language in TypeScript.

use file_core::{Claim, File, Spec};

pub const LANGUAGES: [(&str, &Spec); 1] = [("kit", &KIT)];

/// What it says of the search and of the types is what a file keeps that it hands on.
const KIT: Spec = Spec { claim: Some(claim), searched: false, builtin_types: &["Boot"], ..Spec::NONE };

fn claim(file: &File) -> Claim {
    let first = file.text.split('\n').next().unwrap_or_default().trim_start_matches(['/', '#', ' ']);
    match (first, first.strip_prefix("read as ")) {
        ("kit", _) => Claim::Read,
        (_, Some(language)) => Claim::ReadAs(language.to_string()),
        _ => Claim::Refused(format!("no kit list: \"{first}\"")),
    }
}
