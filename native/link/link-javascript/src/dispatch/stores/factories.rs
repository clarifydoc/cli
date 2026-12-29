//! What a store module does that a function of the project builds: `createStore({ actions: (types) => ({ update: saveClub }) })`.
//!
//! The facts hold what such a function returns as a small expression ([`ShapeExpr`]). Here it is worked out, with the values that
//! a call gives to its parameters.

use super::names::{follow_name, function_named, function_of};
use crate::prop_values::at_key;
use link_api::{NumberTable, Res, Text};
use link_shared::dispatch::DispatchCx;
use model::{Dict, FileId, FunctionInfo, Num, ShapeEntry, ShapeExpr, ShapeFunction};
use std::rc::Rc;

/// How deep the calls of a factory are worked out.
const MAX_CALLS: u32 = 8;

/// How deep the objects are followed that an object spreads in.
const MAX_SPREADS: u32 = 4;

/// How many expressions are worked out one inside the other. What is written by hand nests a few.
const MAX_NESTING: usize = 500;

/// A table of a store module.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Section {
    Actions,
    Mutations,
}

impl Section {
    pub fn name(self) -> &'static str {
        match self {
            Section::Actions => "actions",
            Section::Mutations => "mutations",
        }
    }
}

/// What an action of a module that a factory builds runs.
#[derive(Clone)]
pub enum FactoryAction<'m> {
    /// The function that a function of the project returns (`updateRecord(types, API)`), with the names that its parameters stand for.
    Helper { file: FileId, function: &'m FunctionInfo, bound: Vec<(Text, Vec<(FileId, Text)>)> },
    /// A function that is written there (`{ update: async () => … }`), or that is named (`{ update: saveClub }`).
    Function(FileId, &'m FunctionInfo),
    /// A function that is written there and is none of the file's functions, as its calls are those of the function around it: its first
    /// and last line.
    Inline { file: FileId, lines: (u32, u32) },
    /// The action is there, but not what it runs.
    Unknown,
}

impl<'m> FactoryAction<'m> {
    /// The function of the project that it runs.
    pub fn function(&self) -> Option<(FileId, &'m FunctionInfo)> {
        match self {
            FactoryAction::Helper { file, function, .. } | FactoryAction::Function(file, function) => Some((*file, function)),
            FactoryAction::Inline { .. } | FactoryAction::Unknown => None,
        }
    }
}

/// The actions of a module by their name. One has several where the branches of the factory give each their own.
pub type FactoryActions<'m> = NumberTable<Text, Vec<FactoryAction<'m>>>;

/// What an expression can be.
#[derive(Clone)]
enum Value<'m> {
    Name(FileId, Text),
    Object(&'m [ShapeEntry], Rc<Scope<'m>>),
    Function { line: u32, end: Option<u32>, returns: Option<&'m [Option<ShapeExpr>]>, scope: Rc<Scope<'m>> },
    Helper { file: FileId, function: &'m FunctionInfo, arguments: Rc<Vec<Values<'m>>> },
}

type Values<'m> = Vec<Value<'m>>;

/// Where an expression stands: the function around it, in one call of it.
struct Scope<'m> {
    file: FileId,
    /// The parameters with what the call gives them. Of two with one name the last counts.
    bound: Rc<Vec<(Text, Values<'m>)>>,
    locals: Option<Dict<Option<ShapeExpr>>>,
    /// How many calls lead here.
    depth: u32,
}

/// The expressions that are just worked out, each with the scope that it stands in.
type Open<'m> = Vec<(*const ShapeExpr, *const Scope<'m>)>;

/// The table of the module that the value builds. Empty where the value is no call of a factory whose result has such a table.
// port: src/extractors/plugins/javascript/vuex-factories.ts#factoryActions@816fb561fa28
pub fn factory_actions<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, value: &'m ShapeExpr, section: Section) -> Res<FactoryActions<'m>> {
    let factories = Factories { cx };
    let top = Rc::new(Scope { file, bound: Rc::default(), locals: None, depth: 0 });
    let mut actions = FactoryActions::default();
    for built in factories.values(Some(value), &top)? {
        let Value::Object(entries, scope) = built else { continue };
        let mut own = NumberTable::default();
        for entry in entries {
            let ShapeEntry::Key(entry) = entry else { continue };
            let entry = entry.of(cx.run.model());
            if cx.run.text(entry.key) != section.name() {
                continue;
            }
            for table in factories.values(entry.value.as_ref(), &scope)? {
                factories.collect(&table, &mut own, 0)?;
            }
        }
        for (name, action) in own.rows() {
            actions.push(*name, action.clone());
        }
    }
    Ok(actions)
}

struct Factories<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
}

impl<'m> Factories<'_, '_, 'm> {
    /// The members of an object, with those that it spreads in. A later one takes the place of an earlier one.
    // port: src/extractors/plugins/javascript/vuex-factories.ts#collect@a13649d829a3
    fn collect(&self, table: &Value<'m>, own: &mut NumberTable<Text, FactoryAction<'m>>, depth: u32) -> Res<()> {
        let Value::Object(entries, scope) = table else { return Ok(()) };
        if depth > MAX_SPREADS {
            return Ok(());
        }
        let model = self.cx.run.model();
        for entry in *entries {
            match entry {
                ShapeEntry::Spread(entry) => {
                    for spread in self.values(entry.of(model).spread.as_ref(), scope)? {
                        self.collect(&spread, own, depth + 1)?;
                    }
                }
                ShapeEntry::Key(entry) => {
                    let entry = entry.of(model);
                    let action = match &self.values(entry.value.as_ref(), scope)?[..] {
                        [only] => self.action_of(only)?,
                        _ => FactoryAction::Unknown,
                    };
                    own.set(entry.key.into(), action);
                }
            }
        }
        Ok(())
    }

    // port: src/extractors/plugins/javascript/vuex-factories.ts#actionOf@8036725ff63c
    fn action_of(&self, value: &Value<'m>) -> Res<FactoryAction<'m>> {
        let model = self.cx.run.model();
        Ok(match value {
            Value::Helper { file, function, arguments } => {
                let named =
                    |values: &Values| values.iter().filter_map(|value| if let Value::Name(file, name) = value { Some((*file, *name)) } else { None }).collect();
                let bound = function.params.of(model).iter().zip(arguments.iter()).map(|(param, values)| (Text::from(param.name), named(values)));
                FactoryAction::Helper { file: *file, function, bound: bound.filter(|(_, names): &(_, Vec<_>)| !names.is_empty()).collect() }
            }
            Value::Function { line, end, scope, .. } => {
                let functions = self.cx.run.analysis(scope.file).functions.of(model);
                let own = functions.iter().find(|function| function.line == *line && self.cx.run.text(function.name) != "<setup>");
                match (own, end) {
                    (Some(function), _) => FactoryAction::Function(scope.file, function),
                    (None, Some(end)) => FactoryAction::Inline { file: scope.file, lines: (*line, *end) },
                    (None, None) => FactoryAction::Unknown,
                }
            }
            Value::Name(file, name) => match function_named(self.cx, *file, *name)? {
                Some((file, function)) => FactoryAction::Function(file, function),
                None => FactoryAction::Unknown,
            },
            Value::Object(..) => FactoryAction::Unknown,
        })
    }

    /// The values of an expression that stands at the beginning of a question.
    fn values(&self, expression: Option<&'m ShapeExpr>, scope: &Rc<Scope<'m>>) -> Res<Values<'m>> {
        self.evaluate(expression, scope, &mut Open::new())
    }

    /// The values that an expression can have, one for each branch. One that is made of itself (`const kit = { home: kit.home }`) has
    /// none there.
    // port: src/extractors/plugins/javascript/vuex-factories.ts#evaluate@f6e013146039
    fn evaluate(&self, expression: Option<&'m ShapeExpr>, scope: &Rc<Scope<'m>>, open: &mut Open<'m>) -> Res<Values<'m>> {
        let Some(expression) = expression.filter(|_| scope.depth <= MAX_CALLS && open.len() < MAX_NESTING) else { return Ok(Vec::new()) };
        let place = (std::ptr::from_ref(expression), Rc::as_ptr(scope));
        if open.contains(&place) {
            return Ok(Vec::new());
        }
        open.push(place);
        let values = self.values_of(expression, scope, open);
        open.pop();
        values
    }

    /// The values of one expression whose parts are worked out by `evaluate`. A name that stands for nothing here is itself the value.
    // port: src/extractors/plugins/javascript/vuex-factories.ts#valuesOf@33480d66b60d
    // port: src/extractors/plugins/javascript/vuex-factories.ts#union@49fb0da34d37
    fn values_of(&self, expression: &'m ShapeExpr, scope: &Rc<Scope<'m>>, open: &mut Open<'m>) -> Res<Values<'m>> {
        let run = self.cx.run;
        let model = run.model();
        Ok(match expression {
            ShapeExpr::Ref(name) => {
                let name = Text::from(name.of(model).r#ref);
                if let Some((_, values)) = scope.bound.iter().rev().find(|(bound, _)| *bound == name) {
                    return Ok(values.clone());
                }
                match at_key(run, scope.locals, name) {
                    Some(local) => self.evaluate(local.as_ref(), scope, open)?,
                    None => vec![Value::Name(scope.file, name)],
                }
            }
            ShapeExpr::Member(member) => {
                let member = member.of(model);
                let mut values = Vec::new();
                for object in self.evaluate(member.member.as_ref(), scope, open)? {
                    let Value::Object(entries, scope) = object else { continue };
                    let entry = entries.iter().rev().find_map(|entry| match entry {
                        ShapeEntry::Key(entry) => Some(entry.of(model)).filter(|entry| entry.key == member.key),
                        ShapeEntry::Spread(_) => None,
                    });
                    if let Some(entry) = entry {
                        values.extend(self.evaluate(entry.value.as_ref(), &scope, open)?);
                    }
                }
                values
            }
            ShapeExpr::Call(call) => {
                let call = call.of(model);
                let arguments = call.args.of(model).iter().map(|argument| self.evaluate(argument.as_ref(), scope, open));
                let arguments = Rc::new(arguments.collect::<Res<Vec<_>>>()?);
                let mut values = Vec::new();
                for callee in self.evaluate(call.call.as_ref(), scope, open)? {
                    let (returns, called) = match callee {
                        Value::Name(file, name) => {
                            let Some((file, shape)) = self.shape_named(file, name)? else {
                                if let Some((file, function)) = function_named(self.cx, file, name)? {
                                    values.push(Value::Helper { file, function, arguments: arguments.clone() });
                                }
                                continue;
                            };
                            (shape.returns.of(model), self.called(file, shape, &arguments, scope.depth + 1))
                        }
                        Value::Function { returns: Some(returns), scope: around, .. } => {
                            let called = Scope { file: around.file, bound: around.bound.clone(), locals: around.locals, depth: scope.depth + 1 };
                            (returns, Rc::new(called))
                        }
                        _ => continue,
                    };
                    for returned in returns {
                        values.extend(self.evaluate(returned.as_ref(), &called, open)?);
                    }
                }
                values
            }
            ShapeExpr::Object(object) => vec![Value::Object(object.of(model).object.of(model), scope.clone())],
            ShapeExpr::Fn(function) => {
                let function = function.of(model);
                let end = function.end.map(Num::get).filter(|end| *end != 0);
                vec![Value::Function { line: function.r#fn, end, returns: function.returns.map(|returns| returns.of(model)), scope: scope.clone() }]
            }
            ShapeExpr::Either(branches) => {
                let mut values = Vec::new();
                for branch in branches.of(model).either.of(model) {
                    values.extend(self.evaluate(branch.as_ref(), scope, open)?);
                }
                values
            }
        })
    }

    /// The inside of a factory in a call with these arguments. A parameter without an argument stands for nothing, and never for a
    /// name outside.
    fn called(&self, file: FileId, shape: &ShapeFunction, arguments: &[Values<'m>], depth: u32) -> Rc<Scope<'m>> {
        let params = shape.params.of(self.cx.run.model()).iter().enumerate();
        let bound = params.filter_map(|(place, param)| Some((model::said(*param)?.into(), arguments.get(place).cloned().unwrap_or_default())));
        Rc::new(Scope { file, bound: Rc::new(bound.collect()), locals: shape.locals, depth })
    }

    /// The factory that a name of a file stands for. A function of the project that is none ends the way.
    // port: src/extractors/plugins/javascript/vuex-factories.ts#shapeFunctionNamed@22ad5b1c8599
    fn shape_named(&self, file: FileId, name: Text) -> Res<Option<(FileId, &'m ShapeFunction)>> {
        let run = self.cx.run;
        Ok(follow_name(self.cx, file, name, |file, name| {
            let shapes = run.analysis(file).store_shapes(run.model()).map(|shapes| shapes.of(run.model()));
            let own = at_key(run, shapes.and_then(|shapes| shapes.functions), name);
            own.map(Some).or_else(|| function_of(self.cx, file, name).map(|_| None))
        })?)
    }
}
