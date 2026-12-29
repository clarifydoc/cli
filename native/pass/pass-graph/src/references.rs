//! The files that a configuration names, as edges beside the imports.

use crate::{File, Names, Row};
use lookup::LookupSet;
use model::Ordered;
use std::borrow::Cow;

/// What a file that is no code says of another one (`FileReference`).
#[derive(Clone, Copy, Debug)]
pub struct Reference {
    pub to: File,
    /// The file is there.
    pub resolved: bool,
    /// A build rule lists it among what it is made from.
    pub prerequisite: bool,
}

/// Each once, in the order in which they come first.
fn each_once(files: impl IntoIterator<Item = File>) -> Vec<File> {
    let mut seen = LookupSet::new();
    files.into_iter().filter(|file| seen.insert(*file)).collect()
}

/// The references that are edges. A row without one is left out, and so is one that an object cannot hold: setting its
/// `__proto__` makes no key.
// port: src/core/infra-references.ts#referenceEdges@33f47ffdc04f
fn reference_edges(names: &Names, references: &[(File, Vec<Reference>)]) -> Vec<Row> {
    let edges = |list: &[Reference]| each_once(list.iter().filter(|r| r.resolved && !r.prerequisite).map(|r| r.to));
    let rows = references.iter().filter(|(from, _)| names.path(*from) != "__proto__").map(|(from, list)| (*from, edges(list)));
    rows.filter(|(_, targets)| !targets.is_empty()).collect()
}

/// The import graph with the references added, for what asks how far a change reaches.
// port: src/core/infra-references.ts#withReferenceEdges@224f00fe5cae
pub fn with_reference_edges<'a>(names: &Names<'a>, imports: &'a [Row], references: &[(File, Vec<Reference>)]) -> Cow<'a, [Row]> {
    let edges = reference_edges(names, references);
    if edges.is_empty() {
        return Cow::Borrowed(imports);
    }
    let mut graph: Ordered<File, Vec<File>> = Ordered::default();
    for (from, targets) in imports {
        graph.set(*from, targets.clone());
    }
    for (from, targets) in edges {
        let own = graph.get(from).map_or(&[][..], Vec::as_slice);
        let all = each_once(own.iter().copied().chain(targets));
        graph.set(from, all);
    }
    Cow::Owned(graph.into_object_rows(|file| names.path(file)))
}
