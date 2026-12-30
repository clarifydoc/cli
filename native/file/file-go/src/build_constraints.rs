//! What keeps a file out of a build: `src/extractors/plugins/go/build-constraints.ts`. Not written yet: nothing does.

/// The constraint as it is written, by the text of the file as it is written and its path (`goDefaultBuildExclusion`). None:
/// the usual build has the file.
pub fn exclusion(_source: &str, _path: &str) -> Option<String> {
    None
}
