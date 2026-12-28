//! The names that types are written by, and what they may mean where a call stands.

use super::super::kinds::is_type_argument_kind;
use super::super::{CallSite, LinkId, OverloadId, Picking};
use crate::basics::filled::filled_params;
use crate::basics::names::{before_last, last_step};
use crate::classes::declaration::is_type_part;
use crate::contracts::class_type_parameters;
use crate::languages::family_of;
use crate::markers::has_marker;
use crate::name_set::NameSet;
use crate::{Res, Stop};
use link_api::{once_or_try, ByText, Cached, NamesInSight, NumberMap, Text};
use link_shared::written::is_word;
use model::{FileId, FunctionInfo, Id, List, Str};
use std::cell::{Cell, OnceCell};
use std::rc::Rc;

/// The aliases of the project (`projectAliases`).
pub(in crate::tail::overloads) struct ProjectAliases {
    pub names: NameSet,
    /// `Owner::Alias`
    pub members: NameSet,
}

/// The type parameters that each function sees which sees any.
type Seen = NumberMap<Id<FunctionInfo>, Rc<NameSet>>;

/// The names of the project, each group read when it is first asked for.
#[derive(Default)]
pub(super) struct Names {
    /// The type parameters of the classes of each name (`classParameterNames`).
    of_classes: OnceCell<NumberMap<Text, Vec<Text>>>,
    /// By file (`parametersInSight`).
    in_sight: Cached<FileId, Rc<Seen>>,
    aliases: OnceCell<Rc<ProjectAliases>>,
    /// `namesOfProject`
    given: OnceCell<Rc<NameSet>>,
    /// Where a type of each path is declared, and whether only its file sees it (`declarations`).
    declarations: OnceCell<NumberMap<Text, Vec<(FileId, bool)>>>,
}

/// Lines in which type parameters are seen.
struct Scope {
    line: u32,
    end_line: u32,
    names: Rc<[Text]>,
}

/// The path of a class as it is held against what a type writes (`Club.Kit` is `Club::Kit`).
fn path_of(name: &str) -> String {
    name.replace('.', "::")
}

/// The names in a written type (`/\w+/g`).
fn names_in(written: &str) -> impl Iterator<Item = &str> {
    written.split(|c: char| !is_word(c)).filter(|name| !name.is_empty())
}

impl<'m> Picking<'_, '_, 'm> {
    fn texts_of(&self, names: Option<List<Str>>) -> impl Iterator<Item = Text> + use<'m> {
        names.unwrap_or_default().of(self.cx.run.model()).iter().copied().map(Text::from)
    }

    /// The type parameters that the call sees: of its caller, of what holds that, of its class and the supertypes of it
    /// (`typeParametersAt`, symbol-linker.ts:3057). None where the site has another reading of its caller than the first.
    pub(in crate::tail::overloads) fn type_parameters_at(&self, site: &CallSite<'m>) -> Res<Rc<NameSet>> {
        let known = self.groups.names.in_sight.get_or_try(site.file, || Res::Ok(Rc::new(self.read_parameters_in_sight(site.file)?)))?;
        let seen = known.get(&site.function).filter(|_| site.reading == 0);
        Ok(seen.cloned().unwrap_or_else(|| Rc::new(NameSet::from_iter([]))))
    }

    /// The type parameters of the classes of the name and of what stands above them.
    fn parameters_of_class(&self, name: Text) -> Res<Rc<[Text]>> {
        let run = self.cx.run;
        let of_classes = self.groups.names.of_classes.get_or_init(|| {
            let mut names: NumberMap<Text, Vec<Text>> = NumberMap::default();
            for class in run.files().iter().flat_map(|file| file.classes.of(run.model())) {
                let own = class_type_parameters(run, class).of(run.model());
                if !own.is_empty() {
                    names.entry(run.class_name(class)).or_default().extend(own.iter().copied().map(Text::from));
                }
            }
            names
        });
        let above = self.cx.type_hierarchy()?.ancestors(run, run.texts.get(name));
        let above = above.iter().flat_map(|above| above.names.iter().copied());
        let types = std::iter::once(name).chain(above.filter(|above| *above != name));
        Ok(types.filter_map(|of| of_classes.get(&of)).flatten().copied().collect())
    }

    /// The same for every function of the file, which is read once from its first line to its last (`readParametersInSight`,
    /// symbol-linker.ts:3027).
    fn read_parameters_in_sight(&self, file: FileId) -> Res<Seen> {
        let model = self.cx.run.model();
        let analysis = self.cx.run.analysis(file);
        let classes = analysis.classes.of(model);
        let mut functions: Vec<Id<FunctionInfo>> = analysis.functions.ids().chain(classes.iter().flat_map(|class| class.methods.ids())).collect();
        functions.sort_by_key(|function| function.of(model).line);
        let mut scopes: Vec<Scope> = Vec::new();
        for function in functions.iter().map(|function| function.of(model)) {
            scopes.push(Scope { line: function.line, end_line: function.end_line, names: self.texts_of(function.type_parameter_names(model)).collect() });
        }
        for class in classes {
            scopes.push(Scope { line: class.line, end_line: class.end_line, names: self.parameters_of_class(self.cx.run.class_name(class))? });
        }
        scopes.retain(|scope| !scope.names.is_empty());
        scopes.sort_by_key(|scope| scope.line);
        let mut in_sight = Seen::default();
        let mut open: Vec<&Scope> = Vec::new();
        let mut coming = scopes.iter().peekable();
        for id in functions {
            let function = id.of(model);
            open.retain(|scope| scope.end_line >= function.line);
            while let Some(scope) = coming.next_if(|scope| scope.line <= function.line) {
                if scope.end_line >= function.line {
                    open.push(scope);
                }
            }
            let mut around = open.iter().filter(|scope| scope.end_line >= function.end_line).peekable();
            if around.peek().is_some() {
                in_sight.insert(id, Rc::new(around.flat_map(|scope| scope.names.iter().copied()).collect()));
            }
        }
        Ok(in_sight)
    }

    /// The names that an alias of the project declares, one that is named as its type too: each may stand for another type than
    /// a class of the name (`projectAliases`, symbol-linker.ts:3064).
    pub(in crate::tail::overloads) fn project_aliases(&self) -> Res<Rc<ProjectAliases>> {
        let run = self.cx.run;
        let read = || {
            let (mut names, mut members): (Vec<Text>, Vec<Text>) = Default::default();
            for file in run.files() {
                for of_kind in [file.tuple_type_aliases(run.model()), file.function_type_aliases(run.model()), file.other_type_aliases(run.model())] {
                    names.extend(self.texts_of(of_kind));
                }
                for class in file.classes.of(run.model()) {
                    for alias in class.member_type_aliases(run.model()).unwrap_or_default().rows(run.model()) {
                        names.push(alias.key.into());
                        let owner = path_of(run.texts.get(run.class_name(class)));
                        members.push(run.texts.keep(&format!("{owner}::{}", run.text(alias.key))));
                    }
                }
            }
            Rc::new(ProjectAliases { names: names.into_iter().collect(), members: members.into_iter().collect() })
        };
        Ok(self.groups.names.aliases.get_or_init(read).clone())
    }

    /// The simple names that the project gives a meaning: of its classes, those inside others too, of its aliases and of its
    /// type parameters (`projectTypeNames`, symbol-linker.ts:3075).
    pub(in crate::tail::overloads) fn project_type_names(&self) -> Res<Rc<NameSet>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let read = || {
            let mut names: Vec<Text> = self.project_aliases()?.names.to_vec();
            for file in run.files() {
                file.functions.of(model).iter().for_each(|function| names.extend(self.texts_of(function.type_parameter_names(model))));
                for class in file.classes.of(model) {
                    names.extend(self.texts_of(class.type_parameter_names(model)).chain(self.texts_of(class.type_parameters(model))));
                    class.methods.of(model).iter().for_each(|method| names.extend(self.texts_of(method.type_parameter_names(model))));
                    if !is_type_part(run, class) {
                        names.push(run.texts.keep(last_step(run.texts.get(run.class_name(class)))));
                    }
                }
            }
            Res::Ok(Rc::new(names.into_iter().collect()))
        };
        once_or_try(&self.groups.names.given, read).cloned()
    }

    /// Whether a type of the path (`Club::Kit`) is declared where the call can mean it: in its file, else in its language
    /// family, not private to a file of its own, and in its sub-project where it sees the file, or in a package that it
    /// imports by name. The same name declared anywhere else says nothing (`declaredFor`, symbol-linker.ts:3089).
    pub(in crate::tail::overloads) fn declared_for(&self, site: &CallSite<'m>, path: &str) -> Res<bool> {
        let (cx, run) = (self.cx, self.cx.run);
        let declarations = self.groups.names.declarations.get_or_init(|| {
            let mut declarations: NumberMap<Text, Vec<(FileId, bool)>> = NumberMap::default();
            for file in run.files() {
                for class in file.classes.of(run.model()).iter().filter(|class| !is_type_part(run, class)) {
                    let path = run.texts.keep(&path_of(run.texts.get(run.class_name(class))));
                    declarations.entry(path).or_default().push((file.file_path, has_marker(run, class, "private")));
                }
            }
            declarations
        });
        let project = |file: FileId| run.analysis(file).project_id;
        let family = |file: FileId| family_of(run, run.language_of(file));
        let in_sight = |file: FileId| -> Res<bool> {
            if family(file) != family(site.file) {
                return Ok(false);
            }
            if project(file) == project(site.file) {
                cx.part_visible(site.file, file)
            } else {
                Ok(cx.package_scope_of(site.file)?.contains(file))
            }
        };
        for (file, private) in declarations.get_text(&run.texts, path).into_iter().flatten() {
            if *file == site.file || !private && in_sight(*file)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The same for a type that is written by its short name inside what holds the call, whatever an alias of another type is
    /// called.
    pub(super) fn is_nested_around(&self, site: &CallSite<'m>, aliases: &ProjectAliases, path: &str) -> Res<bool> {
        let texts = &self.cx.run.texts;
        let class = site.class.map_or(String::new(), |class| path_of(texts.get(self.cx.run.class_name(class))));
        let mut within = class.as_str();
        while !within.is_empty() {
            let nested = format!("{within}::{path}");
            if aliases.members.has_text(texts, &nested) {
                return Ok(false);
            }
            if self.declared_for(site, &nested)? {
                return Ok(true);
            }
            within = before_last(within, "::");
        }
        Ok(false)
    }

    /// Whether the call passes a type as a value that the parameter of the overload surely does not take, as the language of
    /// the overload says (`refusesTypeArgument`, symbol-linker.ts:3107).
    pub(in crate::tail::overloads) fn refuses_type_argument(&self, overload: OverloadId, site: &CallSite<'m>, group: &[OverloadId], link: LinkId) -> Res<bool> {
        let (run, model, texts) = (self.cx.run, self.cx.run.model(), &self.cx.run.texts);
        let declared = self.overload(overload);
        let Some(kinds) = site.arg_kinds(model).filter(|kinds| kinds.iter().any(|kind| is_type_argument_kind(texts.get(*kind)))) else { return Ok(false) };
        let Some(calls) = run.ask(run.language_of(declared.file)).calls() else { return Ok(false) };
        let Some(refuses) = calls.refuses_argument()? else { return Ok(false) };
        let named = self.labels_of(site, group, link)?;
        if !named.bound || named.positional.is_none() {
            return Ok(false);
        }
        let is_function = calls.is_function_type()?;
        let params = &declared.params;
        let takes_function = |at: usize| {
            let written = params[at].written().filter(|of| *of != Text::EMPTY);
            written.zip(is_function).is_some_and(|(of, is_function)| is_function(texts.get(of)))
        };
        let fit: Vec<_> = params.iter().map(|param| param.fit(run)).collect();
        let Some(filled) = filled_params(texts.find("_"), &fit, declared.variadic, &named, &takes_function) else { return Ok(false) };
        let aliases = self.project_aliases()?;
        let in_sight = self.type_parameters_at(site)?;
        // A name that a type writes and that may stand for any other. One that the parameter writes may be a type inside what
        // holds the overload.
        let is_open = |name: &str, of_parameter: bool| -> Res<bool> {
            Ok(in_sight.has_text(texts, name)
                || declared.type_parameters.as_ref().is_some_and(|own| own.has_text(texts, name))
                || aliases.names.has_text(texts, name) && !self.is_nested_around(site, &aliases, name)?
                || of_parameter
                    && self.project_type_names()?.has_text(texts, name)
                    && !self.is_nested_around(site, &aliases, name)?
                    && !self.declared_for(site, name)?)
        };
        for (at, kind) in kinds.iter().enumerate() {
            let kind = texts.get(*kind);
            let written = filled.get(at).filter(|_| is_type_argument_kind(kind)).and_then(|at| params[*at].written());
            let Some(written) = written.map(|of| texts.get(of)).filter(|written| !written.is_empty()) else { continue };
            let mut open: Vec<&str> = Vec::new();
            for (name, of_parameter) in names_in(kind).map(|name| (name, false)).chain(names_in(written).map(|name| (name, true))) {
                if !open.contains(&name) && is_open(name, of_parameter)? {
                    open.push(name);
                }
            }
            let stopped: Cell<Option<Stop>> = Cell::new(None);
            let is_declared = |name: &str| {
                let path = path_of(name);
                let found = self.is_nested_around(site, &aliases, &path).and_then(|nested| Ok(nested || self.declared_for(site, &path)?));
                found.unwrap_or_else(|stop| {
                    stopped.set(Some(stop));
                    false
                })
            };
            let refused = refuses(kind, written, &NamesInSight { open: &|name| open.contains(&name), declared: &is_declared });
            if let Some(stop) = stopped.get() {
                return Err(stop);
            }
            if refused == Some(true) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
