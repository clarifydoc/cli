use crate::file_path_map::{aliased_extension, compiled_extension, cut, stem_of};
use crate::{extension_family, has_own_import_rules, is_external_package, is_fragment_extension, is_standard_import};
use crate::{pick_by_path_affinity, posix, relative_module_path, FilePathMap};
use js_regex::{js_regex, offset_of, units};
use link_api::NotAnswered;
use lookup::{LookupMap, LookupSet};
use model::FileId;
use std::cell::Cell;

/// What a search for one file found. `Several` is an answer: the import names one of those files and nothing says which,
/// so no other rule is tried.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Found {
    None,
    Several,
    One(FileId),
}

impl Found {
    fn file(self) -> Option<FileId> {
        match self {
            Found::One(file) => Some(file),
            Found::None | Found::Several => None,
        }
    }

    /// The end of the search, unless nothing was found.
    fn settled(self) -> Option<Option<FileId>> {
        (self != Found::None).then(|| self.file())
    }
}

/// The importing file of one resolution, and what the choice between candidates reads and reports.
struct Importer<'m> {
    file: FileId,
    path: &'m str,
    family: Option<&'m str>,
    /// The parts of a dotted import as [`folder_key`]s: the folders it spells. Absent for an import of one name.
    spelled: Option<LookupSet<String>>,
    /// The import ends with the file's own name: the file may be a candidate for its own import.
    may_name_itself: bool,
    /// The file's own name had a say in the answer, and not only its folder.
    name_decided: Cell<bool>,
}

/// The answers of a map so far. One is the same for all files of one [`Scope`], unless the name of the importing file had
/// a say. The same source comes from many files, so each is worked out once.
#[derive(Default)]
pub(crate) struct Resolved<'m> {
    scopes: LookupMap<Scope<'m>, usize>,
    importers: LookupMap<FileId, (usize, String)>,
    numbers: LookupMap<String, usize>,
    sources: Vec<Source>,
}

/// What an answer depends on beside the source and the map: the folder of the importing file, its ending, its sub-project
/// and whether its language has import rules of its own.
type Scope<'m> = (&'m str, &'m str, &'m str, bool);

struct Source {
    /// The source as a [`folder_key`].
    key: String,
    /// By the number of a scope; `None` where the files of the scope have different answers.
    by_scope: LookupMap<usize, Option<Option<FileId>>>,
    by_file: LookupMap<FileId, Option<FileId>>,
}

impl FilePathMap<'_, '_> {
    /// The file an import names:
    ///  - a path from the importing file (`../hooks/useClubs`),
    ///  - a bare name (`ClubModel`), looked up among the names of all files,
    ///  - a dotted module (`models.club`) or a type by its package (`com.example.api.ClubService`),
    ///  - a path with its ending (`league/club.h`) from no folder the importer or the root spells: the one file whose path
    ///    ends so, never one that only shares its stem.
    ///
    /// Nothing for a package from outside, and nothing where several files fit alike.
    // port: src/extractors/shared/link-scoring.ts#resolveTarget@fb100c860381
    pub fn resolve_target(&self, source: &str, importing: FileId) -> Result<Option<FileId>, NotAnswered> {
        // A module that the file declares below itself is a fact of that file alone, whatever else bears the name.
        if let Some(module) = self.child_module(importing, source) {
            if !is_external_package(source, self.run) {
                return Ok(Some(module));
            }
        }
        let (number, scope, may_name_itself) = self.scope_of(importing, source);
        if let Some(answer) = self.resolved.borrow().sources[number].answer(scope, may_name_itself, importing) {
            return Ok(answer);
        }
        let path = self.run.path(importing);
        let family = self.family(importing);
        let mut importer = Importer { file: importing, path, family, spelled: None, may_name_itself, name_decided: Cell::new(false) };
        let answer = self.resolve_anew(source, &mut importer)?;
        let known = &mut self.resolved.borrow_mut().sources[number];
        let of_the_name = importer.name_decided.get();
        if !may_name_itself {
            known.by_scope.insert(scope, (!of_the_name).then_some(answer));
        }
        if may_name_itself || of_the_name {
            known.by_file.insert(importing, answer);
        }
        Ok(answer)
    }

    /// The numbers of the source and of the scope of the importing file, and whether the source ends with the file's own
    /// name.
    fn scope_of(&self, importing: FileId, source: &str) -> (usize, usize, bool) {
        let mut resolved = self.resolved.borrow_mut();
        let Resolved { scopes, importers, numbers, sources } = &mut *resolved;
        let (scope, stem) = importers.entry(importing).or_insert_with(|| {
            let path = self.run.path(importing);
            let project = self.project(importing).map_or("", |project| self.run.text(project));
            let next = scopes.len();
            let scope = (posix::dirname(path), posix::extname(path), project, has_own_import_rules(importing, self.run));
            (*scopes.entry(scope).or_insert(next), folder_key(stem_of(path, self.run)))
        });
        let number = numbers.get(source).copied().unwrap_or_else(|| {
            numbers.insert(source.to_string(), sources.len());
            sources.push(Source { key: folder_key(source), by_scope: LookupMap::new(), by_file: LookupMap::new() });
            sources.len() - 1
        });
        (number, *scope, sources[number].key.ends_with(stem.as_str()))
    }

    // port: src/extractors/shared/link-scoring.ts#resolveTargetUncached@8b75ba4e5ab2
    fn resolve_anew(&self, source: &str, importer: &mut Importer) -> Result<Option<FileId>, NotAnswered> {
        // A path from the importing file.
        if source.starts_with('.') {
            // A file whose name begins with a dot, before that reads as a relative module (`.graph` for `./graph`). Only
            // one that a language claims by its name is among the files.
            if !source.starts_with("./") && !source.starts_with("..") {
                if let Some(named) = self.get(source) {
                    return Ok(Some(named));
                }
            }
            let path = posix::join(posix::dirname(importer.path), &relative_module_path(source));
            return Ok(self.try_match(&path, importer));
        }

        // An alias without a name of its own stands for a source root that no configuration here maps: the one file whose
        // path ends so is the module.
        if let Some(found) = js_regex!(r"^[@~]\/(.+)$").exec(source, 0) {
            let path = cut(found.get(1).unwrap_or(""), aliased_extension());
            return Ok(self.unique_suffix_match(path).file());
        }

        // A package known to be from outside, and the standard library of the importing language where no file of the
        // project has the path.
        if is_external_package(source, self.run) {
            return Ok(None);
        }
        let is_file = |path: &str| self.get(path).is_some_and(|file| self.run.path(file) == path);
        if is_standard_import(importer.file, source, &is_file, self.run)? {
            return Ok(None);
        }

        let found = self.by_written_path(source, importer).or_else(|| self.try_match(source, importer));
        if found.is_some() {
            return Ok(found);
        }
        if source.contains('.') {
            if let Some(answer) = self.by_dotted_name(source, importer) {
                return Ok(answer);
            }
        }
        // A namespace with `\`: a loader finds the class at the path that its parts spell below some root, so the
        // longest end of it that one file has. Two classes of a name in different namespaces stay apart.
        if source.contains('\\') {
            let parts: Vec<&str> = source.split('\\').filter(|part| !part.is_empty()).collect();
            if let Some(answer) = self.by_longest_end(&parts) {
                return Ok(answer);
            }
        }
        if source.contains("::") {
            return Ok(self.by_colon_path(source, importer));
        }
        Ok(None)
    }

    /// A path whose ending is of the importing file's own family, written without `./` (`include 'inc/header.php'`).
    /// The language looks it up from where the program runs, for which the root stands in, then beside the importing file;
    /// last comes the one file whose path ends so, since a site rarely runs from the root of its repository.
    fn by_written_path(&self, source: &str, importer: &Importer) -> Option<FileId> {
        let (own, written) = (posix::extname(importer.path), posix::extname(source));
        let run = self.run;
        let of_family =
            || importer.family.is_some() && (extension_family(source, run) == importer.family || is_fragment_extension(importer.family, written, run));
        if own.is_empty() || written.is_empty() || !(source.ends_with(own) || of_family()) {
            return None;
        }
        let path = posix::normalize(source);
        let beside = || self.get(&posix::join(posix::dirname(importer.path), source));
        if let Some(file) = self.get(&path).or_else(beside) {
            return Some(file);
        }
        if !source.contains('/') || source.starts_with("../") {
            return None;
        }
        // The ending is part of the name: `league/club.h` is the header and not the `club.c` that shares its stem.
        let without_ending = || &path[..offset_of(&path, units(&path) - units(written)).unwrap_or(path.len())];
        self.unique_path_ending(&path).file().or_else(|| self.unique_suffix_match(without_ending()).file())
    }

    /// A dotted module or type. `None` where the dots decide nothing.
    fn by_dotted_name(&self, source: &str, importer: &mut Importer) -> Option<Option<FileId>> {
        // A type of a declared package is in the file that declares it, whatever folder holds that.
        if let Some(declaring) = self.declared_package_target(source, importer.file) {
            return Some(Some(declaring));
        }
        let mut spelled = LookupSet::new();
        source.split('.').for_each(|part| {
            spelled.insert(folder_key(part));
        });
        importer.spelled = Some(spelled);
        if let Some(file) = self.try_match(&source.replace('.', "/"), importer) {
            return Some(Some(file));
        }

        // The last part, among the files of that name the one whose path spells most of the package. One in no folder named
        // like its package while such a folder exists is a namesake of another package: the type lies in a file of its own
        // package that has another name.
        let mut package: Vec<&str> = source.split('.').collect();
        let name = package.pop().unwrap_or("");
        // A language with import rules of its own: only a file whose folders spell the whole package is that module.
        if has_own_import_rules(importer.file, self.run) {
            return Some(self.packaged_candidate(&package, name, importer, true).file());
        }
        let last = match self.packaged_candidate(&package, name, importer, false) {
            Found::None => self.try_match(name, importer),
            found => found.file(),
        };
        if last.is_some() {
            return Some(last);
        }

        // A module named in camel case lies in a file named in snake case: `League.Stats.QueryRunner` in
        // `league/stats/query_runner`.
        if !js_regex!(r"[a-z][A-Z]").test(source) {
            return None;
        }
        let snake: Vec<String> = source.split('.').map(snake_case).collect();
        let parts: Vec<&str> = snake.iter().map(String::as_str).collect();
        self.by_longest_end(&parts).or_else(|| self.try_match(parts[parts.len() - 1], importer).map(Some))
    }

    /// A `::` path: the file at the path it spells, else by its longest end that one file has (`league_crud::site::read`
    /// is `…/site/read`, the first name being that of a package), and by the last name alone only where one file bears it.
    fn by_colon_path(&self, source: &str, importer: &Importer) -> Option<FileId> {
        if let Some(file) = self.try_match(&source.replace("::", "/"), importer) {
            return Some(file);
        }
        let parts: Vec<&str> = source.split("::").filter(|part| !matches!(*part, "" | "crate" | "self" | "super")).collect();
        if let Some(answer) = self.by_longest_end(&parts) {
            return answer;
        }
        let last = parts.last()?;
        match self.by_stem(&last.to_lowercase()) {
            [] => self.try_match(last, importer),
            [file] => Some(*file),
            _ => None,
        }
    }

    /// The answer of the longest end of `parts`, of two parts or more, that some file's path has.
    fn by_longest_end(&self, parts: &[&str]) -> Option<Option<FileId>> {
        let from = 0..parts.len().saturating_sub(1);
        from.map(|at| self.unique_suffix_match(&parts[at..].join("/"))).find_map(Found::settled)
    }

    /// The file that the last name of a dotted one names, by the names before it: of the files of the importer's family
    /// with that stem, and the entry files of folders of that name, the one whose folders end with the longest run of the
    /// package's parts, the nearest of equal ones; the only one that bears the name. `Several` where more do, each outside
    /// a folder named like the package's last part, and such a folder exists.
    // port: src/extractors/shared/link-scoring.ts#packagedCandidate@d78d5589e8ad
    fn packaged_candidate(&self, package: &[&str], name: &str, importer: &Importer, whole_package: bool) -> Found {
        let lower = name.to_lowercase();
        let path = |file: FileId| self.run.path(file);
        let entries = self.entries_of(&lower);
        let of_family = |file: &FileId| importer.family.is_none() || self.family(*file).is_none() || self.family(*file) == importer.family;
        let kin: Vec<FileId> = self.by_stem(&lower).iter().chain(entries).copied().filter(of_family).collect();
        // The name as it is written comes first: a generated `Leagueclubs.java` is no `LeagueClubs`.
        let exact: Vec<FileId> = kin.iter().copied().filter(|file| entries.contains(file) || stem_of(path(*file), self.run) == name).collect();
        let candidates = if exact.is_empty() { kin } else { exact };
        // How many of the last parts of the package the folders of a file spell, one folder at times several (`League.Cup/`).
        let spelled = |file: FileId| {
            let mut rest = package;
            for folder in path(file).rsplit('/').skip(if entries.contains(&file) { 2 } else { 1 }) {
                let parts: Vec<&str> = folder.split('.').collect();
                match rest.strip_suffix(parts.as_slice()) {
                    Some(before) => rest = before,
                    _ => break,
                }
            }
            package.len() - rest.len()
        };
        let scored: Vec<(FileId, usize)> = candidates.iter().map(|file| (*file, spelled(*file))).collect();
        let Some(best) = scored.iter().map(|(_, parts)| *parts).max() else { return Found::None };
        if whole_package && best < package.len() {
            return Found::Several;
        }
        if best == 0 {
            return match candidates[..] {
                [file] => Found::One(file),
                _ if self.has_folder_named(package.last().unwrap_or(&"")) => Found::Several,
                _ => Found::None,
            };
        }
        let top: Vec<FileId> = scored.iter().filter(|(_, parts)| *parts == best).map(|(file, _)| *file).collect();
        self.nearest_candidate(&top, importer).map_or(Found::None, Found::One)
    }

    /// Of the candidates the nearest to the importing file. Below its folder: for a dotted import the one
    /// in most of the folders that the import spells, then the file itself, whose name the import is, then the one fewest
    /// folders down; for an import of one name the folder named after the importing file breaks a tie. Every other choice is
    /// the longest path in common, which the folder of the importing file alone decides.
    // port: src/extractors/shared/link-scoring.ts#nearestCandidate@328b6cf9f63e
    fn nearest_candidate(&self, candidates: &[FileId], importer: &Importer) -> Option<FileId> {
        let path = |file: FileId| self.run.path(file);
        let folder = &importer.path[..importer.path.rfind('/').map_or(0, |at| at + 1)];
        let under: Vec<FileId> = candidates.iter().copied().filter(|file| path(*file).starts_with(folder)).collect();
        if under.len() < 2 {
            return pick_by_path_affinity(candidates, path, importer.path);
        }
        let folders_of = |file: FileId| path(file)[folder.len()..].rsplit('/').skip(1);
        let meant = |file: FileId| importer.spelled.as_ref().map_or(0, |spelled| folders_of(file).filter(|name| spelled.contains(&folder_key(name))).count());
        let away = |file: FileId| if importer.may_name_itself && file == importer.file { 0 } else { folders_of(file).count() + 1 };
        let near = lowest(&lowest(&under, |file| std::cmp::Reverse(meant(file))), away);
        if near.len() == 1 || importer.spelled.is_some() {
            return near.first().copied();
        }
        let owner = |file: FileId| folders_of(file).last();
        // Where no file beside the importing one owns one of the folders, every file of the folder gets this answer.
        if near.iter().any(|file| owner(*file).is_some_and(|owner| self.get(&[folder, owner].concat()).is_some())) {
            importer.name_decided.set(true);
        }
        let own = stem_of(importer.path, self.run);
        near.iter().find(|file| owner(**file) == Some(own)).or(near.first()).copied()
    }

    /// The one file whose path without its source ending is `suffix` or ends with it as whole names, or with
    /// `<suffix>/mod`. The case makes no difference.
    // port: src/extractors/shared/link-scoring.ts#uniqueSuffixMatch@58f565d715e0
    fn unique_suffix_match(&self, suffix: &str) -> Found {
        let lower = suffix.to_lowercase();
        let stem = &lower[lower.rfind('/').map_or(0, |at| at + 1)..];
        let ends_so = |path: &str| path.strip_suffix(lower.as_str()).is_some_and(|before| before.ends_with('/'));
        unique_of(self.by_stem(stem).iter().chain(self.by_stem("mod")).copied(), |file| {
            let path = self.lower_stripped(file);
            path == lower || ends_so(path) || path.strip_suffix("/mod").is_some_and(ends_so)
        })
    }

    /// The one file whose path is `name` or ends with it as whole names, the ending as it is written.
    // port: src/extractors/shared/link-scoring.ts#uniquePathEnding@de268c189292
    fn unique_path_ending(&self, name: &str) -> Found {
        let lower = name.to_lowercase();
        unique_of(self.by_stem(stem_of(&lower, self.run)).iter().copied(), |file| {
            let path = self.run.path(file).to_lowercase();
            path.strip_suffix(lower.as_str()).is_some_and(|before| before.is_empty() || before.ends_with('/'))
        })
    }

    /// The file of a path as an import may write it: with its ending, with the one of the compiled script, without any, as
    /// a folder with an entry file; a path of one name is also looked up among the names of all files. An ending that the
    /// path leaves open is one of the importer's own family.
    // port: src/extractors/shared/link-scoring.ts#tryMatch@f685d32c54d2
    fn try_match(&self, candidate: &str, importer: &Importer) -> Option<FileId> {
        let own = importer.family;
        let answering = |name: &str| {
            let file = self.get(name)?;
            let kin = own.is_none() || self.run.path(file) == candidate || self.family(file).is_none() || self.family(file) == own;
            kin.then_some(file)
        };
        if let Some(file) = answering(candidate) {
            return Some(file);
        }
        // `./router.js` names what the compiled module will be, on disk is `router.ts`: the source answers to its path
        // without the ending. No other ending is taken off, `./router.css` is no `router.ts`.
        let compiled = cut(candidate, compiled_extension());
        if compiled.len() < candidate.len() {
            if let Some(file) = answering(compiled) {
                return Some(file);
            }
        }
        let mut name = candidate.to_string();
        for ending in self.run.shared().match_extensions.iter().copied().chain(["/index", "/__init__"]) {
            name.truncate(candidate.len());
            name.push_str(ending);
            if let Some(file) = answering(&name) {
                return Some(file);
            }
        }
        if candidate.contains('/') {
            return None;
        }
        let of_family = |file: &FileId| own.is_none() || self.family(*file) == own;
        let same_family: Vec<FileId> = self.by_stem(&candidate.to_lowercase()).iter().copied().filter(of_family).collect();
        // The sub-project of the importing file comes first, whatever lies nearer.
        let project = self.project(importer.file);
        let same_project: Vec<FileId> = same_family.iter().copied().filter(|file| project.is_some() && self.project(*file) == project).collect();
        let candidates = if same_project.is_empty() { same_family } else { same_project };
        self.nearest_candidate(&candidates, importer)
    }
}

impl Source {
    fn answer(&self, scope: usize, may_name_itself: bool, importing: FileId) -> Option<Option<FileId>> {
        if !may_name_itself {
            if let Some(answer) = self.by_scope.get(&scope)? {
                return Some(*answer);
            }
        }
        self.by_file.get(&importing).copied()
    }
}

/// The one candidate that `test` accepts.
// port: src/extractors/shared/link-scoring.ts#uniqueOf@e5b32466ef44
fn unique_of(candidates: impl Iterator<Item = FileId>, test: impl Fn(FileId) -> bool) -> Found {
    let mut found = Found::None;
    for file in candidates.filter(|file| test(*file)) {
        match found {
            Found::One(known) if known != file => return Found::Several,
            _ => found = Found::One(file),
        }
    }
    found
}

/// The items with the lowest value of `measure`, in their order.
// port: src/extractors/shared/link-scoring.ts#lowest@b9723bac08c0
fn lowest<K: Ord>(items: &[FileId], measure: impl Fn(FileId) -> K) -> Vec<FileId> {
    let least = items.iter().map(|item| measure(*item)).min();
    items.iter().copied().filter(|item| Some(measure(*item)) == least).collect()
}

/// A name without its case and what separates its words: `League.KickOff` spells `kick-off/` and `kick_off.ex`.
// port: src/extractors/shared/link-scoring.ts#folderKey@4639bd4ec7d7
fn folder_key(name: &str) -> String {
    name.replace(['-', '_'], "").to_lowercase()
}

/// `QueryRunner` → `query_runner`, `HTTPClient` → `http_client`.
// port: src/extractors/shared/link-scoring.ts#snakeCase@ae53392cfe73
fn snake_case(name: &str) -> String {
    let words = js_regex!(r"([a-z0-9])([A-Z])", "g").replace(name, "$1_$2");
    js_regex!(r"([A-Z]+)([A-Z][a-z])", "g").replace(words.as_str(), "$1_$2").to_lowercase()
}
