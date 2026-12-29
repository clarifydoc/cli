//! Finds the action, or the mutation, that a name stands for in the stores of a project.

use super::factories::{FactoryAction, FactoryActions, Section};
use super::names::{imported_name, local_name, own_export};
use super::registry::{spread_in, Module, Root, Stores};
use crate::prop_values::constant_value;
use js_regex::js_regex;
use link_api::{Cached, NotAnswered, NumberSet, PerFile, Res, Text};
use link_shared::dispatch::{DispatchCx, Spot};
use model::{said, says, CallInfo, ClassInfo, FileId, FunctionInfo};
use std::rc::Rc;

/// How many classes a method is looked for in: that of the receiver and those above it.
const MAX_CLASSES: u32 = 5;

/// An action: the function that it is, unless it is written inside a call, and what else it reaches.
#[derive(Clone)]
pub struct Hit<'m> {
    pub file: FileId,
    pub function: Option<&'m FunctionInfo>,
    pub methods: Vec<Method>,
}

/// A method that an action calls on what the module hands to it.
#[derive(Clone, Copy)]
pub struct Method {
    pub at: Spot,
    /// The class that the receiver has, and its file, where the method is one of a class above it.
    pub through: Option<(Text, FileId)>,
}

/// A function whose name is a constant: `[ACTIONS.LOAD_CLUBS]() {…}`.
struct Computed<'m> {
    section: Section,
    constant: &'m str,
    function: &'m FunctionInfo,
}

/// The actions of all stores.
pub struct Actions<'s, 'c, 'r, 'm> {
    pub stores: &'s Stores<'c, 'r, 'm>,
    /// The files of the modules that say `namespaced: true`: their actions answer to their namespace alone.
    namespaced: NumberSet<FileId>,
    /// Whether some file has a function whose name is a constant, among the actions and among the mutations.
    has_computed: [bool; 2],
    computed: PerFile<Vec<Computed<'m>>>,
    factories: Cached<(Section, Module), Rc<FactoryActions<'m>>>,
    everywhere: Cached<(Section, Text), Rc<Vec<Hit<'m>>>>,
    all_roots: Vec<Root>,
}

impl<'s, 'c, 'r, 'm> Actions<'s, 'c, 'r, 'm> {
    pub fn of(stores: &'s Stores<'c, 'r, 'm>) -> Self {
        let all_roots: Vec<Root> = (0..stores.roots().len()).collect();
        let modules = all_roots.iter().flat_map(|root| stores.tree(*root).rows()).map(|(_, module)| *module);
        let mut actions = Actions {
            stores,
            namespaced: modules.filter(|module| is_namespaced(stores.cx, *module)).map(|module| module.file).collect(),
            has_computed: [false; 2],
            computed: PerFile::default(),
            factories: Cached::default(),
            everywhere: Cached::default(),
            all_roots,
        };
        for section in [Section::Actions, Section::Mutations] {
            actions.has_computed[section as usize] =
                stores.cx.files().any(|file| actions.computed_of(file.file_path).iter().any(|function| function.section == section));
        }
        actions
    }

    /// The one action that the name stands for where the caller says it. `local` is a name that the context of an action takes
    /// (`dispatch('load')`): it is first one of the caller's own module.
    pub fn pick(&self, key: Text, caller: FileId, local: bool, section: Section) -> Res<Option<Hit<'m>>> {
        let name = self.stores.cx.run.texts.get(key);
        if local {
            let mut own = Vec::new();
            for (root, namespace) in self.stores.owners(caller) {
                let name = [self.stores.cx.run.texts.get(*namespace), "/", name].concat();
                own.extend(self.hits(&name, &[*root], section)?);
            }
            if let [own] = &distinct(own)[..] {
                return Ok(Some(own.clone()));
            }
        }
        let everywhere = self.everywhere.get_or_try((section, key), || self.hits(name, &self.all_roots, section).map(Rc::new))?;
        if everywhere.len() <= 1 {
            return Ok(everywhere.first().cloned());
        }
        // Several stores answer: that of the caller's app is meant.
        let preferred = self.stores.preferred(caller)?;
        if preferred.is_empty() || preferred.len() == self.all_roots.len() {
            return Ok(None);
        }
        Ok(match &self.hits(name, preferred, section)?[..] {
            [only] => Some(only.clone()),
            _ => None,
        })
    }

    /// The actions that the name stands for in these stores, each once.
    fn hits(&self, key: &str, among: &[Root], section: Section) -> Res<Vec<Hit<'m>>> {
        let mut parts: Vec<&str> = key.split('/').filter(|part| !part.is_empty()).collect();
        let Some(action) = parts.pop() else { return Ok(Vec::new()) };
        // `[LOAD_CLUBS]() {…}` with `LOAD_CLUBS = 'clubs/load'` in a store without namespaces: all of the name is the action's.
        if !parts.is_empty() && self.has_computed[section as usize] {
            let mut whole = Vec::new();
            for root in among {
                let modules = self.stores.tree(*root).rows().iter().map(|(_, module)| module.file);
                for file in std::iter::once(self.stores.roots()[*root]).chain(modules).filter(|file| !self.namespaced.contains(file)) {
                    whole.extend(self.computed_action(file, key, section)?);
                }
            }
            if !whole.is_empty() {
                return Ok(distinct(whole));
            }
        }
        let mut hits = Vec::new();
        if parts.is_empty() {
            // An action of the root, or one of a module without a namespace.
            let mut asked = NumberSet::default();
            for root in among {
                let modules = self.stores.tree(*root).rows().iter().map(|(_, module)| module.file);
                for file in std::iter::once(self.stores.roots()[*root]).chain(modules) {
                    if asked.insert(file) && !self.namespaced.contains(&file) {
                        hits.extend(self.written_action(file, action, section)?);
                    }
                }
            }
            return Ok(distinct(hits));
        }
        let Some(namespace) = self.stores.cx.run.texts.find(&parts.join("/")) else { return Ok(hits) };
        for root in among {
            let Some(module) = self.stores.tree(*root).get(namespace) else { continue };
            hits.extend(match self.written_action(module.file, action, section)? {
                Some(hit) => Some(hit),
                None => self.factory_action(*module, action, section)?,
            });
        }
        Ok(distinct(hits))
    }

    /// The action that the file of a module, or one that it imports, has under a constant of this value.
    fn computed_action(&self, module: FileId, value: &str, section: Section) -> Result<Option<Hit<'m>>, NotAnswered> {
        let cx = self.stores.cx;
        for file in self.stores.own_files_of(module)? {
            for Computed { constant, function, .. } in self.computed_of(file).iter().filter(|function| function.section == section) {
                let named = constant_value(cx.run, &|source, from| cx.resolve_target(source, from), file, constant)?;
                if named.is_some_and(|named| cx.run.texts.get(named) == value) {
                    return Ok(Some(Hit::of(file, function)));
                }
            }
        }
        Ok(None)
    }

    fn computed_of(&self, file: FileId) -> &[Computed<'m>] {
        let run = self.stores.cx.run;
        self.computed.of(run, file, || {
            let constants = run.analysis(file).functions.of(run.model()).iter().flat_map(|function| {
                let name = run.text(function.name);
                let constant = |section, written: Option<&'m str>| Some(Computed { section, constant: written?, function });
                let sections = name.ends_with(']').then(|| {
                    [
                        constant(Section::Actions, js_regex!(r"(?:^|\.)actions\.\[([^\]]+)\]$").first_group(name)),
                        constant(Section::Mutations, js_regex!(r"(?:^|\.)mutations\.\[([^\]]+)\]$").first_group(name)),
                    ]
                });
                sections.into_iter().flatten().flatten()
            });
            constants.collect()
        })
    }

    /// The action that a module writes in its table, in its own file or in one that it imports.
    fn written_action(&self, module: FileId, action: &str, section: Section) -> Result<Option<Hit<'m>>, NotAnswered> {
        let run = self.stores.cx.run;
        let is_written = |function: &&FunctionInfo| {
            let table = run.text(function.name).strip_suffix(action).and_then(|table| table.strip_suffix('.'));
            table.and_then(|table| table.strip_suffix(section.name())).is_some_and(|before| before.is_empty() || before.ends_with('.'))
        };
        for file in self.stores.own_files_of(module)? {
            if let Some(function) = run.analysis(file).functions.of(run.model()).iter().find(is_written) {
                return Ok(Some(Hit::of(file, function)));
            }
        }
        if let Some(named) = self.computed_action(module, action, section)? {
            return Ok(Some(named));
        }
        // `actions: { …, ...readActions }`.
        let Some(table) = run.texts.find(section.name()) else { return Ok(None) };
        for file in self.stores.own_files_of(module)? {
            for spread in spread_in(self.stores.cx, file, table) {
                if let Some(hit) = self.spread_action(file, spread, action, 0)? {
                    return Ok(Some(hit));
                }
            }
        }
        Ok(None)
    }

    /// The action in a table that a file spreads in, or in one that this table spreads in.
    fn spread_action(&self, file: FileId, name: Text, action: &str, depth: u32) -> Result<Option<Hit<'m>>, NotAnswered> {
        let cx = self.stores.cx;
        let run = cx.run;
        let from = imported_name(cx, file, name)?;
        let (module, table) = from.map_or((file, name), |(module, exported)| (module, local_name(cx, module, exported)));
        let functions = run.analysis(module).functions.of(run.model());
        let named =
            |function: &&FunctionInfo, table: &str| run.text(function.name).strip_suffix(action).and_then(|before| before.strip_suffix('.')) == Some(table);
        let of_table = functions.iter().find(|function| named(function, run.texts.get(table)));
        // `export default { load() {…} }`: the table has no name, and the facts give its functions with their own or behind `default`.
        let is_unnamed = || {
            let is_default = from.is_some_and(|(_, exported)| run.texts.get(exported) == "default");
            is_default
                && run
                    .analysis(module)
                    .exports
                    .of(run.model())
                    .iter()
                    .any(|export| run.text(export.name) == "default" && !says(export.source_name) && !says(export.source))
        };
        let function = of_table.or_else(|| {
            let of_default = |function: &&FunctionInfo| run.text(function.name) == action || named(function, "default");
            is_unnamed().then(|| functions.iter().find(of_default)).flatten()
        });
        if let Some(function) = function {
            return Ok(Some(Hit::of(module, function)));
        }
        if depth >= super::MAX_TABLES {
            return Ok(None);
        }
        for inner in spread_in(cx, module, table) {
            if let Some(hit) = self.spread_action(module, inner, action, depth + 1)? {
                return Ok(Some(hit));
            }
        }
        Ok(None)
    }

    /// The action of a module that a function of the project builds.
    fn factory_action(&self, module: Module, action: &str, section: Section) -> Res<Option<Hit<'m>>> {
        let table = self.factories.get_or_try((section, module), || self.stores.built_by_factory(module, section, 509).map(Rc::new))?;
        let actions = self.stores.cx.run.texts.find(action).and_then(|action| table.get(action)).map_or(&[][..], Vec::as_slice);
        let mut hits = Vec::new();
        for action in actions {
            hits.extend(self.hit_of(action)?);
        }
        let mut hits = distinct(hits);
        Ok(if hits.len() == 1 { hits.pop() } else { None })
    }

    fn hit_of(&self, action: &FactoryAction<'m>) -> Result<Option<Hit<'m>>, NotAnswered> {
        let run = self.stores.cx.run;
        let model = run.model();
        Ok(match action {
            FactoryAction::Function(file, function) => Some(Hit::of(*file, function)),
            FactoryAction::Inline { file, lines: (line, end) } => {
                // Its calls are those that the function around it has on its lines.
                let analysis = run.analysis(*file);
                let around = analysis
                    .functions
                    .of(model)
                    .iter()
                    .filter(|function| run.text(function.name) == "<setup>" || (function.line <= *line && function.end_line >= *end));
                let calls = around.flat_map(|function| function.calls.of(model)).filter(|call| (*line..=*end).contains(&call.line));
                let imports = |name: Text| run.imports_of(*file).iter().any(|import| run.specifiers(import).has(name));
                let declares = |name: Text| analysis.classes.of(model).iter().any(|class| run.class_name(class) == name);
                let methods = self.methods_called(calls, |name| if imports(name) || declares(name) { vec![(*file, name)] } else { Vec::new() })?;
                (!methods.is_empty()).then_some(Hit { file: *file, function: None, methods })
            }
            FactoryAction::Helper { file, function, bound } => {
                // A call on a parameter to which the module has bound a class.
                let named = |name: Text| bound.iter().rev().find(|(param, _)| *param == name).map_or_else(Vec::new, |(_, names)| names.clone());
                Some(Hit { file: *file, function: Some(function), methods: self.methods_called(function.calls.of(model).iter(), named)? })
            }
            FactoryAction::Unknown => None,
        })
    }

    /// The methods that the calls run, each once. `names_for` says which classes the receiver of a call stands for.
    fn methods_called<'q>(
        &self,
        calls: impl Iterator<Item = &'q CallInfo>,
        names_for: impl Fn(Text) -> Vec<(FileId, Text)>,
    ) -> Result<Vec<Method>, NotAnswered> {
        let run = self.stores.cx.run;
        let mut methods: Vec<Method> = Vec::new();
        for call in calls {
            let Some((head, member)) = run.text(call.name).split_once('.') else { continue };
            if head.is_empty() || member.is_empty() || member.contains('.') {
                continue;
            }
            let Some(head) = run.texts.find(head) else { continue };
            for (file, name) in names_for(head) {
                let Some(method) = method_of(self.stores.cx, file, name, member)? else { continue };
                if !methods.iter().any(|known| (known.at.file, known.at.symbol) == (method.at.file, method.at.symbol)) {
                    methods.push(method);
                }
            }
        }
        Ok(methods)
    }
}

impl<'m> Hit<'m> {
    fn of(file: FileId, function: &'m FunctionInfo) -> Self {
        Hit { file, function: Some(function), methods: Vec::new() }
    }

    fn is_same(&self, other: &Hit) -> bool {
        let is_same_method = |(one, other): (&Method, &Method)| (one.at.file, one.at.symbol) == (other.at.file, other.at.symbol);
        self.file == other.file
            && match (self.function, other.function) {
                (Some(one), Some(other)) => (one.name, one.line) == (other.name, other.line),
                (None, None) => self.methods.len() == other.methods.len() && self.methods.iter().zip(&other.methods).all(is_same_method),
                _ => false,
            }
    }
}

/// Every action once. The last of those that are the same stands at the place of the first.
// port: src/extractors/plugins/javascript/vuex.ts#distinct@b14757c16470
fn distinct(hits: Vec<Hit>) -> Vec<Hit> {
    let mut distinct: Vec<Hit> = Vec::new();
    for hit in hits {
        match distinct.iter_mut().find(|known| known.is_same(&hit)) {
            Some(known) => *known = hit,
            None => distinct.push(hit),
        }
    }
    distinct
}

fn is_namespaced(cx: &DispatchCx, module: Module) -> bool {
    let shapes = super::registry::shapes_of(cx, module.file);
    let named = shapes.and_then(|shapes| shapes.namespaced).unwrap_or_default().of(cx.run.model());
    !named.is_empty() && [module.exported, local_name(cx, module.file, module.exported)].iter().any(|name| named.iter().any(|named| *named == *name))
}

/// The method of the class that a name of a file stands for: of a class, or of an instance that another file exports
/// (`export default new Clubs()`). It is declared there or in a class above it.
// port: src/extractors/plugins/javascript/vuex.ts#methodOf@006b992b3051
fn method_of(cx: &DispatchCx, file: FileId, name: Text, method: &str) -> Result<Option<Method>, NotAnswered> {
    let run = cx.run;
    let Some((class_file, class)) = class_named(cx, file, name)? else { return Ok(None) };
    let (mut at_file, mut at) = (class_file, class);
    for depth in 0..MAX_CLASSES {
        let own = at.methods.of(run.model()).iter().find(|own| run.text(own.name) == method && own.is_constructor(run.model()).is_none());
        if let Some(own) = own {
            let symbol = run.texts.member(run.class_name(at), own.name);
            let through = (depth > 0).then(|| (run.class_name(class), class_file)).filter(|(class, _)| class.said().is_some());
            return Ok(Some(Method { at: Spot { file: at_file, symbol, line: own.line }, through }));
        }
        let Some(above) = said(at.extends) else { break };
        let Some(above) = class_named(cx, at_file, above.into())? else { break };
        (at_file, at) = above;
    }
    Ok(None)
}

fn class_named<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, name: Text) -> Result<Option<(FileId, &'m ClassInfo)>, NotAnswered> {
    let run = cx.run;
    let own =
        |file: FileId, name: Text| run.analysis(file).classes.of(run.model()).iter().find(|class| run.class_name(class) == name).map(|class| (file, class));
    if let Some(own) = own(file, name) {
        return Ok(Some(own));
    }
    let Some((module, exported)) = imported_name(cx, file, name)? else { return Ok(None) };
    let instance_of = own_export(cx, module, exported).and_then(|export| export.instance_of).map(Text::from);
    Ok(own(module, instance_of.unwrap_or_else(|| local_name(cx, module, exported))))
}
