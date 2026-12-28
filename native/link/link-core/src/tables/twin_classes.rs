//! Classes of one name in one file (`src/core/twin-classes.ts`). A class is its place in the list of the file.

use super::class_nesting::{class_encloses, class_holders, classes_around, classes_in_order, lines};
use super::written_twin::Written;
use crate::groups::Groups;
use crate::name_set::NameSet;
use link_api::{Run, Text};
use model::{ClassInfo, FileAnalysis, FileId, FunctionInfo, Language};
use std::cell::OnceCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

/// The twins of a file.
pub struct Twins {
    pub(crate) file: FileId,
    /// `None` for most files.
    pub(crate) names: Option<NameSet>,
    /// Made for a file with twins when somebody asks where they stand.
    nesting: OnceCell<Nesting>,
    by_name: OnceCell<Vec<u32>>,
}

/// Where the classes of a file stand, `holders` and `members` by the place of the class.
pub(super) struct Nesting {
    /// The function that holds it.
    pub(super) holders: Box<[Option<Holder>]>,
    pub(super) members: Box<[Option<u32>]>,
    /// Whether a function holds a class that the file declares twice.
    held_twins: bool,
    /// Whether anything tells a class of the file from its namesake: a function that holds it, a class, or a number.
    tells: bool,
    /// By the place of the name in [`Twins::names`].
    named: Box<[Named]>,
    /// Whose code each line is, of the classes that the source writes.
    around: OnceCell<ByLine>,
    /// Every class by its name, in the order of the file.
    called: OnceCell<Groups<u32>>,
    pub(super) written: Written,
}

/// A function around a class. No two functions of the same lines hold classes: the first one has them all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Holder {
    pub(super) name: Text,
    pub(super) block: Block,
}

/// What is told of the classes of a name that the file writes twice.
#[derive(Default)]
struct Named {
    /// What [`Twins::classes_named_by_count`] found.
    counted: OnceCell<Box<[u32]>>,
    /// Whose code each line is, of those that [`Twins::held_twin_at`] tells apart.
    held: OnceCell<ByLine>,
}

/// The first line and the last one.
pub(super) type Block = (u32, u32);

// port: src/core/twin-classes.ts#twinsKnownByOwner@19eca8cba25e
pub(crate) fn twins_known_by_owner(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.twin_classes_by_owner) || nested_are_members(run, language)
}

/// Whether a nested class is an attribute of its owner.
pub(crate) fn nested_are_members(run: &Run, language: Language) -> bool {
    run.facts_for(language).is_some_and(|stated| stated.nested_classes_are_members.is_some())
}

/// For each class that another one of the file holds the innermost around it, where a nested class is an attribute of its
/// owner (`nestedClassesAreMembers`); none elsewhere.
// port: src/core/twin-classes.ts#membersOfClasses@d3e3b84e5dec
fn members_of_classes(run: &Run, file: &FileAnalysis) -> Vec<Option<u32>> {
    let classes = file.classes.of(run.model());
    if nested_are_members(run, file.language) {
        classes_around(classes, &classes_in_order(run.model(), classes))
    } else {
        vec![None; classes.len()]
    }
}

/// The key of a twin: the name and the line it is declared on.
// port: src/core/twin-classes.ts#classKey@25ec1d696dc1
pub(crate) fn class_key(run: &Run, class: &ClassInfo) -> Text {
    run.texts.keep(&format!("{}@L{}", run.texts.get(run.class_name(class)), class.line))
}

impl Twins {
    /// The key that a type reference gives the class: its own where the file declares the name twice, else the name.
    // port: src/core/twin-classes.ts#classKeyIn@8597bbc7489c
    pub(crate) fn class_key_in(&self, run: &Run, class: &ClassInfo) -> Text {
        let name = run.class_name(class);
        if self.has(name) {
            class_key(run, class)
        } else {
            name
        }
    }

    /// Those of each file, by its number.
    pub fn of_files(run: &Run) -> Box<[Self]> {
        run.files().iter().map(|file| Twins::of(run, file.file_path)).collect()
    }

    // port: src/core/twin-classes.ts#twinClassNames@c67d7bf07155
    pub(crate) fn of(run: &Run, file: FileId) -> Self {
        let model = run.model();
        let classes = run.analysis(file).classes.of(model);
        let written = classes.iter().filter(|c| c.synthetic(model).is_none()).map(|c| run.class_name(c));
        let names = (classes.len() > 1).then(|| written_twice(written)).filter(|names| !names.is_empty());
        Twins { file, names, nesting: OnceCell::new(), by_name: OnceCell::new() }
    }

    pub(crate) fn has(&self, name: Text) -> bool {
        self.names.as_ref().is_some_and(|names| names.contains(name))
    }

    // port: src/core/twin-classes.ts#nestingOf@21da5939dccf
    pub(super) fn nesting(&self, run: &Run) -> &Nesting {
        self.nesting.get_or_init(|| {
            let file = run.analysis(self.file);
            let (model, classes) = (run.model(), file.classes.of(run.model()));
            let held = |f: &FunctionInfo| Holder { name: f.name.into(), block: (f.line, f.end_line) };
            let holders: Box<[Option<Holder>]> = class_holders(model, file).into_iter().map(|f| f.map(held)).collect();
            let members = members_of_classes(run, file).into_boxed_slice();
            let named = self.names.iter().flat_map(|names| names.iter()).map(|_| Named::default()).collect();
            let is_held_twin = |(c, class): (u32, &ClassInfo)| holders[c as usize].is_some() && written(run, classes, c) && self.has(run.class_name(class));
            let held_twins = (0..).zip(classes).any(is_held_twin);
            let tells = held_twins || counts_name_classes(run, file.language) || members.iter().any(Option::is_some);
            Nesting { holders, members, held_twins, tells, named, around: OnceCell::new(), called: OnceCell::new(), written: Written::default() }
        })
    }

    /// Whether a function of the file holds a class whose name the file declares again: what the name means hangs on the line.
    // port: src/core/twin-classes.ts#holdsFunctionTwins@8cbbb85da5cb
    pub(crate) fn holds_function_twins(&self, run: &Run) -> bool {
        self.names.is_some() && self.nesting(run).held_twins
    }

    pub(super) fn classes<'m>(&self, run: &Run<'m>) -> &'m [ClassInfo] {
        run.analysis(self.file).classes.of(run.model())
    }

    /// The classes of the file called `name`, in its order.
    // port: src/core/twin-classes.ts#classesNamed@f747aeac4acb
    pub(crate) fn called(&self, run: &Run, name: Text) -> impl DoubleEndedIterator<Item = u32> + ExactSizeIterator + '_ {
        let rows = || self.classes(run).iter().enumerate().map(|(c, class)| (run.class_name(class), c as u32)).collect();
        self.nesting(run).called.get_or_init(|| Groups::new(rows())).of(name)
    }

    /// Whether each class called `name` is one that a function holds whose lines do not have the line of the other file: no
    /// code there can name it.
    // port: src/core/twin-classes.ts#heldAwayFrom@4db2632b083c
    pub(crate) fn held_away_from(&self, run: &Run, name: Text, (file, line): (FileId, u32)) -> bool {
        let holders = &self.nesting(run).holders;
        let around = |holder: Holder| file == self.file && holder.block.0 <= line && line <= holder.block.1;
        let mut named = self.called(run, name);
        named.len() > 0 && named.all(|class| holders[class as usize].is_some_and(|holder| !around(holder)))
    }

    /// The package that the file states.
    pub(super) fn package<'m>(&self, run: &Run<'m>) -> &'m str {
        run.analysis(self.file).package_name(run.model()).map_or("", |name| run.text(name))
    }

    /// The same of a name that the file writes twice.
    fn named(&self, run: &Run, name: Text) -> Option<&Named> {
        let place = self.names.as_ref()?.place(name)?;
        Some(&self.nesting(run).named[place])
    }

    /// The classes of the file called `name`, where it writes the name twice and a function holds one of them.
    pub(crate) fn some_held(&self, run: &Run, name: Text) -> impl Iterator<Item = u32> + '_ {
        let is_held = |class: u32| self.nesting(run).holders[class as usize].is_some();
        let some = self.has(name) && self.called(run, name).any(is_held);
        some.then(|| self.called(run, name)).into_iter().flatten()
    }

    /// The classes called `name` that the number of their type parameters alone tells from every namesake, where that number
    /// is part of a class's name (`typeParameterCountNamesClass`: `Outcome` beside `Outcome<T>`). None of two that share
    /// the number, nor of a class written in parts, whose other parts another file may hold.
    // port: src/core/twin-classes.ts#classesNamedByCount@f610255829b1
    fn classes_named_by_count(&self, run: &Run, name: Text) -> &[u32] {
        self.named(run, name).map_or(&[], |named| named.counted.get_or_init(|| self.count_classes(run, name).into()))
    }

    fn count_classes(&self, run: &Run, name: Text) -> Vec<u32> {
        let (model, classes) = (run.model(), self.classes(run));
        let class = |c: u32| &classes[c as usize];
        let named = || self.called(run, name).filter(|c| written(run, classes, *c));
        if !counts_name_classes(run, run.language_of(self.file)) || named().any(|c| class(c).partial(model).is_some()) {
            return Vec::new();
        }
        let mut counts: Vec<(usize, u32)> = named().map(|c| (type_parameter_count(run, class(c)), c)).collect();
        counts.sort_unstable();
        let mut alone: Vec<u32> = counts.chunk_by(|a, b| a.0 == b.0).filter(|same| same.len() == 1).map(|same| same[0].1).collect();
        alone.sort_unstable();
        alone
    }

    /// The name that the class goes by where its number of type parameters may tell it from its namesakes of the file: its own
    /// key then, else its name.
    // port: src/core/twin-classes.ts#countTwinName@7ad6ca02d22c
    pub(crate) fn count_twin_name(&self, run: &Run, class: u32) -> Text {
        let own = &self.classes(run)[class as usize];
        let name = run.class_name(own);
        if self.classes_named_by_count(run, name).binary_search(&class).is_ok() {
            class_key(run, own)
        } else {
            name
        }
    }

    /// The classes that the file's own names mean from outside a function: of a class that a function holds, or that is an
    /// attribute of its owner, and a namesake at the top of the file, the second alone.
    // port: src/core/twin-classes.ts#classesByName@d613080f961c
    pub(crate) fn classes_by_name(&self, run: &Run) -> &[u32] {
        self.by_name.get_or_init(|| self.make_classes_by_name(run))
    }

    fn make_classes_by_name(&self, run: &Run) -> Vec<u32> {
        let classes = self.classes(run);
        let all = 0..classes.len() as u32;
        if self.names.is_none() {
            return all.collect();
        }
        let Nesting { holders, members, .. } = self.nesting(run);
        let held = |c: u32| holders[c as usize].is_some();
        if !all.clone().any(|c| held(c) || members[c as usize].is_some()) {
            return all.collect();
        }
        let written = |c: u32| written(run, classes, c);
        let name = |c: u32| run.class_name(&classes[c as usize]);
        let at_top = |c: u32| written(c) && self.has(name(c)) && !held(c) && !all.clone().any(|o| written(o) && class_encloses(classes, o, c));
        let open: NameSet = all.clone().filter(|c| at_top(*c)).map(name).collect();
        all.clone().filter(|c| !(open.contains(name(*c)) && (held(*c) || members[*c as usize].is_some()))).collect()
    }

    /// The class called `name` that the narrowest function around the line declares, where the file declares the name again
    /// elsewhere. `None` where none or two are. `in_header`: the name is written in the header of the function that starts
    /// at the line, which sees nothing its body declares.
    // port: src/core/twin-classes.ts#functionTwin@f3032b22e999
    pub(crate) fn function_twin(&self, run: &Run, line: u32, name: Text, in_header: bool) -> Option<u32> {
        if !self.has(name) {
            return None;
        }
        let classes = self.classes(run);
        let mut found: Option<(i64, Option<u32>)> = None;
        for c in self.called(run, name).filter(|c| written(run, classes, *c)) {
            let Some(Holder { block: (start, end), .. }) = self.nesting(run).holders[c as usize] else { continue };
            let size = lines(start, end);
            if line < start || line > end || found.is_some_and(|(span, _)| size > span) || (in_header && start == line) {
                continue;
            }
            found = Some((size, found.is_none_or(|(span, _)| size < span).then_some(c)));
        }
        found.and_then(|(_, class)| class)
    }

    /// The class called `name` whose own code the line stands in, where the file declares the name twice and a function
    /// holds it, a class does whose attribute it is, or its number of type parameters names it. The narrowest such.
    // port: src/core/twin-classes.ts#heldTwinAt@fb665dae3e5d
    pub(crate) fn held_twin_at(&self, run: &Run, name: Text, line: u32) -> Option<u32> {
        let Nesting { holders, members, .. } = self.nesting(run);
        let named = self.named(run, name)?;
        let by_line = named.held.get_or_init(|| {
            let by_count = self.classes_named_by_count(run, name);
            let told = |c: &u32| holders[*c as usize].is_some() || members[*c as usize].is_some() || by_count.binary_search(c).is_ok();
            ByLine::of(run, self.classes(run), self.called(run, name).filter(told))
        });
        by_line.at(line)
    }

    /// The narrowest class whose code the line stands in, where [`held_twin_at`](Self::held_twin_at) tells it from a
    /// namesake: what `this` is there.
    // port: src/core/twin-classes.ts#heldTwinAround@06e7963418a1
    pub(crate) fn held_twin_around(&self, run: &Run, line: u32) -> Option<u32> {
        let nesting = self.names.as_ref().map(|_| self.nesting(run)).filter(|nesting| nesting.tells)?;
        let classes = self.classes(run);
        let around = nesting.around.get_or_init(|| ByLine::of(run, classes, (0..classes.len() as u32).filter(|c| written(run, classes, *c))));
        let class = around.at(line)?;
        (self.held_twin_at(run, run.class_name(&classes[class as usize]), line) == Some(class)).then_some(class)
    }
}

/// The names that come more than once.
pub(crate) fn written_twice(names: impl Iterator<Item = Text>) -> NameSet {
    let mut names: Vec<Text> = names.collect();
    names.sort_unstable_by_key(|name| name.index());
    names.chunk_by(|a, b| a == b).filter(|same| same.len() > 1).map(|same| same[0]).collect()
}

/// The number of type parameters that a class declares.
// port: src/core/twin-classes.ts#typeParameterCount@ffa8585b4bde
pub(crate) fn type_parameter_count(run: &Run, class: &ClassInfo) -> usize {
    class.type_parameters(run.model()).map_or(0, |all| all.len())
}

pub(super) fn written(run: &Run, classes: &[ClassInfo], class: u32) -> bool {
    classes[class as usize].synthetic(run.model()).is_none()
}

/// Whether the number of type parameters is part of the name of a class.
pub(crate) fn counts_name_classes(run: &Run, language: Language) -> bool {
    run.states(language, |stated| stated.type_parameter_count_names_class)
}

/// The class whose code is the narrowest at each line: from the line of a row to that of the next one it is the row's.
struct ByLine(Box<[(u32, Option<u32>)]>);

/// Lines of a class. The order is that in which they are asked: the narrowest first, the first class of two as narrow.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Code {
    size: i64,
    class: u32,
    block: Block,
}

impl ByLine {
    /// Among some classes of the file, in its order. A class's code is its own lines and, outside them, those of a method
    /// written apart from it.
    // port: src/core/twin-classes.ts#narrowestByLine@5f639922c3d6
    fn of(run: &Run, classes: &[ClassInfo], among: impl Iterator<Item = u32>) -> Self {
        let mut code: Vec<Code> = Vec::new();
        for class in among {
            let ClassInfo { line: first, end_line: last, methods, .. } = classes[class as usize];
            let mut add = |size: i64, block: Block| code.extend((block.0 <= block.1).then_some(Code { size, class, block }));
            add(lines(first, last), (first, last));
            for m in methods.of(run.model()).iter().filter(|m| m.line < first || m.end_line > last) {
                let size = lines(m.line, m.end_line);
                if m.line < first {
                    add(size, (m.line, m.end_line.min(first - 1)));
                }
                if m.end_line > last {
                    add(size, (m.line.max(last + 1), m.end_line));
                }
            }
        }
        code.sort_unstable_by_key(|code| code.block.0);
        // Another class can only have the lines where one's code starts or has ended.
        let mut edges: Vec<u32> = code.iter().flat_map(|code| [Some(code.block.0), code.block.1.checked_add(1)]).flatten().collect();
        edges.sort_unstable();
        edges.dedup();
        let mut rows: Vec<(u32, Option<u32>)> = Vec::new();
        let mut open: BinaryHeap<Reverse<Code>> = BinaryHeap::new();
        let mut code = code.into_iter().peekable();
        for line in edges {
            while let Some(starts) = code.next_if(|code| code.block.0 == line) {
                open.push(Reverse(starts));
            }
            while open.peek().is_some_and(|narrowest| narrowest.0.block.1 < line) {
                open.pop();
            }
            let class = open.peek().map(|narrowest| narrowest.0.class);
            if rows.last().is_none_or(|(_, before)| *before != class) {
                rows.push((line, class));
            }
        }
        ByLine(rows.into())
    }

    fn at(&self, line: u32) -> Option<u32> {
        self.0[..self.0.partition_point(|(from, _)| *from <= line)].last()?.1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::with_facts;

    const FACTS: [&str; 2] = [
        r#"{"scala":{"has":{},"twinClassesByOwner":true},"python":{"has":{},"nestedClassesAreMembers":{}},"csharp":{"has":{},"typeParameterCountNamesClass":true}}"#,
        "{}",
    ];

    /// Asks about the one file of a language with these functions and classes.
    fn with_twins(language: &str, functions: &str, classes: &str, ask: impl FnOnce(&Run, &Twins)) {
        let file = format!(r#"[{{"filePath":"club","language":"{language}","functions":[{functions}],"classes":[{classes}]}}]"#);
        with_facts(&file, FACTS, |run| ask(run, &Twins::of(run, run.files()[0].file_path)));
    }

    #[test]
    fn a_name_is_a_twin_when_the_file_writes_it_twice() {
        let rows = r#"{"name":"Kit","line":1},{"name":"Club","line":2},{"name":"Club","line":3},{"name":"Kit","line":4},{"name":"Club","line":5},{"name":"Badge","line":6},{"name":"Badge","line":7,"synthetic":true}"#;
        with_twins("typescript", "", rows, |run, twins| {
            let names: Vec<_> = twins.names.as_ref().unwrap().iter().map(|name| run.texts.get(*name)).collect();
            assert_eq!(names.len(), 2, "{names:?}");
            let keys = run.files()[0].classes.of(run.model()).iter().map(|class| run.texts.get(twins.class_key_in(run, class))).collect::<Vec<_>>();
            assert_eq!(keys, ["Kit@L1", "Club@L2", "Club@L3", "Kit@L4", "Club@L5", "Badge", "Badge"]);
            assert!(twins.has(run.texts.keep("Kit")) && twins.has(run.texts.keep("Club")) && !twins.has(run.texts.keep("Badge")));
        });
        with_twins("typescript", "", r#"{"name":"Kit"},{"name":"Club"}"#, |_, twins| assert!(twins.names.is_none()));
    }

    #[test]
    fn an_owner_tells_twins_apart_where_a_language_says_so() {
        with_facts("[]", FACTS, |run| {
            let known = [Language::Scala, Language::Python, Language::Csharp, Language::Go].map(|language| twins_known_by_owner(run, language));
            assert_eq!(known, [true, true, false, false]);
        });
    }

    /// `home` and `away` each declare a `Club`, and so does the file.
    const HOLDING: &str = r#"{"name":"home","line":1,"endLine":9},{"name":"half","line":2,"endLine":8},{"name":"away","line":11,"endLine":19}"#;
    const HELD: &str = r#"{"name":"Club","line":3,"endLine":7},{"name":"Club","line":12,"endLine":14},{"name":"Club","line":30,"endLine":40},{"name":"Kit","line":15,"endLine":16}"#;

    #[test]
    fn a_name_means_the_class_at_the_top_from_outside_a_function() {
        with_twins("typescript", HOLDING, HELD, |run, twins| assert_eq!(twins.classes_by_name(run), [2, 3]));
        // None is at the top, and one that a generated class holds is.
        with_twins("typescript", HOLDING, r#"{"name":"Club","line":3,"endLine":7},{"name":"Club","line":12,"endLine":14}"#, |run, twins| {
            assert_eq!(twins.classes_by_name(run), [0, 1]);
        });
        let around = r#"{"name":"Club","line":3,"endLine":7},{"name":"League","line":29,"endLine":41SYNTHETIC},{"name":"Club","line":30,"endLine":40}"#;
        with_twins("typescript", HOLDING, &around.replace("SYNTHETIC", ""), |run, twins| assert_eq!(twins.classes_by_name(run), [0, 1, 2]));
        with_twins("typescript", HOLDING, &around.replace("SYNTHETIC", r#","synthetic":true"#), |run, twins| assert_eq!(twins.classes_by_name(run), [1, 2]));
    }

    #[test]
    fn a_nested_class_hides_behind_one_at_the_top_where_it_is_an_attribute() {
        let rows = r#"{"name":"Club","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3},{"name":"Kit","line":11,"endLine":12}"#;
        with_twins("python", "", rows, |run, twins| assert_eq!(twins.classes_by_name(run), [0, 2]));
        with_twins("typescript", "", rows, |run, twins| assert_eq!(twins.classes_by_name(run), [0, 1, 2]));
    }

    #[test]
    fn a_class_goes_by_its_own_key_where_its_type_parameters_tell_it() {
        let rows = r#"{"name":"Table","line":1},{"name":"Table","line":2,"typeParameters":["T"]},{"name":"Kit","line":3},{"name":"Kit","line":4},{"name":"Kit","line":5,"typeParameters":["T"]},{"name":"Club","line":6}"#;
        let names = |language: &str| {
            let mut names = Vec::new();
            with_twins(language, "", rows, |run, twins| names = (0..6).map(|class| run.texts.get(twins.count_twin_name(run, class)).to_string()).collect());
            names
        };
        assert_eq!(names("csharp"), ["Table@L1", "Table@L2", "Kit", "Kit", "Kit@L5", "Club"]);
        assert_eq!(names("typescript"), ["Table", "Table", "Kit", "Kit", "Kit", "Club"]);
    }

    #[test]
    fn a_line_means_the_twin_whose_function_holds_it() {
        with_twins("typescript", HOLDING, HELD, |run, twins| {
            let held = |class, line| twins.is_held_twin(run, class, line);
            assert_eq!([held(0, 5), held(1, 5), held(1, 13), held(2, 35)], [true, false, true, false]);
        });
    }

    #[test]
    fn a_function_holds_twins_when_one_of_them_is_its_own() {
        with_twins("typescript", HOLDING, HELD, |run, twins| assert!(twins.nesting(run).tells));
        // It holds a class, but none that is declared again.
        with_twins(
            "typescript",
            HOLDING,
            r#"{"name":"Kit","line":3,"endLine":7},{"name":"Club","line":20,"endLine":21},{"name":"Club","line":30,"endLine":40}"#,
            |run, twins| {
                assert!(!twins.nesting(run).tells);
            },
        );
    }

    #[test]
    fn a_line_sees_the_twin_of_the_narrowest_function() {
        let rows = r#"{"name":"Club","line":3,"endLine":7},{"name":"Club","line":12,"endLine":14},{"name":"Club","line":8,"endLine":9},{"name":"Badge","line":13,"endLine":13},{"name":"Badge","line":15,"endLine":15}"#;
        with_twins("typescript", HOLDING, rows, |run, twins| {
            let (club, badge) = (run.texts.keep("Club"), run.texts.keep("Badge"));
            let at = |line, name, in_header| twins.function_twin(run, line, name, in_header);
            assert_eq!(at(5, club, false), Some(0), "`half` is inside `home`, which holds the third");
            assert_eq!(at(9, club, false), Some(2));
            assert_eq!(at(18, club, false), Some(1));
            assert_eq!((at(11, club, false), at(11, club, true)), (Some(1), None), "a header sees nothing of the body");
            assert_eq!(at(2, club, true), Some(2));
            assert_eq!(at(18, badge, false), None, "one function declares two");
            assert_eq!(at(25, club, false), None);
            assert_eq!(at(5, run.texts.keep("Kit"), false), None);
        });
    }

    #[test]
    fn the_twin_around_a_line_is_the_class_whose_code_it_is() {
        // The second `Club` has a method written apart from it; the third has no function around it.
        let rows = r#"{"name":"Club","line":3,"endLine":7},{"name":"Club","line":12,"endLine":14,"methods":[{"name":"run","line":13,"endLine":13},{"name":"kick","line":16,"endLine":18}]},{"name":"Club","line":30,"endLine":40},{"name":"Kit","line":5,"endLine":6}"#;
        with_twins("typescript", HOLDING, rows, |run, twins| {
            let around = [4, 5, 7, 13, 15, 17, 35].map(|line| twins.held_twin_around(run, line));
            assert_eq!(around, [Some(0), None, Some(0), Some(1), None, Some(1), None]);
        });
        with_twins("typescript", "", rows, |run, twins| assert_eq!(twins.held_twin_around(run, 4), None));
    }

    #[test]
    fn of_two_classes_as_narrow_the_first_has_the_line() {
        let rows = r#"{"name":"Club","line":3,"endLine":7},{"name":"Club","line":3,"endLine":7},{"name":"Club","line":30,"endLine":40,"methods":[{"name":"run","line":4,"endLine":5}]}"#;
        with_twins("typescript", HOLDING, rows, |run, twins| {
            assert_eq!(twins.held_twin_around(run, 6), Some(0));
            assert_eq!(twins.held_twin_around(run, 4), None, "the third is narrower there, and nothing holds it");
        });
    }

    #[test]
    fn a_line_is_told_by_the_narrowest_code_that_has_it() {
        let whose = |rows: &str, wanted: &[(u32, Option<u32>)]| {
            with_twins("typescript", "", rows, |run, twins| {
                let classes = run.analysis(twins.file).classes.of(run.model());
                assert_eq!(*ByLine::of(run, classes, 0..classes.len() as u32).0, *wanted);
            });
        };
        whose("", &[]);
        // A method that reaches over its class on both sides, and one that lies before it.
        whose(
            r#"{"name":"Club","line":10,"endLine":20,"methods":[{"name":"run","line":8,"endLine":25},{"name":"kick","line":12,"endLine":13},{"name":"score","line":2,"endLine":4}]}"#,
            &[(2, Some(0)), (5, None), (8, Some(0)), (26, None)],
        );
        // `Badge` is as narrow as `Kit` and comes after it; `Crest` is the narrowest on one line of both.
        whose(
            r#"{"name":"Club","line":1,"endLine":20},{"name":"Kit","line":3,"endLine":7},{"name":"Badge","line":5,"endLine":9},{"name":"Crest","line":6,"endLine":6}"#,
            &[(1, Some(0)), (3, Some(1)), (6, Some(3)), (7, Some(1)), (8, Some(2)), (10, Some(0)), (21, None)],
        );
        // No line is one of a class that ends before it starts, so its method has all of its own.
        whose(
            r#"{"name":"Club","line":10,"endLine":0,"methods":[{"name":"run","line":8,"endLine":12},{"name":"kick","line":11,"endLine":14}]}"#,
            &[(8, Some(0)), (15, None)],
        );
        whose(r#"{"name":"Club","line":0,"endLine":4294967295}"#, &[(0, Some(0))]);
    }

    #[test]
    fn a_class_that_an_owner_or_a_count_names_is_told_apart() {
        let nested = r#"{"name":"Club","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3},{"name":"Kit","line":11,"endLine":12}"#;
        with_twins("python", "", nested, |run, twins| {
            assert_eq!([2, 5, 11].map(|line| twins.held_twin_around(run, line)), [Some(1), None, None]);
        });
        let counted = r#"{"name":"Outcome","line":1,"endLine":3},{"name":"Outcome","line":5,"endLine":7,"typeParameters":["T"]},{"name":"Outcome","line":9,"endLine":10,"typeParameters":["T","U"]},{"name":"Outcome","line":12,"endLine":13,"typeParameters":["A","B"]PART}"#;
        with_twins("csharp", "", &counted.replace("PART", ""), |run, twins| {
            assert_eq!([2, 6, 9, 13].map(|line| twins.held_twin_around(run, line)), [Some(0), Some(1), None, None]);
            assert_eq!(twins.classes_named_by_count(run, run.texts.keep("Outcome")), [0, 1]);
        });
        with_twins("csharp", "", &counted.replace("PART", r#","partial":true"#), |run, twins| assert_eq!(twins.held_twin_around(run, 2), None));
        with_twins("typescript", "", &counted.replace("PART", ""), |run, twins| assert_eq!(twins.held_twin_around(run, 2), None));
    }

    #[test]
    fn the_key_of_a_twin_has_its_line() {
        with_twins("typescript", "", HELD, |run, _| {
            assert_eq!(run.texts.get(class_key(run, &run.files()[0].classes.of(run.model())[1])), "Club@L12");
        });
    }
}
