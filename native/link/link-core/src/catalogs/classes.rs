//! The class or the definition that a name means in a whole sub-project or in the whole project.

use crate::languages::{family_of, types_span_files};
use crate::tables::{bare_class_name, is_shared, type_decls, ByFamily, LeafEntry, ProjectClass, CLASS_LEVEL};
use crate::{Cx, Res};
use link_api::{NumberMap, NumberTable, Text};
use link_shared::dir_of;
use model::{ClassInfo, ClassInfoKind, FileId};

/// So many files are kept behind a name: with a handful the nearest folder can still tell, and a name that is declared
/// everywhere (`Config`) means none of them.
const MOST_CANDIDATES: usize = 8;

/// The files that declare a class, by the id of the sub-project and the name. The parts of a type in one folder count once
/// where the language splits one across files.
// port: src/core/symbol-linker.ts#buildClassCatalogByProject@b983f0bf012b
pub(crate) fn by_project(cx: Cx) -> Res<NumberTable<(Text, Text), ProjectClass>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut found: NumberTable<(Text, Text), ProjectClass> = NumberTable::default();
    // A file of another language can hold a class of the name in the folder too, so all of them say where they are; nobody
    // asks where no type spans files.
    let some_span = run.files().iter().any(|file| types_span_files(run, file.language));
    let mut folders: NumberMap<(Text, Text, Text), ()> = NumberMap::default();
    for analysis in type_decls(run) {
        let (file, project) = (analysis.file_path, Text::from(analysis.project_id));
        let folder = some_span.then(|| run.texts.keep(dir_of(run.path(file))));
        let spans = types_span_files(run, analysis.language);
        for class in cx.twins(file).classes_by_name(run) {
            let name = run.class_name(&analysis.classes.of(model)[*class as usize]);
            let known_folder = folder.is_some_and(|folder| folders.insert((project, name, folder), ()).is_some());
            match found.get_mut((project, name)) {
                Some(declared) => {
                    declared.count += u32::from(!(spans && known_folder));
                    if declared.files.len() < MOST_CANDIDATES {
                        declared.files.push(file);
                    }
                }
                None => found.set((project, name), ProjectClass { file, count: 1, files: vec![file] }),
            }
        }
    }
    Ok(found)
}

/// The definition that the last part of a name means, with how many there are of it: a call on a receiver that nothing types
/// is linked by the name alone where there is one. A file has a bare name once, so its definitions are counted by the names
/// with their class: `Coach.drill` and `Player.drill` of one file are two. A class that overrides a method of its base in the
/// same file has that method again, and the declaration of the base stands for both.
///
/// The TypeScript makes a second `buildClassAt` for it (`linkFiles`, line 382). Nobody changes the first one, so here it is
/// `tables.class_at`.
// port: src/core/symbol-linker.ts#buildLeafCatalog@8e49d37e1d99
pub(crate) fn leaves(cx: Cx) -> Res<NumberTable<Text, ByFamily<LeafEntry>>> {
    let (run, symbols) = (cx.run, &cx.tables.symbols);
    let mut catalog: NumberTable<Text, ByFamily<LeafEntry>> = NumberTable::default();
    let mut several = symbols.several.rows().chunk_by(|a, b| a.0 .0 == b.0 .0).peekable();
    for rows in symbols.definitions.own.rows().chunk_by(|a, b| a.0 .0 == b.0 .0) {
        let file = rows[0].0 .0;
        // Both tables are filled file by file, and a name that several declare is that of methods the first one has too.
        let several = several.next_if(|names| names[0].0 .0 == file).unwrap_or_default();
        if !is_shared(run, run.analysis(file)) {
            continue;
        }
        let family = family_of(run, run.language_of(file));
        let methods = Methods::of(cx, file, rows);
        let bare = rows.iter().filter(|((_, name), _)| !run.texts.get(*name).contains('.')).map(|((_, name), def)| (*name, Some(*def)));
        for (name, bare) in bare.chain(several.iter().map(|((_, name), ())| (*name, None))) {
            let Some((def, count)) = methods.meant(name, bare) else { continue };
            let entry = LeafEntry { file, def, count };
            match catalog.get_mut(name) {
                None => catalog.set(name, ByFamily { all: entry, families: vec![(family, entry)] }),
                Some(known) => {
                    known.all.count += count;
                    match known.families.iter_mut().find(|(of, _)| *of == family) {
                        Some((_, of_family)) => of_family.count += count,
                        None => known.families.push((family, entry)),
                    }
                }
            }
        }
    }
    Ok(catalog)
}

/// The methods of the classes of one file by their bare names.
struct Methods<'r, 'm> {
    cx: Cx<'r, 'm>,
    file: FileId,
    /// The name of a method and its class, sorted by the number of the name; those of one name in the order of the index.
    rows: Vec<(Text, &'r str)>,
}

impl<'r, 'm> Methods<'r, 'm> {
    fn of(cx: Cx<'r, 'm>, file: FileId, rows: &'r [((FileId, Text), u32)]) -> Self {
        let Cx { run, tables, .. } = cx;
        let mut methods = Methods { cx, file, rows: Vec::new() };
        for ((_, name), def) in rows {
            let written = run.texts.get(*name);
            let Some((class, method)) = written.rsplit_once('.').filter(|(class, _)| !class.is_empty()) else { continue };
            if tables.symbols.made[*def as usize].0.reexport() {
                continue;
            }
            // `Club.self.create` beside `Club.create`: both are of one class, and a receiver that nothing types is a value.
            // port: src/core/symbol-linker.ts#instanceTwinOf@e1a33a38b792
            if class.strip_suffix(CLASS_LEVEL).is_some_and(|class| methods.member(class, method).is_some()) {
                continue;
            }
            methods.rows.push((run.texts.keep(method), class));
        }
        methods.rows.sort_by_key(|(method, _)| method.index());
        methods
    }

    /// The number of the definition that the file has under `class.method`.
    fn member(&self, class: &str, method: &str) -> Option<u32> {
        let name = self.cx.run.texts.find(&format!("{class}.{method}"))?;
        self.cx.tables.symbols.definitions.get(self.file, name).copied()
    }

    /// What the file means by a name and how many definitions of it there are. `bare` is what the index has under the name
    /// alone.
    fn meant(&self, name: Text, bare: Option<u32>) -> Option<(u32, u32)> {
        let Cx { run, tables, .. } = self.cx;
        let written = run.texts.get(name);
        let of_name = &self.rows[self.rows.partition_point(|(method, _)| method.index() < name.index())..];
        let mut roots: Vec<&str> = Vec::new();
        for (_, class) in of_name.iter().take_while(|(method, _)| *method == name) {
            let root = self.root_of(class, written);
            if !roots.contains(&root) {
                roots.push(root);
            }
        }
        let of_root = || roots.first().and_then(|root| self.member(root, written));
        let name_of = |def: u32| tables.symbols.made[def as usize].0.name;
        let first = bare.filter(|bare| name_of(*bare) != name || !self.is_defined_type(name)).or_else(of_root)?;
        let is_member = run.texts.get(name_of(first)).contains('.');
        // One method of one hierarchy stands as the declaration of its root.
        let def = if is_member && roots.len() == 1 { of_root().unwrap_or(first) } else { first };
        // A function or a class of the name is one more.
        let declared = roots.len() + roots.iter().map(|root| self.twins_beside(root, name)).sum::<usize>() + usize::from(!is_member);
        Some((def, declared.max(1) as u32))
    }

    /// Whether the name is that of a type defined over a basic one, a collection or a function: it is converted to and no
    /// member call `x.Name(…)` reaches it, so it is no namesake of a method (`func (r Ref) Kind() Kind`).
    fn is_defined_type(&self, name: Text) -> bool {
        self.class(name).is_some_and(|class| class.kind == Some(ClassInfoKind::Type))
    }

    fn class(&self, name: Text) -> Option<&ClassInfo> {
        self.cx.tables.class_at.get(self.file, name).map(|class| class.of(self.cx.run.model()))
    }

    /// The topmost class up the bases, as far as the file has them, that declares the method: there an overridden one is
    /// declared.
    fn root_of(&self, class: &'r str, method: &str) -> &'r str {
        let run = self.cx.run;
        let base_of = |class: &str| {
            let extends = self.class(run.texts.find(class)?)?.extends?;
            Some(bare_class_name(run.text(extends))).filter(|base| !base.is_empty())
        };
        let (mut root, mut seen) = (class, Vec::new());
        let mut next = base_of(class);
        while let Some(base) = next.filter(|base| *base != class && !seen.contains(base)) {
            seen.push(base);
            if self.member(base, method).is_some() {
                root = base;
            }
            next = base_of(base);
        }
        root
    }

    /// How many classes of the name have the method beside the first, where a function holds one of them: the index has one
    /// symbol for all, and each is one more namesake. Twins that no function holds (a class under `#if` and `#else`) are one
    /// class, and the parts of a class are too.
    fn twins_beside(&self, class: &str, method: Text) -> usize {
        let (run, model, twins) = (self.cx.run, self.cx.run.model(), self.cx.twins(self.file));
        let Some(name) = run.texts.find(class).filter(|name| twins.has(*name)) else { return 0 };
        let classes = run.analysis(self.file).classes.of(model);
        let has_method = |class: &&ClassInfo| class.partial(model).is_none() && class.methods.of(model).iter().any(|of_class| of_class.name == method);
        twins.some_held(run, name).iter().map(|place| &classes[*place as usize]).filter(has_method).count().saturating_sub(1)
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::{class, fields, function, list, with_hooks, with_run, Given};
    use crate::{Building, Cx};
    use link_api::Hooks;

    fn file(path: &str, language: &str, project: &str, holds: &str) -> String {
        format!("{{{}}}", fields(&[&format!(r#""filePath":"{path}","language":"{language}","projectId":"{project}""#), holds]))
    }

    fn with_files(files: &[String], facts: &str, ask: impl FnOnce(Cx)) {
        let loaded = r#"{"go":{},"java":{},"kotlin":{}}"#;
        with_hooks(&format!("[{}]", files.join(",")), ["", "[]"], [facts, loaded], &Hooks::NONE, |run| ask(Building::make(run, &mut ()).cx()));
    }

    fn method(name: &str, line: u32) -> String {
        function(name, [line, line], "")
    }

    /// `name:count`, with the file and the line of the definition, for each family of each name.
    fn leaves(cx: Cx) -> Vec<String> {
        let (run, tables) = (cx.run, cx.tables);
        let entry = |entry: &crate::LeafEntry| format!("{} {}:{}", entry.count, run.path(entry.file), tables.symbols.made[entry.def as usize].0.line);
        let rows = tables.leaf_catalog.rows().iter();
        rows.map(|(name, leaf)| {
            let families: Vec<String> = leaf.families.iter().map(|(family, of)| format!("{} {}", run.texts.get(*family), entry(of))).collect();
            format!("{}: {}; {}", run.texts.get(*name), entry(&leaf.all), families.join(", "))
        })
        .collect()
    }

    /// The entries of the methods and functions of one file, without those of its classes.
    fn of_file(holds: &str, wanted: &[&str]) {
        with_run(Given { files: &[("a.go", holds)], ..Given::default() }, |cx| {
            let is_class = |name: &str| name.starts_with(|c: char| c.is_uppercase());
            let told: Vec<String> = leaves(cx).into_iter().filter(|line| !is_class(line)).map(|line| line.split(';').next().unwrap().to_string()).collect();
            assert_eq!(told, wanted);
        });
    }

    #[test]
    fn a_class_is_counted_in_its_sub_project() {
        let club = |line| class("Club", [line, line], &[], "");
        let mut files: Vec<String> = (0..10).map(|n| file(&format!("{n}/club.java"), "java", "league", &list("classes", &[club(1)]))).collect();
        files.push(file("cup.java", "java", "cup", &list("classes", &[club(1), class("Kit", [3, 4], &[], "")])));
        files.push(file("own.java", "java", "cup", &fields(&[&list("classes", &[club(1)]), r#""localDefinitions":true"#])));
        with_files(&files, "{}", |cx| {
            let of = |project, name| {
                cx.tables.class_by_project.get((cx.name(project), cx.name(name))).map(|class| (class.count, class.files.len(), cx.run.path(class.file)))
            };
            assert_eq!(
                [of("league", "Club"), of("cup", "Club"), of("cup", "Kit")],
                [Some((10, 8, "0/club.java")), Some((1, 1, "cup.java")), Some((1, 1, "cup.java"))]
            );
            assert_eq!((of("league", "Kit"), cx.tables.class_by_project.len()), (None, 3));
        });
    }

    #[test]
    fn the_parts_of_a_type_in_one_folder_count_once() {
        let club = list("classes", &[class("Club", [1, 2], &[], "")]);
        let of = |path, language| file(path, language, "league", &club);
        // The Java class is one more definition wherever it is, and its folder is known from then on.
        let files =
            [of("a/one.go", "go"), of("a/two.go", "go"), of("b/one.go", "go"), of("c/Club.java", "java"), of("c/one.go", "go"), of("c/Club2.java", "java")];
        with_files(&files, r#"{"go":{"has":{},"typesSpanFiles":true}}"#, |cx| {
            let club = &cx.tables.class_by_project.rows()[0].1;
            assert_eq!((club.count, club.files.len()), (4, 6));
        });
    }

    #[test]
    fn a_name_is_counted_for_the_project_and_for_each_family() {
        let mow = |line| list("functions", &[method("mow", line)]);
        let files = [
            file("a.go", "go", "league", &mow(3)),
            file("b.java", "java", "league", &mow(4)),
            file("c.kt", "kotlin", "cup", &mow(5)),
            file("own.go", "go", "cup", &fields(&[&mow(6), r#""localDefinitions":true"#])),
            file("d.go", "go", "cup", &mow(7)),
        ];
        let jvm = r#"{"has":{},"family":"jvm"}"#;
        with_files(&files, &format!(r#"{{"java":{jvm},"kotlin":{jvm}}}"#), |cx| assert_eq!(leaves(cx), ["mow: 4 a.go:3; go 2 a.go:3, jvm 2 b.java:4"]));
    }

    #[test]
    fn each_class_that_declares_a_method_is_one_more() {
        let coach = class("Coach", [1, 9], &[method("drill", 2)], "");
        let player = class("Player", [11, 19], &[method("drill", 12), method("score", 13)], "");
        // The index has no bare `drill`, for two declare it, so it comes last.
        let classes = list("classes", &[coach, player]);
        of_file(&classes, &["score: 1 a.go:13", "drill: 2 a.go:2"]);
        let functions = list("functions", &[method("drill", 30)]);
        of_file(&fields(&[&functions, &classes]), &["drill: 3 a.go:30", "score: 1 a.go:13"]);
    }

    #[test]
    fn an_override_is_the_method_of_the_topmost_base_of_the_file() {
        let zip = class("Zip", [1, 5], &[method("add", 2)], r#""extends":"league.Mid<Kit>""#);
        let mid = class("Mid", [6, 9], &[], r#""extends":"Sink""#);
        let sink = class("Sink", [10, 19], &[method("add", 12)], r#""extends":"Library""#);
        of_file(&list("classes", &[zip.clone(), mid, sink]), &["add: 1 a.go:12"]);
        // Two that extend each other: each has the other above it.
        let around = class("Mid", [6, 9], &[method("add", 7)], r#""extends":"Zip""#);
        of_file(&list("classes", &[class("Zip", [1, 5], &[method("add", 2)], r#""extends":"Mid""#), around]), &["add: 2 a.go:2"]);
        of_file(&list("classes", &[zip]), &["add: 1 a.go:2"]);
    }

    #[test]
    fn a_member_of_the_class_and_one_of_its_value_are_one() {
        let shared = |line: u32| function("create", [line, line], r#""classLevel":true"#);
        of_file(&list("classes", &[class("Club", [1, 9], &[shared(2), method("create", 4)], "")]), &["create: 1 a.go:4"]);
        of_file(&list("classes", &[class("Club", [1, 9], &[shared(2)], "")]), &["create: 1 a.go:2"]);
    }

    #[test]
    fn a_type_that_a_value_is_converted_to_is_no_method() {
        let kind = |of: &str| class("Kind", [20, 20], &[], of);
        let club = class("Club", [1, 9], &[method("Kind", 2)], "");
        let told = |classes: &[String]| {
            let mut told = Vec::new();
            with_run(Given { files: &[("a.go", &list("classes", classes))], ..Given::default() }, |cx| {
                told.extend(leaves(cx).into_iter().filter(|line| line.starts_with("Kind")).map(|line| line.split(';').next().unwrap().to_string()));
            });
            told
        };
        assert_eq!(told(&[kind(r#""kind":"type""#), club.clone()]), ["Kind: 1 a.go:2"]);
        assert_eq!(told(&[kind(r#""kind":"type""#)]), [""; 0]);
        assert_eq!(told(&[kind(""), club]), ["Kind: 2 a.go:20"]);
    }

    #[test]
    fn twins_that_a_function_holds_are_namesakes() {
        let club = |line: u32, more| class("Club", [line, line + 5], &[method("run", line + 1)], more);
        let holder = |name, line: u32| function(name, [line, line + 10], "");
        let held =
            |more| fields(&[&list("functions", &[holder("first", 1), holder("second", 21)]), &list("classes", &[club(2, more), club(22, more), club(42, "")])]);
        let functions = ["first: 1 a.go:1", "second: 1 a.go:21"];
        let run = |wanted| [functions[0], functions[1], wanted];
        of_file(&held(""), &run("run: 3 a.go:43"));
        of_file(&held(r#""partial":true"#), &run("run: 1 a.go:43"));
        // Under `#if` and `#else`: no function holds one.
        of_file(&list("classes", &[club(2, ""), club(22, "")]), &["run: 1 a.go:23"]);
    }
}
