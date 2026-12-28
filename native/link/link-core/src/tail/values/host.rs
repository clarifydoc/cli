//! What the solver asks of the linker (`ValueFlowHost`).

use super::held_calls::HeldCalls;
use super::requirements::Requirements;
use crate::tail::fanouts::requirement::{may_be_default_of, Same};
use crate::tail::{LinkId, LinkSet, Links, SolveOptions, Ties};
use crate::{Cx, Res, TypeRef};
use link_api::Text;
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
    pub fn new(cx: Cx<'r, 'm>, links: &'h mut Links, fanouts: [&[LinkId]; 2], options: SolveOptions) -> Res<Self> {
        unwritten!("valueFlowLinks", 11604; cx, links, fanouts, options)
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
        unwritten!("valueFlowLinks.classOfType", 11702; self, file, written)
    }

    /// The class that a class of the file extends.
    pub(in crate::tail) fn parent_of(&self, file: FileId, name: Text) -> Res<Option<TypeRef>> {
        unwritten!("valueFlowLinks.parentOf", 11714; self, file, name)
    }

    pub(in crate::tail) fn imported_binding(&self, file: FileId, name: Text) -> Res<Option<ImportedBinding>> {
        unwritten!("valueFlowLinks.importedBinding", 11722; self, file, name)
    }

    /// The other files whose names the file sees as its own (a package of Go: the files of its directory).
    pub(in crate::tail) fn shared_module_files(&self, file: FileId) -> Res<Rc<[FileId]>> {
        unwritten!("valueFlowLinks.sharedModuleFiles", 11731; self, file)
    }
}
