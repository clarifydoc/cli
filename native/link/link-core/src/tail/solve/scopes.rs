//! The functions with their facts, and what tells those of one name apart.

use crate::catalogs::LineTwins;
use crate::flow::FieldInvoke;
use crate::shape::SETUP;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use model::{ClassInfo, FileAnalysis, FileId, FunctionInfo, Id, Model, Num, ValueCell, ValueFlowFact};
use std::ops::Range;

/// A function by the name that its places have: the file, and the symbol under which its cells go or that a link names.
pub(super) type Owner = (FileId, Text);

/// A function, a method or the code outside functions, by its place among all.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct ScopeId(u32);

impl ScopeId {
    pub(super) fn index(self) -> usize {
        self.0 as usize
    }
}

pub(super) struct Scope<'m> {
    pub(super) file: FileId,
    pub(super) symbol: Text,
    /// The symbol under which its cells go: one of several of the symbol has its line behind it, or the id of a twin.
    pub(super) cell_symbol: Text,
    /// The symbol under which a call that it makes is known: the id of a twin (`LineTwins.idOf`), else its own.
    pub(super) caller: Text,
    pub(super) function: Option<Id<FunctionInfo>>,
    pub(super) class: Option<Id<ClassInfo>>,
    pub(super) facts: Vec<&'m ValueFlowFact>,
    /// The calls through a field, which no fact names.
    pub(super) fields: Vec<FieldInvoke>,
}

impl Scope<'_> {
    // port: src/core/value-flow.ts#cellSymOf@1290461f663a
    pub(super) fn owner(&self) -> Owner {
        (self.file, self.cell_symbol)
    }
}

/// The place that a fact names, as it is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Named {
    pub(super) name: Text,
    pub(super) member: Option<Text>,
    /// The binding of the module, whatever the function binds.
    pub(super) module: Option<bool>,
    /// A variable that another file of the package may declare.
    pub(super) package: bool,
    /// A property that is read by its bare name.
    pub(super) field: bool,
    /// The element of an initializer without names: its place, and how many there are.
    pub(super) positional: Option<(u32, u32)>,
    /// What is stored there outlives the run.
    pub(super) kept: bool,
    /// It is stored into what the name refers to.
    pub(super) into: bool,
}

impl Named {
    pub(super) fn plain(name: Text, member: Option<Text>) -> Self {
        Named { name, member, module: None, package: false, field: false, positional: None, kept: false, into: false }
    }

    pub(super) fn of(model: &Model, cell: Id<ValueCell>) -> Self {
        let cell = cell.of(model);
        Named {
            name: cell.name.into(),
            member: cell.member.map(Text::from),
            module: cell.module(model),
            package: cell.package(model).is_some(),
            field: cell.field(model).is_some(),
            positional: cell.positional(model).map(|at| at.of(model)).map(|at| (at.index, at.count)),
            kept: cell.kept(model).is_some(),
            into: cell.into(model).is_some(),
        }
    }
}

/// All functions of the run in the order of the files; those of a file in the order functions, methods, code outside functions.
pub(super) struct Scopes<'r, 'm> {
    pub(super) twins: &'r LineTwins,
    all: Vec<Scope<'m>>,
    /// The places of those of each file.
    of_file: Vec<Range<usize>>,
    /// Who goes by a symbol: the last of them.
    by_symbol: NumberMap<Owner, ScopeId>,
    /// Who goes by the symbol of cells: the last of them.
    by_owner: NumberMap<Owner, ScopeId>,
    /// The functions of a symbol that several have in one file. Each keeps cells of its own.
    overloads: NumberMap<Owner, Vec<ScopeId>>,
}

impl<'r, 'm> Scopes<'r, 'm> {
    /// The TypeScript adds functions without facts behind these, and finds none: a function without facts is here too.
    // port: src/core/value-flow.ts#solve@a70ddfba2bea
    pub(super) fn of(cx: Cx<'r, 'm>, twins: &'r LineTwins) -> Res<Self> {
        let mut scopes = Scopes {
            twins,
            all: Vec::new(),
            of_file: Vec::new(),
            by_symbol: NumberMap::default(),
            by_owner: NumberMap::default(),
            overloads: NumberMap::default(),
        };
        for file in cx.run.files() {
            let first = scopes.all.len();
            scopes.add_file(cx, file)?;
            scopes.of_file.push(first..scopes.all.len());
        }
        scopes.tell_apart(cx);
        Ok(scopes)
    }

    fn add_file(&mut self, cx: Cx<'r, 'm>, file: &'m FileAnalysis) -> Res<()> {
        let (run, model) = (cx.run, cx.run.model());
        let module = file.module_value_flow.unwrap_or_default();
        let setup = file.functions.ids().find(|function| run.text(function.of(model).name) == SETUP);
        let functions = file.functions.ids().map(|id| (id.of(model).name.into(), id, cx.closure_class(file, id.of(model))));
        let methods = file.classes.ids().flat_map(|class| {
            let name = run.class_name(class.of(model));
            class.of(model).methods.ids().map(move |id| (run.texts.member(name, id.of(model).name), id, Some(class)))
        });
        for (symbol, id, class) in functions.chain(methods) {
            let (function, of) = (id.of(model), file.file_path);
            let mut facts = Vec::new();
            add_facts(cx, of, function.value_flow.unwrap_or_default().of(model), &mut facts)?;
            if setup == Some(id) {
                add_facts(cx, of, module.of(model), &mut facts)?;
            }
            let stated = |call: Text, line| {
                let names = |fact: &&ValueFlowFact| matches!(fact, ValueFlowFact::Invoke(invoke) if Text::from(invoke.of(model).call) == call && invoke.of(model).line == line);
                facts.iter().any(names)
            };
            let fields = cx.field_invokes(of, symbol, function, stated)?;
            self.all.push(Scope {
                file: of,
                symbol,
                cell_symbol: symbol,
                caller: self.twins.id_of(symbol, Some(id)),
                function: Some(id),
                class,
                facts,
                fields,
            });
        }
        if setup.is_none() && !module.is_empty() {
            let (symbol, mut facts) = (run.texts.keep(SETUP), Vec::new());
            add_facts(cx, file.file_path, module.of(model), &mut facts)?;
            self.all.push(Scope { file: file.file_path, symbol, cell_symbol: symbol, caller: symbol, function: None, class: None, facts, fields: Vec::new() });
        }
        Ok(())
    }

    /// Gives each of several functions of a symbol a symbol for its cells.
    fn tell_apart(&mut self, cx: Cx<'r, 'm>) {
        let (texts, model) = (&cx.run.texts, cx.run.model());
        for (id, scope) in (0..).map(ScopeId).zip(&self.all) {
            // Only functions share a symbol: the code outside functions is there once.
            if let Some(before) = self.by_symbol.insert((scope.file, scope.symbol), id) {
                self.overloads.entry((scope.file, scope.symbol)).or_insert_with(|| vec![before]).push(id);
            }
        }
        for scope in &mut self.all {
            let Some(function) = scope.function.filter(|_| self.overloads.contains_key(&(scope.file, scope.symbol))) else { continue };
            scope.cell_symbol =
                if self.twins.is_twin(Some(function)) { scope.caller } else { texts.keep(&format!("{}#{}", texts.get(scope.symbol), function.of(model).line)) };
        }
        for (id, scope) in (0..).map(ScopeId).zip(&self.all) {
            self.by_owner.insert(scope.owner(), id);
        }
    }

    pub(super) fn get(&self, scope: ScopeId) -> &Scope<'m> {
        &self.all[scope.index()]
    }

    pub(super) fn ids(&self) -> impl ExactSizeIterator<Item = ScopeId> + use<> {
        (0..self.all.len() as u32).map(ScopeId)
    }

    pub(super) fn in_file(&self, file: FileId) -> impl Iterator<Item = ScopeId> + use<> {
        let Range { start, end } = self.of_file[file.index()];
        (start as u32..end as u32).map(ScopeId)
    }

    pub(super) fn by_symbol(&self, symbol: Owner) -> Option<ScopeId> {
        self.by_symbol.get(&symbol).copied()
    }

    pub(super) fn by_owner(&self, owner: Owner) -> Option<ScopeId> {
        self.by_owner.get(&owner).copied()
    }

    /// The functions of a symbol that the file has more than once.
    pub(super) fn overloads(&self, symbol: Owner) -> Option<&[ScopeId]> {
        self.overloads.get(&symbol).map(Vec::as_slice)
    }

    /// How many facts there are, the calls through fields among them.
    pub(super) fn count_facts(&self) -> u64 {
        self.all.iter().map(|scope| (scope.facts.len() + scope.fields.len()) as u64).sum()
    }

    pub(super) fn function(&self, model: &'m Model, scope: ScopeId) -> Option<&'m FunctionInfo> {
        self.get(scope).function.map(|function| function.of(model))
    }

    /// The name by which the fields of the scope's class go: its own key where its number of type parameters tells it from a
    /// namesake of the file.
    // port: src/core/value-flow.ts#classNameOf@2ae0ab1e63a7
    pub(super) fn class_name(&self, cx: Cx<'r, 'm>, scope: ScopeId) -> Option<Text> {
        let scope = self.get(scope);
        let place = cx.run.analysis(scope.file).classes.place_of(scope.class?)?;
        Some(cx.twins(scope.file).count_twin_name(cx.run, place))
    }

    /// Where the function begins, for one that a line holds beside others of its name.
    pub(super) fn starts_at(&self, model: &'m Model, scope: ScopeId) -> Option<u32> {
        self.function(model, scope)?.column(model).map(Num::get)
    }
}

fn add_facts<'m>(cx: Cx<'_, 'm>, file: FileId, facts: &'m [ValueFlowFact], to: &mut Vec<&'m ValueFlowFact>) -> Res<()> {
    for fact in facts {
        if cx.fact_counts(file, fact)? {
            to.push(fact);
        }
    }
    Ok(())
}
