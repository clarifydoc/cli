use crate::extension_family;
use crate::written::after_last;
use js_regex::{js_regex, JsRegex};
use link_api::{NotAnswered, Run};
use lookup::{LookupMap, LookupSet};
use model::{FileAnalysis, FileId, Str};
use std::borrow::Cow;
use std::cell::{OnceCell, RefCell};

/// The names that the files of a run answer to: what the path rules look an import up in. A file answers to its path, to
/// its path without the source ending, and as the entry file of a folder (`…/index`) to the folder; where two files answer
/// to one name, `match_extensions` says which. [`FilePathMap::resolve_target`] is what everybody asks.
pub struct FilePathMap<'r, 'm> {
    pub(crate) run: &'r Run<'m>,
    /// The place in `answers` of each name. A place stays where its name came first, whoever answers to it later: files
    /// of one name are tried in that order.
    places: LookupMap<Cow<'m, str>, usize>,
    answers: Vec<FileId>,
    /// The name of each place, for [`FilePathMap::rows`].
    names: Vec<Cow<'m, str>>,
    /// By the name of a file without folders and source ending, in lower case: the files that answer to their own path,
    /// by `match_extensions`.
    by_stem: LookupMap<String, Vec<FileId>>,
    /// By the name of its folder in lower case: the entry files.
    entries: LookupMap<String, Vec<FileId>>,
    /// By the number of a file.
    per_file: Vec<PerFile<'m>>,
    /// The modules that a file declares below itself, by name.
    child_modules: LookupMap<(FileId, &'r str), FileId>,
    /// By family, package and name: the file that declares the type or the function; `None` where several do.
    declared_members: LookupMap<(&'m str, &'m str, &'r str), Option<FileId>>,
    folder_names: OnceCell<LookupSet<&'m str>>,
    pub(crate) resolved: RefCell<crate::resolve_target::Resolved<'m>>,
}

struct PerFile<'m> {
    family: Option<&'m str>,
    /// The path without its source ending; empty for a file that is not held.
    stripped: &'m str,
    /// The path without its source ending, in lower case.
    lower_stripped: OnceCell<String>,
}

// The two patterns are constants of `link-scoring.ts` and not in the plugin table. `link-cases.test.ts` holds them together.

/// `COMPILED_EXTENSION`: finds the ending of a compiled script at the end of a path. The source it was made from has
/// another one.
pub(crate) fn compiled_extension() -> &'static JsRegex {
    js_regex!(r"\.(?:mjs|cjs|jsx|js)$")
}

/// `ALIASED_EXTENSION`: finds an ending that a path behind an alias of the source root (`@/`, `~/`) is written with.
pub(crate) fn aliased_extension() -> &'static JsRegex {
    js_regex!(r"\.(?:[mc]?[jt]sx?|vue|svelte)$")
}

/// `path` up to an ending that `pattern` finds at its end.
pub fn cut<'p>(path: &'p str, pattern: &JsRegex) -> &'p str {
    pattern.exec(path, 0).map_or(path, |found| &path[..found.start()])
}

/// The path without the ending of a source file.
pub(crate) fn strip<'p>(path: &'p str, run: &Run) -> &'p str {
    cut(path, &run.shared().source_extension)
}

/// A file's name without its folders and source ending.
// port: src/extractors/shared/link-scoring.ts#stemOf@a94bb668a7e1
pub(crate) fn stem_of<'p>(file: &'p str, run: &Run) -> &'p str {
    strip(&file[file.rfind('/').map_or(0, |at| at + 1)..], run)
}

/// What two files that answer to one name are compared by: the place of the ending in the list, unknown ones last.
// port: src/extractors/shared/link-scoring.ts#extPriority@34b8a155243a
fn ext_priority(path: &str, run: &Run) -> usize {
    let known = &run.shared().match_extensions;
    let place = path.rfind('.').and_then(|dot| known.iter().position(|ending| **ending == path[dot..]));
    place.unwrap_or(known.len())
}

impl<'r, 'm> FilePathMap<'r, 'm> {
    /// One that no file answers to, for the steps before it is made.
    pub fn empty(run: &'r Run<'m>) -> Self {
        FilePathMap {
            run,
            places: LookupMap::new(),
            answers: Vec::new(),
            names: Vec::new(),
            by_stem: LookupMap::new(),
            entries: LookupMap::new(),
            per_file: Vec::new(),
            child_modules: LookupMap::new(),
            declared_members: LookupMap::new(),
            folder_names: OnceCell::new(),
            resolved: RefCell::default(),
        }
    }

    /// Over all files of the run.
    pub fn new(run: &'r Run<'m>) -> Result<Self, NotAnswered> {
        FilePathMap::over(run, |_| true)
    }

    /// Over the files of the run that `is_held` accepts: an import leads to none of the others.
    // port: src/extractors/shared/link-scoring.ts#buildFilePathMap@e7c9397d8b23
    pub fn over(run: &'r Run<'m>, is_held: impl Fn(&FileAnalysis) -> bool) -> Result<Self, NotAnswered> {
        let mut map = FilePathMap::empty(run);
        for analysis in run.files() {
            let path = run.path(analysis.file_path);
            let holds = is_held(analysis);
            let stripped = if holds { strip(path, run) } else { "" };
            map.per_file.push(PerFile { family: extension_family(path, run), stripped, lower_stripped: OnceCell::new() });
            if !holds {
                continue;
            }
            map.add_declared_members(analysis);
            if let Some(modules_of) = run.ask(analysis.language).child_modules()? {
                for (name, module) in modules_of(analysis.file_path, run.imports_of(analysis.file_path), run) {
                    map.child_modules.insert((analysis.file_path, run.texts.get(name)), module);
                }
            }
            map.add_names(analysis);
        }
        map.add_platform_names(is_held);
        map.index_stems();
        Ok(map)
    }

    fn add_names(&mut self, analysis: &FileAnalysis) {
        let (file, path) = (analysis.file_path, self.run.path(analysis.file_path));
        self.set(Cow::Borrowed(path), file);
        let base = self.per_file[file.index()].stripped;
        self.set_preferring(Cow::Borrowed(base), file);
        if let Some(folder) = base.strip_suffix("/index") {
            self.set_preferring(Cow::Borrowed(folder), file);
        }
        // A partial answers to its name without the prefix as well: the import leaves it out.
        let facts = self.run.facts_for(analysis.language);
        let Some(prefix) = facts.and_then(|facts| facts.partial_prefix).map(|prefix| self.run.text(prefix)) else { return };
        let (folder, name) = base.split_at(base.rfind('/').map_or(0, |at| at + 1));
        let Some(plain) = name.strip_prefix(prefix) else { return };
        self.set_preferring(Cow::Owned([folder, plain].concat()), file);
        if plain == "index" {
            self.set_preferring(Cow::Borrowed(folder.strip_suffix('/').unwrap_or(folder)), file);
        }
    }

    /// A file for one platform (`Lineup.ios`) answers to the plain name where no other file does: of several the one
    /// whose suffix its language lists first.
    fn add_platform_names(&mut self, is_held: impl Fn(&FileAnalysis) -> bool) {
        let mut chosen: LookupMap<&'m str, usize> = LookupMap::new();
        let mut names: Vec<(&'m str, usize, FileId)> = Vec::new();
        for analysis in self.run.files().iter().filter(|file| is_held(file)) {
            let suffixes = self.run.facts_for(analysis.language).and_then(|facts| facts.platform_suffixes);
            let Some(suffixes) = suffixes.map(|suffixes| suffixes.of(self.run.model())) else { continue };
            let base = self.per_file[analysis.file_path.index()].stripped;
            let found = suffixes.iter().enumerate().find_map(|(rank, suffix)| Some((rank, base.strip_suffix(self.run.text(*suffix))?)));
            let Some((rank, plain)) = found.filter(|(_, plain)| !self.places.contains_key(*plain)) else { continue };
            let place = *chosen.entry(plain).or_insert(names.len());
            if place == names.len() {
                names.push((plain, rank, analysis.file_path));
            } else if rank < names[place].1 {
                names[place] = (plain, rank, analysis.file_path);
            }
        }
        for (plain, _, file) in names {
            self.set(Cow::Borrowed(plain), file);
        }
    }

    fn add_declared_members(&mut self, analysis: &FileAnalysis) {
        let (run, model) = (self.run, self.run.model());
        let package = analysis.package_name(model).map_or("", |package| run.text(package));
        if package.is_empty() || run.facts_for(analysis.language).and_then(|facts| facts.imports_declared_packages) != Some(true) {
            return;
        }
        let file = analysis.file_path;
        let family = self.family(file).unwrap_or("");
        let classes = analysis.classes.of(model).iter().map(|class| run.texts.get(run.class_name(class))).map(|name| name.split('.').next().unwrap_or(name));
        let functions = analysis.functions.of(model).iter().map(|function| run.text(function.name));
        for name in classes.chain(functions.filter(|name| !name.contains('.') && !name.starts_with('<'))) {
            let declaring = self.declared_members.entry((family, package, name)).or_insert(Some(file));
            if *declaring != Some(file) {
                *declaring = None;
            }
        }
    }

    // port: src/extractors/shared/link-scoring.ts#getBasenameCandidates@a04096af1719
    fn index_stems(&mut self) {
        let holds_its_path = |(place, file): (usize, FileId)| (self.places.get(self.run.path(file)) == Some(&place)).then_some(file);
        let mut files: Vec<FileId> = self.answers.iter().copied().enumerate().filter_map(holds_its_path).collect();
        // The files of a stem by their endings, those of one ending in the order of the map.
        files.sort_by_cached_key(|file| ext_priority(self.run.path(*file), self.run));
        for file in files {
            let stem = after_last(self.per_file[file.index()].stripped, "/");
            self.by_stem.entry(stem.to_lowercase()).or_default().push(file);
        }
        for stem in ["__init__", "index"] {
            for &file in self.by_stem.get(stem).map_or(&[][..], Vec::as_slice) {
                if let Some(folder) = self.run.path(file).rsplit('/').nth(1) {
                    self.entries.entry(folder.to_lowercase()).or_default().push(file);
                }
            }
        }
    }

    fn set(&mut self, name: Cow<'m, str>, file: FileId) {
        if let Some(place) = self.places.get(&name) {
            self.answers[*place] = file;
            return;
        }
        self.places.insert(name.clone(), self.answers.len());
        self.names.push(name);
        self.answers.push(file);
    }

    /// Of two files that answer to a name the one whose ending comes first in the list, the earlier file of equal ones.
    // port: src/extractors/shared/link-scoring.ts#setPreferring@4bbc42935e9a
    fn set_preferring(&mut self, name: Cow<'m, str>, file: FileId) {
        let priority = |file: FileId| ext_priority(self.run.path(file), self.run);
        if self.get(&name).is_none_or(|known| priority(file) < priority(known)) {
            self.set(name, file);
        }
    }

    /// The file that answers to a name.
    pub fn get(&self, name: &str) -> Option<FileId> {
        self.places.get(name).map(|place| self.answers[*place])
    }

    /// Every name with the file that answers to it, in the order the names came: for who compares the map as a whole.
    pub fn rows(&self) -> impl Iterator<Item = (&str, FileId)> {
        self.names.iter().map(|name| &**name).zip(self.answers.iter().copied())
    }

    pub(crate) fn family(&self, file: FileId) -> Option<&'m str> {
        self.per_file[file.index()].family
    }

    pub(crate) fn lower_stripped(&self, file: FileId) -> &str {
        self.per_file[file.index()].lower_stripped.get_or_init(|| strip(self.run.path(file), self.run).to_lowercase())
    }

    pub(crate) fn project(&self, file: FileId) -> Option<Str> {
        let project = self.run.analysis(file).project_id;
        (!self.run.text(project).is_empty()).then_some(project)
    }

    /// The files of a name in lower case, wherever they lie.
    pub(crate) fn by_stem(&self, stem: &str) -> &[FileId] {
        self.by_stem.get(stem).map_or(&[], Vec::as_slice)
    }

    /// The entry files of the folders of a name in lower case.
    pub(crate) fn entries_of(&self, folder: &str) -> &[FileId] {
        self.entries.get(folder).map_or(&[], Vec::as_slice)
    }

    pub(crate) fn child_module(&self, file: FileId, name: &str) -> Option<FileId> {
        self.child_modules.get(&(file, name)).copied()
    }

    /// The one file that declares the package and the member that `source` names, by the longest package that has a
    /// declaring file: `com.x.Club.Builder` names `Club` in `com.x`.
    // port: src/extractors/shared/link-scoring.ts#declaredPackageTarget@f346f4411305
    pub(crate) fn declared_package_target(&self, source: &str, importing: FileId) -> Option<FileId> {
        if self.declared_members.is_empty() || source.contains('*') {
            return None;
        }
        let family = self.family(importing).unwrap_or("");
        let mut end = source.len();
        for (at, _) in source.rmatch_indices('.') {
            if let Some(declaring) = self.declared_members.get(&(family, &source[..at], &source[at + 1..end])) {
                return *declaring;
            }
            end = at;
        }
        None
    }

    /// Whether some file lies in a folder of the name, at any depth.
    // port: src/extractors/shared/link-scoring.ts#directoryNames@8742afa2cfa2
    pub(crate) fn has_folder_named(&self, name: &str) -> bool {
        let names = self.folder_names.get_or_init(|| {
            let mut names = LookupSet::new();
            for file in self.answers.iter().copied() {
                let path = self.run.path(file);
                if self.get(path) == Some(file) {
                    let folders = path.split('/').rev().skip(1);
                    folders.for_each(|folder| {
                        names.insert(folder);
                    });
                }
            }
            names
        });
        names.contains(name)
    }
}
