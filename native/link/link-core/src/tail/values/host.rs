//! What the solver asks of the linker (`ValueFlowHost`).

use super::held_calls::HeldCalls;
use super::requirements::Requirements;
use crate::basics::packages::same_directory_package;
use crate::classes::plain_symbol;
use crate::flow::has_value_flow_facts;
use crate::tail::fanouts::requirement::{may_be_default_of, Same};
use crate::tail::{pick_overloads, LinkId, LinkSet, Links, SolveOptions, Ties};
use crate::visible::packages::project_of;
use crate::{Cx, Res, TypeRef};
use js_regex::js_regex;
use link_api::{NumberSet, NumberTable, Text};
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
    /// answers them: [`Tail::fanout`](crate::tail::Tail::fanout) and [`Tail::overrides`](crate::tail::Tail::overrides).
    ///
    /// A copy knows no call of its own: the solver's arguments are stated for a line and a name, so the calls of one name on a
    /// line bind together. Only the links into a name that the file declares more than once are copied.
    // port: src/core/symbol-linker.ts#valueFlowLinks@8a66d7c6f644
    pub fn new(cx: Cx<'r, 'm>, links: &'h mut Links, fanouts: [&[LinkId]; 2], options: SolveOptions) -> Res<Self> {
        let requirements = Requirements::of(links, fanouts);
        let overloaded_targets = overloaded_targets(cx);
        let held_calls = HeldCalls::of(cx, links);
        let mut read = links.order().to_vec();
        let (mut kept, mut overloaded, mut ties) = (LinkSet::default(), LinkSet::default(), Ties::default());
        if !overloaded_targets.is_empty() || !held_calls.copies.is_empty() {
            let mut copies = Vec::new();
            for link in &mut read {
                let of = *links.get(*link);
                if overloaded_targets.contains((of.target_file, of.target_symbol)) {
                    *link = links.keep(of, None);
                    copies.push(*link);
                }
            }
            copies.extend(&held_calls.copies);
            let all = links.replace(copies);
            let chosen = pick_overloads(cx, links, Some(&mut ties));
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
        self.ties.0.iter().find(|(tied, _)| *tied == link).map(|(_, lines)| lines.as_slice())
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
        let language = run.language_of(file);
        if run.call_facts(language).is_some_and(|facts| facts.no_overloads == Some(true)) {
            return Ok(true);
        }
        let labels_bind = run.facts_for(language).is_some_and(|facts| facts.binding_labels.is_some());
        let type_key = run.ask(language).calls().map_or(Ok(None), |calls| calls.overload_type_key())?;
        may_be_default_of(run, requirement, body, Same { type_key, labels_bind })
    }

    /// The class that the file declares by the name.
    pub(in crate::tail) fn class_at(&self, file: FileId, name: Text) -> Option<Id<ClassInfo>> {
        self.cx.class_of(TypeRef { name, file })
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

    /// The class that a class of the file extends.
    pub(in crate::tail) fn parent_of(&self, file: FileId, name: Text) -> Res<Option<TypeRef>> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        let Some(parent) = cx.parent_class_of(TypeRef { name, file })? else { return Ok(None) };
        let written = texts.get(parent.name);
        let twin = cx.class_of(parent).filter(|_| written.contains("@L"));
        let name = twin.map_or_else(|| texts.keep(&plain_symbol(written)), |class| cx.count_name_of(parent.file, class));
        Ok(Some(TypeRef { name, ..parent }))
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
fn overloaded_targets(cx: Cx) -> NumberTable<(FileId, Text), ()> {
    let (run, model) = (cx.run, cx.run.model());
    let mut twice = NumberTable::default();
    if !has_value_flow_facts(run) {
        return twice;
    }
    for file in run.files() {
        let mut seen = NumberSet::default();
        let mut note = |symbol: Text| {
            if !seen.insert(symbol) {
                twice.set((file.file_path, symbol), ());
            }
        };
        file.functions.of(model).iter().for_each(|function| note(function.name.into()));
        for class in file.classes.of(model) {
            class.methods.of(model).iter().for_each(|method| note(run.texts.member(run.class_name(class), method.name)));
        }
    }
    twice
}
