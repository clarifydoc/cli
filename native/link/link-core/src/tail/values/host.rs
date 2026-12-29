//! What the solver asks of the linker (`ValueFlowHost`).

use super::held_calls::HeldCalls;
use super::requirements::Requirements;
use crate::basics::packages::same_directory_package;
use crate::classes::plain_symbol;
use crate::flow::has_value_flow_facts;
use crate::tables::written_twice;
use crate::tail::fanouts::requirement::may_be_default_of;
use crate::tail::{pick_overloads, LinkId, LinkSet, Links, ProjectGroups, SolveOptions, Ties};
use crate::visible::packages::project_of;
use crate::{Cx, Res, TypeRef};
use js_regex::js_regex;
use link_api::{NumberSet, Text};
use link_shared::dir_of;
use model::{ClassInfo, FileId, FunctionInfo, Id};
use std::rc::Rc;

/// The questions of the solver, each answered as the linker answers it. Every one can be asked with others open: what the host
/// remembers lies in cells of its own parts.
///
/// The TypeScript has more of them. The solver asks a [`Cx`] itself for what that knows already: whether a type is a function
/// ([`Cx::is_function_type`]), who declares a field that can be called ([`Cx::callable_owner`]), the names of such fields
/// ([`Cx::callable_fields`]), whether a file is a test's ([`Cx::is_test_support`]), the twins of a line ([`Cx::line_twins`]).
pub struct FlowHost<'h, 'r, 'm> {
    pub cx: Cx<'r, 'm>,
    /// How far the solver may go.
    pub options: SolveOptions,
    /// All links, those of the list and the copies beside it.
    pub(super) links: &'h Links,
    /// The links that the solver reads, in the order of the list: one whose target the file declares more than once is a copy
    /// there, on which the overload is chosen.
    pub(super) read: Vec<LinkId>,
    pub(super) held_calls: HeldCalls,
    /// The copies that the choice kept.
    pub(super) kept: LinkSet,
    /// The copies that an overload was chosen for.
    pub(super) overloaded: LinkSet,
    /// The lines that a tied copy fits.
    pub(super) ties: Ties,
    pub(super) requirements: Requirements,
}

/// A function that a value holds, or that a call in a lambda reaches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(in crate::tail) struct HeldTarget {
    pub(in crate::tail) file: FileId,
    /// The symbol without the marks of an overload.
    pub(in crate::tail) symbol: Text,
    pub(in crate::tail) line: u32,
    /// Where the function begins, stated when another one of its name begins on the line.
    pub(in crate::tail) column: Option<u32>,
    /// One of several overloads.
    pub(in crate::tail) overload: bool,
    /// The call settles on it.
    pub(in crate::tail) chosen: bool,
    /// The arguments leave others too.
    pub(in crate::tail) tied: bool,
}

impl HeldTarget {
    /// The function of which nothing is said of overloads.
    pub(in crate::tail) fn at(file: FileId, symbol: Text, line: u32, column: Option<u32>) -> Self {
        HeldTarget { file, symbol, line, column, overload: false, chosen: false, tied: false }
    }
}

/// Where a name that the file imports leads to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail) struct ImportedBinding {
    pub(in crate::tail) file: FileId,
    /// The name under which that file gives it out.
    pub(in crate::tail) name: Text,
    /// The name stands for all of the file (`import * as kit`).
    pub(in crate::tail) namespace: bool,
}

impl<'h, 'r, 'm> FlowHost<'h, 'r, 'm> {
    /// Makes the copies that the solver reads, has their overloads chosen with [`pick_overloads`](crate::tail::pick_overloads) on
    /// a list of its own, and puts the list of the run back as it was. `fanouts` are the links from the requirements to what
    /// answers them: [`Tail::fanout`](crate::tail::Tail::fanout) and [`Tail::overrides`](crate::tail::Tail::overrides), `groups` is
    /// [`Tail::groups`](crate::tail::Tail::groups).
    ///
    /// A copy knows no call of its own: the solver's arguments are stated for a line and a name, so the calls of one name on a
    /// line bind together. Only the links into a name that the file declares more than once are copied.
    // port: src/core/symbol-linker.ts#valueFlowLinks@8a66d7c6f644
    pub fn new(cx: Cx<'r, 'm>, links: &'h mut Links, fanouts: [&[LinkId]; 2], groups: &ProjectGroups<'m>, options: SolveOptions) -> Res<Self> {
        let requirements = Requirements::of(links, fanouts);
        let overloaded_targets = overloaded_targets(cx);
        let held_calls = HeldCalls::of(cx, links);
        let mut read = links.order().to_vec();
        let (mut kept, mut overloaded, mut ties) = (LinkSet::default(), LinkSet::default(), Ties::default());
        if !overloaded_targets.is_empty() || !held_calls.copies.is_empty() {
            let mut copies = Vec::new();
            for link in &mut read {
                let of = *links.get(*link);
                if overloaded_targets.contains(&(of.target_file, of.target_symbol)) {
                    *link = links.keep(of, None);
                    copies.push(*link);
                }
            }
            copies.extend(&held_calls.copies);
            let all = links.replace(copies);
            let chosen = pick_overloads(cx, links, groups, Some(&mut ties));
            let copies = links.replace(all);
            overloaded = chosen?;
            overloaded.iter().for_each(|link| links.change(link).mark_overload());
            copies.into_iter().for_each(|link| kept.insert(link));
        }
        Ok(FlowHost { cx, options, links, read, held_calls, kept, overloaded, ties, requirements })
    }

    /// All links by their numbers.
    pub(in crate::tail) fn links(&self) -> &'h Links {
        self.links
    }

    /// The links whose calls say what each call reaches (`host.links`).
    pub(in crate::tail) fn read_links(&self) -> &[LinkId] {
        &self.read
    }

    /// The lines of the overloads of its target that a tied link fits. `None` where they are not known.
    pub(in crate::tail) fn tied_overloads(&self, link: LinkId) -> Option<&[u32]> {
        self.ties.0.get(link).map(Vec::as_slice)
    }

    /// The declarations that a class of the file is written in, itself among them. One may come twice.
    pub(in crate::tail) fn class_parts(&self, file: FileId, class: Id<ClassInfo>) -> Res<Vec<Id<ClassInfo>>> {
        let mut parts = self.cx.type_parts_of(class, file)?.to_vec();
        parts.extend(self.cx.other_parts(class, file));
        Ok(parts)
    }

    /// Whether an argument with a name names a parameter of the method as the type of the receiver declares it, and not one of
    /// the method that runs.
    pub(in crate::tail) fn named_by_declared_type(&self, file: FileId) -> bool {
        let run = self.cx.run;
        run.states(run.language_of(file), |facts| facts.named_arguments_by_declared_type)
    }

    /// Whether a body that stands outside the interface of the requirement, in the same file, may be the default that a call of
    /// the requirement runs.
    pub(in crate::tail) fn may_be_default(&self, file: FileId, requirement: &FunctionInfo, body: &FunctionInfo) -> Res<bool> {
        let run = self.cx.run;
        if self.cx.has_no_overloads(file) {
            return Ok(true);
        }
        Ok(may_be_default_of(run, requirement, body, self.cx.same_of(file)?))
    }

    /// The class of the project that a declared type names, as the file sees it. One answer for each file and type.
    pub(in crate::tail) fn class_of_type(&self, file: FileId, written: Text) -> Res<Option<TypeRef>> {
        let cx = self.cx;
        cx.caches.tail.values.classes_of_types.get_or_try((file, written), || {
            let located = self.located_type(file, written)?;
            let twin = located.and_then(|class| cx.arity_twin(file, None, Some(cx.run.texts.get(written)), class.file, class.name));
            Ok(twin.or(located))
        })
    }

    fn located_type(&self, file: FileId, written: Text) -> Res<Option<TypeRef>> {
        let (cx, run) = (self.cx, self.cx.run);
        // An elaborated type (`const struct club_ops *`) names its class once the keywords are off.
        let bare = js_regex!(r"\b(?:struct|union|enum|class|const|volatile)\s+", "g").replace(run.texts.get(written), "");
        let Some(name) = cx.receiver_type_name(Some(&bare), run.language_of(file), false) else { return Ok(None) };
        let project = project_of(run, file);
        let located = cx.locate_class(name, file, project)?.map(|file| TypeRef { name, file });
        if located.is_some() {
            return Ok(located);
        }
        // A typedef of a struct (`typedef struct club_ops club_ops_t`) names the class it stands for.
        let whole = cx.dealias(name, file, None)?;
        if whole == name {
            return Ok(None);
        }
        Ok(cx.locate_class(whole, file, project)?.map(|file| TypeRef { name: whole, file }))
    }

    /// The class that a class extends.
    pub(in crate::tail) fn parent_of(&self, class: TypeRef) -> Res<Option<TypeRef>> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        let Some(parent) = cx.parent_class_of(class)? else { return Ok(None) };
        let written = texts.get(parent.name);
        let twin = cx.class_of(parent).filter(|_| written.contains("@L"));
        let name = twin.map_or_else(|| texts.keep(&plain_symbol(written)), |class| cx.count_name_of(parent.file, class));
        Ok(Some(TypeRef { name, ..parent }))
    }

    /// The first answer of the class or of one above it, of at most so many of them.
    pub(in crate::tail) fn climb<T>(&self, class: TypeRef, most: usize, mut says: impl FnMut(TypeRef) -> Res<Option<T>>) -> Res<Option<T>> {
        let mut at = Some(class);
        for _ in 0..most {
            let Some(class) = at else { break };
            if let Some(found) = says(class)? {
                return Ok(Some(found));
            }
            at = self.parent_of(class)?;
        }
        Ok(None)
    }

    /// Where a name leads to that the file imports from one file of the project. An include binds no name: it never hides a
    /// class that the header declares under the name of the header.
    pub(in crate::tail) fn imported_binding(&self, file: FileId, name: Text) -> Res<Option<ImportedBinding>> {
        let (cx, model) = (self.cx, self.cx.run.model());
        let Some(import) = cx.import_binding(file, name, |import| !import.is_type && import.executes(model).is_none()) else { return Ok(None) };
        let [from] = cx.files_of(import, file)?[..] else { return Ok(None) };
        let name = cx.own_value(import.aliases(model), name).unwrap_or(name);
        Ok(Some(ImportedBinding { file: from, name, namespace: import.is_namespace }))
    }

    /// The other files whose names the file sees as its own (a package of Go: the files of its directory).
    pub(in crate::tail) fn shared_module_files(&self, file: FileId) -> Res<Rc<[FileId]>> {
        let (cx, run) = (self.cx, self.cx.run);
        if !run.states(run.language_of(file), |facts| facts.directory_names_shared) {
            return Ok(Rc::new([]));
        }
        let mut files = cx.package_files_of(run.texts.keep(dir_of(run.path(file))), file);
        files.retain(|other| same_directory_package(run, file, *other));
        Ok(files.into())
    }
}

/// The symbols that a file declares more than once. None where no file states how values flow.
fn overloaded_targets(cx: Cx) -> NumberSet<(FileId, Text)> {
    let mut twice = NumberSet::default();
    if !has_value_flow_facts(cx.run) {
        return twice;
    }
    for file in cx.run.files().iter().map(|file| file.file_path) {
        for symbol in written_twice(cx.symbols_of(file).map(|(symbol, ..)| symbol)).iter() {
            twice.insert((file, *symbol));
        }
    }
    twice
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{
        at, class, classes, fields, function, functions, import, imports, list, param, params, paths, shown, with_run, Given, BY_PATH, PATH_HOOKS,
    };
    use crate::Link;
    use link_api::Hooks;

    /// Asks a host without links about files that find each other by their paths.
    fn asked<T>(language: &str, stated: &str, files: &[(&str, &str)], ask: impl FnOnce(&FlowHost) -> T) -> T {
        with_run(Given { language, hooks: &PATH_HOOKS, stated: &fields(&[BY_PATH, stated]), files, ..Given::default() }, |cx| {
            ask(&FlowHost::new(cx, &mut Links::default(), [&[], &[]], &ProjectGroups::default(), SolveOptions::default()).unwrap())
        })
    }

    const FLOW: &str = r#""valueFlow":[{"kind":"seed","to":{"name":"done"},"fn":"save","line":1}]"#;

    #[test]
    fn a_symbol_that_its_file_declares_twice_is_one_with_overloads() {
        let of = |flow: &str| {
            let own = [function("save", [1, 1], flow), function("save", [2, 2], ""), function("load", [3, 3], "")];
            let club = class("Club", [5, 9], &[function("save", [6, 6], ""), function("load", [7, 7], "")], "");
            let part = class("Club", [11, 19], &[function("load", [12, 12], "")], "");
            let club = fields(&[&functions(&own), &classes(&[club, part])]);
            with_run(Given { files: &[("club.go", &club), ("cup.go", &functions(&[function("load", [1, 1], "")]))], ..Given::default() }, |cx| {
                let targets = overloaded_targets(cx);
                let symbols = [("club.go", "save"), ("club.go", "load"), ("club.go", "Club.save"), ("club.go", "Club.load"), ("cup.go", "load")];
                symbols.into_iter().filter(|(file, symbol)| targets.contains(&(cx.file_of(file), cx.name(symbol)))).collect::<Vec<_>>()
            })
        };
        assert_eq!(of(FLOW), [("club.go", "save"), ("club.go", "Club.load")]);
        assert_eq!(of(""), [], "nobody states how values flow");
    }

    #[test]
    fn links_to_one_declaration_are_read_as_they_are() {
        let club = functions(&[function("play", [1, 1], FLOW), function("save", [2, 2], "")]);
        with_run(Given { files: &[("club.go", &club)], ..Given::default() }, |cx| {
            let file = cx.file_of("club.go");
            let mut links = Links::default();
            let first = links.add(Link { target_symbol: cx.name("save"), target_line: 2, ..Link::blank(file) });
            let mut host = FlowHost::new(cx, &mut links, [&[], &[]], &ProjectGroups::default(), SolveOptions::default()).unwrap();
            assert_eq!((host.read_links(), host.links().get(first).target_line), (&[first][..], 2));
            assert_eq!(host.tied_overloads(first), None);
            host.ties.0.set(first, vec![2, 7]);
            assert_eq!(host.tied_overloads(first), Some(&[2, 7][..]));
        });
    }

    #[test]
    fn the_class_of_a_written_type_is_told_without_its_keywords_and_behind_its_alias() {
        let club = fields(&[
            &classes(&[class("Club", [1, 9], &[], ""), class("Typed", [11, 19], &[], ""), class("Structure", [21, 29], &[], "")]),
            r#""typeAliases":[{"name":"club_t","type":"Club"},{"name":"Typed","type":"Club"},{"name":"own_t","type":"own_t"}]"#,
        ]);
        asked("cpp", "", &[("club.h", &club)], |host| {
            let of = |written: &str| host.class_of_type(host.cx.file_of("club.h"), host.cx.name(written)).unwrap().map(|class| shown(host.cx.run, class));
            let club = Some("club.h Club".to_owned());
            assert_eq!(
                [of("Club"), of("const struct Club"), of("volatile  union Club"), of("club_t"), of("enum club_t")],
                [club.clone(), club.clone(), club.clone(), club.clone(), club]
            );
            assert_eq!(of("Typed").as_deref(), Some("club.h Typed"), "its own class comes first");
            assert_eq!(of("Structure").as_deref(), Some("club.h Structure"));
            assert_eq!([of("Nobody"), of("own_t"), of("int"), of("")], [None, None, None, None]);
        });
    }

    #[test]
    fn a_class_knows_its_parent_its_parts_and_its_file() {
        let club = classes(&[
            class("Club", [1, 9], &[], r#""extends":"Side","partial":true"#),
            class("Side", [11, 19], &[], ""),
            class("Lone", [21, 29], &[], r#""extends":"Nobody""#),
        ]);
        let part = classes(&[class("Club", [1, 9], &[], r#""partial":true"#)]);
        asked("csharp", "", &[("club.cs", &club), ("part.cs", &part)], |host| {
            let (cx, file) = (host.cx, host.cx.file_of("club.cs"));
            let parent = |name: &str| host.parent_of(at(cx, "club.cs", name)).unwrap().map(|class| shown(cx.run, class));
            assert_eq!([parent("Club"), parent("Side"), parent("Lone")], [Some("club.cs Side".to_owned()), None, None]);
            let climbed =
                |most| host.climb(at(cx, "club.cs", "Club"), most, |class| Ok((class.name == cx.name("Side")).then(|| shown(cx.run, class)))).unwrap();
            assert_eq!([climbed(1), climbed(2)], [None, Some("club.cs Side".to_owned())]);
            let of = |file: &str, name: &str| cx.class_of(at(cx, file, name)).unwrap();
            let club = of("club.cs", "Club");
            let parts = host.class_parts(file, club).unwrap();
            assert!(parts.contains(&club) && parts.contains(&of("part.cs", "Club")));
            assert_eq!(host.class_parts(file, of("club.cs", "Side")).unwrap().len(), 1);
        });
    }

    #[test]
    fn an_imported_name_leads_to_the_one_file_of_its_import() {
        let club = imports(&[
            import("types.ts", r#""specifiers":["save"],"isType":true"#),
            import("cup.ts", r#""specifiers":["save"],"aliases":{"keep":"save"}"#),
            import("kit.ts", r#""specifiers":["kit"],"isNamespace":true"#),
            import("far-away", r#""specifiers":["far"]"#),
        ]);
        asked("typescript", "", &[("club.ts", &club), ("types.ts", ""), ("cup.ts", ""), ("kit.ts", "")], |host| {
            let cx = host.cx;
            let of = |name: &str| {
                let found = host.imported_binding(cx.file_of("club.ts"), cx.name(name)).unwrap();
                found.map(|found| (cx.run.path(found.file), cx.run.texts.get(found.name).to_owned(), found.namespace))
            };
            assert_eq!(of("save"), Some(("cup.ts", "save".to_owned(), false)));
            assert_eq!(of("keep"), Some(("cup.ts", "save".to_owned(), false)));
            assert_eq!(of("kit"), Some(("kit.ts", "kit".to_owned(), true)));
            assert_eq!([of("far"), of("nobody")], [None, None]);
        });
    }

    #[test]
    fn the_files_of_a_directory_share_their_names_where_the_language_says_so() {
        let of = |name: &str| format!(r#""packageClause":"{name}""#);
        let (club, cup) = (of("club"), of("cup"));
        let files = [("a/club.go", club.as_str()), ("a/side.go", &club), ("a/cup.go", &cup), ("a/bare.go", ""), ("b/club.go", &club), ("top.go", "")];
        let shared = |stated: &str, file: &str| {
            asked("go", stated, &files, |host| paths(host.cx, host.shared_module_files(host.cx.file_of(file)).unwrap().iter()).join(" "))
        };
        let says = r#""directoryNamesShared":true"#;
        assert_eq!(shared(says, "a/club.go"), "a/side.go a/bare.go");
        assert_eq!([shared(says, "top.go"), shared("", "a/club.go")], ["", ""]);
    }

    #[test]
    fn a_default_is_a_body_that_takes_what_the_requirement_does() {
        let save = |line: u32, names: &[&str]| function("save", [line, line], &params(&names.iter().map(|name| param(name, "")).collect::<Vec<_>>()));
        let own = functions(&[save(1, &["club"]), save(2, &["cup"]), save(3, &[])]);
        let of = |stated: &str, loaded: &str| {
            with_run(Given { language: "swift", hooks: &Hooks::NONE, stated, loaded, files: &[("club.swift", &own)], ..Given::default() }, |cx| {
                let mut links = Links::default();
                let host = FlowHost::new(cx, &mut links, [&[], &[]], &ProjectGroups::default(), SolveOptions::default()).unwrap();
                let file = cx.file_of("club.swift");
                let all = cx.run.analysis(file).functions.of(cx.run.model());
                assert_eq!(host.named_by_declared_type(file), !stated.is_empty());
                [1, 2].map(|body| host.may_be_default(file, &all[0], &all[body]).unwrap())
            })
        };
        assert_eq!(of("", r#""calls":{"has":{}}"#), [true, false]);
        assert_eq!(of(r#""namedArgumentsByDeclaredType":true"#, r#""calls":{"has":{},"noOverloads":true}"#), [true, true]);
    }

    #[test]
    fn a_step_without_a_call_of_a_value_adds_nothing() {
        let club = functions(&[function("play", [1, 9], &list("calls", &[""; 0]))]);
        with_run(Given { files: &[("club.go", &club)], ..Given::default() }, |cx| {
            let mut tail = crate::tail::Tail::new(cx, Links::default());
            assert!(cx.tables.invoke_sites.is_none());
            super::super::value_flow_links(&mut tail).unwrap();
            assert!(tail.links.order().is_empty() && tail.needs.is_empty());
        });
    }
}
