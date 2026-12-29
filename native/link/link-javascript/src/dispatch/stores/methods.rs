//! What an action is, and what it runs of the classes that its module hands to it.

use super::factories::FactoryAction;
use super::names::imported_name;
use crate::dispatch::modules::{imports_of_name, local_name, own_export};
use link_api::{NotAnswered, Text};
use link_shared::dispatch::{self, DispatchCx, Spot, SETUP};
use model::{said, CallInfo, ClassInfo, FileId, FunctionInfo};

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

impl<'m> Hit<'m> {
    pub fn of(file: FileId, function: &'m FunctionInfo) -> Self {
        Hit { file, function: Some(function), methods: Vec::new() }
    }

    pub fn is_same(&self, other: &Hit) -> bool {
        let is_same_method = |(one, other): (&Method, &Method)| (one.at.file, one.at.symbol) == (other.at.file, other.at.symbol);
        self.file == other.file
            && match (self.function, other.function) {
                (Some(one), Some(other)) => (one.name, one.line) == (other.name, other.line),
                (None, None) => self.methods.len() == other.methods.len() && self.methods.iter().zip(&other.methods).all(is_same_method),
                _ => false,
            }
    }
}

/// The action that a factory puts into its module, with the methods that its calls run.
pub fn hit_of<'m>(cx: &DispatchCx<'_, 'm>, action: &FactoryAction<'m>) -> Result<Option<Hit<'m>>, NotAnswered> {
    let run = cx.run;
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
                .filter(|function| run.text(function.name) == SETUP || (function.line <= *line && function.end_line >= *end));
            let calls = around.flat_map(|function| function.calls.of(model)).filter(|call| (*line..=*end).contains(&call.line));
            let imports = |name: Text| imports_of_name(run, *file, name).next().is_some();
            let declares = |name: Text| dispatch::class_named(run, analysis, name).is_some();
            let methods = methods_called(cx, calls, |name| if imports(name) || declares(name) { vec![(*file, name)] } else { Vec::new() })?;
            (!methods.is_empty()).then_some(Hit { file: *file, function: None, methods })
        }
        FactoryAction::Helper { file, function, bound } => {
            // A call on a parameter to which the module has bound a class.
            let named = |name: Text| bound.iter().rev().find(|(param, _)| *param == name).map_or_else(Vec::new, |(_, names)| names.clone());
            Some(Hit { file: *file, function: Some(function), methods: methods_called(cx, function.calls.of(model).iter(), named)? })
        }
        FactoryAction::Unknown => None,
    })
}

/// The methods that the calls run, each once. `names_for` says which classes the receiver of a call stands for.
fn methods_called<'q>(
    cx: &DispatchCx,
    calls: impl Iterator<Item = &'q CallInfo>,
    names_for: impl Fn(Text) -> Vec<(FileId, Text)>,
) -> Result<Vec<Method>, NotAnswered> {
    let run = cx.run;
    let mut methods: Vec<Method> = Vec::new();
    for call in calls {
        let Some((head, member)) = run.text(call.name).split_once('.') else { continue };
        if head.is_empty() || member.is_empty() || member.contains('.') {
            continue;
        }
        let Some(head) = run.texts.find(head) else { continue };
        for (file, name) in names_for(head) {
            let Some(method) = method_of(cx, file, name, member)? else { continue };
            if !methods.iter().any(|known| (known.at.file, known.at.symbol) == (method.at.file, method.at.symbol)) {
                methods.push(method);
            }
        }
    }
    Ok(methods)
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
            let through = (depth > 0).then(|| (run.class_name(class), class_file)).filter(|(class, _)| class.said().is_some());
            return Ok(Some(Method { at: Spot::of_method(run, at_file, Some(at), own), through }));
        }
        let Some(above) = said(at.extends) else { break };
        let Some(above) = class_named(cx, at_file, above.into())? else { break };
        (at_file, at) = above;
    }
    Ok(None)
}

fn class_named<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, name: Text) -> Result<Option<(FileId, &'m ClassInfo)>, NotAnswered> {
    let run = cx.run;
    let own = |file: FileId, name: Text| dispatch::class_named(run, run.analysis(file), name).map(|class| (file, class));
    if let Some(own) = own(file, name) {
        return Ok(Some(own));
    }
    let Some((module, exported)) = imported_name(cx, file, name)? else { return Ok(None) };
    let instance_of = own_export(run, module, exported).and_then(|export| export.instance_of).map(Text::from);
    Ok(own(module, instance_of.unwrap_or_else(|| local_name(run, module, exported))))
}
