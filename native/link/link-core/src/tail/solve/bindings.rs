//! What each function and each file binds, and the types that they declare their names with.

use super::scopes::{ScopeId, Scopes};
use crate::Cx;
use link_api::{NumberMap, NumberSet, PerFile, Text};
use link_shared::destructured_props;
use model::{says, FileId, FunctionInfo, Num, ValueFlowFact};
use std::cell::OnceCell;

/// The name of the block that a function takes without a parameter for it; no source spells it.
pub(super) const BLOCK_ARG: &str = "&";

/// The names of a function or a file. They are only asked for.
struct Names(Vec<Text>);

impl Names {
    fn of(mut names: Vec<Text>) -> Self {
        names.sort_unstable_by_key(|name| name.index());
        names.dedup();
        Names(names)
    }

    fn contains(&self, name: Text) -> bool {
        self.0.binary_search_by_key(&name.index(), |name| name.index()).is_ok()
    }
}

/// What is bound where. Every answer is made when it is first asked for, and none depends on the solve.
pub(super) struct Bindings {
    own: Vec<OnceCell<Names>>,
    /// The names that some function of the file binds: one that none does has no function around it to be searched for.
    in_file: PerFile<Names>,
    /// The names that the code of the module binds.
    module: NumberMap<FileId, NumberSet<Text>>,
    /// Those to which it gives a value of their own (the result of a call, the value of another name), where the others only have
    /// functions stored into them.
    rebound: NumberMap<FileId, NumberSet<Text>>,
    module_types: PerFile<NumberMap<Text, Text>>,
}

impl Bindings {
    // port: src/core/value-flow.ts#solve@a70ddfba2bea
    pub(super) fn of(cx: Cx, scopes: &Scopes) -> Self {
        let model = cx.run.model();
        let (mut module, mut rebound) = (NumberMap::<FileId, NumberSet<Text>>::default(), NumberMap::default());
        for scope in scopes.ids().map(|scope| scopes.get(scope)).filter(|scope| cx.is_setup(scope.symbol)) {
            let (mut names, mut own) = (NumberSet::default(), NumberSet::default());
            for fact in &scope.facts {
                let Some(to) = written(cx, fact).filter(|to| to.member.is_none()) else { continue };
                names.insert(to.name.into());
                let is_own = match fact {
                    ValueFlowFact::Result(_) => true,
                    ValueFlowFact::Copy(copy) => copy.of(model).from.of(model).name != to.name,
                    _ => false,
                };
                if is_own {
                    own.insert(to.name.into());
                }
            }
            module.insert(scope.file, names);
            rebound.insert(scope.file, own);
        }
        // What a function writes to a name that it does not declare is there for the whole file.
        for scope in scopes.ids().map(|scope| scopes.get(scope)) {
            for to in scope.facts.iter().filter_map(|fact| written(cx, fact)).filter(|to| to.module(model) == Some(true)) {
                module.entry(scope.file).or_default().insert(to.name.into());
            }
        }
        Bindings { own: scopes.ids().map(|_| OnceCell::new()).collect(), in_file: PerFile::default(), module, rebound, module_types: PerFile::default() }
    }

    /// Whether the function binds the name itself: as a parameter, as a local that such a one is taken apart into, as a typed
    /// local, or by a fact of its own. The code outside functions binds names of the module, and no locals.
    // port: src/core/value-flow.ts#solve.boundNames@BOUNDNAMES
    pub(super) fn binds(&self, cx: Cx, scopes: &Scopes, scope: ScopeId, name: Text) -> bool {
        self.own(cx, scopes, scope).contains(name)
    }

    fn own(&self, cx: Cx, scopes: &Scopes, id: ScopeId) -> &Names {
        self.own[id.index()].get_or_init(|| {
            let (texts, model) = (&cx.run.texts, cx.run.model());
            let (scope, mut names) = (scopes.get(id), Vec::new());
            if cx.is_setup(scope.symbol) {
                return Names(names);
            }
            let function = scopes.function(model, id);
            for param in function.map(|function| function.params).unwrap_or_default().of(model) {
                names.push(param.name.into());
                let locals = destructured_props(cx.run.text(param.name)).into_iter().filter_map(|(_, local)| local);
                names.extend(locals.filter(|local| !local.is_empty()).map(|local| texts.keep(local)));
            }
            names.push(texts.keep(BLOCK_ARG));
            names.extend(function.and_then(|function| function.local_types).unwrap_or_default().of(model).iter().map(|local| Text::from(local.name)));
            let written = scope.facts.iter().filter_map(|fact| written(cx, fact));
            let of_function = |to: &&model::ValueCell| to.member.is_none() && to.module(model) != Some(true) && to.package(model).is_none();
            names.extend(written.filter(of_function).map(|to| Text::from(to.name)));
            Names::of(names)
        })
    }

    pub(super) fn module_binds(&self, file: FileId, name: Text) -> bool {
        self.module.get(&file).is_some_and(|names| names.contains(&name))
    }

    pub(super) fn module_rebinds(&self, file: FileId, name: Text) -> bool {
        self.rebound.get(&file).is_some_and(|names| names.contains(&name))
    }

    // port: src/core/value-flow.ts#solve.boundInFile@BOUNDINFILE
    fn bound_in_file(&self, cx: Cx, scopes: &Scopes, file: FileId) -> &Names {
        self.in_file.of(cx.run, file, || {
            let functions = scopes.in_file(file).filter(|scope| scopes.get(*scope).function.is_some());
            Names::of(functions.flat_map(|scope| self.own(cx, scopes, scope).0.iter().copied()).collect())
        })
    }

    /// The innermost function around this one that binds the name: a closure reads the locals of the function or the method that
    /// it is written in.
    // port: src/core/value-flow.ts#solve.enclosingBinder@ENCLOSINGBINDER
    pub(super) fn enclosing_binder(&self, cx: Cx, scopes: &Scopes, scope: ScopeId, name: Text) -> Option<ScopeId> {
        let model = cx.run.model();
        let (of, me) = (scopes.get(scope), scopes.function(model, scope)?);
        if of.class.is_some() && !me.enclosing_class(model).is_some_and(says) || cx.is_setup(of.symbol) || !self.bound_in_file(cx, scopes, of.file).contains(name) {
            return None;
        }
        let mut best: Option<(ScopeId, i64)> = None;
        for around in scopes.in_file(of.file).filter(|around| *around != scope) {
            let Some(function) = scopes.function(model, around).filter(|function| cx.run.text(function.name) != crate::shape::SETUP) else { continue };
            if is_outside(model, function, me) || !self.binds(cx, scopes, around, name) {
                continue;
            }
            let size = span(model, function);
            if best.is_none_or(|(_, smallest)| size < smallest) {
                best = Some((around, size));
            }
        }
        best.map(|(scope, _)| scope)
    }

    /// Whether a caller hands over what the local refers to: a parameter, or a part of one.
    // port: src/core/value-flow.ts#solve.isParameter@ISPARAMETER
    pub(super) fn is_parameter(&self, cx: Cx, scopes: &Scopes, scope: ScopeId, name: Text) -> bool {
        let (run, model) = (cx.run, cx.run.model());
        let binder = if self.binds(cx, scopes, scope, name) { Some(scope) } else { self.enclosing_binder(cx, scopes, scope, name) };
        let Some(function) = binder.and_then(|binder| scopes.function(model, binder)) else { return false };
        let written = run.texts.get(name);
        function.params.of(model).iter().any(|param| param.name == name || destructured_props(run.text(param.name)).iter().any(|(_, local)| *local == Some(written)))
    }

    /// The type that a name of the module is declared with, as the code outside functions of the file has it.
    // port: src/core/value-flow.ts#solve.moduleTypeOf@MODULETYPEOF
    pub(super) fn module_type(&self, cx: Cx, file: FileId, name: Text) -> Option<Text> {
        let types = self.module_types.of(cx.run, file, || {
            let (model, mut types) = (cx.run.model(), NumberMap::default());
            let setup = cx.run.analysis(file).functions.of(model).iter().find(|function| cx.is_setup(function.name.into()));
            for local in setup.and_then(|setup| setup.local_types).unwrap_or_default().of(model) {
                if says(local.r#type) && !says(local.alias_of(model)) {
                    types.entry(Text::from(local.name)).or_insert(Text::from(local.r#type));
                }
            }
            types
        });
        types.get(&name).copied()
    }
}

impl Cx<'_, '_> {
    /// Whether the symbol stands for the code outside functions.
    fn is_setup(self, symbol: Text) -> bool {
        self.run.texts.get(symbol) == crate::shape::SETUP
    }
}

/// The place that a seed, a copy or a result writes.
fn written<'m>(cx: Cx<'_, 'm>, fact: &ValueFlowFact) -> Option<&'m model::ValueCell> {
    let model = cx.run.model();
    let to = match fact {
        ValueFlowFact::Seed(seed) => seed.of(model).to,
        ValueFlowFact::Copy(copy) => copy.of(model).to,
        ValueFlowFact::Result(result) => result.of(model).to,
        _ => return None,
    };
    Some(to.of(model))
}

/// Whether the function does not hold the other. On a line that they share the columns say so: a function that begins behind
/// the other, or ends before it, stands beside it.
fn is_outside(model: &model::Model, function: &FunctionInfo, of: &FunctionInfo) -> bool {
    let after = |a: Option<Num>, b: Option<Num>| a.zip(b).is_some_and(|(a, b)| a.get() > b.get());
    function.line > of.line
        || function.end_line < of.end_line
        || function.line == of.line && after(function.column(model), of.column(model))
        || function.end_line == of.end_line && after(of.end_column(model), function.end_column(model))
}

/// How much of the file the function spans: by its lines, and one of a single line by its columns.
fn span(model: &model::Model, function: &FunctionInfo) -> i64 {
    let lines = i64::from(function.end_line) - i64::from(function.line);
    let columns = function.end_column(model).zip(function.column(model)).filter(|_| lines == 0);
    lines * 10_000_000 + columns.map_or(0, |(end, start)| i64::from(end.get()) - i64::from(start.get()))
}

/// The type that the function declares its own name with. A name that two blocks declare with two types has none: its one place
/// stands for both, so neither class owns its members.
// port: src/core/value-flow.ts#solve.typeOfName@TYPEOFNAME
pub(super) fn type_of_name(cx: Cx, function: Option<&FunctionInfo>, name: Text) -> Option<Text> {
    let (function, model) = (function?, cx.run.model());
    let param = function.params.of(model).iter().find(|param| param.name == name);
    if let Some(written) = param.and_then(|param| param.r#type).filter(|written| says(*written)) {
        return Some(written.into());
    }
    let locals = function.local_types.unwrap_or_default().of(model).iter();
    let typed = locals.filter(|local| local.name == name && says(local.r#type) && !says(local.alias_of(model)));
    let mut first = None;
    let (mut has_two, mut has_line) = (false, false);
    for local in typed {
        has_two |= *first.get_or_insert(local.r#type) != local.r#type;
        has_line |= local.line.is_some();
    }
    first.filter(|_| !(has_two && has_line)).map(Text::from)
}
