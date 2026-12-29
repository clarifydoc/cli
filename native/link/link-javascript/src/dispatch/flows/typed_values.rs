//! What a local, a type or a factory stands for: the class or the function whose members a call through a value reaches.

use crate::dispatch::targets::{spans_of, Span};
use crate::prop_values::own_value;
use js_regex::js_regex;
use link_api::{NotAnswered, PerFile, Run, Text};
use link_shared::dispatch::{DispatchCx, Spot};
use link_shared::{is_identifier, only};
use model::{said, ClassInfo, ExportInfoKind, FileAnalysis, FileId, FunctionInfo, FunctionInfoReturnedMembersKind, ImportInfo, Str};
use std::convert::Infallible;

/// What declares the members of a value: a class, or the function that returns them (`const clubApi = useClubApi()`).
#[derive(Clone, Copy)]
enum Owner<'m> {
    Class,
    Factory(&'m FunctionInfo),
}

/// The type of a value as its file knows it.
#[derive(Clone, Copy)]
pub struct TypedValue<'m> {
    file: FileId,
    name: Text,
    owner: Owner<'m>,
}

/// What a value is typed by.
#[derive(Clone, Copy)]
pub enum Stated {
    /// The one local of that name in the functions that are called `within`, in all functions of the file where nothing says
    /// which. A local of the same name in another function is no evidence.
    Local { name: Str, within: Option<Str> },
    /// A type where it is a plain name, else the function whose result it is.
    State { r#type: Option<Str>, factory: Option<Str> },
}

/// What a name declares.
#[derive(Clone, Copy, PartialEq)]
pub enum Declares {
    Class,
    Function,
}

impl Declares {
    fn is_in<'m>(self, run: &Run<'m>, file: &'m FileAnalysis, name: Text) -> bool {
        match self {
            Declares::Class => class_of(run, file, name).is_some(),
            Declares::Function => functions_of(run, file, name).next().is_some(),
        }
    }
}

fn class_of<'m>(run: &Run<'m>, file: &'m FileAnalysis, name: Text) -> Option<&'m ClassInfo> {
    file.classes.of(run.model()).iter().find(|class| run.class_name(class) == name)
}

/// The functions of a file that have the name; a method has none by its own.
pub fn functions_of<'m>(run: &Run<'m>, file: &'m FileAnalysis, name: Text) -> impl Iterator<Item = &'m FunctionInfo> + use<'m> {
    file.functions.of(run.model()).iter().filter(move |function| function.name == name)
}

/// The first import of a file that lists the name, and what the name is called where it is declared.
pub fn import_of<'m>(run: &Run<'m>, file: &'m FileAnalysis, name: Text) -> Option<(&'m ImportInfo, Text)> {
    let import = file.imports.of(run.model()).iter().find(|import| run.specifiers(import).has(name))?;
    Some((import, own_name(run, import, name)))
}

/// What a name that an import lists is called where it is declared.
pub fn own_name(run: &Run, import: &ImportInfo, name: Text) -> Text {
    own_value(run, import.aliases(run.model()), run.texts.get(name)).map_or(name, Text::from)
}

/// Where a class or a function is declared, with its name there: in the file itself, or in the module that its import of the
/// name leads to. A default import is what the module gives by default (`export default function useClubApi`).
// port: src/extractors/plugins/javascript/prop-flows.ts#homeOf@9b68c9ce53e9
pub fn home_of<'m>(cx: &DispatchCx<'_, 'm>, file: &'m FileAnalysis, name: Text, declares: Declares) -> Result<Option<(FileId, Text)>, NotAnswered> {
    let run = cx.run;
    if declares.is_in(run, file, name) {
        return Ok(Some((file.file_path, name)));
    }
    let Some((import, exported)) = import_of(run, file, name) else { return Ok(None) };
    let Some(target) = cx.resolve_target(run.text(import.source), file.file_path)? else { return Ok(None) };
    let module = run.analysis(target);
    let is_default = |name: Text| run.texts.get(name) == "default";
    let by_default = || {
        let exports = module.exports.of(run.model()).iter();
        exports.filter(|export| export.kind == ExportInfoKind::Default).map(|export| Text::from(export.name)).find(|name| !is_default(*name))
    };
    let exported = Some(exported).filter(|name| is_default(*name)).and_then(|_| by_default()).unwrap_or(exported);
    Ok(declares.is_in(run, module, exported).then_some((target, exported)))
}

impl<'m> TypedValue<'m> {
    /// What the statement stands for in a file. None where no single fact settles it.
    // port: src/extractors/plugins/javascript/prop-flows.ts#typedValueOf@6c621703bade
    pub fn of(cx: &DispatchCx<'_, 'm>, file: &'m FileAnalysis, stated: Stated) -> Result<Option<Self>, NotAnswered> {
        let run = cx.run;
        let (r#type, factory) = match stated {
            Stated::State { r#type, factory } => (r#type, factory.map(Text::from)),
            Stated::Local { name, within } => match local_of(run, file, name, within) {
                Some(local) => local,
                None => return Ok(None),
            },
        };
        if let Some(name) = r#type.filter(|name| is_identifier(run.text(*name))) {
            let home = home_of(cx, file, name.into(), Declares::Class)?;
            return Ok(home.map(|(file, name)| TypedValue { file, name, owner: Owner::Class }));
        }
        let Some(factory) = factory.and_then(Text::said) else { return Ok(None) };
        let home = home_of(cx, file, factory, Declares::Function)?;
        Ok(home.and_then(|(file, name)| {
            let function = only(functions_of(run, run.analysis(file), name))?;
            Some(TypedValue { file, name, owner: Owner::Factory(function) })
        }))
    }

    /// Whether both are what one name of one file stands for.
    pub fn is(self, other: Self) -> bool {
        (self.file, self.name) == (other.file, other.name)
    }

    /// The value on which all agree. None where there is none, and where one of them is not typed.
    pub fn agreed<E>(mut values: impl Iterator<Item = Result<Option<Self>, E>>) -> Result<Option<Self>, E> {
        let Some(first) = values.next().transpose()?.flatten() else { return Ok(None) };
        for value in values {
            if !value?.is_some_and(|value| value.is(first)) {
                return Ok(None);
            }
        }
        Ok(Some(first))
    }

    /// Where the member is declared: a method of the class, or the function that the factory returns under that name.
    // port: src/extractors/plugins/javascript/prop-flows.ts#memberOf@9b6eaa6086c1
    pub fn member(self, cx: &DispatchCx, member: &str) -> Option<Spot> {
        let run = cx.run;
        let Ok(spans) = cx.seen.once(|| Ok::<_, Infallible>(Spans::default()));
        let spans = spans.0.of(run, self.file, || spans_of(run, run.analysis(self.file)));
        let named = |symbol: Text| spans.iter().filter(move |span| span.symbol == symbol);
        let found = match self.owner {
            Owner::Class => named(run.texts.find(&[run.texts.get(self.name), ".", member].concat())?).next(),
            Owner::Factory(function) => {
                let returned = function.returned_members(run.model()).unwrap_or_default().of(run.model()).iter();
                let is_meant = |kind, local| kind == FunctionInfoReturnedMembersKind::Function && said(local).is_some();
                let mut returned = returned.filter(|entry| run.text(entry.key) == member && is_meant(entry.kind, entry.local));
                let local = returned.next()?.local?;
                named(local.into()).find(|span| span.line >= function.line && span.end_line <= function.end_line)
            }
        };
        found.map(|span| span.at(self.file))
    }
}

/// The type and the factory of a local whose declaration says one.
fn local_of(run: &Run, file: &FileAnalysis, name: Str, within: Option<Str>) -> Option<(Option<Str>, Option<Text>)> {
    let model = run.model();
    let name = said(name)?;
    let functions = file.functions.of(model).iter().filter(|function| within.is_none_or(|within| function.name == within));
    let local = only(functions.flat_map(|function| function.local_types.unwrap_or_default().of(model)).filter(|local| local.name == name))?;
    let is_part = local.destructured(model).is_some() || local.element(model).is_some() || local.iterator(model).is_some();
    if is_part || local.member(model).is_some() || local.field(model).is_some() || said(local.alias_of(model)).is_some() {
        return None;
    }
    if let Some(stated) = said(local.r#type) {
        return Some((Some(stated), None));
    }
    let made = js_regex!(r"^([A-Za-z_$][\w$]*)\s*\(").first_group(run.text(local.from?))?;
    Some((None, Some(run.texts.keep(made))))
}

/// The lines of the functions of each file that a value was typed by.
#[derive(Default)]
struct Spans(PerFile<Vec<Span>>);
