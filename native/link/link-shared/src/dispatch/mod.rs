//! What a dispatch resolver is and what it is given: a rule of a language that links the code which sends something (an
//! event, a command, a click in a page) to the code that then runs, where no call names it. A resolver lies in the crate of
//! its language; the linker runs all of them behind its other steps and knows none by name.

mod classes;
mod functions;
mod link;
mod route_data;
mod route_paths;
mod seen;
#[cfg(test)]
mod tests;
mod without_linker;

pub use classes::{each_class, ClassAt, Classes};
pub use functions::{class_named, function_named, functions_of, setup_of, symbol_of, COMPONENT, SETUP};
pub use link::{DispatchLink, Spot, Usage, Ways};
pub use route_data::{facts_of, read_data, Data};
pub use route_paths::{is_marked, is_served, same_verb};
pub use seen::SeenFiles;
pub use without_linker::without_linker;

use crate::FilePathMap;
use link_api::{NotAnswered, NumberSet, Res, Run, Text};
use model::{ClassInfo, FileAnalysis, FileId, FunctionInfo, Language, RouteInfo, Str};
use std::rc::Rc;

/// Whose a resolver is: the plugin that has it.
#[derive(Clone, Copy)]
pub struct Owner {
    /// The languages of the plugin that have the resolver. It runs once for all of them.
    pub of: &'static [Language],
    /// The languages of which one file is enough for the plugin to be loaded. Without one the resolver does not run, though
    /// there be files that it sees.
    pub loaded_with: &'static [Language],
}

impl Owner {
    /// A plugin that files of its own languages load, and no others.
    pub const fn alone(of: &'static [Language]) -> Self {
        Owner { of, loaded_with: of }
    }
}

/// A resolver (`DispatchResolver`). The table of them is in `link-plugins`.
pub struct Resolver {
    /// Not a name for it alone: two resolvers of two languages can have the same one.
    pub id: &'static str,
    /// The languages whose plugins have it ([`Owner::of`]).
    pub of: &'static [Language],
    /// [`Owner::loaded_with`].
    pub loaded_with: &'static [Language],
    /// The languages of the files it sees.
    pub languages: &'static [Language],
    /// Where its links come in the output: the resolvers run by this number, equal ones in the order of their list.
    pub priority: i32,
    pub resolve: Resolve,
    /// The id as a link holds it.
    pub strategy: Str,
}

/// The links of a resolver, in the order in which the TypeScript pushes them. It writes nothing but texts of the run, and
/// says neither strategy nor that a link is a dispatch: who runs it does.
pub type Resolve = fn(&DispatchCx) -> Res<Vec<DispatchLink>>;

impl Resolver {
    pub const fn new(id: &'static str, owner: Owner, languages: &'static [Language], priority: i32, resolve: Resolve) -> Self {
        Resolver { id, of: owner.of, loaded_with: owner.loaded_with, languages, priority, resolve, strategy: Str::of_resolver(id) }
    }
}

/// What a resolver is given: the run, and of it the files of the resolver's languages. The facts are read as everywhere, and
/// what the linker has patched through the run ([`Run::class_name`], [`Run::class_namespace`], [`Run::specifiers`]).
///
/// The TypeScript hands a resolver a list of analyses and keeps maps from a path to one. Here a file is its [`FileId`]:
/// `byPath.get(path)` is [`DispatchCx::file`], `byPath.has(found)` is [`DispatchCx::sees`], and `a === b` compares two
/// numbers. No two files of a run have one path.
pub struct DispatchCx<'r, 'm> {
    pub run: &'r Run<'m>,
    /// The files, and what is made of them once for all resolvers of the same languages.
    pub seen: Rc<SeenFiles<'r, 'm>>,
    /// The member lookup of the linker (`run.members`).
    pub members: Rc<dyn Members<'m> + 'r>,
    pub dropped_routes: Rc<NumberSet<(FileId, u32)>>,
}

impl<'r, 'm> DispatchCx<'r, 'm> {
    /// The files that the resolver sees, in the order of the analyses.
    pub fn files(&self) -> impl Iterator<Item = &'m FileAnalysis> + Clone + use<'_, 'r, 'm> {
        self.seen.files().iter().map(|file| self.run.analysis(*file))
    }

    /// Those of one language.
    pub fn files_of(&self, language: Language) -> impl Iterator<Item = &'m FileAnalysis> + Clone + use<'_, 'r, 'm> {
        self.files().filter(move |file| file.language == language)
    }

    /// Whether the file is one of those.
    pub fn sees(&self, file: FileId) -> bool {
        self.seen.holds(self.run.language_of(file))
    }

    /// The file of a path, where the resolver sees it.
    pub fn file(&self, path: &str) -> Option<FileId> {
        self.run.file(path).filter(|file| self.sees(*file))
    }

    /// What an import can name among the files that the resolver sees (`buildFilePathMap(analyses)`), made when it is first
    /// asked for.
    pub fn paths(&self) -> Result<&FilePathMap<'r, 'm>, NotAnswered> {
        self.seen.paths()
    }

    /// The file that an import names (`resolveTarget(source, from, filePathMap)`). `from` is a file the resolver sees.
    pub fn resolve_target(&self, source: &str, from: FileId) -> Result<Option<FileId>, NotAnswered> {
        self.paths()?.resolve_target(source, from)
    }

    /// The same, where the resolver sees that file.
    pub fn resolve_seen(&self, source: &str, from: FileId) -> Result<Option<FileId>, NotAnswered> {
        Ok(self.resolve_target(source, from)?.filter(|file| self.sees(*file)))
    }

    /// The routes of a file but for those that the linker has dropped, since nothing registers them: whoever reads
    /// `routes` of the record instead sees them.
    pub fn routes_of(&self, file: FileId) -> impl Iterator<Item = &'m RouteInfo> + use<'_, 'r, 'm> {
        let routes = self.run.analysis(file).routes.of(self.run.model());
        let is_kept = move |number: usize| self.dropped_routes.is_empty() || !self.dropped_routes.contains(&(file, number as u32));
        routes.iter().enumerate().filter(move |(number, _)| is_kept(*number)).map(|(_, route)| route)
    }
}

/// How the linker finds a member that a resolver names by class and name. A resolver decides which class and which name;
/// where the member is declared and which overload is meant is the linker's affair (`MemberLookup`).
pub trait Members<'m> {
    /// Every declaration of the member that the class of the file answers to: its own overloads, else those of the nearest
    /// class above it that has the member. Nothing where none has it.
    fn declared(&self, class: Text, class_file: FileId, name: Text) -> Res<Vec<Declared<'m>>>;

    /// The places of the functions that a call with that many arguments fits; all of them where it fits none. Only their
    /// parameters count.
    fn fitting(&self, group: &[&'m FunctionInfo], arguments: u32) -> Vec<usize>;
}

/// A declaration that a member lookup came to (`DeclaredMember`).
#[derive(Clone, Copy)]
pub struct Declared<'m> {
    pub file: FileId,
    /// The class that declares it. Its name is [`Run::class_name`].
    pub class: &'m ClassInfo,
    pub method: &'m FunctionInfo,
}
