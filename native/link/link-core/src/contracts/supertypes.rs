//! The class that a supertype means by the path it is written with (`src/core/written-supertypes.ts`).

use super::Cache;
use crate::context::Told;
use crate::imports::bindings::is_wildcard_import;
use crate::languages::same_type_space;
use crate::lookup::evidence::{declared_package_at, package_at};
use crate::name_set::NameSet;
use crate::tables::bare_supertype_name;
use crate::{Cx, Res};
use link_api::{Cached, NumberTable, PerFile, Text};
use link_shared::is_external_import_source;
use model::{said, trim, ClassInfo, FileAnalysis, FileId, Id, ImportInfo, ManifestFacts};
use std::cell::OnceCell;
use std::cmp::Reverse;
use std::rc::Rc;

/// `WrittenSupertypes`. What it is made of is found when it is first asked for and kept in [`Known`].
#[derive(Default)]
pub struct WrittenSupertypes {}

pub(crate) fn written_supertypes(_cx: Cx) -> Res<WrittenSupertypes> {
    Ok(WrittenSupertypes {})
}

/// The supertype as the text writes it, by the class, or by the file where no class is known.
type Asked = (FileId, Option<Id<ClassInfo>>, Text);

/// What the supertypes have asked so far.
pub(super) struct Known {
    answers: Cached<Asked, Told<FileId>>,
    /// The files that declare a class of the name, all of them.
    files: OnceCell<NumberTable<Text, Vec<FileId>>>,
    aliases: OnceCell<NameSet>,
    /// The names of the directories and, without their endings, of the files.
    modules: OnceCell<NameSet>,
    places: PerFile<Places>,
    paths: Cached<Text, Rc<Paths>>,
}

impl Known {
    pub(super) fn new(files: usize) -> Self {
        Known {
            answers: Cached::default(),
            files: OnceCell::new(),
            aliases: OnceCell::new(),
            modules: OnceCell::new(),
            places: PerFile::new(files),
            paths: Cached::default(),
        }
    }
}

/// Where the classes of a file are declared, from the first line on.
struct Places {
    by_name: NumberTable<Text, Vec<Place>>,
    /// The path of each class, in the order of the file.
    of_class: Vec<Text>,
}

/// Where a class is declared.
struct Place {
    class: Id<ClassInfo>,
    /// Its package or, where another class holds it, the path of that one (`com.example.league.Club` for its `Kit`). Empty
    /// where the file states no package.
    path: Text,
    nested: bool,
}

/// By the path, the files that declare a class of one name at it, and whether another class holds it there.
type Paths = NumberTable<Text, Vec<(FileId, bool)>>;

// port: src/core/written-supertypes.ts#placesIn@4d0171dae924
fn places_in(cx: Cx, file: &FileAnalysis) -> Places {
    let run = cx.run;
    let classes = file.classes.of(run.model());
    let ids: Vec<Id<ClassInfo>> = file.classes.ids().collect();
    let mut order: Vec<usize> = (0..classes.len()).collect();
    order.sort_by_key(|at| (classes[*at].line, Reverse(classes[*at].end_line)));
    let mut places = Places { by_name: NumberTable::default(), of_class: vec![Text::EMPTY; classes.len()] };
    let mut open: Vec<&ClassInfo> = Vec::new();
    for at in order {
        let class = &classes[at];
        let range = (class.line, class.end_line);
        // Two classes of one range hold neither the other.
        while open.last().is_some_and(|last| last.end_line < class.line || (last.line, last.end_line) == range) {
            open.pop();
        }
        let name = run.class_name(class);
        let around = open.iter().filter(|holder| class.end_line <= holder.end_line).map(|holder| run.class_name(holder));
        let holders: Vec<Text> = around.filter(|holder| *holder != name).collect();
        open.push(class);
        let path = match declared_package_at(run, file, || Some(class.line)) {
            "" => Text::EMPTY,
            package => run.texts.keep(&holders.iter().fold(package.to_string(), |path, holder| path + "." + run.texts.get(*holder))),
        };
        places.of_class[at] = path;
        let place = Place { class: ids[at], path, nested: !holders.is_empty() };
        match places.by_name.get_mut(name) {
            Some(known) => known.push(place),
            None => places.by_name.set(name, vec![place]),
        }
    }
    places
}

impl WrittenSupertypes {
    /// The file of the supertype `written` in the header of a class of the file, or in the file where no class is known
    /// (`fileOf`). [`Told::Nothing`]: no class of the project, whatever class of it shares the last name.
    /// [`Told::Unsaid`]: the path decides nothing and the rules of the bare name stand: it is written bare, through a class
    /// (`Club.Kit`), an alias or a module, or beside a namesake whose file states no package.
    // port: src/core/written-supertypes.ts#createWrittenSupertypes@5b8bd79c007c
    pub fn file_of(&self, cx: Cx, from: FileId, class: Option<Id<ClassInfo>>, written: &str) -> Res<Told<FileId>> {
        let model = cx.run.model();
        if !written.contains('.') && class.is_none_or(|class| class.of(model).supertype_paths(model).is_none()) {
            return Ok(Told::Unsaid);
        }
        let Cache { supertypes: known, .. } = &cx.caches.contracts;
        let header = Header { cx, known, from: cx.run.analysis(from), class };
        known.answers.get_or_try((from, class, cx.run.texts.keep(written)), || header.meant(written))
    }
}

/// Where a supertype is written.
#[derive(Clone, Copy)]
struct Header<'r, 'm> {
    cx: Cx<'r, 'm>,
    known: &'r Known,
    from: &'m FileAnalysis,
    class: Option<Id<ClassInfo>>,
}

impl<'r, 'm> Header<'r, 'm> {
    fn meant(self, written: &str) -> Res<Told<FileId>> {
        let Header { cx, from, .. } = self;
        let (run, model) = (cx.run, cx.run.model());
        let leaf = run.texts.keep(bare_supertype_name(written));
        let facts = run.facts_for(from.language);
        let class = self.class.map(|class| class.of(model));
        if let Some(stated) = class.and_then(|class| cx.own_value(class.supertype_paths(model), leaf)) {
            return self.at_stated_path(leaf, run.texts.get(stated), facts);
        }
        if !written.contains('.') {
            return Ok(Told::Unsaid);
        }
        let Some(path) = path_of(written) else { return Ok(Told::Unsaid) };
        let (Some((head, _)), Some((qualifier, _))) = (path.split_once('.'), path.rsplit_once('.')) else { return Ok(Told::Unsaid) };
        // `Cup.Kits.Shirt`: the names between its first and its last, with the dot before them.
        let between = &qualifier[head.len()..];
        let paths = self.paths_of(leaf);
        let head = run.texts.keep(head);
        // An import binds the head to a package, or a class, of its own path: `import com.example.league` (`league.Club`),
        // `{league => cup}` (`cup.Club`), `using Cup = Example.League` (`Cup.Club`).
        let binding = |import: &'m ImportInfo| {
            let alias = cx.own_value(import.aliases(model), head);
            (alias.is_some() || run.specifiers(import).has(head)).then_some((import, alias.unwrap_or(head)))
        };
        let bindings: Vec<(&ImportInfo, Text)> = from.imports.of(model).iter().filter_map(binding).collect();
        for (import, real) in &bindings {
            let source = run.text(import.source);
            let mut hits = self.declared_at(&paths, &format!("{source}{between}"), false);
            for file in self.declared_at(&paths, &format!("{source}.{}{between}", run.texts.get(*real)), false) {
                add(&mut hits, file);
            }
            if !hits.is_empty() {
                return self.pick(leaf, &hits);
            }
        }
        let nested_lookup = facts.is_some_and(|facts| facts.nested_package_lookup == Some(true));
        if let Some(hits) = self.around(&paths, qualifier, nested_lookup) {
            return self.pick(leaf, &hits);
        }
        let whole = self.declared_at(&paths, qualifier, false);
        if !whole.is_empty() {
            return self.pick(leaf, &whole);
        }
        // A class of a package imported whole (`import com.example.league.*`); two packages that hold one decide nothing.
        if bindings.is_empty() {
            let mut wide: Vec<Text> = Vec::new();
            for import in from.imports.of(model).iter().filter(|import| is_wildcard_import(run, import)) {
                add(&mut wide, import.source.into());
            }
            let found = wide.iter().map(|source| self.declared_at(&paths, &format!("{}.{qualifier}", run.texts.get(*source)), true));
            let mut found = found.filter(|hits| !hits.is_empty());
            if let (Some(hits), None) = (found.next(), found.next()) {
                return self.pick(leaf, &hits);
            }
        }
        self.beside_the_project(&paths, (head, qualifier), &bindings, facts)
    }

    /// Where no class of the project stands at the path: whether that shows that none is meant.
    fn beside_the_project(
        self,
        paths: &Paths,
        (head, qualifier): (Text, &str),
        bindings: &[(&ImportInfo, Text)],
        facts: Option<&ManifestFacts>,
    ) -> Res<Told<FileId>> {
        let run = self.cx.run;
        let in_space = paths.rows().iter().filter(|(_, at)| at.iter().any(|(file, _)| self.in_space(*file)));
        let spaced: Vec<&str> = in_space.map(|(path, _)| run.texts.get(*path)).collect();
        if spaced.is_empty() {
            return Ok(Told::Unsaid);
        }
        // The import of a library holds the class (`Panel.Factory` of an imported `Panel`), unless the project declares the
        // class that is imported.
        let mut outside = !bindings.is_empty();
        for (import, real) in bindings {
            outside = outside && self.leads_outside(import, *real, facts)?;
        }
        if outside {
            return Ok(Told::Nothing);
        }
        // A class or an alias leads the path: no package of that spelling is meant.
        let is_alias = |name: Text| self.aliases().contains(name);
        let is_class = |name: Text| self.files_of(name).iter().any(|file| self.in_space(*file));
        let leads = || match bindings {
            [] => is_class(head),
            _ => bindings.iter().any(|(import, real)| self.imports_class(import, *real)),
        };
        if is_alias(head)
            || bindings.iter().any(|(_, real)| is_alias(*real))
            || qualifier.split('.').skip(1).any(|name| run.texts.find(name).is_some_and(is_class))
            || leads()
        {
            return Ok(Told::Unsaid);
        }
        // A package written relative to one that encloses it, where the imports of the language name packages (`league.Club`).
        if bindings.is_empty() {
            let end = format!(".{qualifier}");
            let mut relative: Vec<FileId> = Vec::new();
            for path in spaced.iter().filter(|path| path.ends_with(&end)) {
                self.declared_at(paths, path, false).into_iter().for_each(|file| add(&mut relative, file));
            }
            match relative[..] {
                [] => {}
                [only] => return Ok(Told::Is(only)),
                _ => return Ok(Told::Unsaid),
            }
        }
        // Every namesake says where it is, and none is where the path leads, at an end of it that a build may have
        // shortened, or around or below what an import of the head names.
        let sources = bindings.iter().map(|(import, real)| (run.text(import.source), run.texts.get(*real)));
        let mut meant: Vec<String> = sources.flat_map(|(source, real)| [source.to_string(), format!("{source}.{real}")]).collect();
        if bindings.is_empty() {
            meant.push(qualifier.to_string());
        }
        let is_near = |path: &str, meant: &String| {
            let imported = || format!(".{path}.").contains(&format!(".{meant}.")) || meant.starts_with(&format!("{path}."));
            meant.ends_with(&format!(".{path}")) || !bindings.is_empty() && imported()
        };
        let apart = |path: &&str| !path.is_empty() && !meant.iter().any(|meant| is_near(path, meant));
        Ok(if spaced.iter().all(apart) { Told::Nothing } else { Told::Unsaid })
    }

    /// The class at the path that the file states for a supertype.
    fn at_stated_path(self, leaf: Text, path: &str, facts: Option<&ManifestFacts>) -> Res<Told<FileId>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let evidence = facts.and_then(|facts| facts.class_names_by_evidence);
        let Some(separator) = said(evidence.map(|evidence| evidence.of(model).separator)) else { return Ok(Told::Unsaid) };
        let files: Vec<FileId> = self.files_of(leaf).iter().copied().filter(|file| self.in_space(*file)).collect();
        if files.is_empty() {
            return Ok(Told::Unsaid);
        }
        let line = self.class.map_or(0, |class| class.of(model).line);
        let named = self.cx.files_by_type_path(self.from.file_path, run.text(separator), path, &files, line)?;
        if named.is_empty() {
            return Ok(Told::Nothing);
        }
        self.pick(leaf, &named)
    }

    /// The files at the path read from the scope of the file. A class of it may lead the path (`Club.Kit`): one that a class
    /// around the heir holds, the innermost first, then one of its own package. Where a namespace is looked up from the
    /// inside out, each enclosing one is searched the same way (`Cup.Club` in `League.Home` is `League.Home.Cup.Club` before
    /// `League.Cup.Club`).
    fn around(self, paths: &Paths, qualifier: &str, nested_lookup: bool) -> Option<Vec<FileId>> {
        let Header { cx, from, .. } = self;
        let own = package_at(cx.run, from, self.class.map(|class| class.of(cx.run.model()).line));
        let place = self.class.and_then(|class| from.classes.ids().position(|other| other == class));
        let heir = place.map_or("", |place| cx.run.texts.get(self.places(from.file_path).of_class[place]));
        let mut scope = if heir.is_empty() { own } else { heir };
        let units = |text: &str| text.encode_utf16().count();
        while !scope.is_empty() {
            if units(scope) <= units(own) && scope != own && !nested_lookup {
                break;
            }
            let hits = self.declared_at(paths, &format!("{scope}.{qualifier}"), !nested_lookup);
            if !hits.is_empty() {
                return Some(hits);
            }
            scope = scope.rfind('.').map_or("", |end| &scope[..end]);
        }
        None
    }

    /// The one that is meant of files that all declare the class at the path that is written: in the sub-project of the file,
    /// the closest; the parts of one type stand as one. [`Told::Nothing`] for a tie.
    fn pick(self, leaf: Text, files: &[FileId]) -> Res<Told<FileId>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let own: Vec<FileId> = files.iter().copied().filter(|file| run.analysis(*file).project_id == self.from.project_id).collect();
        let pool = if own.is_empty() { files } else { &own };
        let declared = |file: FileId| {
            let places = self.places(file).by_name.get(leaf)?;
            places.iter().find(|place| place.class.of(model).extension.is_none()).or(places.first()).map(|place| place.class)
        };
        let is_part = |file: &FileId| declared(*file).is_some_and(|class| class.of(model).partial(model).is_some());
        let picked = self.cx.pick_declared(pool, self.from.file_path, &declared, None)?;
        let first_part = || pool.first().copied().filter(|_| pool.iter().all(is_part));
        Ok(picked.or_else(first_part).map_or(Told::Nothing, Told::Is))
    }

    /// The files whose class of the name stands at the path; `nested_only` leaves those in which another class holds it.
    fn declared_at(self, paths: &Paths, path: &str, nested_only: bool) -> Vec<FileId> {
        let at = self.cx.run.texts.find(path).and_then(|path| paths.get(path));
        let mut files = Vec::new();
        for (file, _) in at.into_iter().flatten().filter(|(file, nested)| (*nested || !nested_only) && self.in_space(*file)) {
            add(&mut files, *file);
        }
        files
    }

    /// Whether what the import binds lies outside of the project. Where a name reaches a file through its imports alone, a
    /// well-known prefix (`requests`, the `context` of another language) is no proof beside a module of the project that has
    /// that name.
    fn leads_outside(self, import: &ImportInfo, real: Text, facts: Option<&ManifestFacts>) -> Res<bool> {
        let Header { cx, from, .. } = self;
        let source = cx.run.text(import.source);
        if facts.is_none_or(|facts| facts.imports_bind_names.is_none()) {
            let has_file = |path: &str| cx.run.file(path).is_some();
            return Ok(is_external_import_source(from.file_path, source, &has_file, cx.run)? && !self.imports_class(import, real));
        }
        if !cx.tables.name_scope.library.binds(cx, from.file_path, import.source.into(), real)? {
            return Ok(false);
        }
        let third_party = cx.tables.outside_packages.as_ref().map_or(Ok(false), |packages| packages.names(cx, source, from.language))?;
        Ok(third_party || !self.is_module(source))
    }

    /// Whether the project declares the class that the import names by its path.
    fn imports_class(self, import: &ImportInfo, real: Text) -> bool {
        let texts = &self.cx.run.texts;
        let package = self.cx.run.text(import.source).strip_suffix(texts.get(real)).and_then(|package| package.strip_suffix('.'));
        let Some(package) = package.and_then(|package| texts.find(package)) else { return false };
        self.paths_of(real).get(package).is_some_and(|at| at.iter().any(|(file, nested)| !nested && self.in_space(*file)))
    }

    /// Whether a directory or a file of the project has the name that an import begins with (`context`, the `clubs` of
    /// `@stadium/clubs`).
    fn is_module(self, source: &str) -> bool {
        let in_scope = |scope: &str| !scope.is_empty() && scope.chars().all(|c| is_word(c) || matches!(c, '.' | '-'));
        let scoped = source.strip_prefix('@').and_then(|source| source.split_once('/')).filter(|(scope, _)| in_scope(scope));
        let source = scoped.map_or(source, |(_, name)| name);
        let name = &source[..source.find(|c| !is_word(c) && c != '-').unwrap_or(source.len())];
        name.starts_with(is_word) && self.cx.run.texts.find(name).is_some_and(|name| self.modules().contains(name))
    }

    fn in_space(self, file: FileId) -> bool {
        same_type_space(self.cx.run, self.from.file_path, file)
    }

    fn places(self, file: FileId) -> &'r Places {
        self.known.places.of(file, || places_in(self.cx, self.cx.run.analysis(file)))
    }

    fn files_of(self, name: Text) -> &'r [FileId] {
        let run = self.cx.run;
        let files = self.known.files.get_or_init(|| {
            let mut files: NumberTable<Text, Vec<FileId>> = NumberTable::default();
            for file in run.files() {
                for class in file.classes.of(run.model()) {
                    let name = run.class_name(class);
                    match files.get_mut(name) {
                        Some(known) => {
                            if known.last() != Some(&file.file_path) {
                                known.push(file.file_path);
                            }
                        }
                        None => files.set(name, vec![file.file_path]),
                    }
                }
            }
            files
        });
        files.get(name).map_or(&[], Vec::as_slice)
    }

    fn paths_of(self, name: Text) -> Rc<Paths> {
        self.known.paths.get_or(name, || {
            let mut paths = Paths::default();
            for file in self.files_of(name) {
                for Place { path, nested, .. } in self.places(*file).by_name.get(name).into_iter().flatten() {
                    match paths.get_mut(*path) {
                        Some(at) => at.push((*file, *nested)),
                        None => paths.set(*path, vec![(*file, *nested)]),
                    }
                }
            }
            Rc::new(paths)
        })
    }

    fn aliases(self) -> &'r NameSet {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of_file = |file: &'m FileAnalysis| file.type_aliases(model).unwrap_or_default().of(model).iter().map(|alias| Text::from(alias.name));
        self.known.aliases.get_or_init(|| run.files().iter().flat_map(of_file).collect())
    }

    fn modules(self) -> &'r NameSet {
        let run = self.cx.run;
        let without_ending = |part: &str| {
            let ending = part.char_indices().skip(1).find(|(_, c)| *c == '.');
            run.texts.keep(ending.map_or(part, |(at, _)| &part[..at]))
        };
        self.known.modules.get_or_init(|| run.files().iter().flat_map(|file| run.path(file.file_path).split('/').map(without_ending)).collect())
    }
}

/// Adds what the list does not hold yet.
fn add<T: PartialEq>(list: &mut Vec<T>, one: T) {
    if !list.contains(&one) {
        list.push(one);
    }
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The path of names in a written supertype, two or more, without its arguments and the alias of the global namespace that may
/// lead it (`global::League.Club`).
fn path_of(written: &str) -> Option<&str> {
    let bare = written.find(['<', '[', '(']).map_or(written, |end| &written[..end]);
    let path = trim(bare.rfind("::").map_or(bare, |at| &bare[at + 2..]));
    let is_name = |part: &str| part.starts_with(|c: char| is_word(c) && !c.is_ascii_digit()) && part.chars().all(is_word);
    (path.contains('.') && path.split('.').all(is_name)).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, with_shared, Given};

    /// What each supertype means that the first class of a file writes, or the file where the class is `-`.
    fn meant(stated: &str, files: &[(&str, &str)], asked: &[(&str, &str, &str)]) -> Vec<String> {
        let shared = r#""externalModulePrefixes":["react","requests","@stadium/"]"#;
        with_shared(
            shared,
            Given { language: "java", stated, files, ..Given::default() },
            |_, _| (),
            |cx| {
                let one = |(file, class, written): &(&str, &str, &str)| {
                    let from = cx.file_of(file);
                    let classes = cx.run.analysis(from).classes;
                    let named = classes.ids().find(|id| cx.run.texts.get(cx.run.class_name(id.of(cx.run.model()))) == *class);
                    let ask = || cx.tables.supertypes.file_of(cx, from, named, written);
                    let found = ask();
                    assert_eq!(ask(), found, "an answer that is kept");
                    match found.unwrap() {
                        Told::Is(file) => cx.run.path(file).to_string(),
                        Told::Nothing => "nothing".to_string(),
                        Told::Unsaid => "unsaid".to_string(),
                    }
                };
                asked.iter().map(one).collect()
            },
        )
    }

    const LEAGUE: &str = r#""packageName":"com.example.league","classes":[{"name":"Club","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3},{"name":"Scarf","line":11,"endLine":12}]"#;
    const HOME: &str = r#""packageName":"com.example.home","classes":[{"name":"Club","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3},{"name":"Derby","line":4,"endLine":5}]"#;

    #[test]
    fn a_path_that_is_written_whole_names_the_package_or_the_class_around() {
        let files = [("league/Club.java", LEAGUE), ("home/Club.java", HOME)];
        let asked = [
            ("home/Club.java", "Derby", "com.example.league.Club"),
            ("home/Club.java", "Derby", "com.example.league.Club<A.B>"),
            ("home/Club.java", "Derby", " global::com.example.league.Club "),
            ("home/Club.java", "Derby", "com.example.league.Club.Kit"),
            ("home/Club.java", "Derby", "org.vendor.Club"),
            ("home/Club.java", "Derby", "Club"),
            ("home/Club.java", "Derby", "com.example.Stadium"),
            ("home/Club.java", "Derby", "com..Club"),
            ("home/Club.java", "Derby", "com.1st.Club"),
            ("home/Club.java", "-", "com.example.league.Club"),
        ];
        let found = [
            "league/Club.java",
            "league/Club.java",
            "league/Club.java",
            "league/Club.java",
            "nothing",
            "unsaid",
            "unsaid",
            "unsaid",
            "unsaid",
            "league/Club.java",
        ];
        assert_eq!(meant("", &files, &asked), found);
    }

    #[test]
    fn a_class_in_scope_leads_the_path() {
        let files = [("league/Club.java", LEAGUE), ("home/Club.java", HOME)];
        let asked = [("league/Club.java", "Scarf", "Club.Kit"), ("home/Club.java", "Derby", "Club.Kit"), ("home/Club.java", "-", "Club.Kit")];
        assert_eq!(meant("", &files, &asked), ["league/Club.java", "home/Club.java", "home/Club.java"]);
        // A package beside the own one is no class in scope: it is read as one that is written relative to a package around.
        let asked = [("home/Club.java", "Scarf", "league.Club"), ("home/Club.java", "Derby", "league.Club")];
        assert_eq!(meant("", &files, &asked), ["league/Club.java"; 2]);
    }

    #[test]
    fn a_namespace_is_looked_up_from_the_inside_out() {
        let club = |package: &str| format!(r#""packageName":"{package}","classes":[{{"name":"Club","line":1,"endLine":2}}]"#);
        let (near, far) = (club("League.Home.Cup"), club("League.Cup"));
        let heir = r#""packageName":"League.Home","classes":[{"name":"Derby","line":1,"endLine":2}]"#;
        let files = [("far.cs", far.as_str()), ("near.cs", near.as_str()), ("heir.cs", heir)];
        let asked = [("heir.cs", "Derby", "Cup.Club")];
        assert_eq!(meant(r#""nestedPackageLookup":true"#, &files, &asked), ["near.cs"]);
        assert_eq!(meant(r#""nestedPackageLookup":true"#, &[files[0], files[2]], &asked), ["far.cs"]);
        assert_eq!(meant("", &files, &asked), ["unsaid"], "two that end so");
    }

    #[test]
    fn an_import_binds_the_head_of_the_path() {
        let heir = |import: &str| format!(r#""packageName":"com.example.cup","imports":[{import}],"classes":[{{"name":"Derby","line":1,"endLine":2}}]"#);
        let asked = |written| [("cup.java", "Derby", written)];
        let with = |import: &str, stated: &str, written: &'static str| {
            let files = [("league/Club.java", LEAGUE), ("home/Club.java", HOME), ("cup.java", &heir(import))];
            meant(stated, &files, &asked(written)).remove(0)
        };
        assert_eq!(with(r#"{"source":"com.example.league","specifiers":["league"]}"#, "", "league.Club"), "league/Club.java");
        assert_eq!(with(r#"{"source":"com.example","specifiers":["league"]}"#, "", "league.Club.Kit"), "league/Club.java");
        assert_eq!(with(r#"{"source":"com.example","specifiers":[],"aliases":{"rivals":"league"}}"#, "", "rivals.Club"), "league/Club.java");
        assert_eq!(with(r#"{"source":"com.example.league","specifiers":[],"isNamespace":true}"#, "", "Club.Kit"), "league/Club.java");
        // The import of a class of the project that holds none of the name.
        assert_eq!(with(r#"{"source":"com.example.league.Scarf","specifiers":["Scarf"]}"#, "", "Scarf.Club"), "unsaid");
        // One that leads near a namesake decides nothing, and one that leads elsewhere shows that none is meant.
        assert_eq!(with(r#"{"source":"com.example.league.tables","specifiers":["tables"]}"#, "", "tables.Club"), "unsaid");
        assert_eq!(with(r#"{"source":"org.vendor.Panel","specifiers":["Panel"]}"#, "", "Panel.Club"), "nothing");
        assert_eq!(with(r#"{"source":"react","specifiers":["React"]}"#, "", "React.Club"), "nothing", "a well-known package");
        assert_eq!(with(r#"{"source":"react","specifiers":["React"]}"#, r#""importsBindNames":{}"#, "React.Club"), "nothing");
    }

    #[test]
    fn an_import_that_binds_names_is_no_library_beside_a_module_of_its_name() {
        let club = r#""classes":[{"name":"Club","line":1,"endLine":2}]"#;
        let heir = |source: &str| format!(r#""imports":[{{"source":"{source}","specifiers":["kit"]}}],"classes":[{{"name":"Derby","line":1,"endLine":2}}]"#);
        let with = |source: &str| {
            let files = [("requests/club.py", club), ("cup.py", &heir(source))];
            meant(r#""importsBindNames":{}"#, &files, &[("cup.py", "Derby", "kit.Club")]).remove(0)
        };
        assert_eq!(
            [with("requests"), with("react"), with("@stadium/requests/deep"), with("@stadium/vendor"), with("whistle")],
            ["unsaid", "nothing", "unsaid", "nothing", "unsaid"]
        );
    }

    #[test]
    fn a_class_or_an_alias_at_the_head_says_nothing_of_a_package() {
        let heir = r#""packageName":"com.example.cup","typeAliases":[{"name":"Rivals","type":"x","line":1}],"classes":[{"name":"Derby","line":1,"endLine":2}]"#;
        let files = [("league/Club.java", LEAGUE), ("cup.java", heir)];
        let asked = [
            ("cup.java", "Derby", "Rivals.Club"),
            ("cup.java", "Derby", "Scarf.Club"),
            ("cup.java", "Derby", "vendor.Scarf.Club"),
            ("cup.java", "Derby", "vendor.Club"),
        ];
        assert_eq!(meant("", &files, &asked), ["unsaid", "unsaid", "unsaid", "nothing"]);
        let bare = r#""classes":[{"name":"Club","line":1,"endLine":2}]"#;
        let asked = [("cup.java", "Derby", "vendor.Club")];
        assert_eq!(meant("", &[("Club.java", bare), files[0], files[1]], &asked), ["unsaid"], "a namesake that does not say where it is");
    }

    #[test]
    fn a_package_that_is_imported_whole_gives_the_classes_within_its_classes() {
        let wide = |package: &str| format!(r#"{{"source":"com.example.{package}","specifiers":[],"isNamespace":true}}"#);
        let heir = |imports: &str| format!(r#""packageName":"com.example.cup","imports":[{imports}],"classes":[{{"name":"Derby","line":1,"endLine":2}}]"#);
        let with = |imports: &str| {
            let files = [("league/Club.java", LEAGUE), ("home/Club.java", HOME), ("cup.java", &heir(imports))];
            meant("", &files, &[("cup.java", "Derby", "Club.Kit")]).remove(0)
        };
        assert_eq!(
            [with(&wide("home")), with(&format!("{0},{0}", wide("home"))), with(&format!("{},{}", wide("home"), wide("league")))],
            ["home/Club.java", "home/Club.java", "unsaid"]
        );
    }

    #[test]
    fn of_several_at_the_path_the_own_sub_project_and_the_closest_counts() {
        let club =
            |project: &str, more: &str| format!(r#""packageName":"League","projectId":"{project}","classes":[{{"name":"Club","line":1,"endLine":2{more}}}]"#);
        let heir = r#""packageName":"Cup","projectId":"cup","classes":[{"name":"Derby","line":1,"endLine":2}]"#;
        let with = |files: [(&str, &str, &str); 2]| {
            let [first, second] = files.map(|(path, project, more)| (path, club(project, more)));
            let files = [(first.0, first.1.as_str()), (second.0, second.1.as_str()), ("x/cup.cs", heir)];
            meant("", &files, &[("x/cup.cs", "Derby", "League.Club")]).remove(0)
        };
        assert_eq!(with([("a/Club.cs", "away", ""), ("b/Club.cs", "cup", "")]), "b/Club.cs");
        assert_eq!(with([("a/Club.cs", "away", ""), ("x/y/Club.cs", "away", "")]), "x/y/Club.cs");
        assert_eq!(with([("a/Club.cs", "cup", ""), ("b/Club.cs", "cup", "")]), "nothing", "a tie");
        let part = r#","partial":true"#;
        assert_eq!(with([("a/Club.cs", "cup", part), ("b/Club.cs", "cup", part)]), "a/Club.cs", "the parts of one type");
        assert_eq!(with([("a/Club.cs", "cup", part), ("b/Club.cs", "cup", "")]), "nothing");
    }

    #[test]
    fn a_path_that_the_file_states_is_read_with_the_separator_of_the_language() {
        let club = |package: &str| format!(r#""declaredNamespace":"{package}","classes":[{{"name":"Club","line":1,"endLine":2}}]"#);
        let (league, home) = (club("Away\\\\League"), club("Home"));
        let heir =
            |path: &str| format!(r#""declaredNamespace":"Home","classes":[{{"name":"Derby","line":1,"endLine":2,"supertypePaths":{{"Club":"{path}"}}}}]"#);
        let evidence = r#""classNamesByEvidence":{"separator":"\\"}"#;
        let with = |stated: &str, path: &str, written: &'static str| {
            let files = [("league.php", league.as_str()), ("home.php", home.as_str()), ("cup.php", &heir(path))];
            meant(stated, &files, &[("cup.php", "Derby", written)]).remove(0)
        };
        assert_eq!(with(evidence, r"\\Away\\League\\Club", "Club"), "league.php");
        assert_eq!(with(evidence, r"\\Vendor\\Club", "Club"), "nothing");
        assert_eq!(with("", r"\\Away\\League\\Club", "Club"), "unsaid", "a language without a separator");
        assert_eq!(with(evidence, r"\\Away\\League\\Club", "Whistle"), "unsaid", "no path is stated for it");
        assert_eq!(with(evidence, r"\\Away\\League\\Club", "Kits.Club"), "league.php", "the stated path goes first");
    }

    #[test]
    fn the_classes_of_a_file_are_held_by_position() {
        let file = r#""packageName":"League","classes":[{"name":"Kit","line":3,"endLine":4},{"name":"Club","line":1,"endLine":9},{"name":"Club","line":2,"endLine":5},{"name":"Side","line":1,"endLine":9},{"name":"Cup","line":12,"endLine":13}]"#;
        with_run(Given { files: &[("club.cs", file)], ..Given::default() }, |cx| {
            let places = places_in(cx, &cx.run.files()[0]);
            let paths: Vec<_> = places.of_class.iter().map(|path| cx.run.texts.get(*path)).collect();
            // `Side` ends the `Club` of its range, so it holds what stands in both.
            assert_eq!(paths, ["League.Side.Club", "League", "League.Side", "League", "League"]);
            let nested: Vec<_> = places.by_name.get(cx.name("Club")).unwrap().iter().map(|place| place.nested).collect();
            assert_eq!(nested, [false, true], "from the first line on");
        });
        with_run(
            Given { files: &[("club.cs", r#""classes":[{"name":"Club","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3}]"#)], ..Given::default() },
            |cx| {
                let places = places_in(cx, &cx.run.files()[0]);
                assert_eq!(places.of_class, [Text::EMPTY; 2], "no package, no path");
                assert!(places.by_name.get(cx.name("Kit")).unwrap()[0].nested);
            },
        );
    }
}
