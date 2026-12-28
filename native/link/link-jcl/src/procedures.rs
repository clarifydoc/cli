//! The members of procedure libraries that a job names.

use js_regex::js_regex;
use link_api::Run;
use link_shared::written::{trim_end, trim_start};
use link_shared::{dir_of, stem_index, unique_other};
use lookup::LookupMap;
use model::FileId;

/// The JCL files of the run by their names in capitals: jobs (`.jcl`) and procedures (`.prc`).
struct ByStem(LookupMap<String, Vec<FileId>>);

/// The file of a member that a step runs or includes: the one `.prc` of its name in any case, and where the project has none,
/// the one `.jcl`. Of two neither is chosen: one may be of another environment. A file is never its own member.
///
/// Behind `JCLLIB ORDER=(LIB1,LIB2)` the source is `LIB1,LIB2(NAME)`. Then the first library that a folder stands for decides,
/// with the same rule in it: first one whose whole name ends the path of a folder, else one whose last parts do. Where no
/// library has the member, every file of its name counts.
// port: src/extractors/plugins/jcl/resolve.ts#resolveProcedure@fbcd3e341ef4
pub(crate) fn resolve_procedure(importing: FileId, source: &str, run: &Run) -> Option<FileId> {
    let (libraries, member) = ordered(source).map_or((None, source), |(libraries, member)| (Some(libraries), member));
    let files = run.memo(|| ByStem(stem_index(run, js_regex!(r"\.(?:jcl|prc)$", "i"))));
    let named = files.0.get(&member.to_uppercase()).map_or(&[][..], Vec::as_slice);
    let hits: Vec<FileId> = named.iter().copied().filter(|file| *file != importing).collect();
    let pick = |candidates: &[FileId]| {
        let is_procedure = |file: &FileId| js_regex!(r"\.prc$", "i").test(run.path(*file));
        let procedures: Vec<FileId> = candidates.iter().copied().filter(is_procedure).collect();
        unique_other(if procedures.is_empty() { candidates } else { &procedures }, importing)
    };
    let libraries: Vec<String> =
        libraries.into_iter().flat_map(|written| written.split(',')).map(|library| trim_start(trim_end(library)).to_uppercase()).collect();
    for whole in [true, false] {
        for library in &libraries {
            let needed = if whole { library.split('.').count() } else { 1 };
            let ranks = hits.iter().map(|file| (*file, library_match(dir_of(run.path(*file)), library)));
            let held: Vec<(FileId, usize)> = ranks.filter(|(_, rank)| *rank >= needed).collect();
            if let Some(best) = held.iter().map(|(_, rank)| *rank).max() {
                let best: Vec<FileId> = held.iter().filter(|(_, rank)| *rank == best).map(|(file, _)| *file).collect();
                return pick(&best);
            }
        }
    }
    pick(&hits)
}

/// `/^([^()]+)\(([^()]+)\)$/`: the libraries, and the member in them.
fn ordered(source: &str) -> Option<(&str, &str)> {
    let (libraries, member) = source.strip_suffix(')')?.split_once('(')?;
    let is_name = |text: &str| !text.is_empty() && !text.contains(['(', ')']);
    (is_name(libraries) && is_name(member)).then_some((libraries, member))
}

/// How well a folder stands for a library (`LEAGUE.PROD.PROCLIB`): how many of its last folders are the last parts of the name.
/// `league/prod/proclib` has three, `league/test/proclib` one.
// port: src/extractors/plugins/jcl/resolve.ts#libraryMatch@cfeff10251e6
fn library_match(directory: &str, library: &str) -> usize {
    let directory = directory.to_uppercase();
    let folders = directory.split('/').filter(|folder| !folder.is_empty()).rev();
    folders.zip(library.rsplit('.')).take_while(|(folder, part)| folder == part).count()
}
